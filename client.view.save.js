/**
 * 布局保存：把「当前模式对应的那一部分」写回 Host。
 *
 * ## 为什么单独一块
 *
 * 保存要做几件容易出错的事：先把另一部分从 Host 读回来（不能覆盖）、把「跟随最新
 * 会话」的窗格解析成眼前这一条的会话 id、过滤掉已删除/归档的待连线节点、等 Host
 * 确认后显示「已保存」并自动回到 idle。这些都属于「保存」一件事，而不是棋盘渲染；
 * 抽成 hook 后，视图块只拿 `saveState` 与一个 `handleSaveLayout`。
 *
 * ## 不变量
 *
 * - **只写自己那一部分**：平铺写棋盘、分派图沿用上次；分派图写图、棋盘沿用上次。
 * - **保存前先读**：读不回来就不写，免得把另一部分清空。
 * - 失败只写通用错误行，不弹窗、不阻塞界面。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.view.save.js')` 取得本块，
 * 再作为 `save` 注入给视图块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.view.save.js',
  factory(require) {
    const React = require('react');
    const { useEffect, useRef, useState } = React;

    /**
     * @param deps.paneActions - 窗格动作（`saveLayout`）。
     * @param deps.paneState - 窗格 store 快照。
     * @param deps.panePlan - 每格会话计划（把跟随型窗格解析成具体会话）。
     * @param deps.workspaceById - 工作区 id → 工作区。
     * @param deps.graphState - 派单图快照（保存边与待连线节点）。
     * @param deps.stagedSessions - 已拖进画布的会话 id 集合。
     * @param deps.talkers - 处于「说话」状态的会话 id 集合。
     * @param deps.sessionState - 会话表快照（过滤已删除节点）。
     * @param deps.targetIds / deps.archivedSessionIds - 目标与归档集合。
     * @param deps.t - 翻译函数。
     * @param deps.saveScope - `'tiles'` 或 `'graph'`。
     * @param deps.canSaveLayout - 当前模式是否有值得保存的内容。
     * @param deps.setSavedLayoutAvailable - 保存成功后标记「有保存布局」。
     * @param deps.setAddError - 面板顶部错误行。
     * @returns `{ saveState, handleSaveLayout }`。
     */
    function useLayoutSave(deps) {
      const {
        paneActions, paneState, panePlan, workspaceById, graphState, stagedSessions,
        talkers, sessionState, targetIds, archivedSessionIds, t, saveScope, canSaveLayout,
        setSavedLayoutAvailable, setAddError,
      } = deps;

      const [saveState, setSaveState] = useState('idle');
      const saveTimer = useRef(null);
      useEffect(() => () => {
        if (saveTimer.current !== null) clearTimeout(saveTimer.current);
      }, []);

      const handleSaveLayout = async () => {
        if (!canSaveLayout || saveState === 'saving') return;
        if (saveTimer.current !== null) {
          clearTimeout(saveTimer.current);
          saveTimer.current = null;
        }
        /*
         * 只有任务分派模式才需要当前图；平铺模式不写图（另一部分由保存块从
         * Host 的旧记录里带上），因此这里传 null，避免误把当前图写进去。
         */
        /*
         * 画布保存：边 + 已拖入但还没连线的节点。后者不保存的话，用户把目标拖进
         * 画布、点保存、刷新之后，节点会退回左侧，等于白拖。
         */
        const connectedIds = new Set();
        for (const edge of graphState.edges) {
          connectedIds.add(edge.from);
          connectedIds.add(edge.to);
        }
        /*
         * 未连线节点按**会话是否真实存在**过滤，不按 `graphCardById`：
         * 显示层可能因为「同工作区只留最新空白会话」暂时不画它，但它确实在画布上，
         * 保存时不能丢。归档/子代理会话仍然排除。
         */
        const stagedForSave = [...stagedSessions].filter((id) => {
          const summary = sessionState.byId[id];
          // 目标记录可能比会话表先到，不能因此把刚拖进来的员工卡片丢掉。
          const knownTarget = targetIds.has(id);
          if (!knownTarget && (summary === undefined || summary.origin === 'subagent')) return false;
          if (archivedSessionIds.includes(id)) return false;
          return !connectedIds.has(id);
        });
        const graphSnapshot = saveScope === 'graph'
          ? {
              edges: graphState.edges,
              staged: stagedForSave,
              // 手动拖动排出的顺序也随画布一起保存，刷新后不用重新拖。
              treeOrder: graphState.treeOrder,
              workspaceOrder: graphState.workspaceOrder,
              // 卡片「说话 / 嘘」状态随画布一起保存；空数组也表示明确全闭嘴。
              talkers: [...talkers],
            }
          : null;
        /*
         * “跟随最新会话”的窗格记录里 `sessionId` 往往是 null，真正显示的是
         * `panePlan` 现场解析出来的那一条。保存时必须把**眼前这一段对话**的 id
         * 落下来，否则下次恢复只会重新跟一次“最新”，用户看到的可能已经是另一段。
         * `follow` 原样保留：保存的会话以后被删了，跟随型窗格仍会回退到最新会话。
         */
        const resolvedPanes = paneState.panes.map((pane) => {
          const resolved = panePlan.get(pane.key)?.sessionId;
          const sessionId = typeof resolved === 'string' && resolved !== ''
            ? resolved
            : (typeof pane.sessionId === 'string' && pane.sessionId !== '' ? pane.sessionId : null);
          return { ...pane, sessionId };
        });
        const snapshotForSave = { ...paneState, panes: resolvedPanes };
        setSaveState('saving');
        const result = await paneActions.saveLayout(snapshotForSave, workspaceById, graphSnapshot, saveScope);
        if (result?.ok === true) {
          setSavedLayoutAvailable(true);
          setAddError(null);
          setSaveState('saved');
          if (saveTimer.current !== null) clearTimeout(saveTimer.current);
          saveTimer.current = setTimeout(() => {
            saveTimer.current = null;
            setSaveState('idle');
          }, 1800);
          return;
        }
        setSaveState('idle');
        setAddError(t('panel.saveFailed') + (typeof result?.reason === 'string' && result.reason !== '' ? ': ' + result.reason : ''));
      };

      return { saveState, handleSaveLayout };
    }

    return { useLayoutSave };
  },
});
