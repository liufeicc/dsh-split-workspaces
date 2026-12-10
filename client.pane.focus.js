/**
 * 窗格的焦点与指针工具：控件判定、拖动排除、命中测试、把光标送进输入框、
 * 关窗格后的光标安放，以及会话引用的小 hook。
 *
 * 这些函数不依赖窗格的 React 状态，只依赖 `document` 与窗格 key；被 PaneFrame、
 * 棋盘层与 `Alt+方向键` 三条路共用。放在 1300 行的窗格文件顶部时，改一次焦点
 * 判定要翻过标题栏与菜单；拆出来后可以对着假文档单独测。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.pane.focus.js')` 取得本块，
 * 再作为 `focus` 注入给窗格块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.pane.focus.js',
  factory(require) {
    const React = require('react');
    const { useEffect, useRef, useState } = React;
    const h = React.createElement;

      const CONTROL_SELECTOR = 'button, a[href], input, select, textarea, [contenteditable], '
        + '[role="button"], [role="link"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], '
        + '[role="tab"], [role="textbox"], [role="checkbox"], [role="radio"], [role="switch"], '
        + '[role="combobox"], [role="slider"]';

      /** 这次交互的落点是不是控件；拿不到 `closest` 的怪东西一律当「不是控件」。 */
      function isControlTarget(target) {
        if (target === null || target === undefined) return false;
        if (typeof target.closest !== 'function') return false;
        return target.closest(CONTROL_SELECTOR) !== null;
      }

      /**
       * 标题栏上「按下也不拖动窗格」的落点：控件（按钮 / 下拉 / 菜单行 / 输入框），
       * 外加**展开的菜单面板本身** —— 点在菜单的留白上（例如那句提示文字）是想读它，
       * 不是想把窗格拖走。
       */
      const DRAG_EXCLUDE_SELECTOR = CONTROL_SELECTOR + ', [role="menu"], [role="dialog"]';

      /** 这个落点是不是「不参与拖动」的位置；拿不到 `closest` 时按不参与处理。 */
      function isDragExcluded(target) {
        if (target === null || target === undefined) return true;
        if (typeof target.closest !== 'function') return true;
        return target.closest(DRAG_EXCLUDE_SELECTOR) !== null;
      }

      /**
       * 指针底下是哪个窗格 —— 拖动中的落点判定。
       *
       * 为什么用命中测试而不是 `pointerover`：拖动期间指针被 `setPointerCapture` 抓在
       * 起始窗格的标题栏上，别的窗格根本收不到指针事件（这正是捕获要解决的问题：
       * 指针跑到哪儿事件都还在我们手里）。命中测试不受捕获影响，`elementFromPoint`
       * 回答的始终是「指针底下真实的那个元素」。
       *
       * 不在任何窗格上（分隔条、棋盘留白、面板之外）时返回 null。
       */
      function paneKeyAtPoint(doc, x, y) {
        if (doc === null || doc === undefined || typeof doc.elementFromPoint !== 'function') return null;
        const hit = doc.elementFromPoint(x, y);
        if (hit === null || hit === undefined || typeof hit.closest !== 'function') return null;
        const host = hit.closest('[data-pane]');
        if (host === null || host === undefined || typeof host.getAttribute !== 'function') return null;
        return host.getAttribute('data-pane');
      }

      /**
       * 拖动期间给整个文档加的临时约束：不选中文字、光标是「抓住」。
       *
       * 选中文字这一条不是洁癖：拖动时指针会扫过对话正文，不拦住的话整段消息会被
       * 拖成一片蓝色选区，松手后还留在那儿。光标那条是为了让指针移出标题栏之后
       * （此时它在别的窗格上）仍然看得出「还在拖」。
       */
      function setDragChrome(on) {
        if (typeof document === 'undefined' || document === null || document.body === undefined || document.body === null) return;
        document.body.style.userSelect = on === true ? 'none' : '';
        document.body.style.cursor = on === true ? 'grabbing' : '';
      }

      /** 当前文档；没有 DOM 的环境（离线契约测试、精简宿主）返回 undefined，聚焦自然成为空操作。 */
      function currentDocument() {
        return typeof document === 'undefined' ? undefined : document;
      }

      /**
       * 用户是不是正在用鼠标选文字。
       *
       * 这一条是**实测**出来的硬约束（真实 Chrome + CDP 可信鼠标输入）：在 `click` 里
       * 对一个 contenteditable 调 `focus()`，会把刚拖出来的选区整段抹掉 —— 选区从
       * `ectable text here` 直接变成空、折叠。所以「点哪都送光标」必须给这一种交互让路：
       * 只要选区不是折叠的，就说明用户刚拖选（或双击选词）了一段文字要复制，这时一个字
       * 都不碰；单击（选区折叠）照旧送光标。
       *
       * 不会因为「页面上某处留着一个陈年选区」而永久失效：单击时先到的那一次 mousedown
       * 已经把旧选区清掉了（同一探针里验证过）。拿不到选区 API 的环境（离线测试的假文档、
       * 精简宿主）当作「没有在选文字」。
       */
      function isSelectingText(doc) {
        if (doc === null || doc === undefined || typeof doc.getSelection !== 'function') return false;
        const selection = doc.getSelection();
        if (selection === null || selection === undefined) return false;
        return selection.isCollapsed !== true;
      }

      /**
       * 把键盘光标送进目标窗格的输入框。
       *
       * 为什么走 DOM 而不调接口：DSH 没有「聚焦某个会话的输入框」的公开服务
       * （对话插件自己也只在内部 `editor.focus()`），而输入框宿主带一个稳定的
       * `data-composer-input` 标记，找它比猜类名可靠。
       *
       * 目标窗格还没有会话时，它里面要么没有输入框，要么那层 DOM 虽然存在但
       * `contenteditable` 是 `false`（inert 的宿主）—— 两种情况都只切高亮、
       * 不动当前的键盘焦点：没有可打字的地方，就不该把光标从别人手里抢走。
       *
       * @param doc - 文档对象（浏览器里就是 `document`）。
       * @param paneKey - 目标窗格的 key。
       */
      function focusPaneInput(doc, paneKey) {
        if (doc === null || doc === undefined || typeof doc.querySelector !== 'function') return;
        const host = doc.querySelector('[data-pane=' + JSON.stringify(paneKey) + ']');
        if (host === null || host === undefined) return;
        const input = host.querySelector('[data-composer-input]');
        if (input === null || input === undefined || typeof input.focus !== 'function') return;
        if (input.getAttribute('contenteditable') === 'false') return;
        input.focus({ preventScroll: true });
      }

      /**
       * 把一件事推到「当前这一轮同步工作做完之后」再执行。
       *
       * 有 `requestAnimationFrame` 就用它；没有的环境（jsdom、精简宿主）退回 `setTimeout`，
       * 语义相同：两者都在当前这一轮渲染与事件处理收尾之后才跑。
       *
       * @param callback - 要延后执行的事。
       */
      function afterFrame(callback) {
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(callback);
        else setTimeout(callback, 0);
      }

      /**
       * 等一帧再聚焦。
       *
       * 关掉一个窗格时，接手焦点的窗格会**重新挂载**：它原来嵌在被折叠掉的那层分屏里，
       * 布局树塌陷后 React 按 key 找不到原来那棵子树，只能重建。此刻立刻 `focus()`
       * 只会聚焦到一个马上就要被丢掉的旧输入框上，重排一结束光标就没了。等一帧，
       * React 已经提交完新的 DOM，聚焦才落在真实存在、且会继续存在的输入框上。
       *
       * @param doc - 文档对象；在**这一刻**取好，回调里不再依赖全局。
       * @param paneKey - 要聚焦的窗格 key。
       */
      function focusAfterCommit(doc, paneKey) {
        afterFrame(() => focusPaneInput(doc, paneKey));
      }

      /** 每个窗格持有的会话引用，只在窗格显示这个会话期间存在。 */
      function useSessionReference(sessions, sessionId, sessionSource) {
        const [reference, setReference] = useState(null);
        useEffect(() => {
          if (sessionId === undefined) {
            setReference(null);
            return undefined;
          }
          let owned;
          try {
            owned = sessions.retain(sessionId, { source: sessionSource });
          } catch (error) {
            console.error('[split-workspaces] 无法持有会话引用:', error);
            setReference(null);
            return undefined;
          }
          if (owned.ready !== undefined && typeof owned.ready.catch === 'function') {
            owned.ready.catch((error) => {
              console.error('[split-workspaces] 打开会话失败:', error);
            });
          }
          setReference(owned);
          return () => {
            setReference(null);
            owned.release();
          };
        }, [sessions, sessionId, sessionSource]);
        return reference;
      }

      /**
       * 一个窗格：标题栏 + 共享的 Conversation Factory。
       *
       * `tint` 是这个窗格内容区的背景色（`{ id, value }`，由棋盘层按会话分配）。
       * 它只写成窗格根节点上的 CSS 变量，**不直接画在任何东西上**：标题栏保持原样，
       * 只有 `.dshSplitWs_paneBody` 用它和深色底混出内容区底色。这样「换背景色」
       * 和「换标题栏样式」是两件互不牵连的事，将来改任何一边都不会互相打脸。
       */

    return {
      CONTROL_SELECTOR,
      DRAG_EXCLUDE_SELECTOR,
      isControlTarget,
      isDragExcluded,
      paneKeyAtPoint,
      setDragChrome,
      currentDocument,
      isSelectingText,
      focusPaneInput,
      afterFrame,
      focusAfterCommit,
      useSessionReference,
    };
  },
});
