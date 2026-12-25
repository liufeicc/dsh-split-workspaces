/**
 * 平铺面板的启动流程：读 Host 布局、等清单就绪、首次播种或恢复。
 *
 * ## 为什么单独一块
 *
 * 这段状态机是 `SplitPanel` 里最容易出时序问题的地方：布局读取要重试、会话表与
 * 模式花名册要等齐、保存过的图与 Host 绑定表要分权威。它由 5 个 state / ref 与
 * 4 个 effect 组成，却和渲染代码混在一起；抽成 hook 后：
 *
 *   - 「面板挂载 → 读布局 → 等清单 → 播种/恢复」只有这一条路径；
 *   - `SplitPanel` 只接收结果（是否已恢复、是否可保存、恢复出的工作区列表）；
 *   - 时序决策（4 秒模式兜底、读不到就按没有保存继续）集中在一处，改一处即可。
 *
 * ## 不变量
 *
 * - 恢复是增益功能：任何异常都退回默认播种，绝不把面板卡在「正在恢复…」。
 * - 保存过的图拥有权威：`savedGraphOwned` 为真时，Host 绑定表不再反推箭头。
 * - 会话表 / 模式没就绪前不恢复，避免把「还没加载」误判成「已经删除」。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.view.boot.js')` 取得本块，
 * 再作为 `boot` 注入给视图块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.view.boot.js',
  factory(require) {
    const React = require('react');
    const { useEffect, useMemo, useRef, useState } = React;

    /**
     * @param deps.paneActions - 窗格动作（读/恢复布局、播种、加载清单）。
     * @param deps.paneState - 窗格 store 快照。
     * @param deps.items - 工作区列表。
     * @param deps.sessionState - 会话表快照。
     * @param deps.archivedSessionIds - 已归档会话 id。
     * @param deps.presetState - Agent 模式 store 快照。
     * @returns 启动状态与恢复出的工作区列表。
     */
    function useLayoutBoot(deps) {
      const {
        paneActions, paneState, items, sessionState, archivedSessionIds,
        presetState, applyRestoredTalkers,
      } = deps;

      const savedGraphOwned = useRef(false);
      /*
       * Host 的绑定表是否已经真正读回来并处理完（不只是 dispatchStore 的状态变成
       * ready）。保存按钮靠它避免一个很窄的竞态：状态已经 ready、但“把绑定反推成边”
       * 的那段 `.then` 还没跑完时，graphStore 仍是空的；这时若把空图写进保存结构，
       * 下次恢复就会把 Host 上原本存在的箭头清掉。
       *
       * 用 state 而不是 ref：任务分派模式下保存按钮的可用性直接依赖它。空图时
       * graphStore 不会发布新快照，如果只用 ref，标记置真后没有重渲染，按钮会一直
       * 停在禁用状态。
       */
      const [graphReadyForSave, setGraphReadyForSave] = useState(false);
      const [savedLayoutAvailable, setSavedLayoutAvailable] = useState(false);
      /*
       * Host 布局是唯一的持久化来源，所以每次挂载都必须先异步问一次 Host；
       * 没查完之前不能播种，否则默认布局会先把棋盘占住。
       */
      const [layoutLookupDone, setLayoutLookupDone] = useState(false);
      /*
       * 模式花名册来自远端；正常几十毫秒就回来，但连接异常时不能让它把恢复流程
       * 永远卡在“正在恢复…”。4 秒后即使还没回来也继续恢复（保留保存时的模式 id），
       * 界面可用比死等一个清单更重要。
       */
      const [presetDeadlinePassed, setPresetDeadlinePassed] = useState(false);
      useEffect(() => {
        if (!savedLayoutAvailable) return undefined;
        const timer = setTimeout(() => setPresetDeadlinePassed(true), 4000);
        return () => clearTimeout(timer);
      }, [savedLayoutAvailable]);
      /*
       * Host 布局是一次异步读取；远端命名空间可能比面板晚挂上，所以短暂重试。
       * 6 秒还读不到就按“没有保存”继续播种，避免面板永远停在恢复态。
       */
      useEffect(() => {
        if (layoutLookupDone) return undefined;
        let cancelled = false;
        let timer = null;
        let attempts = 0;
        const load = () => {
          Promise.resolve(paneActions.loadSavedLayout())
            .then((found) => {
              if (cancelled) return;
              if (found === true) {
                setSavedLayoutAvailable(true);
                setLayoutLookupDone(true);
                return;
              }
              if (found === false) {
                setLayoutLookupDone(true);
                return;
              }
              attempts += 1;
              if (attempts >= 5) {
                setLayoutLookupDone(true);
                return;
              }
              timer = setTimeout(load, 300);
            })
            .catch(() => {
              if (!cancelled) setLayoutLookupDone(true);
            });
        };
        load();
        return () => {
          cancelled = true;
          if (timer !== null) clearTimeout(timer);
        };
      }, [layoutLookupDone, paneActions]);

      const workspaceIds = useMemo(() => items.map((item) => item.workspaceId), [items]);

      /** 当前主视图正在看的会话所在工作区，用作播种时的第一个窗格。 */
      const currentWorkspaceId = useMemo(() => {
        for (const id of sessionState.ids) {
          const summary = sessionState.byId[id];
          if (summary === undefined || (summary.retainedBy.mainView ?? 0) === 0) continue;
          const owned = items.find((item) => item.sessionIds.includes(summary.id));
          if (owned !== undefined) return owned.workspaceId;
          const byPath = items.find((item) => item.path === summary.cwd);
          if (byPath !== undefined) return byPath.workspaceId;
        }
        return undefined;
      }, [items, sessionState]);

      useEffect(() => {
        // 棋盘已经就位（当前页面里用过，或刚恢复/播种过）就不再覆盖。
        if (paneState.initialized || paneState.panes.length > 0) return;
        if (workspaceIds.length === 0) return;
        // Host 布局还没查完：先别播种，否则默认布局会抢在保存布局前面。
        if (!layoutLookupDone) return;
        /*
         * 没有保存过布局：保持原来的首次播种行为，不等待会话/模式清单。
         */
        if (!savedLayoutAvailable) {
          paneActions.ensureInitialized(currentWorkspaceId, workspaceIds);
          return;
        }
        /*
         * 有保存的布局：必须等会话表和模式清单就绪再恢复。
         *
         * 会话表没就绪时，无法区分「保存的会话已经不存在」与「只是还没加载」；
         * 这时抢先恢复会把仍然有效的会话误清空，或者让窗格钉在一个不存在的会话上
         * 一直显示“载入历史…”。模式清单同理：没就绪时无法判断保存的 Agent 模式
         * 是否还存在，恢复后再清空会造成一次可见闪烁。
         */
        if (sessionState.phase !== 'ready') return;
        const presetSettled = presetState.status !== 'idle' && presetState.status !== 'loading';
        if (!presetSettled && !presetDeadlinePassed) return;
        // 正常路径按花名册校验模式；超时仍在加载时传 null，保留保存时的模式 id。
        const validPresetIds = presetState.status === 'ready'
          ? presetState.options.map((option) => option.id)
          : (presetSettled ? [] : null);
        const validSession = (id, allowBlank) => {
          const summary = sessionState.byId[id];
          if (summary === undefined) return false;
          if (summary.origin === 'subagent') return false;
          if (archivedSessionIds.includes(id)) return false;
          if (allowBlank !== true && summary.blank === true) return false;
          return true;
        };
        let result;
        try {
          result = paneActions.restoreSavedLayout({
            workspaces: items.map((item) => ({ workspaceId: item.workspaceId, path: item.path })),
            isValidPaneSession: (id) => validSession(id, true),
            /*
             * 图节点也允许空白会话：用户可以先建一个空会话、把它连成目标，再让上级
             * 往里派活。保存/恢复若把空白节点筛掉，刷新一次箭头就没了。
             */
            isValidGraphSession: (id) => validSession(id, true),
            presetIds: validPresetIds,
          });
        } catch {
          // 恢复是增益功能：任何意外都退回默认播种，绝不把面板卡死在恢复态。
          result = { panes: false, graph: false };
        }
        /*
         * 保存结构里带图（哪怕边被清空）时，这份快照拥有图：抑制下面“从 Host 绑定表
         * 反推箭头”的兜底，避免刚才保存的空图又被 Host 上的旧绑定填回来。
         */
        savedGraphOwned.current = result?.graph === true;
        /*
         * 保存结构里带 talkers 时，以保存的那一刻为准恢复说话卡片；
         * 旧布局没有这个字段（undefined）时保持当前 Host/本地设置，不误清空。
         */
        if (result?.graph === true && Array.isArray(result.talkers)
          && typeof applyRestoredTalkers === 'function') {
          applyRestoredTalkers(result.talkers);
        }
        // 保存结构里真的有图时，它本身就是可靠快照；不必再等 Host 绑定表。
        // 待连线节点已在 restoreSavedLayout 里写回模块级 graphStore，这里不再碰组件状态。
        if (result?.graph === true) setGraphReadyForSave(true);
        // 没有可用窗格（例如保存的工作区全被删了）时，仍按原有规则播种默认布局。
        if (result?.panes !== true) paneActions.ensureInitialized(currentWorkspaceId, workspaceIds);
      }, [
        paneActions,
        paneState.initialized,
        paneState.panes.length,
        currentWorkspaceId,
        workspaceIds,
        items,
        sessionState,
        archivedSessionIds,
        presetState.status,
        presetState.options,
        presetDeadlinePassed,
        savedLayoutAvailable,
        layoutLookupDone,
        applyRestoredTalkers,
      ]);

      useEffect(() => {
        paneActions.loadPresets();
      }, [paneActions]);

      useEffect(() => {
        paneActions.loadMcp();
      }, [paneActions]);

      /*
       * 技能清单也必须**挂载时就读一次**：标题栏那个 SKILL 按钮只在 store 已经不是
       * `idle` 时才渲染（没装技能库插件时整块消失），而它自己的「打开时重读」要靠
       * 按钮已经被渲染出来。少了这一句就成了先有鸡还是先有蛋 —— 按钮永远不出现。
       */
      useEffect(() => {
        paneActions.loadSkills();
      }, [paneActions]);

      return {
        savedLayoutAvailable,
        setSavedLayoutAvailable,
        layoutLookupDone,
        presetDeadlinePassed,
        graphReadyForSave,
        setGraphReadyForSave,
        savedGraphOwned,
        workspaceIds,
        currentWorkspaceId,
      };
    }

    return { useLayoutBoot };
  },
});
