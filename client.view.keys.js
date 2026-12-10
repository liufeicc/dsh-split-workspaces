/**
 * 平铺棋盘的两件独立交互：`Alt+方向键` 切换焦点、分隔条拖动改比例。
 *
 * 从 `client.view.js` 拆出来的理由：这两件事都不依赖布局恢复、保存或派单同步，
 * 只依赖布局树与窗格 DOM。放在 1700 行的棋盘组件里，改一次键盘判定要翻过整块
 * 渲染代码；拆开后可以对着一个假文档单独测。
 *
 * 依赖由视图块传入：
 *   - `css` / `cx`：class 名与拼接工具；
 *   - `model`：`neighborPane`、`SPLIT_EVEN_RATIO`；
 *   - `focusPaneInput`：把光标送进某个窗格输入框（窗格块提供）。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.view.keys.js')` 取得本块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.view.keys.js',
  factory(require) {
    const React = require('react');
    const { useRef, useState } = React;
    const h = React.createElement;

    /**
     * @param deps.css / deps.cx - class 名与拼接工具。
     * @param deps.model - 纯模型块（找邻居窗格、均分比例）。
     * @param deps.focusPaneInput - 把光标送进窗格输入框。
     * @returns `{ Splitter, installPaneKeys }`。
     */
    function createViewKeys({ css, cx, model, focusPaneInput }) {
      /** `Alt` + 方向键 → 要找的方向（这一组键只在窗格之间搬焦点）。 */
      const PANE_ARROW_KEYS = {
        ArrowLeft: 'left',
        ArrowRight: 'right',
        ArrowUp: 'up',
        ArrowDown: 'down',
      };

      /**
       * 棋盘根节点上的标记：「它存在」就是「这个面板挂在屏幕上」的证据。
       *
       * 主面板是按 key 渲染的（`renderSlot('main', {}, { entryKey })`），切到别的面板时
       * 整块棋盘会卸载、标记随之消失 —— 键盘处理据此判断该不该管，不必额外记账。
       */
      const BOARD_MARKER = 'data-split-board';

      /** 「能打字的地方」：焦点落在棋盘之外的这些元素里时，方向键是别人的。 */
      const EDITABLE_SELECTOR = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

      /**
       * 浮层选择器，与平台 `ui-primitives` 的 `modalSelector` 同值：模态对话框与菜单都算。
       * 这里不引那个包 —— 只为一个字符串常量多一层依赖不值得；平台改了值，改这一行。
       */
      const OVERLAY_SELECTOR = '[role="dialog"][aria-modal="true"], [role="menu"]';

      /**
       * 把 `Alt+方向键` 的焦点切换装到一个文档上，返回卸载函数。
       *
       * **为什么是 Alt**：Chromium 的 contenteditable 里 `Shift+←/→` 是逐字选字、
       * `Shift+↑/↓` 是按行选字、`Ctrl+←/→` 是按词跳光标、`Ctrl+↑/↓` 是跳段首段尾，
       * 全被输入框占着；`Ctrl+Alt+方向键` 又会被桌面环境（GNOME/Unity 的切工作区）
       * 在窗口管理器那一层吃掉。只有 `Alt+方向键` 在输入框里没有任何原生含义，
       * 桌面也不占 —— 代价最小。
       *
       * **为什么挂在文档的捕获阶段**（而不是棋盘根节点的 `onKeyDownCapture`）：
       * 面板里的按键**不一定**以面板内的元素为事件目标 —— 点过棋盘空白之后焦点落到
       * `document.body`，刚用侧边栏图标切过来时焦点还在侧边栏按钮上，这两种情况下
       * 事件都不流经棋盘节点，React 的捕获处理收不到。用户要的是「只要这个面板在
       * 屏幕上，Alt+方向键就管用」，所以监听挂在文档上：捕获阶段仍然在输入框之前
       * 拿到事件，拿到后就 `stopPropagation`，输入框不会再见第二次。
       *
       * 拿走时同时 `preventDefault`，挡掉浏览器里 `Alt+←/→` 的前进后退这类默认动作；
       * 那个方向上没有窗格时**不拦**，让 Alt+方向键保留它原本的含义。
       *
       * **放行的情形**（一律什么都不做，也不拦事件）：
       *   1. 棋盘不在屏幕上（标记不在）—— 别的面板正开着，不该抢；
       *   2. 有浮层盖着 —— 模态对话框或 `[role="menu"]`，方向键在那里另有用途
       *      （「设置 → 快捷键」的按键录制也在浮层里）；
       *   3. 焦点在棋盘之外的输入框里 —— 那是别人的输入框（侧边栏搜索等）；
       *   4. 输入法组字中（`isComposing` / keyCode 229）、`AltGraph`（某些键盘布局用它
       *      打字符，在浏览器眼里就是 Ctrl+Alt），以及带了 Shift / Ctrl / Meta 的组合。
       *
       * @param doc - 文档对象；参数化是为了离线测试能塞一个假文档。
       * @param store - 窗格存储：读当前布局与焦点窗格，写新的焦点窗格。
       */
      function installPaneKeys(doc, store) {
        if (doc === null || doc === undefined || typeof doc.addEventListener !== 'function') return () => {};
        const query = typeof doc.querySelector === 'function' ? (selector) => doc.querySelector(selector) : () => null;

        const onKeyDown = (event) => {
          const direction = PANE_ARROW_KEYS[event.key];
          if (direction === undefined) return;
          if (event.altKey !== true || event.shiftKey === true || event.ctrlKey === true || event.metaKey === true) return;
          if (event.isComposing === true || event.keyCode === 229) return;
          if (typeof event.getModifierState === 'function' && event.getModifierState('AltGraph') === true) return;

          // 棋盘不在屏幕上：别的面板正开着，或者本面板已经卸载。
          const board = query('[' + BOARD_MARKER + ']');
          if (board === null || board === undefined) return;

          // 浮层（菜单 / 模态对话框）盖在上面时，方向键归它。
          if (query(OVERLAY_SELECTOR) !== null) return;

          // 焦点在棋盘之外的输入框里时不抢：用户是在那个框里打字。
          const active = doc.activeElement;
          const inBoard = active !== null && active !== undefined
            && typeof board.contains === 'function' && board.contains(active) === true;
          const editing = active !== null && active !== undefined
            && typeof active.closest === 'function' && active.closest(EDITABLE_SELECTOR) !== null;
          if (editing === true && inBoard !== true) return;

          const snapshot = store.getSnapshot();
          const next = model.neighborPane(snapshot.layout, snapshot.activeKey, direction);
          if (next === undefined) return;

          event.preventDefault();
          event.stopPropagation();
          store.setActive(next);
          focusPaneInput(doc, next);
        };

        doc.addEventListener('keydown', onKeyDown, true);
        return () => doc.removeEventListener('keydown', onKeyDown, true);
      }

      /**
       * 两个子块之间的分隔条。
       *
       * 拖动逻辑有两个关键点：
       *   1. 容器尺寸在「按下的一瞬间」从父元素现读，因此不依赖任何缓存测量；
       *   2. 对外报告的是「比例」而不是像素，窗口缩放后布局比例保持不变。
       * 指针捕获让拖动过程中指针移出分隔条也不会丢事件。
       */
      function Splitter({ dir, ratio, label, onRatio, onReset }) {
        const elementRef = useRef(null);
        const dragRef = useRef(null);
        const [dragging, setDragging] = useState(false);
        const horizontal = dir === 'row';

        /** 分隔条所在容器在拖动方向上的尺寸。 */
        const containerSize = () => {
          const element = elementRef.current;
          const parent = element === null || element === undefined ? null : element.parentElement;
          if (parent === null || parent === undefined) return 0;
          return horizontal ? parent.clientWidth : parent.clientHeight;
        };

        /** 结束拖动：清掉拖动状态与全局的文本选择屏蔽。 */
        const endDrag = () => {
          if (dragRef.current === null) return;
          dragRef.current = null;
          setDragging(false);
          if (typeof document !== 'undefined') document.body.style.userSelect = '';
        };

        /** 开始拖动：记下起点、起始比例与容器尺寸。 */
        const startDrag = (event) => {
          if (event.pointerType === 'mouse' && event.button !== 0) return;
          const element = elementRef.current;
          if (element === null || element === undefined || typeof element.setPointerCapture !== 'function') return;
          dragRef.current = {
            pointerId: event.pointerId,
            from: horizontal ? event.clientX : event.clientY,
            ratio,
            size: containerSize(),
          };
          element.setPointerCapture(event.pointerId);
          setDragging(true);
          if (typeof document !== 'undefined') document.body.style.userSelect = 'none';
        };

        /** 拖动中：只认自己那一次指针，换算成新比例。 */
        const moveDrag = (event) => {
          const drag = dragRef.current;
          if (drag === null || drag.pointerId !== event.pointerId) return;
          const point = horizontal ? event.clientX : event.clientY;
          onRatio(model.nextRatio(drag.ratio, point - drag.from, drag.size));
        };

        /** 方向键微调，让分隔条不用鼠标也能用。 */
        const nudge = (event) => {
          const back = horizontal ? 'ArrowLeft' : 'ArrowUp';
          const forward = horizontal ? 'ArrowRight' : 'ArrowDown';
          if (event.key !== back && event.key !== forward) return;
          event.preventDefault();
          const size = containerSize();
          const step = (event.shiftKey ? 0.1 : 0.02) * (event.key === back ? -1 : 1);
          onRatio(model.nextRatio(ratio, step * size, size));
        };

        return h('div', {
          className: cx(css.splitter, dragging && css.splitterActive),
          role: 'separator',
          'aria-orientation': horizontal ? 'vertical' : 'horizontal',
          'aria-label': label,
          title: label,
          tabIndex: 0,
          'data-dir': dir,
          'data-splitter': '',
          ref: elementRef,
          onPointerDown: startDrag,
          onPointerMove: moveDrag,
          onPointerUp: endDrag,
          onPointerCancel: endDrag,
          onLostPointerCapture: endDrag,
          onKeyDown: nudge,
          onDoubleClick: onReset,
        }, h('span', { className: css.splitterLine, 'aria-hidden': true }));
      }

      return { Splitter, installPaneKeys, BOARD_MARKER };
    }

    return { createViewKeys };
  },
});
