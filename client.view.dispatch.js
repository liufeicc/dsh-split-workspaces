/**
 * 平铺面板的派单接线：读 Host 绑定表、同步「页面上的箭头」、播派单光效、
 * 轮询卡片状态、切回平铺时收掉浮窗。
 *
 * ## 为什么单独一块
 *
 * 这五件事都由 effect 驱动，彼此通过 `graphStore` / 绑定表 / 浮窗 state 连在一起。
 * 写在 `SplitPanel` 里时，它们和渲染代码交错，很难看出「谁先跑、谁是权威」。
 * 抽成一个 hook 后，时序集中在一处，并且可以对着假 store 单独验证：
 *
 *   - **绑定表是权威的反向来源**：Host 有、本地空 → 反推成边；
 *   - **页面上的箭头是同步的权威**：本地边变化 → 推给 Host；
 *   - **空表有额外的闸**：Host 原本有绑定、本轮又没有用户改边，就当作还没加载好，
 *     绝不把服务端的树清掉；
 *   - **光效只看增量**：首次只记水位，刷新不重播历史派单。
 *
 * ## 参数
 *
 * 全部显式传入：hook 不读 `SplitPanel` 的闭包，也不创建业务 store。`panes` /
 * `panePlan` 只用来把派单事件映射到窗格 DOM。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.view.dispatch.js')` 取得本块，
 * 再作为 `wiring` 注入给视图块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.view.dispatch.js',
  factory(require) {
    const React = require('react');
    const { useEffect, useMemo, useRef, useState } = React;

    /**
     * 合并两次卡片状态，逐卡片复用字段没变的旧对象。
     *
     * 这样轮询返回新对象时，只有状态真的变化的卡片会换 state；配合 GraphCard 的
     * memo，其他卡片不会因为一次轮询全部重渲染。
     */
    function mergeDispatchStates(current, next) {
      const currentKeys = Object.keys(current);
      const nextKeys = Object.keys(next);
      const merged = {};
      let changed = currentKeys.length !== nextKeys.length;
      for (const key of nextKeys) {
        const before = current[key];
        const after = next[key];
        if (before !== undefined && before !== null && after !== null && after !== undefined
          && before.goal === after.goal
          && before.terminal === after.terminal
          && before.reviewOwned === after.reviewOwned
          && before.reviewWaiting === after.reviewWaiting) {
          merged[key] = before;
        } else {
          merged[key] = after;
          changed = true;
        }
      }
      return changed ? merged : current;
    }

    /**
     * @param deps.fx - 派单光效块（`createDispatchFx`）。
     * @param deps.paneActions - 窗格动作（读绑定、拉视觉事件、读卡片状态、关浮窗）。
     * @param deps.panes - 当前窗格数组（映射派单事件到 DOM）。
     * @param deps.panePlan - 每个窗格的会话计划（同上）。
     * @param deps.graphStore - 派单图 store（绑定反推后写边）。
     * @param deps.graphModel - 图纯模型（`edgesFromBindings`）。
     * @param deps.savedGraphOwned - 「保存的布局拥有图」的 ref。
     * @param deps.hostBindingCount - Host 绑定条数的 ref。
     * @param deps.graphActions - 图动作（`syncBindings`）。
     * @param deps.bindings - 当前绑定表。
     * @param deps.rosterReady - 会话表是否已到。
     * @param deps.graphReady - 图是否有权威来源。
     * @param deps.edgesCount - 当前边数。
     * @param deps.edgesEdited - 用户是否主动改过边的 ref（用于区分「首次加载空表」与「用户删空」）。
     * @param deps.mode - 当前面板模式。
     * @param deps.floatingPanes - 当前浮窗列表。
     * @param deps.setFloatingPanes - 写浮窗列表。
     * @param deps.graphCards - 画布卡片（轮询状态时取会话 id）。
     * @param deps.setGraphReadyForSave - 标记「图已可靠」。
     * @returns `{ cardStates }`。
     */
    function useDispatchWiring(deps) {
      const {
        fx, paneActions, panes, panePlan, graphStore, graphModel, savedGraphOwned,
        hostBindingCount, graphActions, bindings, rosterReady, graphReady,
        edgesCount, edgesEdited, brokenEdgeOwners, mode, floatingPanes, setFloatingPanes,
        graphCards, setGraphReadyForSave,
      } = deps;

      /*
       * 绑定表也必须**挂载时读一次**：Host 那边的绑定活在它自己的内存里，Host 重启
       * 之后是空的，而页面上可能还画着箭头。读一次让同步器知道「已经推过什么」，
       * 然后由下面那个同步效果把两边对齐 —— 对齐的方向永远是「以页面上的箭头为准」。
       */
      useEffect(() => {
        /*
         * 读完把**上次画的那棵树**恢复出来。
         *
         * 绑定表存在 Host 上（`~/.dsh/storages/pane_dispatch_bindings.json`），所以
         * 刷新页面、甚至重启 Host 之后，箭头都还在。客户端要做的只是把它反推成边。
         *
         * 只在「本地一条边都没有」时采纳：否则会盖掉用户在这次会话里刚画的改动。
         */
        let cancelled = false;
        let timer = null;
        /*
         * 带重试：远端命名空间是异步挂载的，第一次读很可能还没挂上。
         * 只读到就停；读不到就隔一会儿再试，最多试 10 次（约 3 秒），之后放弃并让
         * 画布顶部的状态说明接管。
         */
        const attempt = (round) => {
          Promise.resolve(paneActions.loadDispatch())
            .then((loaded) => {
              if (cancelled) return;
              if (loaded === undefined || loaded === null) {
                if (round < 10) timer = setTimeout(() => attempt(round + 1), 300);
                return;
              }
              // 绑定表已经读回来并处理完，之后保存的图才是可靠快照。
              setGraphReadyForSave(true);
              /*
               * 保存的布局里带了图：这份快照就是权威，即使它是空图也不让 Host 的旧绑定
               * 填回来。保存的图会在同步效果里重新推给 Host。
               */
              if (savedGraphOwned.current) return;
              if (graphStore.getSnapshot().edges.length > 0) return;
              const restored = graphModel.edgesFromBindings(loaded);
              /*
               * 记住 Host 上一共有多少条绑定：同步闸用它区分「用户真的清空」与
               * 「图还没恢复出来」。这里只在首次读取时写入，之后不随本地变化更新。
               */
              hostBindingCount.current = restored.length;
              if (restored.length > 0) graphStore.setEdges(restored);
            })
            .catch(() => undefined);
        };
        attempt(0);
        return () => {
          cancelled = true;
          if (timer !== null) clearTimeout(timer);
        };
      }, [paneActions, graphStore, graphModel]);

      /*
       * 派单光效：每 300ms 取一次 Host 的派单视觉事件。
       *
       * 只在这个棋盘组件挂载时轮询 —— 一切到别的面板，effect 清理、轮询停止，
       * 于是「整个平铺面板没显示」时自然不播放。窗格映射每次播放时现读 ref，
       * 播放途中切换活动窗格不会打断正在飞的光点。
       */
      const panesRef = useRef(panes);
      panesRef.current = panes;
      const panePlanRef = useRef(panePlan);
      panePlanRef.current = panePlan;
      /*
       * 任务分派画布模式下没有棋盘窗格；只有打开浮窗时才有可播放光效的 pane DOM。
       * 此时暂停 300ms 轮询，避免画布常驻时空转网络请求；切回平铺或打开浮窗后
       * effect 重启，首次只记录水位，不会补播历史流星。
       */
      const hasVisiblePanes = mode !== graphModel.MODE_GRAPH || floatingPanes.length > 0;
      useEffect(() => {
        if (!hasVisiblePanes) return undefined;
        if (typeof document === 'undefined' || typeof window === 'undefined') return undefined;
        if (fx === undefined || fx === null || typeof fx.createDispatchFx !== 'function') return undefined;
        if (typeof paneActions.pullDispatchVisual !== 'function') return undefined;
        const effect = fx.createDispatchFx({ doc: document, win: window });
        let disposed = false;
        let timer = null;
        let since = null;
        let failures = 0;
        const elementForSession = (sessionId) => {
          for (const candidate of panesRef.current) {
            const plan = panePlanRef.current.get(candidate.key);
            if (plan === undefined || plan.sessionId !== sessionId) continue;
            const node = document.querySelector('[data-pane="' + candidate.key + '"]');
            if (node !== null) return node;
          }
          return null;
        };
        const tick = async () => {
          const result = await paneActions.pullDispatchVisual(since);
          if (disposed) return;
          if (result.ok) {
            failures = 0;
            /*
             * 页面隐藏时不播放历史流星，只推进水位：恢复后不会把隐藏期间攒下的
             * 派单一次性补播一遍。轮询本身降频到 2 秒，省掉大部分空请求。
             */
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
              since = result.latest;
              timer = window.setTimeout(tick, 2000);
              return;
            }
            if (since === null) {
              // 首次只记水位：刷新页面不能把历史派单重新飞一遍。
              since = result.latest;
            } else {
              /*
               * Host 热重载/重启后，视觉事件队列会从 1 重新计数；客户端水位还停在
               * 旧值。如果不回退，新派单的 seq 永远小于 since，会被过滤掉 ——
               * 「边框和流星突然都没了」通常就是这个原因。
               */
              const serverLatest = Number(result.latest);
              if (Number.isFinite(serverLatest) && serverLatest < since) since = serverLatest;
              if (result.events.length > 0) {
                since = result.latest;
                for (const event of result.events) {
                  if (event === null || typeof event !== 'object' || event.type !== 'dispatch') continue;
                  effect.play({
                    sourceSessionId: event.source,
                    targetSessionIds: event.targets,
                    elementForSession,
                  });
                }
              }
            }
          } else {
            failures += 1;
          }
          // Host 暂时取不到时降频重试，不永久停掉：热重载完成后还能自己恢复。
          timer = window.setTimeout(tick, failures >= 5 ? 1000 : 300);
        };
        tick();
        return () => {
          disposed = true;
          if (timer !== null) window.clearTimeout(timer);
          effect.dispose();
        };
      }, [fx, paneActions, hasVisiblePanes]);

      useEffect(() => {
        if (!rosterReady || !graphReady) return;
        /*
         * 最后一道闸：**空表只有在用户真的删掉最后一条边时才推**。
         *
         * 冷启动时任何一次「图没恢复出来」都会算出空表；只要 Host 上原本有绑定、
         * 这一轮又没有用户改边的动作，就当作「还没加载好」，不覆盖服务端。
         */
        if (bindings.length === 0 && hostBindingCount.current > 0 && !edgesEdited.current) return;
        /*
         * `syncBindings` 返回 Promise。这里必须接住它：一个没人处理的 rejected
         * Promise 在浏览器里只会变成控制台的一条警告，界面上什么都不会发生 ——
         * 而这条链上任何一次失败都意味着「箭头没生效」，恰恰是最不该静默的。
         * 失败原因由同步器自己写进 `dispatchState.error`，这里只负责不丢。
         */
        Promise.resolve(graphActions.syncBindings(bindings, brokenEdgeOwners)).catch(() => undefined);
      }, [bindings, graphActions, rosterReady, graphReady, brokenEdgeOwners, edgesCount, edgesEdited]);

      /*
       * 切回平铺时关掉所有浮窗：浮窗没有棋盘位置，留着会盖住窗格。
       * 用 effect 而不是在模式按钮里处理，是因为模式也可能从 Host 恢复/快捷键切换。
       */
      useEffect(() => {
        if (mode === graphModel.MODE_GRAPH) return;
        if (floatingPanes.length === 0) return;
        for (const entry of floatingPanes) paneActions.removeFloatingPane(entry.paneKey);
        setFloatingPanes([]);
      }, [mode, floatingPanes, paneActions, graphModel]);

      const [cardStates, setCardStates] = useState({});
      const graphSessionIds = useMemo(() => graphCards.map((card) => card.key), [graphCards]);
      /*
       * 只按「id 内容」重启轮询，而不是数组引用：会话标题、运行状态变化时
       * `graphCards` 会重建数组，但 id 集合没变；不这么做的话每次会话更新都会
       * 清掉 1.5 秒计时器重开，轮询永远等不到下一次。
       */
      const graphSessionKey = graphSessionIds.join('\u0000');
      useEffect(() => {
        if (mode !== graphModel.MODE_GRAPH) {
          setCardStates((current) => (Object.keys(current).length === 0 ? current : {}));
          return undefined;
        }
        if (typeof paneActions.readDispatchStates !== 'function') return undefined;
        // 画布上一张卡片都没有时没有可轮询的状态，直接清空并停掉。
        if (graphSessionIds.length === 0) {
          setCardStates((current) => (Object.keys(current).length === 0 ? current : {}));
          return undefined;
        }
        let disposed = false;
        let timer = null;
        const tick = async () => {
          /*
           * 页面隐藏时暂停请求：卡片状态只用于画布展示，隐藏期间没有观看者。
           * 恢复可见后下一次 tick 会立刻拉一次，最多延迟 3 秒。
           */
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
            timer = window.setTimeout(tick, 3000);
            return;
          }
          let next = {};
          try {
            next = await paneActions.readDispatchStates(graphSessionIds);
          } catch {
            next = {};
          }
          if (disposed) return;
          setCardStates((current) => mergeDispatchStates(current, next));
          timer = window.setTimeout(tick, 1500);
        };
        tick();
        return () => {
          disposed = true;
          if (timer !== null) window.clearTimeout(timer);
        };
      }, [mode, graphSessionKey, paneActions, graphModel]);

      return { cardStates };
    }

    return { useDispatchWiring };
  },
});
