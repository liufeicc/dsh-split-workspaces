/**
 * 任务分派画布右侧栏的两个临时视图偏好：折叠、宽度。
 *
 * 它们只活在客户端（localStorage 记宽度），不写保存布局；与画布的卡片布局、
 * 连线、活动流都没有关系。抽成 hook 后，`GraphBoard` 只拿返回值渲染，
 * 拖拽监听与 localStorage 兜底不再占画布代码。
 *
 * 宽度范围 240~620：小于 240 便签会压成一条，大于 620 画布没地方放。
 * 默认 620（两列便签），键名带 v2 —— 旧版本存过 318，换键后老值不再生效。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.graph.rail.state.js')` 取得本块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.graph.rail.state.js',
  factory(require) {
    const React = require('react');
    const { useCallback, useRef, useState } = React;
    const h = React.createElement;

    /**
     * @returns `{ railCollapsed, setRailCollapsed, railWidth, railResizing, beginRailResize }`。
     */
    function useRailResize() {
      /**
       * 右侧栏是否折叠。只活在客户端：它和浮窗一样是临时视图偏好，不写进布局文件。
       *
       * 默认收起：右栏占 620px，一进来就展开会把画布挤窄；用户点图标才展开。
       */
      const [railCollapsed, setRailCollapsed] = useState(true);
      /**
       * 右侧栏宽度（像素）。用户可以拖动左边缘调整；范围夹在 240~620 之间，
       * 记在 localStorage 里，刷新后保持。
       */
      const [railWidth, setRailWidth] = useState(() => {
        try {
          /*
           * 默认给到最大宽度：便签是两列排布，窄栏会把每张纸压成一条。
           * 键名带 v2：旧版本存过 318，换键之后老值不再生效，用户第一次看到的就是新默认。
           */
          const raw = Number(window.localStorage?.getItem('dsh.splitWorkspaces.railWidth.v2'));
          return Number.isFinite(raw) && raw >= 240 && raw <= 620 ? raw : 620;
        } catch {
          return 620;
        }
      });
      /** 拖动中的最新宽度：`pointerup` 闭包里读 state 会拿到旧值，所以另存一份。 */
      const railWidthRef = useRef(railWidth);
      railWidthRef.current = railWidth;
      const [railResizing, setRailResizing] = useState(false);

      /** 拖动右侧栏左边缘改宽度；松手时落 localStorage。 */
      const beginRailResize = useCallback((event) => {
        if (event.button !== undefined && event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        const startX = event.clientX;
        const startWidth = railWidthRef.current;
        setRailResizing(true);
        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';
        const move = (moveEvent) => {
          const next = Math.min(620, Math.max(240, startWidth - (moveEvent.clientX - startX)));
          setRailWidth(next);
        };
        const up = () => {
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
          window.removeEventListener('pointercancel', up);
          setRailResizing(false);
          document.body.style.cursor = '';
          document.body.style.userSelect = '';
          try {
            window.localStorage?.setItem('dsh.splitWorkspaces.railWidth.v2', String(railWidthRef.current));
          } catch {
            /* 隐私模式下 localStorage 会抛，忽略即可 */
          }
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', up);
      }, []);

      return { railCollapsed, setRailCollapsed, railWidth, railResizing, beginRailResize };
    }


    /**
     * 渲染右侧栏外壳（固定宽度 + 拖动条 + 折叠）。
     *
     * 做成纯渲染函数而不是组件：画布的测试树按元素类型找 `GraphRail`，
     * 多包一层组件会让 `findAll` 找不到它；纯函数返回的元素直接嵌进树里。
     *
     * @param deps.rail - 右侧栏组件（GraphRail）。
     * @param deps.railResizing / deps.railCollapsed / deps.railWidth - 当前视图状态。
     * @param deps.beginRailResize - 开始拖动宽度。
     * @param deps.setRailCollapsed - 折叠开关。
     * @param deps.actions / deps.t / deps.workspaceId / deps.goalWall - 传给 GraphRail 的数据。
     * @param deps.css / deps.cx - class 名。
     * @returns 右侧栏元素，或 `null`（没有 GraphRail 组件时）。
     */
    function renderRailFrame(deps) {
      const {
        rail, railResizing, railCollapsed, railWidth, beginRailResize,
        actions, t, workspaceId, goalWall, meetingPanel, workspaceOptions, workspaceSessions, setRailCollapsed, css, cx,
      } = deps;
      /*
       * 组件类型判断要同时接受「函数」和「React 组件对象」。
       *
       * `React.memo()` 返回的不是函数，而是一个带 `$$typeof` 的对象；只判断
       * `typeof rail === 'function'` 会让加了 `memo` 的 GraphRail 被当成缺失，
       * 整条右侧栏（便签墙 + 活动流）直接不渲染。
       */
      const hasRail = typeof rail === 'function'
        || (rail !== null && typeof rail === 'object' && rail.$$typeof !== undefined);
      return hasRail
        ? h('div', {
            key: 'rail-wrap',
            className: cx(css.railWrap, railResizing ? css.railResizing : null),
            style: railCollapsed ? { width: '42px' } : { width: railWidth + 'px' },
          },
            /* 拖动条只有展开时才有意义：折叠后整栏只有一条图标栏。 */
            railCollapsed ? null : h('div', {
              key: 'rail-resize',
              className: css.railResize,
              role: 'separator',
              'aria-orientation': 'vertical',
              title: t('graph.rail.dragWidth'),
              onPointerDown: beginRailResize,
            }),
            h(rail, {
              key: 'rail',
              actions,
              t,
              workspaceId,
              goalWall,
              meetingPanel,
              workspaceOptions,
              workspaceSessions,
              css,
              cx,
              collapsed: railCollapsed,
              onToggle: () => setRailCollapsed((value) => !value),
            }))
        : null;
    }

    return { useRailResize, renderRailFrame };
  },
});
