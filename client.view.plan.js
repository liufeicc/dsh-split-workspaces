/**
 * 平铺面板的派生数据计算：窗格计划、分派卡片、画布布局、左侧分组、绑定表。
 *
 * ## 为什么单独一块
 *
 * `SplitPanel` 里最占行数的不是 JSX，而是六段互相依赖的 `useMemo`：窗格计划喂给
 * 卡片，卡片喂给布局/分组/绑定。它们全是纯数据换算（不碰 DOM、不调远端），却因为
 * 写在组件闭包里而只能整体渲染测试。抽出来之后：
 *
 *   - `SplitPanel` 只剩「输入 props → 调这些函数 → 渲染」；
 *   - 每一段都能在 Node 里用普通对象直接断言；
 *   - 计算之间的依赖变成显式参数，不再靠闭包顺序。
 *
 * ## 不变量
 *
 * 这些函数**不修改入参**：卡片、布局、Map 都是新造的。`stagedSessions` 是 Set，
 * 只读；`targetIds` 是 Set，只读。这样 React 的 `useMemo` 依赖比较才有意义。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.view.plan.js')` 取得本块，
 * 再作为 `plan` 注入给视图块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.view.plan.js',
  factory() {
    /*
     * 文本比较器：按中文拼音/数字自然序，找不到 ICU 时退化为逐字符比较。
     * 与 client.graph.model.js 的 `compareText` 保持同一口径（代码块之间不能互相
     * require，只能各写一份；两侧都只用于「稳定排序」，不影响业务语义）。
     */
    const textCollator = (() => {
      try {
        return new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' });
      } catch {
        return null;
      }
    })();

    function compareText(left, right) {
      const a = left === undefined || left === null ? '' : String(left);
      const b = right === undefined || right === null ? '' : String(right);
      if (a === b) return 0;
      if (textCollator !== null) return textCollator.compare(a, b);
      return a < b ? -1 : 1;
    }

    /**
     * 任务分派画布卡片的稳定排序键：工作区 → 卡片显示名 → 会话 id。
     *
     * **绝对不能包含 updatedAt**：用户只要在某会话里说一句话，它的 updatedAt 就会
     * 变大；按更新时间排会把那张卡片（以及整棵树）顶到最上面，画布顺序会不停跳动。
     * 工作区排序规则与左侧选择器一致（工作区标题字母序、未归属工作区垫底），
     * 这样同一工作区的卡片天然排在一起。
     *
     * @param left - 卡片（`{ key, label, workspaceKey, workspaceTitle }`）。
     * @param right - 另一张卡片。
     * @returns 比较结果（负数/0/正数）。
     */
    function compareCards(left, right) {
      const leftOrphan = left.workspaceKey === undefined || left.workspaceKey === null || left.workspaceKey === '';
      const rightOrphan = right.workspaceKey === undefined || right.workspaceKey === null || right.workspaceKey === '';
      if (leftOrphan !== rightOrphan) return leftOrphan ? 1 : -1;
      return compareText(left.workspaceTitle, right.workspaceTitle)
        || compareText(left.workspaceKey, right.workspaceKey)
        || compareText(left.label, right.label)
        || compareText(left.key, right.key);
    }

    /**
     * 每个窗格该显示哪个会话、有哪些可选会话、可复用哪个空白会话。
     *
     * @param context.panes - 窗格数组。
     * @param context.workspaceById - 工作区 id → 工作区。
     * @param context.sessionState - 会话表快照。
     * @param context.archivedSessionIds - 已归档会话 id。
     * @param context.targetIds - 目标记录 id 集合。
     * @param context.model - 纯模型块。
     * @returns `Map<paneKey, { rows, sessionId, summary, reusableBlankId }>`。
     */
    function buildPanePlan(context) {
      const { panes, workspaceById, sessionState, archivedSessionIds, targetIds, model } = context;
        const index = new Map();
        for (const pane of panes) {
          const workspace = workspaceById.get(pane.workspaceId);
          const rows = model.selectableSessions(workspace, sessionState, archivedSessionIds, { includeTargets: targetIds });
          const sessionId = model.resolvePaneSessionId(pane, rows, sessionState, archivedSessionIds);
          /*
           * 「可复用的空白会话」要把**别的**窗格钉住的会话排除掉：那些会话正在
           * 另一格里显示，抢过来会把它悄悄换掉。当前窗格自己钉住的不排除 ——
           * 那一格本来就是空会话时，再建一条毫无意义（见 reusableBlankSession）。
           * 目标也不参与复用：它已经有用途，被切走会让任务分派的节点换会话。
           */
          const occupiedByOthers = panes
            .filter((other) => other.key !== pane.key && other.sessionId !== null && other.sessionId !== undefined)
            .map((other) => other.sessionId);
          const summary = sessionId === undefined ? undefined : sessionState.byId[sessionId];
          index.set(pane.key, {
            rows,
            sessionId,
            summary: summary === undefined ? undefined : (targetIds.has(sessionId) ? { ...summary, target: true } : summary),
            reusableBlankId: model.reusableBlankSession(workspace, sessionState, archivedSessionIds, occupiedByOthers, targetIds),
          });
        }
        return index;
      return index;
    }

    /**
     * 任务分派画布的卡片：会话（不是窗格）。
     *
     * @param context.panes - 当前窗格（用于标记 `inPane`）。
     * @param context.panePlan - `buildPanePlan` 的结果。
     * @param context.items - 工作区列表。
     * @param context.sessionState - 会话表快照。
     * @param context.archivedSessionIds - 已归档会话 id。
     * @param context.targetIds - 目标记录 id 集合。
     * @param context.targetState - 目标记录快照。
     * @param context.stagedSessions - 已拖进画布的会话 id 集合。
     * @param context.t - 翻译函数。
     * @param context.model - 纯模型块。
     * @returns 卡片数组。
     */
    function buildGraphCards(context) {
      const {
        panes, panePlan, items, sessionState, archivedSessionIds, targetIds,
        targetState, stagedSessions, t, model,
      } = context;
        const inPane = new Set();
        for (const pane of panes) {
          const plan = panePlan.get(pane.key);
          if (plan !== undefined && plan.sessionId !== undefined) inPane.add(plan.sessionId);
        }
        const seen = new Set();
        const rows = [];
        /*
         * **普通空白会话每个工作区只收最近更新的一条**。
         *
         * 用户明确要求「没输入过的会话也显示成卡片」，否则刚建完的会话在任务分派里
         * 找不到；但「新建会话优先复用空白会话」的规则不变，正常情况下一个工作区
         * 最多也就一个空壳。历史上反复新建可能留下多个，全列出来会把左侧刷满，
         * 因此按 `selectableSessions` 的更新时间倒序，只保留最新的那一个。
         */
        const blankWorkspaces = new Set();
        /*
         * 候选是**全部已存在的会话**，不再限于「当前铺在棋盘上的工作区」。
         *
         * 理由：委派关系是会话之间的事，跟哪个工作区现在开着没关系。真实需求里常见
         * 「A 在 dsh 目录、B 在 rea 目录，两个工作区都只开了其中一个会话」—— 按铺开的
         * 工作区过滤时，同目录下别的会话根本选不到。
         *
         * 仍然排除两类：归档会话（用户已经收起来了）、子代理会话（不是给人用的对话）。
         * **空白会话要收**：用户可能先新建一个空会话、把它连成目标，再让上级往里派活；
         * 这时左侧列表和画布都得能选中它。空白会话只影响任务分派，`selectableSessions`
         * 的默认行为（会话菜单、跟随型窗格）仍然把它排除在外。
         */
        for (const workspace of items) {
          for (const row of model.selectableSessions(workspace, sessionState, archivedSessionIds, { includeBlank: true, includeTargets: targetIds })) {
            if (seen.has(row.id)) continue;
            /*
             * 普通空白会话（没有目标记录）也要作为候选：任务分派左侧现在会把
             * 「未命名会话」显示成卡片。每个工作区只留最近更新的一条，避免历史
             * 空壳刷屏；目标不占这个名额，永远显示。
             *
             * **已经拖进画布的会话不占这个名额、也不被它挤掉**：用户可能在
             * 还有一张更新空白会话的情况下继续用旧的那张，它在画布上是「待连线」
             * 卡片；如果这里按名额把它过滤掉，画布会少一张卡、保存时也会丢。
             */
            if (row.blank === true && !targetIds.has(row.id) && !stagedSessions.has(row.id)) {
              if (blankWorkspaces.has(workspace.workspaceId)) continue;
              blankWorkspaces.add(workspace.workspaceId);
            }
            seen.add(row.id);
            rows.push({ row, workspace });
          }
        }
        /*
         * 不属于任何已注册工作区的会话也要算进来（比如工作区被删了、会话还留着）。
         * 它们只出现在会话表里，所以从 `sessionState` 补一遍。
         *
         * **空白会话除外**：没有归属工作区的空白会话只是误点「新建会话」留下的空壳，
         * 没有内容可派；把它们放进兜底会让左侧凭空多出一个「未知工作区」分组，
         * 里面全是同名「未命名会话」。空白会话只从上面按工作区遍历的那条路来 ——
         * 属于某个工作区、且在该工作区的 `sessionIds` 里，才会出现在它那一组。
         */
        for (const id of sessionState.ids) {
          if (seen.has(id)) continue;
          const summary = sessionState.byId[id];
          if (summary === undefined || summary.origin === 'subagent') continue;
          // 同上：已经拖进画布的空白会话必须留下，不能被「空白会话兜底跳过」筛掉。
          if (summary.blank === true && !targetIds.has(id) && !stagedSessions.has(id)) continue;
          if (archivedSessionIds.includes(id)) continue;
          seen.add(id);
          const owner = items.find((item) => item.path === summary.cwd);
          rows.push({ row: summary, workspace: owner });
        }
        /*
         * 目标记录可能先于会话表/工作区列表到达：新建目标后 Host 已经落盘，但本地
         * `sessionState` 还没同步。先补一张「未命名目标」卡片，等真实 summary 到了
         * 自然替换，避免用户以为没建成功。
         */
        const sessionsReady = sessionState.phase === 'ready';
        for (const id of targetState.ids) {
          if (seen.has(id)) continue;
          const target = targetState.byId[id];
          if (target === undefined) continue;
          /*
           * 目标记录可能比会话删除活得更久（比如从平台侧边栏删的）。会话表已经
           * ready 且确实没有这个 id 时不再补幽灵卡；刚创建的目标给 10 秒宽限，
           * 等平台把新会话同步进会话表。
           */
          if (sessionsReady && sessionState.byId[id] === undefined && Date.now() - (target.createdAt ?? 0) > 10000) continue;
          seen.add(id);
          const workspace = items.find((item) => item.workspaceId === target.workspaceId);
          rows.push({
            row: {
              id,
              displayTitle: '',
              blank: true,
              running: false,
              updatedAt: target.createdAt ?? 0,
              target: true,
            },
            workspace,
          });
        }
        /*
         * 卡片顺序**不再按 updatedAt（最近更新）排**。
         *
         * 旧逻辑按会话更新时间倒序，用户在任何会话里输入一句，那张卡片（以及它所在
         * 的树）就会跳到画布最上面；画布顺序随着聊天不断变化，卡片位置记不住。
         * 现在只按「工作区 → 显示名 → 会话 id」稳定排序：同一工作区的卡片排在一起，
         * 且不会因为谁刚说过话而改变位置（排序函数见 `compareCards`）。
         */
        const cards = rows.map(({ row, workspace }) => {
          const title = row.displayTitle;
          /*
           * 空白会话的 `displayTitle` 不能直接用：平台对没有标题的会话会回退成
           * **项目目录名**（`displayTitleOf`: title → cwd basename → id），所以
           * 一个刚建、还没输入内容的会话会显示成 `new_gemfire` 这类目录名，看起来
           * 与工作区名一模一样。任务分派要的是「这是个还没开始的空会话」，因此
           * 按 `blank` 标志统一显示成「未命名会话」。
           */
          const target = targetIds.has(row.id);
          /*
           * 用户**显式改过名**的会话（快照里带 `title`）优先显示这个名字。
           *
           * 这条要多说一句：平台对空白会话的 `displayTitle` 会回退成项目目录名，
           * 所以下面按 `blank` 统一显示「未命名会话 / 未命名员工」。但用户刚在
           * 「改卡片名称」里输入的名字也是一条 `title`，如果仍走那条回退规则，
           * 改完名卡片上还是「未命名会话」—— 改名的结果当场就看不见了。
           * 因此只要 `title` 有值，就以它为准；空白会话的回退只用于**没有**标题的。
           */
          const explicitTitle = typeof row.title === 'string' && row.title.trim() !== '' ? row.title.trim() : '';
          return {
            key: row.id,
            /*
             * 目标空会话叫「未命名目标」；一旦有了内容/标题，就与普通会话一样用
             * 真实标题（目标标记仍在，只影响「空会话是否显示」，不再影响命名）。
             */
            label: explicitTitle !== ''
              ? explicitTitle
              : (target && row.blank === true
                ? t('pane.untitledTarget')
                : (row.blank === true || title === undefined || title === '' ? t('pane.untitled') : title)),
            // 分组用：同一个工作区的候选卡片聚在一起。会话不属于任何工作区时留空，
            // 由模型把它归入「未归属工作区」并固定排在最后。
            workspaceKey: workspace === undefined ? '' : workspace.workspaceId,
            workspaceTitle: workspace === undefined ? t('pane.unknownWorkspace') : workspace.title,
            running: row.running === true,
            inPane: inPane.has(row.id),
            // 空白会话（建了但没输入内容）要区分「目标」与普通空壳。
            blank: row.blank === true,
            target,
            /*
             * 能不能改名：**已有明确标题的会话**，或者**目标员工**。
             *
             * 「未命名会话」是普通空白会话的占位卡：平台会把标题回退成项目目录名，
             * 即便写进标题也显示不出来，所以不给改名入口。
             * 「未命名员工」不一样：它是用户显式创建的目标，允许先给它起一个名字，
             * 再连到画布上；动作层也会对目标放行。
             */
            renameable: explicitTitle !== '' || target === true,
            /*
             * 改名弹层的初始草稿。用**显式标题**而不是显示名：未命名员工的显示名是
             * 「未命名员工」，把它预填进输入框会让用户先删一遍；这里留空，
             * 让 placeholder 提示「输入名称」。
             */
            renameTitle: explicitTitle,
          };
        });
        cards.sort(compareCards);
        return cards;
    }

    /** 卡片按会话 id 建索引。 */
    function buildGraphCardById(graphCards) {
        const index = new Map();
        for (const card of graphCards) index.set(card.key, card);
        return index;
    }

    /**
     * 画布布局：待连线列 + 已连成树的节点。
     *
     * @param context.edges - 已连接的边。
     * @param context.graphCards - 卡片（含 `workspaceKey` / `workspaceTitle`）。
     * @param context.graphModel - 图模型块。
     * @param context.stagedSessions - 已拖入画布但还没连线的会话集合。
     * @param context.treeOrder - 用户手动拖动得到的树根顺序（从上到下，可缺省）。
     * @param context.workspaceOrder - 用户手动拖动得到的待连线工作区分组顺序（从上到下，可缺省）。
     */
    function buildGraphLayout(context) {
      const { edges, graphCards, graphModel, stagedSessions, treeOrder, workspaceOrder } = context;
        const connected = new Set();
        for (const edge of edges) {
          connected.add(edge.from);
          connected.add(edge.to);
        }
        const cardByKey = new Map(graphCards.map((card) => [card.key, card]));
        /*
         * 手动拖动顺序优先：`treeOrder` 列了根会话 id 的树按它排，其余树按
         * 「工作区 → 显示名」稳定排在后面；同一棵树里仍由布局函数按显示名展开。
         * 没有手动顺序时与上一版行为完全一致（不跟 updatedAt 走）。
         */
        const treeRank = new Map();
        for (const id of Array.isArray(treeOrder) ? treeOrder : []) {
          if (typeof id === 'string' && id !== '' && !treeRank.has(id)) treeRank.set(id, treeRank.size);
        }
        const treeOrderOf = (card) => {
          const root = typeof graphModel.treeRootOf === 'function'
            ? graphModel.treeRootOf(edges, card.key)
            : card.key;
          return treeRank.has(root) ? treeRank.get(root) : Number.POSITIVE_INFINITY;
        };
        const treeKeys = graphCards
          .filter((card) => connected.has(card.key))
          .slice()
          .sort((left, right) => {
            const leftRank = treeOrderOf(left);
            const rightRank = treeOrderOf(right);
            if (leftRank !== rightRank) return leftRank - rightRank;
            return compareCards(left, right);
          })
          .map((card) => card.key);
        /*
         * 待连线卡片：**按工作区分组，同一工作区的排在一起**，组内保留拖入顺序
         * （`stagedSessions` 是 Set，遍历顺序就是加入顺序）。
         * 分组顺序先看用户拖动留下的 `workspaceOrder`；不在其中的按工作区名排序，
         * 未归属工作区垫底。同组内先用拖入序号兜底，所以拖入顺序不变。
         */
        const workspaceRank = new Map();
        for (const key of Array.isArray(workspaceOrder) ? workspaceOrder : []) {
          if (typeof key === 'string' && !workspaceRank.has(key)) workspaceRank.set(key, workspaceRank.size);
        }
        const workspaceKeyOf = (card) => (
          card.workspaceKey === undefined || card.workspaceKey === null ? '' : card.workspaceKey
        );
        const groupRankOf = (card) => {
          const key = workspaceKeyOf(card);
          return workspaceRank.has(key) ? workspaceRank.get(key) : Number.POSITIVE_INFINITY;
        };
        const stagedKeys = [...stagedSessions]
          .filter((key) => cardByKey.has(key) && !connected.has(key))
          .map((key, index) => ({ card: cardByKey.get(key), index }))
          .sort((left, right) => {
            const leftRank = groupRankOf(left.card);
            const rightRank = groupRankOf(right.card);
            if (leftRank !== rightRank) return leftRank - rightRank;
            const leftOrphan = workspaceKeyOf(left.card) === '';
            const rightOrphan = workspaceKeyOf(right.card) === '';
            if (leftOrphan !== rightOrphan) return leftOrphan ? 1 : -1;
            return compareText(left.card.workspaceTitle, right.card.workspaceTitle)
              || compareText(workspaceKeyOf(left.card), workspaceKeyOf(right.card))
              || left.index - right.index;
          })
          .map((item) => item.card.key);
        return graphModel.layoutGraphWithStaged(edges, treeKeys, stagedKeys);
    }

    /** 左侧选择器分组：工作区 → 还没加入画布的会话。 */
    function buildPickerGroups(context) {
      const { graphCards, graphCardById, edges, stagedSessions, graphModel, items, t } = context;
        const connected = new Set();
        for (const edge of edges) {
          connected.add(edge.from);
          connected.add(edge.to);
        }
        return graphModel.groupSessionsByWorkspace(graphCards, {
          unknownLabel: t('pane.unknownWorkspace'),
          workspaces: items,
        })
          .map((group) => ({
            key: group.key,
            label: group.label,
            items: group.items
              .map((id) => graphCardById.get(id))
              .filter((card) => card !== undefined
                && !connected.has(card.key)
                && !stagedSessions.has(card.key))
              .map((card) => ({
                key: card.key,
                label: card.label,
                workspaceTitle: card.workspaceTitle,
                running: card.running === true,
                // 普通空白会话与目标都保留标记：前者用于「未命名会话」命名，
                // 后者用于画布/删除时的语义判断。
                blank: card.blank === true,
                target: card.target === true,
                // 未命名会话不给改名入口；未命名员工可以（理由见 `graphCards` 的 `renameable`）。
                renameable: card.renameable === true,
                renameTitle: card.renameTitle === undefined ? '' : card.renameTitle,
              })),
          }));
    }

    /**
     * 找出从「运行中」变成「空闲」、且卡片处于说话状态的会话。
     *
     * 只认 true → false 这一条边：首次挂载时把当前 running 作为基线记录，
     * 本来就空闲的说话卡片不会被误判成「刚回答完」。
     *
     * @param previousRunning - 上一次的 Map<sessionId, boolean>。
     * @param sessionState - 会话表快照（含 ids / byId）。
     * @param talkers - 处于说话状态的会话 id 集合。
     * @returns `{ next, finished }`：新基线与刚回答完的会话 id 数组。
     */
    function talkerCompletions(previousRunning, sessionState, talkers) {
      const previous = previousRunning instanceof Map ? previousRunning : new Map();
      const next = new Map();
      const finished = [];
      const ids = Array.isArray(sessionState?.ids) ? sessionState.ids : [];
      for (const id of ids) {
        if (typeof id !== 'string' || id === '') continue;
        const running = sessionState?.byId?.[id]?.running === true;
        next.set(id, running);
        if (previous.get(id) === true && !running && talkers?.has?.(id) === true) finished.push(id);
      }
      return { next, finished };
    }

    /**
     * 找出「图里还引用着、会话表里已经不存在」的会话 id。
     *
     * 删除会话后，保存的图可能还留着它的边或待连线；这类悬空引用如果不清理，
     * `brokenEdgeOwners` 会一直跳过相关发起方，Host 上的旧绑定就不会被删掉。
     * 刚创建的目标给 10 秒宽限：目标记录会先于会话表到达，与 buildGraphCards 的
     * 幽灵卡口径一致。
     *
     * @param context.edges - 边数组。
     * @param context.stagedSessions - 待连线会话 id 集合。
     * @param context.treeOrder - 树顺序 id 数组。
     * @param context.sessionState - 会话表快照（含 `byId`）。
     * @param context.targetIds - 目标记录 id 集合。
     * @param context.targetState - 目标记录快照（含 `byId`）。
     * @param context.now - 当前时间（测试可注入）。
     * @returns 已不存在的会话 id 数组。
     */
    function findStaleGraphSessions(context) {
      const { edges, stagedSessions, treeOrder, sessionState, targetIds, targetState, now = Date.now() } = context;
      const referenced = new Set();
      for (const edge of Array.isArray(edges) ? edges : []) {
        if (typeof edge?.from === 'string') referenced.add(edge.from);
        if (typeof edge?.to === 'string') referenced.add(edge.to);
      }
      for (const id of stagedSessions ?? []) if (typeof id === 'string') referenced.add(id);
      for (const id of treeOrder ?? []) if (typeof id === 'string') referenced.add(id);
      const stale = [];
      for (const id of referenced) {
        if (sessionState?.byId?.[id] !== undefined) continue;
        if (targetIds?.has?.(id)) {
          const target = targetState?.byId?.[id];
          if (target !== undefined && now - (target.createdAt ?? 0) <= 10000) continue;
        }
        stale.push(id);
      }
      return stale;
    }

    /** 箭头 → Host 绑定表。 */
    function buildBindings(context) {
      const { edges, graphCardById, graphModel } = context;
      return graphModel.bindingsFromEdges(edges, (sessionId) => graphCardById.get(sessionId));
    }

    return {
      buildPanePlan,
      buildGraphCards,
      buildGraphCardById,
      buildGraphLayout,
      buildPickerGroups,
      buildBindings,
      findStaleGraphSessions,
      talkerCompletions,
    };
  },
});
