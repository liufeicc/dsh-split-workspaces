/**
 * 平铺面板的业务动作层：布局远端读写、窗格动作、任务分派图动作。
 *
 * ## 为什么从入口拆出来
 *
 * 入口的职责应当只有「装载代码块、创建 store、注册插槽与快捷键」。但此前布局
 * 的读 / 写 / 恢复、`paneActions` 的 30 个动作、`graphActions` 的 15 个动作都直接
 * 写在 `apply()` 里，入口因此同时是装配层与业务实现层。拆开之后：
 *
 *   - 组件只依赖返回的 `paneActions` / `graphActions`，签名一个不变；
 *   - 布局的「读一次、缓存、保存时合并不覆盖另一部分」这套状态封在闭包里，
 *     不会与入口的其它变量混在一起；
 *   - 这些动作不依赖 React，可以在 Node 里通过契约测试直接驱动。
 *
 * ## 依赖方向
 *
 * 入口负责创建 store 与远端同步器，然后作为参数注入；本块不反过来 import 入口，
 * 也不持有 `ctx` 之外的全局状态。新建会话由 `client.workspace-api.js` 提供，
 * 作为参数传入（它是 `createTarget` 的前置步骤）。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.ops.js')` 取得本块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.ops.js',
  factory() {
    /**
     * @param deps.mods - 已装载的子块（layout / graphModel / model / presets / dispatch）。
     * @param deps.ctx - 宿主上下文（远端命名空间惰性解析用）。
     * @param deps.t - 本插件的翻译函数。
     * @param deps.paneStore - 窗格存储。
     * @param deps.graphStore - 派单图存储。
     * @param deps.presetStore - Agent 模式 store。
     * @param deps.mcpStore - MCP 开关 store。
     * @param deps.skillStore - SKILL 开关 store。
     * @param deps.dispatchSync - 绑定 / 便签 / 活动流的远端同步器。
     * @param deps.targetStore - 派单目标记录 store。
     * @param deps.createBlankSessionInWorkspace - 真正新建空白会话的函数。
     * @returns `{ loadSavedLayout, persistLayout, restorePersistedLayout, paneActions, graphActions }`。
     */
    function createOps(deps) {
      const {
        mods, ctx, t, paneStore, graphStore, presetStore, mcpStore, skillStore,
        dispatchSync, dispatchRemote, targetStore, createBlankSessionInWorkspace, getDispatchService,
      } = deps;

      /** Host 布局缓存：undefined = 还没读过，null = 读过但没有。 */
      let remoteSavedLayout;
      let remoteLayoutLoaded = false;
      let remoteLayoutLoading = null;
      const readSavedLayout = () => (remoteLayoutLoaded ? remoteSavedLayout : null);
      /**
       * 读一次 Host 布局。
       *
       * @returns true 有保存过；false 明确没有；undefined Host 暂时不可达（调用方可重试）。
       */
      const loadSavedLayout = async () => {
        if (remoteLayoutLoaded) return remoteSavedLayout !== null;
        if (remoteLayoutLoading === null) {
          remoteLayoutLoading = Promise.resolve(dispatchSync.loadLayout())
            .then((payload) => {
              if (payload === undefined) return undefined;
              remoteLayoutLoaded = true;
              remoteSavedLayout = mods.layout.isSavedPayload(payload) ? payload : null;
              return remoteSavedLayout !== null;
            })
            .catch(() => undefined)
            .finally(() => {
              remoteLayoutLoading = null;
            });
        }
        return remoteLayoutLoading;
      };
      /**
       * 保存当前面板模式对应的那一部分。
       *
       * 平铺模式只写棋盘布局，任务分派模式只写分派图；另一部分沿用 Host 上**上一次**
       * 保存的值，不会被这次保存清空。因此保存前必须先读回完整记录，读不回来就不写，
       * 免得把另一部分覆盖掉。
       *
       * 等 Host 写盘确认后才返回成功；失败时把原因交给按钮旁边那行错误提示。
       *
       * @param scope - `tiles` / `graph`：这次保存哪一部分。
       * @returns `{ ok: true }` 或 `{ ok: false, reason }`。
       */
      const persistLayout = async (snapshot, workspaceById, graph, scope) => {
        const loaded = await loadSavedLayout();
        if (loaded === undefined) return { ok: false, reason: 'could not read the saved layout' };
        const payload = mods.layout.serialize(snapshot, workspaceById, graph, {
          scope: scope === 'graph' ? 'graph' : 'tiles',
          previous: readSavedLayout(),
        });
        if (payload === null) return { ok: false, reason: 'nothing to save' };
        const saved = await dispatchSync.saveLayout(payload);
        if (!saved.ok) return { ok: false, reason: saved.reason };
        remoteSavedLayout = payload;
        remoteLayoutLoaded = true;
        return { ok: true };
      };
      /**
       * 恢复保存的界面。窗格与任务分派图分别落位；任何一部分坏掉都只是
       * 不恢复那一部分，不抛异常。
       *
       * 面板模式**不跟随保存记录**：刷新后固定从平铺模式开始（模式 store 的默认值），
       * 保存时是平铺还是任务分派，只影响这次写了哪一部分。
       *
       * @returns `{ panes: boolean, graph: boolean }`：panes 表示棋盘是否被替换；
       *   graph 表示保存结构里是否有图（即使边被清空也算“这份保存拥有图”，
       *   调用方据此阻止 Host 旧绑定覆盖已保存的空图）。
       */
      const restorePersistedLayout = (context) => {
        const saved = readSavedLayout();
        if (saved === null) return { panes: false, graph: false };
        let restored;
        try {
          restored = mods.layout.restore(saved, context);
        } catch {
          return { panes: false, graph: false };
        }
        if (restored === null) return { panes: false, graph: false };
        let panes = false;
        if (restored.paneState !== null) {
          try {
            panes = paneStore.restore(restored.paneState);
          } catch {
            panes = false;
          }
        }
        let graph = false;
        let staged = [];
        let talkers;
        if (restored.graph !== null) {
          try {
            /*
             * 恢复图时**不要**用会话表过滤边。
             *
             * 会话表是异步到的，且可能只覆盖已加载的工作区；拿它当过滤条件会把「暂时
             * 没列出来的会话」当成「已删除」，于是整张图被清空，接着空表又被同步回
             * Host，把服务端存好的绑定永久抹掉。边只是两个会话 id：目标会话真的没了，
             * 卡片渲染不出来，箭头自然不显示，不需要在这里预先裁剪。
             */
            const edges = mods.graphModel.sanitizeEdges(restored.graph.edges);
            graphStore.setEdges(edges);
            graph = true;
            // 恢复「已拖入画布、还没连线」的节点；没有这个字段的旧布局按空处理。
            staged = Array.isArray(restored.graph.staged) ? restored.graph.staged : [];
            /*
             * 待连线集合同样写进模块级 graphStore（而不是组件 state）：主面板切走
             * 再切回来时组件会卸载重挂，只有 store 里的这份不会丢（见 createGraphStore）。
             */
            graphStore.setStaged(staged);
            // 手动拖动排出的块顺序；旧布局没有这两个字段时恢复为空（走稳定默认顺序）。
            graphStore.setTreeOrder(Array.isArray(restored.graph.treeOrder) ? restored.graph.treeOrder : []);
            graphStore.setWorkspaceOrder(Array.isArray(restored.graph.workspaceOrder) ? restored.graph.workspaceOrder : []);
            /* 说话状态只保存在布局里；旧布局没有这个字段时保持 undefined，不覆盖当前设置。 */
            if (Array.isArray(restored.graph.talkers)) talkers = restored.graph.talkers;
          } catch {
            graph = false;
            staged = [];
          }
        }
        return { panes, graph, staged, talkers };
      };
      /** 交给组件层的动作集合：组件只调这里，不直接碰存储内部。 */
      const paneActions = {
        addPane: (workspaceId, sessionId) => paneStore.addPane(workspaceId, sessionId),
        splitPane: (key, dir, workspaceId) => paneStore.splitPane(key, dir, workspaceId),
        replaceWorkspace: (key, workspaceId) => paneStore.replaceWorkspace(key, workspaceId),
        replaceWorkspaceWithSession: (key, workspaceId, sessionId) => (
          paneStore.replaceWorkspaceWithSession(key, workspaceId, sessionId)
        ),
        swapPanes: (keyA, keyB) => paneStore.swapPanes(keyA, keyB),
        /*
         * 关窗格**不动箭头**。
         *
         * 节点是会话不是窗格：窗口关掉并不改变「谁能派给谁」。第一版在这里清边，结果
         * 用户关掉一格就把委派关系一起弄没了 —— 而那条关系跟他开不开窗格毫无关系。
         */
        removePane: (key) => paneStore.removePane(key),
        setSession: (key, sessionId) => paneStore.setSession(key, sessionId),
        /*
         * 会话被**删除**时才清掉它牵涉的箭头 —— 这时那条边真的失去意义了。
         * （关窗格是另一回事，见上面 removePane。）
         */
        forgetSession: (sessionId) => {
          paneStore.forgetSession(sessionId);
          graphStore.removeSession(sessionId);
        },
        setPreset: (key, preset) => paneStore.setPreset(key, preset),
        setActive: (key) => paneStore.setActive(key),
        setRatio: (splitId, ratio) => paneStore.setRatio(splitId, ratio),
        ensureInitialized: (currentWorkspaceId, workspaceIds) => paneStore.ensureInitialized(currentWorkspaceId, workspaceIds),
        addFloatingPane: (workspaceId, sessionId) => paneStore.addFloatingPane(workspaceId, sessionId),
        removeFloatingPane: (key) => paneStore.removeFloatingPane(key),
        saveLayout: (snapshot, workspaceById, graph, scope) => persistLayout(snapshot, workspaceById, graph, scope),
        restoreSavedLayout: (context) => restorePersistedLayout(context),
        hasSavedLayout: () => readSavedLayout() !== null,
        loadSavedLayout: () => loadSavedLayout(),
        loadPresets: () => presetStore.load(),
        loadMcp: () => mcpStore.load(),
        setMcpSelection: (workspacePath, selected) => mcpStore.setSelection(workspacePath, selected),
        loadSkills: () => skillStore.load(),
        setSkillSelection: (workspacePath, selected) => skillStore.setSelection(workspacePath, selected),
        loadDispatch: () => dispatchSync.load(),
        pullDispatchVisual: (since) => mods.dispatch.pullDispatchVisual(getDispatchService, since, mods.shared.waitForService),
        readDispatchStates: (sessionIds) => mods.dispatch.readDispatchStates(getDispatchService, sessionIds, mods.shared.waitForService),
        loadTargets: () => targetStore.load(),
        /**
         * 读「说话」状态的会话 id 列表。
         *
         * @returns `{ ok: true, ids }` 或 `{ ok: false, reason }`。
         */
        loadTalkers: async () => {
          const result = await dispatchSync.call('readTalkers');
          if (result.ok !== true) return result;
          const value = result.value === undefined || result.value === null ? {} : result.value;
          if (value.ok !== true) {
            return { ok: false, reason: typeof value.reason === 'string' ? value.reason : 'readTalkers failed' };
          }
          return { ok: true, ids: Array.isArray(value.ids) ? value.ids : [] };
        },
        /**
         * 读取某个会话最近一轮完整问答（悬停预览后台补全文用）。
         *
         * @param sessionId - 会话 id。
         * @returns `{ ok: true, prompt, response, turn }` 或 `{ ok: false, reason }`。
         */
        readLatestTurn: async (sessionId) => {
          const result = await dispatchSync.call('readLatestTurn', { sessionId });
          if (result.ok !== true) return result;
          const value = result.value === undefined || result.value === null ? {} : result.value;
          if (value.ok !== true) {
            return { ok: false, reason: typeof value.reason === 'string' ? value.reason : 'readLatestTurn failed' };
          }
          return {
            ok: true,
            prompt: typeof value.prompt === 'string' ? value.prompt : '',
            response: typeof value.response === 'string' ? value.response : '',
            turn: Number.isFinite(value.turn) ? value.turn : null,
          };
        },
        /**
         * 切换一个会话的「说话」状态；Host 写盘成功后才算成功。
         *
         * @param sessionId - 会话 id。
         * @param speaking - 是否说话。
         * @returns `{ ok: true, id, speaking }` 或 `{ ok: false, reason }`。
         */
        setTalker: async (sessionId, speaking) => {
          const result = await dispatchSync.call('setTalker', { sessionId, speaking: speaking === true });
          if (result.ok !== true) return result;
          const value = result.value === undefined || result.value === null ? {} : result.value;
          if (value.ok !== true) {
            return { ok: false, reason: typeof value.reason === 'string' ? value.reason : 'setTalker failed' };
          }
          return { ok: true, id: value.id, speaking: value.speaking === true };
        },
        /**
         * 读自动加速开关。`undefined` 表示 Host 未恢复/未挂载，视图保留默认值（开）。
         *
         * @returns `{ ok: true, enabled }` 或 `{ ok: false, reason }`。
         */
        readAccelerate: async () => {
          const result = await dispatchSync.call('readAccelerate');
          if (result.ok !== true) return result;
          const value = result.value === undefined || result.value === null ? {} : result.value;
          if (value.ok !== true) {
            return { ok: false, reason: typeof value.reason === 'string' ? value.reason : 'readAccelerate failed' };
          }
          const memory = value.memory !== null && typeof value.memory === 'object'
            ? value.memory
            : undefined;
          return { ok: true, enabled: value.enabled !== false, ...(memory === undefined ? {} : { memory }) };
        },
        /**
         * 写入自动加速开关；Host 写盘成功后才返回新的启用状态。
         *
         * @param enabled - 目标开关状态。
         * @returns `{ ok: true, enabled }` 或 `{ ok: false, reason }`。
         */
        writeAccelerate: async (enabled) => {
          const result = await dispatchSync.call('writeAccelerate', { enabled: enabled === true });
          if (result.ok !== true) return result;
          const value = result.value === undefined || result.value === null ? {} : result.value;
          if (value.ok !== true) {
            return { ok: false, reason: typeof value.reason === 'string' ? value.reason : 'writeAccelerate failed' };
          }
          return { ok: true, enabled: value.enabled !== false };
        },
        /**
         * 新建一个普通会话：真正创建一条新的空白会话。
         *
         * **复用由视图层负责**：点「创建会话」时先查本工作区有没有可复用的空白会话，
         * 有就直接用现有的，只有没有时才调到这里。这样「反复点新建最多只多一个空壳」
         * 的规则不变，也不会因为平台侧的复用分支把目标会话抢走。
         *
         * 创建成功后不切换当前窗格/模式：任务分派只让新卡片出现在左侧列表里。
         *
         * @param workspaceId - 会话所属工作区。
         * @param workspaceApi - 工作区导航服务；省略时用 ctx.uiWorkspace。
         * @returns `{ ok, sessionId?, reason? }`。
         */
        createSession: (workspaceId, workspaceApi) => createBlankSessionInWorkspace(workspaceId, workspaceApi),
        /**
         * 新建一个派单目标（员工）：强制创建一个新的空白会话，再登记目标记录。
         *
         * 不走「复用空白会话」逻辑 —— 每次点「创建员工」都必须得到一个新的会话 id，
         * 否则 B/C/D 会指向同一个会话，派单无法区分。
         *
         * @param workspaceId - 目标所属工作区。
         * @returns `{ ok, sessionId?, reason? }`。
         */
        createTarget: async (workspaceId, workspaceApi) => {
          const created = await createBlankSessionInWorkspace(workspaceId, workspaceApi);
          if (created.ok !== true) return created;
          const registered = await targetStore.addTarget(created.sessionId, workspaceId);
          if (registered.ok !== true) {
            return { ok: false, sessionId: created.sessionId, reason: registered.reason };
          }
          return created;
        },
        removeTarget: (sessionId) => targetStore.removeTarget(sessionId),
      };
      /**
       * 设计模式的动作。
       *
       * `syncBindings` 直接透传给同步器：它自己做「只发变了的那些发起方」的差量，
       * 视图层每渲染一次都调它也没关系（没变化就一个请求都不发）。
       */
      const meetingActions = {
        listMeetings: async (workspaceId) => {
          const result = await dispatchSync.call('listMeetings', { workspaceId, limit: 20 });
          return result.ok === true ? { ok: true, meetings: result.value?.meetings ?? [] } : result;
        },
        readMeeting: async (meetingId) => {
          const result = await dispatchSync.call('readMeeting', { meetingId });
          return result.ok === true ? { ok: true, meeting: result.value?.meeting } : result;
        },
        checkMeetingParticipants: async (sessionIds) => {
          const result = await dispatchSync.call('checkMeetingParticipants', { sessionIds });
          return result.ok === true
            ? { ok: true, usable: result.value?.usable ?? [], blocked: result.value?.blocked ?? [] }
            : result;
        },
        startMeeting: async (request) => {
          const result = await dispatchSync.call('startMeeting', request);
          return result.ok === true ? { ok: true, meeting: result.value?.meeting } : result;
        },
        continueMeeting: async (meetingId) => {
          const result = await dispatchSync.call('continueMeeting', { meetingId });
          return result.ok === true ? { ok: true, meeting: result.value?.meeting } : result;
        },
        sayMeeting: async (meetingId, text) => {
          const result = await dispatchSync.call('sayMeeting', { meetingId, text });
          return result.ok === true ? { ok: true, meeting: result.value?.meeting } : result;
        },
        setAutoContinue: async (meetingId, autoContinue) => {
          const result = await dispatchSync.call('setAutoContinue', { meetingId, autoContinue });
          return result.ok === true ? { ok: true, meeting: result.value?.meeting } : result;
        },
        finishMeeting: async (meetingId) => {
          const result = await dispatchSync.call('finishMeeting', { meetingId });
          return result.ok === true ? { ok: true, meeting: result.value?.meeting } : result;
        },
        cancelMeeting: async (meetingId) => {
          const result = await dispatchSync.call('cancelMeeting', { meetingId });
          return result.ok === true ? { ok: true, meeting: result.value?.meeting } : result;
        },
        forgetMeeting: async (meetingId) => {
          const result = await dispatchSync.call('forgetMeeting', { meetingId });
          return result.ok === true ? { ok: true } : result;
        },
      };

      /**
       * 归一化目标墙的远端返回。
       *
       * @param result - `dispatchSync.call` 的返回，形如 `{ ok, value? }`。
       * @returns `{ ok:true, tree }` 或 `{ ok:false, reason }`。
       */
      function goalResult(result) {
        if (result === undefined || result === null) return { ok: false, reason: '目标墙服务没有响应' };
        if (result.ok !== true) return result;
        const value = result.value;
        if (value === null || value === undefined) return { ok: false, reason: '目标墙服务返回了空结果' };
        if (value.ok !== true) {
          return { ok: false, reason: typeof value.reason === 'string' ? value.reason : '目标墙操作失败' };
        }
        return { ok: true, tree: value.tree };
      }

      const graphActions = {
        meetingActions,
        /*
         * 目标墙：按工作区读写三级目标树。统一走 `dispatchSync.call`，
         * 复用同一套等待与 `{ ok, value }` 归一化，避免另起一套重试参数。
         */
        loadGoalWall: async (workspaceId) => {
          const result = await dispatchSync.call('readGoalWall');
          if (result.ok !== true) return result;
          const all = result.value?.workspaces;
          if (all === null || typeof all !== 'object' || Array.isArray(all)) return { ok: true, tree: undefined };
          return { ok: true, tree: all[workspaceId] };
        },
        /*
         * 远端返回要**拆两层**看。
         *
         * RPC 网关把服务方法的返回值包成 `{ ok: true, value: <返回值> }`，所以
         * 服务返回 `{ ok:false, reason }` 到这里是 `{ ok:true, value:{ ok:false } }`。
         * 只看外层 `result.ok` 会把每一次服务端校验都当成成功：界面显示已保存、
         * 编辑框被关掉，实际什么都没写，刷新后改动消失。
         */
        saveGoalWall: async (workspaceId, tree) => {
          const result = await dispatchSync.call('writeGoalWall', {
            workspaceId,
            total: tree?.total,
            phases: tree?.phases,
            /* 带版本：别的写入方（agent 的 goal_wall）改过时能被识别为冲突。 */
            baseRev: Number.isFinite(tree?.rev) ? tree.rev : undefined,
          });
          const unwrapped = goalResult(result);
          if (unwrapped.ok !== true && result?.value?.conflict === true) {
            return { ...unwrapped, conflict: true, tree: result.value.tree };
          }
          return unwrapped;
        },
        addGoalPhase: async (workspaceId, text) => {
          return goalResult(await dispatchSync.call('addGoalPhase', { workspaceId, text }));
        },
        addGoalTask: async (workspaceId, phaseId, text) => {
          return goalResult(await dispatchSync.call('addGoalTask', { workspaceId, phaseId, text }));
        },
        addEdge: (from, to) => graphStore.addEdge(from, to),
        removeEdge: (from, to) => graphStore.removeEdge(from, to),
        setNote: (from, to, note) => graphStore.setNote(from, to, note),
        syncBindings: (bindings, skipOwners) => dispatchSync.sync(bindings, skipOwners),

        /**
         * 改一张卡片的名称（= 改这个会话的标题）。
         *
         * 走平台**官方**的重命名路径：借一个会话引用，再调 `session.rename(title)`。
         * 这样做的三个理由：
         *   1. Host 会归一化标题（去首尾空白、限长），并把「用户显式命名」钉住，
         *      不让自动标题生成再把它覆盖掉；
         *   2. 成功后会写进 title 投影，会话列表自动刷新 —— 画布卡片、左侧选择器、
         *      平铺窗格的标题栏都会跟着变成新名字，插件不需要另写一套刷新逻辑；
         *   3. 失败（会话已删除、连接断了、旧部署没有重命名能力）会带着具体原因回来，
         *      界面可以原样显示，而不是静默吞掉。
         *
         * @param sessionId - 要改名的会话 id（画布卡片的 key）。
         * @param title - 新名称；两端空白会被去掉，空名称直接拒绝。
         * @returns `{ ok: true }` 或 `{ ok: false, reason }`。
         */
        renameSession: async (sessionId, title) => {
          if (typeof sessionId !== 'string' || sessionId === '') {
            return { ok: false, reason: t('graph.renameInvalid') };
          }
          const text = typeof title === 'string' ? title.trim() : '';
          if (text === '') return { ok: false, reason: t('graph.renameEmpty') };
          const sessions = ctx.sessions;
          if (sessions === undefined || sessions === null || typeof sessions.using !== 'function') {
            return { ok: false, reason: t('graph.renameUnavailable') };
          }
          /*
           * 未命名的**普通空白会话**不允许改名；**未命名员工**（目标）允许先起名。
           *
           * 普通空白会话的标题会被平台回退成目录名，改了也显示不出来，所以拦掉；
           * 目标员工是用户显式创建的对象，给它起名是有意义的动作。
           * 判定看会话列表里的 `title`，再用 `targetStore.isTarget` 区分两类空标题。
           */
          const list = sessions.list;
          const snapshot = list !== undefined && list !== null && typeof list.getSnapshot === 'function'
            ? list.getSnapshot()
            : undefined;
          const summary = snapshot === undefined || snapshot === null || snapshot.byId === undefined
            ? undefined
            : snapshot.byId[sessionId];
          if (summary === undefined) return { ok: false, reason: t('graph.renameInvalid') };
          if (typeof summary.title !== 'string' || summary.title === '') {
            if (!targetStore.isTarget(sessionId)) {
              return { ok: false, reason: t('graph.renameUntitled') };
            }
          }
          try {
            await sessions.using(sessionId, { source: mods.model.SESSION_SOURCE }, async (reference) => {
              const result = await reference.binding.session.rename(text);
              if (result === undefined || result === null || result.ok !== true) {
                const message = result === undefined || result === null ? undefined : result.error?.message;
                throw new Error(typeof message === 'string' && message !== '' ? message : 'rename failed');
              }
              return result;
            });
            return { ok: true };
          } catch (reason) {
            return { ok: false, reason: mods.presets.errorText(reason) };
          }
        },
        /**
         * 读一张卡片的「工作说明」。
         *
         * 说明保存在 Host 的 `pane_work_notes.json`，不是浏览器本地状态；
         * 打开弹层时按 session id 取一次，避免把全部说明都拉进界面。
         *
         * @param sessionId - 目标会话 id。
         * @returns `{ ok: true, text }` 或 `{ ok: false, reason }`。
         */
        readWorkNote: async (sessionId) => {
          if (typeof sessionId !== 'string' || sessionId === '') {
            return { ok: false, reason: t('graph.renameInvalid') };
          }
          const result = await dispatchSync.loadWorkNotes([sessionId]);
          if (result.ok !== true) return result;
          const text = result.notes === undefined || result.notes === null ? '' : result.notes[sessionId];
          return { ok: true, text: typeof text === 'string' ? text : '' };
        },
        /**
         * 保存一张卡片的工作说明。
         *
         * @param sessionId - 目标会话 id。
         * @param text - 工作说明正文；空串表示清空。
         * @returns `{ ok: true }` 或 `{ ok: false, reason }`。
         */
        saveWorkNote: (sessionId, text) => dispatchSync.saveWorkNote(sessionId, text),
        /**
         * 清空一张卡片的工作说明。
         *
         * @param sessionId - 目标会话 id。
         * @returns `{ ok: true }` 或 `{ ok: false, reason }`。
         */
        clearWorkNote: (sessionId) => dispatchSync.clearWorkNote(sessionId),
        /* 画布右侧两栏：便签墙与活动流。 */
        loadNotes: () => dispatchSync.loadNotes(),
        addNote: (text, color) => dispatchSync.addNote(text, color),
        updateNote: (id, patch) => dispatchSync.updateNote(id, patch),
        removeNote: (id) => dispatchSync.removeNote(id),
        readActivity: (since) => dispatchSync.readActivity(since),
      };

      return { loadSavedLayout, persistLayout, restorePersistedLayout, paneActions, graphActions };
    }

    return { createOps };
  },
});
