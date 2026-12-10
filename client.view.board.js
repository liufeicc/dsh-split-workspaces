/**
 * 按布局树渲染棋盘：叶子是窗格，分屏是「子块 + 分隔条 + 子块」。
 *
 * ## 为什么单独一块
 *
 * 这三层递归（`renderPane` → `renderChild` → `renderNode`）只做一件事：把布局树
 * 翻译成 React 元素树。它们与布局保存、派单图、浮窗都没有关系，却因为闭包使用
 * 窗格的 30 多个 props 而留在视图块里。抽出来之后：
 *
 *   - 视图块只剩顶层编排与空态/图模式的二选一；
 *   - 所有输入显式列在 `createBoardRenderer` 的参数里，改一个窗格 prop 时
 *     一眼能看出它来自哪里。
 *
 * ## 关键约束（不要改）
 *
 * 叶子窗格直接当孩子渲染，**不套占位 div**：React 按 key 匹配兄弟节点，只有两个
 * 窗格彼此是兄弟时，交换布局树里那两个叶子的 key 才会整体搬动子树，而不是卸载
 * 重建 —— 后者会让会话引用松手、两边的对话都重新打开一遍。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.view.board.js')` 取得本块，
 * 再作为 `board` 注入给视图块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.view.board.js',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    /**
     * @param deps.PaneFrame - 窗格组件。
     * @param deps.Splitter - 分隔条组件。
     * @param deps.panes - 当前窗格数组。
     * @param deps.panePlan - 每格会话计划。
     * @param deps.paneTints - 每格配色。
     * @param deps.workspaceById - 工作区 id → 工作区。
     * @param deps.splitChoices / deps.replaceChoices - 分屏与替换菜单候选。
     * @param deps.workspaceSessions / deps.reusableBlankByWorkspace - 会话候选表。
     * @param deps.activeKey / deps.dragFrom / deps.dragOver - 焦点与拖动高亮。
     * @param deps.startPaneDrag / deps.hoverPane / deps.endPaneDrag - 拖动回调。
     * @param deps.paneActions / deps.model - 窗格动作与纯模型。
     * @param deps.t / deps.css / deps.cx - 文案与 class 名。
     * @param deps.sessions / deps.uiWorkspace / deps.SessionProvider / deps.renderSlot - 平台服务。
     * @param deps.createWorkspaceFromDirectory / deps.describeAddError - 窗格内新建工作区。
     * @param deps.openWorkspaceDirectory / deps.requestSessionDelete - 窗格标题栏动作。
     * @param deps.agentPresets / deps.presetOptions / deps.presetDefaultId - 模式。
     * @param deps.mcpState / deps.skillState - 两个工作区级开关。
     * @returns `{ renderNode }`。
     */
    function createBoardRenderer(deps) {
      const {
        PaneFrame, Splitter, panes, panePlan, paneTints, workspaceById,
        splitChoices, replaceChoices, workspaceSessions, reusableBlankByWorkspace,
        activeKey, dragFrom, dragOver, startPaneDrag, hoverPane, endPaneDrag,
        paneActions, model, t, css, cx, sessions, uiWorkspace, SessionProvider, renderSlot,
        createWorkspaceFromDirectory, describeAddError, openWorkspaceDirectory,
        requestSessionDelete, agentPresets, presetOptions, presetDefaultId, mcpState, skillState,
      } = deps;



      /** 渲染一个窗格元素；`grow` 是它在分屏里占的比例（整块棋盘上只有一个窗格时为空）。 */
      const renderPane = (pane, grow) => {
        const plan = panePlan.get(pane.key);
        return h(PaneFrame, {
          key: pane.key,
          pane,
          grow,
          tint: paneTints.get(pane.key),
          workspace: workspaceById.get(pane.workspaceId),
          workspaceChoices: splitChoices,
          /*
           * 替换菜单的候选：**全部**工作区（含已经铺开的），按侧边栏顺序，带
           * `open` 标记。第二级要用目标工作区的会话列表，所以把
           * `workspaceSessions` 与会话复用表也一起传下去。
           */
          replaceChoices,
          workspaceSessions,
          reusableBlankByWorkspace,
          rows: plan === undefined ? [] : plan.rows,
          sessionId: plan === undefined ? undefined : plan.sessionId,
          summary: plan === undefined ? undefined : plan.summary,
          reusableBlankId: plan === undefined ? undefined : plan.reusableBlankId,
          active: pane.key === activeKey,
          dragging: dragFrom === pane.key,
          dropTarget: dragOver === pane.key && dragFrom !== pane.key,
          onPaneDragStart: startPaneDrag,
          onPaneDragOver: hoverPane,
          onPaneDragEnd: endPaneDrag,
          t,
          paneActions,
          sessions,
          uiWorkspace,
          createWorkspaceFromDirectory,
          describeAddError,
          openWorkspaceDirectory,
          requestSessionDelete,
          agentPresets,
          presetOptions,
          presetDefaultId,
          mcpServers: mcpState.servers,
          mcpStatus: mcpState.status,
          mcpError: mcpState.error,
          mcpByWorkspace: mcpState.byWorkspace,
          skillStatus: skillState.status,
          skills: skillState.skills,
          skillDir: skillState.dir,
          skillErrors: skillState.errors,
          skillError: skillState.error,
          skillByWorkspace: skillState.byWorkspace,
          SessionProvider,
          renderSlot,
        });
      };

      /**
       * 按布局树渲染：叶子是窗格，分屏是「子块 + 分隔条 + 子块」。
       *
       * 两块用 `flex-grow` 分配空间（比例 0.3/0.7 就写 0.3 与 0.7），
       * 分隔条固定宽度，于是拖动只需改比例，浏览器自己完成布局。
       *
       * **叶子窗格直接当孩子渲染，不再套一层占位 div**，这是「拖动标题栏交换位置」
       * 能做干净的关键：React 按 key 匹配兄弟节点，只有两个窗格彼此是兄弟时，交换
       * 布局树里那两个叶子的 key 才会让它**整体搬动**这两棵子树，而不是卸载重建 ——
       * 后者会让会话引用松手（DSH 的契约：最后一次释放拆掉会话的本地作用域与历史），
       * 两边的对话都重新打开一遍。占比改由窗格自己的 `flexGrow` 承担：它本来就是
       * `flex:1 1 0`，与套一层 div 的效果完全一样。
       *
       * 分屏自己的子树仍然要套一层：那一层是 `flex` 容器，负责把这个子块撑满分给它的
       * 份额，比例写在它的 `flexGrow` 上。
       */
      const renderChild = (node, key, grow) => {
        if (node.type === 'leaf') {
          const pane = panes.find((candidate) => candidate.key === node.paneKey);
          return pane === undefined ? null : renderPane(pane, grow);
        }
        return h('div', {
          key,
          className: css.splitChild,
          style: { flexGrow: grow },
        }, renderNode(node));
      };

      /**
       * 这里返回的是普通元素树，只有分隔条是有自己 Hook 的组件，
       * 因此分屏出现/消失时窗格内部的 Hook 顺序不会被打乱。
       */
      const renderNode = (node) => {
        if (node === null || node === undefined) return null;
        if (node.type === 'leaf') {
          const pane = panes.find((candidate) => candidate.key === node.paneKey);
          return pane === undefined ? null : renderPane(pane);
        }
        const horizontal = node.dir !== 'col';
        const label = horizontal ? t('splitter.row') : t('splitter.col');
        return h('div', {
          key: node.id,
          className: cx(css.split, horizontal ? css.splitRow : css.splitCol),
          'data-split': node.id,
          'data-dir': horizontal ? 'row' : 'col',
        },
          renderChild(node.a, node.id + '-a', node.ratio),
          h(Splitter, {
            key: node.id + '-divider',
            dir: horizontal ? 'row' : 'col',
            ratio: node.ratio,
            label,
            onRatio: (ratio) => paneActions.setRatio(node.id, ratio),
            onReset: () => paneActions.setRatio(node.id, model.SPLIT_EVEN_RATIO),
          }),
          renderChild(node.b, node.id + '-b', 1 - node.ratio));
        };

      return { renderNode, renderPane };
    }

    return { createBoardRenderer };
  },
});
