/**
 * 任务分派画布上的浮动窗格：打开、置顶、拖动、缩放、关闭。
 *
 * ## 为什么单独一块
 *
 * 浮窗不是另一套会话视图：它把同一个 `PaneFrame` 渲染进绝对定位容器，所以输入、
 * 切换会话、替换工作区、标签栏全部照旧。它需要的东西只有三样：一个真实的临时
 * pane key（`paneActions.addFloatingPane`）、面板根节点的包围盒（限制拖动范围）、
 * 以及窗格渲染函数。这些都与棋盘布局、保存、派单同步无关，放在一起只会让视图块
 * 继续变长。
 *
 * ## 状态边界
 *
 * 位置与层级只活在客户端 state：浮窗是临时视图，不写保存布局。切回平铺模式时
 * 由派单接线 hook 统一清掉，避免浮窗叠在棋盘上。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.view.floating.js')` 取得本块，
 * 再作为 `floating` 注入给视图块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.view.floating.js',
  factory(require) {
    const React = require('react');
    const { useCallback, useEffect, useRef, useState } = React;
    const h = React.createElement;

    /**
     * @param deps.paneActions - 窗格动作（增删浮窗）。
     * @param deps.panePlan - 每格会话计划（判断某个会话是否已经开着）。
     * @param deps.panes - 当前窗格数组。
     * @param deps.items - 工作区列表（缺省工作区时兜底）。
     * @param deps.model - 纯模型块（浮窗尺寸钳制）。
     * @param deps.renderPane - 渲染一个窗格元素的函数（由视图块提供）。
     * @param deps.PaneFrame - 窗格组件（浮窗里直接复用）。
     * @param deps.t / deps.css / deps.cx - 文案与 class 名。
     * @returns `{ floatingPanes, setFloatingPanes, rootRef, floatingNodes, openFloatingPane }`。
     */
    function useFloatingPanes(deps) {
      const {
        paneActions, panePlan, panes, items, model, renderPane, PaneFrame, t, css, cx,
      } = deps;

      const [floatingPanes, setFloatingPanes] = useState([]);
      /** 浮窗 z-index 只增不减：点一下哪张就把它提到最上层。 */
      const floatingZ = useRef(1);
      /** 面板根节点，用来把浮窗约束在可视区域内。 */
      const rootRef = useRef(null);

      const bringFloatingToFront = useCallback((paneKey) => {
        const z = floatingZ.current++;
        setFloatingPanes((current) => {
          if (!current.some((entry) => entry.paneKey === paneKey)) return current;
          return current.map((entry) => (entry.paneKey === paneKey ? { ...entry, z } : entry));
        });
      }, []);

      const closeFloatingPane = (paneKey) => {
        paneActions.removeFloatingPane(paneKey);
        setFloatingPanes((current) => current.filter((entry) => entry.paneKey !== paneKey));
      };

      /** 打开某张卡片对应的浮窗；同一会话已经开着时只置顶，不重复开。 */
      const openFloatingPane = useCallback((sessionId, workspaceId) => {
        if (typeof sessionId !== 'string' || sessionId === '') return;
        const existing = floatingPanes.find((entry) => {
          const plan = panePlan.get(entry.paneKey);
          return plan !== undefined && plan.sessionId === sessionId;
        });
        if (existing !== undefined) {
          bringFloatingToFront(existing.paneKey);
          return;
        }
        let targetWorkspace = workspaceId;
        if (typeof targetWorkspace !== 'string' || targetWorkspace === '') {
          targetWorkspace = items.length > 0 ? items[0].workspaceId : undefined;
        }
        if (typeof targetWorkspace !== 'string' || targetWorkspace === '') return;
        const paneKey = paneActions.addFloatingPane(targetWorkspace, sessionId);
        if (typeof paneKey !== 'string' || paneKey === '') return;
        const rect = rootRef.current !== null && rootRef.current !== undefined
          && typeof rootRef.current.getBoundingClientRect === 'function'
          ? rootRef.current.getBoundingClientRect()
          : undefined;
        const panelWidth = rect !== undefined && rect.width > 0 ? rect.width : 1200;
        const panelHeight = rect !== undefined && rect.height > 0 ? rect.height : 800;
        /*
         * 默认尺寸占面板的绝大部分：会话窗口一打开就要能读代码和长段文字，
         * 760×620 那种「小卡片」尺寸在宽屏上显得局促，用户每次都得先拉大。
         * 上限放到 980×760，四周留出足够边距，能看见下面的画布。
         */
        const wanted = Math.round(Math.min(980, panelWidth - 160));
        const wantedH = Math.round(Math.min(760, panelHeight - 150));
        const offset = (floatingPanes.length % 6) * 26;
        const box = model.clampFloatingBox({
          x: Math.round((panelWidth - wanted) / 2 - 60 + offset),
          y: Math.round((panelHeight - wantedH) / 2 - 30 + offset),
          width: wanted,
          height: wantedH,
        }, { width: panelWidth, height: panelHeight });
        const z = floatingZ.current++;
        setFloatingPanes((current) => [...current, { paneKey, ...box, z }]);
      }, [floatingPanes, panePlan, items, paneActions, bringFloatingToFront]);

      /*
       * 面板尺寸变化时把所有浮窗拉回可视区。
       *
       * 不做这件事的话，窗口从宽屏缩窄后浮窗会整块跑到面板外：标题栏和关闭
       * 按钮都看不见，拖动也拖不回来（x 被夹住，宽度还是旧的）。
       */
      useEffect(() => {
        if (typeof ResizeObserver !== 'function') return undefined;
        const node = rootRef.current;
        if (node === null || node === undefined) return undefined;
        const observer = new ResizeObserver((entries) => {
          const rect = entries[0]?.contentRect;
          if (rect === undefined || rect.width <= 0 || rect.height <= 0) return;
          setFloatingPanes((current) => {
            let changed = false;
            const next = current.map((entry) => {
              const box = model.clampFloatingBox(entry, rect);
              if (box.x === entry.x && box.y === entry.y && box.width === entry.width && box.height === entry.height) {
                return entry;
              }
              changed = true;
              return { ...entry, ...box };
            });
            /* 没变化就不换引用，避免无意义重渲染（拖动期间每帧都会触发）。 */
            return changed ? next : current;
          });
        });
        observer.observe(node);
        return () => observer.disconnect();
      }, [model, setFloatingPanes]);

      /** 按住浮窗顶部的拖动条移动它；限制在面板可视区域内。 */
      const startFloatingDrag = (event, paneKey) => {
        if (event === null || typeof event !== 'object') return;
        if (event.button !== undefined && event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        const entry = floatingPanes.find((item) => item.paneKey === paneKey);
        if (entry === undefined) return;
        const rect = rootRef.current !== null && rootRef.current !== undefined
          && typeof rootRef.current.getBoundingClientRect === 'function'
          ? rootRef.current.getBoundingClientRect()
          : undefined;
        const panelWidth = rect !== undefined && rect.width > 0 ? rect.width : 1200;
        const panelHeight = rect !== undefined && rect.height > 0 ? rect.height : 800;
        const startX = event.clientX;
        const startY = event.clientY;
        const originX = entry.x;
        const originY = entry.y;
        const move = (moveEvent) => {
          const x = Math.max(12, Math.min(panelWidth - entry.width - 12, originX + moveEvent.clientX - startX));
          const y = Math.max(12, Math.min(panelHeight - entry.height - 12, originY + moveEvent.clientY - startY));
          setFloatingPanes((current) => current.map((item) => (
            item.paneKey === paneKey ? { ...item, x, y } : item
          )));
        };
        const end = () => {
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', end);
          window.removeEventListener('pointercancel', end);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', end);
        window.addEventListener('pointercancel', end);
      };

      /**
       * 按住浮窗边缘/角落缩放。
       *
       * 方向只有 e / w / s / se / sw：顶部是拖动条，不做上边缘缩放，免得两套手势
       * 抢同一个位置。尺寸与边界约束全部交给模型里的 `resizeFloatingBox`。
       */
      const startFloatingResize = (event, paneKey, dir) => {
        if (event === null || typeof event !== 'object') return;
        if (event.button !== undefined && event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        bringFloatingToFront(paneKey);
        const entry = floatingPanes.find((item) => item.paneKey === paneKey);
        if (entry === undefined) return;
        const rect = rootRef.current !== null && rootRef.current !== undefined
          && typeof rootRef.current.getBoundingClientRect === 'function'
          ? rootRef.current.getBoundingClientRect()
          : undefined;
        const panelWidth = rect !== undefined && rect.width > 0 ? rect.width : 1200;
        const panelHeight = rect !== undefined && rect.height > 0 ? rect.height : 800;
        const startX = event.clientX;
        const startY = event.clientY;
        const origin = { x: entry.x, y: entry.y, width: entry.width, height: entry.height };
        const move = (moveEvent) => {
          const next = model.resizeFloatingBox(
            origin,
            dir,
            moveEvent.clientX - startX,
            moveEvent.clientY - startY,
            { width: panelWidth, height: panelHeight },
          );
          setFloatingPanes((current) => current.map((item) => (
            item.paneKey === paneKey ? { ...item, ...next } : item
          )));
        };
        const end = () => {
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', end);
          window.removeEventListener('pointercancel', end);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', end);
        window.addEventListener('pointercancel', end);
      };


      /** 当前最上层的浮窗 z；金色边框只给这一张。 */
      const topFloatingZ = floatingPanes.reduce((top, entry) => Math.max(top, entry.z), -Infinity);

      /** 把浮窗列表渲染成绝对定位容器；pane 已被删除的条目直接跳过。 */
      const floatingNodes = floatingPanes.map((entry) => {
        const pane = panes.find((candidate) => candidate.key === entry.paneKey);
        if (pane === undefined) return null;
        const base = renderPane(pane);
        if (base === null) return null;
        const plan = panePlan.get(pane.key);
        const summary = plan === undefined ? undefined : plan.summary;
        const rawTitle = summary === undefined ? undefined : summary.displayTitle;
        const title = summary === undefined
          ? t('pane.untitled')
          : (summary.target === true && summary.blank === true
              ? t('pane.untitledTarget')
              : (summary.blank === true || rawTitle === undefined || rawTitle === ''
                  ? t('pane.untitled')
                  : rawTitle));
        return h('div', {
          key: entry.paneKey,
          className: cx(css.floatingPane, entry.z === topFloatingZ ? css.floatingPaneActive : null),
          style: {
            left: entry.x + 'px',
            top: entry.y + 'px',
            width: entry.width + 'px',
            height: entry.height + 'px',
            zIndex: entry.z,
          },
          /*
           * 捕获阶段置顶：标题栏自己的 pointerdown 会 stopPropagation（拖动窗口），
           * 冒泡阶段收不到，所以这里必须在捕获阶段先把它提到最上层。
           */
          onPointerDownCapture: () => bringFloatingToFront(entry.paneKey),
        },
          h('div', {
            className: css.floatingBar,
            onPointerDown: (event) => startFloatingDrag(event, entry.paneKey),
          },
            h('span', { className: css.floatingTitle, title }, title),
            h('button', {
              type: 'button',
              className: css.floatingClose,
              title: t('graph.floatingClose'),
              'aria-label': t('graph.floatingClose'),
              onPointerDown: (event) => event.stopPropagation(),
              onClick: (event) => {
                event.stopPropagation();
                closeFloatingPane(entry.paneKey);
              },
            }, '×')),
          h('div', { className: css.floatingBody },
            h(PaneFrame, {
              ...base.props,
              grow: undefined,
              active: true,
              floating: true,
            })),
          ...['n', 'e', 's', 'w', 'ne', 'nw', 'se', 'sw'].map((dir) => h('div', {
            key: 'resize-' + dir,
            className: css.floatResize,
            'data-dir': dir,
            onPointerDown: (event) => startFloatingResize(event, entry.paneKey, dir),
          })));
      });

      return { floatingPanes, setFloatingPanes, rootRef, floatingNodes, openFloatingPane };
    }

    return { useFloatingPanes };
  },
});
