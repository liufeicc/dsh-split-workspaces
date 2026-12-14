/**
 * 平铺面板的「委派绑定」块：把设计模式里画出来的箭头同步给 Host。
 *
 * ## 它在整条链路里的位置
 *
 *   1. **画箭头** —— `client.graph.view.js`（设计模式画布）；
 *   2. **把箭头换算成绑定并发给 Host** —— 本文件；
 *   3. **真正投递、等待、取回复** —— Host 半边 `index.js` 的 `dispatch_task` 工具。
 *
 * 界面上没有任何「选择目标」的菜单了：**边就是选择**。这一层因此只剩两件事 ——
 * 挂载自己的远端命名空间，以及在边变化时把完整的一张表推上去。
 *
 * ## 为什么每次都推整张表
 *
 * 客户端是选择的唯一权威：用户删掉一条箭头，客户端立刻知道「某人的目标少了一个」；
 * 而 Host 如果只收到「删一条」的增量，就必须自己维护「哪条」的语义（箭头没有 id，
 * 谁来标识它？）。整表替换把这个问题从结构上消掉：Host 收到的就是当前的真相，
 * 收完直接覆盖。代价是每次改边都发一次，但边是人工一条条画的，这个频率可以忽略。
 *
 * ## 远端命名空间为什么是手写的
 *
 * 手写 bundle 不能 `import '@deepseek-ai/*'`（Node 会按软链的真实路径解析，而 dsh
 * 安装目录不在解析路径上），所以生成式 `TypertRemoteService` 通常会带的东西都得
 * 手工写：本文件的描述符 + 宿主侧的 `typertRemote` 绑定与原型方法标记。范式来自同
 * 仓库的 `dsh-session-delete` 与 `dsh-mcp-workspace-policy`。
 *
 * 两条客户端规则（照抄既有实现，别改）：
 *   - `ctx.remote.$mount` 要求每个输入 codec 都是 `strict`；
 *   - 客户端 Typert 注册表又要求 strict codec 同时暴露 `create()` schema 工厂，
 *     所以输入带一个「原样通过」的工厂。它不会被用来校验参数：参数原样送到宿主，
 *     由宿主方法自己检查输入。
 *
 * 加载方式：入口 `client.js` 用 `require.async('./client.dispatch.js')` 取得本块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.dispatch.js',
  factory() {
    /** 远端命名空间键（也是 Host 服务键）。 */
    /** 把任意抛出物转成一句人能读的话。 */
    function errorText(reason) {
      return reason instanceof Error ? reason.message : String(reason);
    }

    /**
     * 从远端结果里取出绑定表。
     *
     * 服务没挂上**不是故障**：那说明 Host 半边没加载（旧版本、或者被禁用），与
     * 「本来就没有分派功能」在界面上应当是同一种静默处理，因此单独用 `notMounted`
     * 理由区分开，不当作错误上报。
     *
     * @param service - 惰性取到的远端命名空间，可能仍是 undefined。
     * @returns `{ ok: true, byOwner }` 或 `{ ok: false, reason }`。
     */
    async function readBindings(service) {
      if (service === undefined || service === null) return { ok: false, reason: 'notMounted' };
      let result;
      try {
        result = await service.list({});
      } catch (reason) {
        return { ok: false, reason: errorText(reason) };
      }
      if (result === undefined || result === null) return { ok: false, reason: 'notMounted' };
      if (!result.ok) {
        const code = result.error === undefined || result.error === null ? undefined : result.error.code;
        if (code === 'gateway/invocation-unavailable') return { ok: false, reason: 'notMounted' };
        return { ok: false, reason: result.error === undefined || result.error === null ? 'list failed' : result.error.message };
      }
      const value = result.value === undefined || result.value === null ? {} : result.value;
      const rows = Array.isArray(value.targets) ? value.targets : [];
      const byOwner = new Map();
      for (const row of rows) {
        if (row === null || typeof row !== 'object') continue;
        if (typeof row.owner !== 'string' || row.owner === '') continue;
        const targets = [];
        for (const item of Array.isArray(row.items) ? row.items : []) {
          if (item === null || typeof item !== 'object') continue;
          if (typeof item.id !== 'string' || item.id === '') continue;
          const target = { id: item.id, label: typeof item.label === 'string' && item.label !== '' ? item.label : item.id };
          if (typeof item.note === 'string' && item.note !== '') target.note = item.note;
          targets.push(target);
        }
        if (targets.length > 0) {
          byOwner.set(row.owner, {
            label: typeof row.ownerLabel === 'string' && row.ownerLabel !== '' ? row.ownerLabel : row.owner,
            targets,
          });
        }
      }
      return { ok: true, byOwner };
    }

    /**
     * 把某个发起方的绑定集合整体写给宿主。
     * @param service - 远端命名空间。
     * @param owner - 发起方会话 id。
     * @param items - 目标数组 `[{ id, label }]`；空数组表示「这个人不再能派给谁」。
     * @returns `{ ok: true }` 或 `{ ok: false, reason }`。
     */
    async function writeBindings(service, owner, entry) {
      if (service === undefined || service === null) return { ok: false, reason: 'notMounted' };
      const targets = Array.isArray(entry) ? entry : (entry === undefined || entry === null ? [] : entry.targets ?? []);
      const ownerLabel = entry === undefined || entry === null || Array.isArray(entry) ? undefined : entry.label;
      // 说明要原样送上去：Host 用它生成目标会话工具里的分工说明。
      let result;
      try {
        result = await service.set({ owner, ownerLabel, targets });
      } catch (reason) {
        return { ok: false, reason: errorText(reason) };
      }
      if (result === undefined || result === null) return { ok: false, reason: 'notMounted' };
      if (result.ok) return { ok: true };
      return { ok: false, reason: result.error === undefined || result.error === null ? 'set failed' : result.error.message };
    }

    /**
     * 取一次派单视觉事件。
     *
     * 只给平铺面板播放光点用，失败一律静默返回空增量：老 Host 没有这个方法、
     * 网络抖动、面板关闭时都不该影响绑定同步或界面。
     *
     * @param getService - 惰性解析远端命名空间的函数。
     * @param since - 上次拿到的水位（`latest`）；首次传 null。
     * @returns `{ ok, events, latest }`。
     */
    async function pullDispatchVisual(getService, since, waitForService) {
      const from = Number.isFinite(Number(since)) ? Number(since) : 0;
      let service;
      try {
        service = typeof waitForService === 'function'
          ? await waitForService(getService)
          : getService();
      } catch {
        service = undefined;
      }
      if (service === undefined || service === null) return { ok: false, events: [], latest: from };
      try {
        const result = await service.pullVisual({ since: from });
        if (result === undefined || result === null || !result.ok) return { ok: false, events: [], latest: from };
        const value = result.value === undefined || result.value === null ? {} : result.value;
        const events = Array.isArray(value.events) ? value.events : [];
        const latest = Number.isFinite(Number(value.latest)) ? Number(value.latest) : from;
        return { ok: true, events, latest };
      } catch {
        return { ok: false, events: [], latest: from };
      }
    }

    /**
     * 读一次任务分派卡片的实时状态（目标阶段 + 待审核计数）。
     *
     * 静默降级：老 Host 没有 `readStates`、远端没挂上、网络抖动，都返回空对象，
     * 卡片退回只显示会话自己的 running 状态，不影响任何派单逻辑。
     *
     * @param getService - 惰性解析远端命名空间的函数。
     * @param sessionIds - 要查询的会话 id 数组（会上限截断）。
     * @returns `{ [sessionId]: { goal, terminal, reviewOwned, reviewWaiting } }`。
     */
    async function readDispatchStates(getService, sessionIds, waitForService) {
      const ids = Array.isArray(sessionIds)
        ? sessionIds.filter((id) => typeof id === 'string' && id !== '').slice(0, 200)
        : [];
      if (ids.length === 0) return {};
      let service;
      try {
        /*
         * `waitForService` 由入口注入：拆出 client.shared.js 后这里曾经直接引用
         * 一个不存在的标识符，异常被 catch 吞掉，卡片状态就一直「未就绪」。
         * 没传时退化为一次同步取值，至少让测试替身/旧调用能工作。
         */
        service = typeof waitForService === 'function'
          ? await waitForService(getService)
          : getService();
      } catch {
        service = undefined;
      }
      if (service === undefined || service === null) {
        console.warn('[split-workspaces] readStates 跳过：远端命名空间未就绪');
        return {};
      }
      try {
        const result = await service.readStates({ sessionIds: ids });
        if (result === undefined || result === null || !result.ok) {
          /*
           * 这里以前静默返回空对象，真机上卡片状态整块消失时没有留下任何线索。
           * 只打印原因、不打印 sessionIds（可能有几十条，且属于用户数据）。
           */
          const reason = result?.error?.message ?? result?.reason ?? 'unknown';
          console.warn('[split-workspaces] readStates 失败：', reason, '（' + String(ids.length) + ' 个会话）');
          return {};
        }
        const value = result.value === undefined || result.value === null ? {} : result.value;
        const states = value.states;
        if (states === null || typeof states !== 'object' || Array.isArray(states)) {
          console.warn('[split-workspaces] readStates 返回了非对象 states');
          return {};
        }
        return states;
      } catch (reason) {
        console.warn('[split-workspaces] readStates 抛错：', reason);
        return {};
      }
    }

    /**
     * 绑定同步器。
     *
     * 只保留**上一次成功推上去的那张表**，用它和这次算出来的表做差：没变的发起方一个
     * 请求都不发（画一条边只该产生一两个来回，而不是整表重发）。这既省往返，也让
     * 「Host 挂掉后疯狂重试」不会把连接打满。
     *
     * @param getService - 惰性解析远端命名空间的函数。
     * @param waitForService - 「等远端挂载」的共享实现（来自 `client.shared.js`）。
     *   由入口注入而不是在本块里再写一份：绑定、便签、活动流、卡片状态四条路
     *   用的是同一套等待语义，超时长度不一致会制造很难复现的竞态。
     * @returns `{ getSnapshot, subscribe, load, sync }`。
     */
    function createDispatchSync(getService, waitForService) {
      /**
       * 便签三个写操作共用一段「等挂载 → 调用 → 拆结果」的流程。
       *
       * @param method - `addNote` / `updateNote` / `removeNote`。
       * @param request - 发给 Host 的参数。
       * @returns `{ ok: true, note? }` 或 `{ ok: false, reason }`。
       */
      /**
       * 只读类方法的通用调用：等挂载 → 调用 → 拆 `{ ok, value }`。
       *
       * @param method - 宿主服务上的方法名。
       * @param request - 参数对象。
       * @returns `{ ok: true, value }` 或 `{ ok: false, reason }`。
       */
      async function callDirect(method, request) {
        let service;
        try {
          service = await waitForService(getService);
        } catch (reason) {
          return { ok: false, reason: errorText(reason) };
        }
        if (service === undefined || service === null) return { ok: false, reason: 'notMounted' };
        try {
          /*
           * 无参远程方法（`descriptorNoArgs` 声明 `parameters: []`）必须真的一参不传：
           * 传 `{}` 会被网关判成 1 个实参并拒绝（readGoalWall 就踩过）。
           */
          const result = request === undefined
            ? await service[method]()
            : await service[method](request);
          if (result === undefined || result === null) return { ok: false, reason: 'notMounted' };
          if (!result.ok) {
            return { ok: false, reason: result.error === undefined || result.error === null ? method + ' failed' : result.error.message };
          }
          return { ok: true, value: result.value };
        } catch (reason) {
          return { ok: false, reason: errorText(reason) };
        }
      }

      async function callNote(method, request) {
        let service;
        try {
          service = await waitForService(getService);
        } catch (reason) {
          return { ok: false, reason: errorText(reason) };
        }
        if (service === undefined || service === null) return { ok: false, reason: 'notMounted' };
        try {
          const result = await service[method](request);
          if (result === undefined || result === null) return { ok: false, reason: 'notMounted' };
          if (!result.ok) {
            return { ok: false, reason: result.error === undefined || result.error === null ? method + ' failed' : result.error.message };
          }
          const value = result.value === undefined || result.value === null ? {} : result.value;
          return { ok: true, note: value.note };
        } catch (reason) {
          return { ok: false, reason: errorText(reason) };
        }
      }

      /** 状态只用于界面提示：`idle` / `loading` / `ready` / `unavailable` / `error`。 */
      let snapshot = { status: 'idle', error: null };
      const listeners = new Set();
      /** 上一次**成功**推上去的绑定表；失败时不更新，于是下次还会重试。 */
      let lastSent = new Map();
      /** 串行化：两次改动靠得近时，后一次必须等前一次落定再读 `lastSent`。 */
      let queue = Promise.resolve();
      /**
       * 最近一次视图交给我们的「期望表」。
       *
       * 为什么必须记着它：`load()` 是异步的，而视图的同步效果可能在它之前就跑过一次
       * （那时 `lastSent` 还是空，于是什么都没发）。等 `load()` 把 Host 的旧绑定读进
       * `lastSent` 之后，必须**拿这份期望表再算一次差**，否则 Host 上那些「页面里已经
       * 没有对应箭头」的残留绑定永远清不掉 —— 用户看到的就是「刷新之后箭头没了，
       * 但工具还在往老会话派活」。
       */
      let desired = new Map();
      /**
       * 首次读取是否已经完成。
       *
       * 必须等它才能推：页面刚挂载时视图的绑定表还是空的，此时推上去会把 Host 里
       * **上次保存的树**整张清掉 —— 用户刷新一次页面就丢了全部箭头。
       */
      let ready = false;
      /** 本轮要跳过的发起方（有目标解析不到）。 */
      let skipped = new Set();
      const publish = (next) => {
        /*
         * 内容没变就不发新快照。
         *
         * 同步器在每次「绑定表重算」时都会被调一次，而 `useSyncExternalStore` 是按
         * **对象引用**判断变化的 —— 每次都换一个新对象，整块棋盘就会跟着白重渲染一遍。
         */
        if (snapshot.status === next.status && snapshot.error === next.error) return;
        snapshot = next;
        for (const listener of [...listeners]) listener();
      };
      return {
        getSnapshot: () => snapshot,
        subscribe: (listener) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },

        /**
         * 读一次 Host 当前的绑定表。
         *
         * 返回值是**关键**：调用方拿它重建画布上的箭头（见 `client.view.js` 的采纳逻辑）。
         * 这里刻意**不自己 push** —— 因为「谁重建箭头」必须发生在调用方那边：本模块不
         * 认识图，它只认识绑定。
         *
         * @returns 成功时是 `Map<ownerId, { label, targets }>`；失败时 undefined。
         */
        async load() {
          if (snapshot.status !== 'loading') publish({ status: 'loading', error: null });
          /*
           * `getService()` 本身也可能抛（远端注册表还没就绪时）。它抛在 try 之外的话，
           * `load()` 会直接 reject —— 而调用方（视图的 effect）只 catch 不处理，于是
           * 「读一次」这件事就悄悄没发生过，后续同步却以为自己 ready 了。
           */
          let read;
          try {
            read = await readBindings(await waitForService(getService));
          } catch (reason) {
            read = { ok: false, reason: errorText(reason) };
          }
          if (!read.ok) {
            const notMounted = read.reason === 'notMounted';
            /*
             * 读失败**不置 ready**。
             *
             * 置了会出两件事：一是同步器以为自己知道「已经推过什么」，二是视图拿不到
             * 绑定表、也就恢复不出箭头 —— 而 Host 上其实存着用户画好的树。保持未就绪，
             * 调用方（视图）可以重试；重试期间也不会把空表推上去把存好的树清掉。
             */
            publish({ status: notMounted ? 'unavailable' : 'error', error: notMounted ? null : read.reason });
            return undefined;
          }
          lastSent = read.byOwner;
          ready = true;
          publish({ status: 'ready', error: null });
          return read.byOwner;
        },

        /**
         * 把一张完整的绑定表推上去。
         *
         * 差异的两个方向都要处理：新增/变更的发起方发一次 `set`；**从表里消失的**
         * 发起方也要发一次空集合 —— 否则用户删光某人的箭头之后，Host 那边还留着他
         * 原来的目标，「删了没效果」就是这么来的。
         *
         * @param desired - `Map<ownerSessionId, Array<{ id, label }>>`。
         * @returns `{ ok, error }`；`ok` 为真表示这一次已经和 Host 一致。
         */
        sync(next, skipOwners) {
          desired = next;
          /*
           * 这些发起方有目标解析不到（指向已删除的会话），本轮跳过：
           * 推上去的目标集合会比 Host 上的小，Host 会以为用户删了那些目标。
           * 保持原样，等用户把那几条失效边清掉再同步。
           */
          skipped = skipOwners instanceof Set ? skipOwners : new Set();
          // 首次读取还没回来：先记下期望，等 `load()` 完成后由它那一轮接手（见 `ready`）。
          if (!ready) return Promise.resolve({ ok: true, deferred: true });
          /*
           * 队列必须**抗一次异常**。
           *
           * `queue = queue.then(fn)` 这种写法有个隐蔽的后果：只要 `fn` 抛过一次，
           * `queue` 就永久变成 rejected，之后每一次 `.then(fn)` 都会跳过 `fn` 直接把
           * 拒绝传下去 —— 于是「画箭头不再生效」，而且没有任何可见报错。
           * 所以在链尾接一个 catch 把链路复位，并把这次失败当成普通返回值。
           */
          const run = async () => {
            const service = getService();
            if (service === undefined || service === null) {
              publish({ status: 'unavailable', error: null });
              return { ok: false, error: null };
            }
            const wantedTable = desired;
            const owners = new Set([...wantedTable.keys(), ...lastSent.keys()]);
            let failure = null;
            /* 绑定项现在是 `{ label, targets }`；比较只看目标集合，名字变了不算变化。 */
            const listOf = (entry) => (Array.isArray(entry)
              ? entry
              : (entry === undefined || entry === null ? [] : entry.targets ?? []));
            for (const owner of owners) {
              if (skipped.has(owner)) continue;
              const wanted = wantedTable.get(owner);
              const current = lastSent.get(owner);
              const wantedList = listOf(wanted);
              const currentList = listOf(current);
              /*
               * 比较的签名必须**带上说明**。
               *
               * 只比 id 的话，「只改了说明、没改目标」会被判定成没变化而不推送 ——
               * 用户在箭头上写完分工说明、Host 那边却永远是旧的（或者干脆没有）。
               */
              const signature = (list) => list
                .map((item) => item.id + '\u0001' + (item.note ?? ''))
                .sort()
                .join('\u0000');
              if (signature(wantedList) === signature(currentList)) continue;
              const written = await writeBindings(service, owner, wanted);
              if (!written.ok) {
                if (written.reason === 'notMounted') {
                  publish({ status: 'unavailable', error: null });
                  return { ok: false, error: null };
                }
                failure = written.reason;
                break;
              }
              if (wantedList.length === 0) lastSent.delete(owner);
              else lastSent.set(owner, wanted);
            }
            publish(failure === null ? { status: 'ready', error: null } : { status: 'error', error: failure });
            return { ok: failure === null, error: failure };
          };
          queue = queue.then(run).catch((reason) => {
            const message = errorText(reason);
            publish({ status: 'error', error: message });
            return { ok: false, error: message };
          });
          return queue;
        },

        async loadTargets() {
          let service;
          try {
            service = await waitForService(getService, 6, 100);
          } catch {
            return undefined;
          }
          if (service === undefined || service === null) return undefined;
          try {
            const result = await service.listTargets({});
            if (result === undefined || result === null) return undefined;
            if (!result.ok) return undefined;
            const value = result.value === undefined || result.value === null ? {} : result.value;
            return Array.isArray(value.targets) ? value.targets : [];
          } catch {
            return undefined;
          }
        },

        /**
         * 登记一个派单目标（Host 落盘）。
         *
         * @param sessionId - 目标会话 id。
         * @param workspaceId - 所属工作区 id。
         * @returns `{ ok, reason? }`。
         */
        async addTarget(sessionId, workspaceId) {
          let service;
          try {
            service = await waitForService(getService);
          } catch (reason) {
            return { ok: false, reason: errorText(reason) };
          }
          if (service === undefined || service === null) return { ok: false, reason: 'notMounted' };
          try {
            const result = await service.addTarget({ sessionId, workspaceId });
            if (result === undefined || result === null) return { ok: false, reason: 'notMounted' };
            if (!result.ok) {
              const message = result.error === undefined || result.error === null ? 'addTarget failed' : result.error.message;
              return { ok: false, reason: message };
            }
            return { ok: true };
          } catch (reason) {
            return { ok: false, reason: errorText(reason) };
          }
        },

        /**
         * 删除一个派单目标记录（只删记录，不删会话）。
         *
         * @param sessionId - 目标会话 id。
         * @returns `{ ok, reason? }`。
         */
        async removeTarget(sessionId) {
          let service;
          try {
            service = await waitForService(getService);
          } catch (reason) {
            return { ok: false, reason: errorText(reason) };
          }
          if (service === undefined || service === null) return { ok: false, reason: 'notMounted' };
          try {
            const result = await service.removeTarget({ sessionId });
            if (result === undefined || result === null) return { ok: false, reason: 'notMounted' };
            if (!result.ok) {
              const message = result.error === undefined || result.error === null ? 'removeTarget failed' : result.error.message;
              return { ok: false, reason: message };
            }
            return { ok: true };
          } catch (reason) {
            return { ok: false, reason: errorText(reason) };
          }
        },



        /**
         * 通用远程调用：给不常驻本块的领域方法（如目标墙）复用同一套
         * 「等服务 → 调方法 → 归一化 `{ ok, value }`」逻辑，避免每个领域
         * 都自己再写一遍重试与错误转换。
         *
         * @param method - 远程命名空间上的方法名。
         * @param request - 请求体；无参方法传 `{}`。
         * @returns `{ ok: true, value }` 或 `{ ok: false, reason }`。
         */
        call(method, request) {
          return callDirect(method, request);
        },

        /**
         * 读便签墙。
         *
         * @returns `{ ok: true, notes }` 或 `{ ok: false, reason }`。
         */
        async loadNotes() {
          let service;
          try {
            service = await waitForService(getService);
          } catch (reason) {
            return { ok: false, reason: errorText(reason) };
          }
          if (service === undefined || service === null) return { ok: false, reason: 'notMounted' };
          try {
            const result = await service.listNotes();
            if (result === undefined || result === null) return { ok: false, reason: 'notMounted' };
            if (!result.ok) {
              return { ok: false, reason: result.error === undefined || result.error === null ? 'listNotes failed' : result.error.message };
            }
            const value = result.value === undefined || result.value === null ? {} : result.value;
            return { ok: true, notes: Array.isArray(value.notes) ? value.notes : [] };
          } catch (reason) {
            return { ok: false, reason: errorText(reason) };
          }
        },

        /**
         * 新建便签。
         *
         * @param text - 正文。
         * @param color - 颜色键。
         * @returns `{ ok, note?, reason? }`。
         */
        async addNote(text, color) {
          return callNote('addNote', { text, color });
        },

        /**
         * 修改便签。
         *
         * @param id - 便签 id。
         * @param patch - `{ text?, color? }`。
         * @returns `{ ok, note?, reason? }`。
         */
        async updateNote(id, patch) {
          return callNote('updateNote', { id, ...patch });
        },

        /**
         * 删除便签。
         *
         * @param id - 便签 id。
         * @returns `{ ok, reason? }`。
         */
        async removeNote(id) {
          return callNote('removeNote', { id });
        },

        /**
         * 取活动流增量。
         *
         * @param since - 已取到的最大 seq。
         * @returns `{ ok: true, events, latest }` 或 `{ ok: false, reason }`。
         */
        async readActivity(since) {
          let service;
          try {
            service = await waitForService(getService);
          } catch (reason) {
            return { ok: false, reason: errorText(reason) };
          }
          if (service === undefined || service === null) return { ok: false, reason: 'notMounted' };
          try {
            const result = await service.readActivity({ since });
            if (result === undefined || result === null) return { ok: false, reason: 'notMounted' };
            if (!result.ok) {
              return { ok: false, reason: result.error === undefined || result.error === null ? 'readActivity failed' : result.error.message };
            }
            const value = result.value === undefined || result.value === null ? {} : result.value;
            return {
              ok: true,
              events: Array.isArray(value.events) ? value.events : [],
              latest: Number.isFinite(value.latest) ? value.latest : 0,
            };
          } catch (reason) {
            return { ok: false, reason: errorText(reason) };
          }
        },

        async loadWorkNotes(sessionIds) {
          let service;
          try {
            service = await waitForService(getService);
          } catch (reason) {
            return { ok: false, reason: errorText(reason) };
          }
          if (service === undefined || service === null) return { ok: false, reason: 'notMounted' };
          try {
            const result = await service.readWorkNotes({ sessionIds });
            if (result === undefined || result === null) return { ok: false, reason: 'notMounted' };
            if (!result.ok) {
              return { ok: false, reason: result.error === undefined || result.error === null ? 'readWorkNotes failed' : result.error.message };
            }
            const value = result.value === undefined || result.value === null ? {} : result.value;
            return { ok: true, notes: value.notes === undefined || value.notes === null ? {} : value.notes };
          } catch (reason) {
            return { ok: false, reason: errorText(reason) };
          }
        },

        /**
         * 保存一张卡片的工作说明。
         *
         * @param sessionId - 目标会话 id。
         * @param text - 工作说明正文。
         * @returns `{ ok, reason? }`。
         */
        async saveWorkNote(sessionId, text) {
          let service;
          try {
            service = await waitForService(getService);
          } catch (reason) {
            return { ok: false, reason: errorText(reason) };
          }
          if (service === undefined || service === null) return { ok: false, reason: 'notMounted' };
          try {
            const result = await service.setWorkNote({ sessionId, text });
            if (result === undefined || result === null) return { ok: false, reason: 'notMounted' };
            if (!result.ok) {
              return { ok: false, reason: result.error === undefined || result.error === null ? 'setWorkNote failed' : result.error.message };
            }
            return { ok: true };
          } catch (reason) {
            return { ok: false, reason: errorText(reason) };
          }
        },

        /**
         * 清空一张卡片的工作说明。
         *
         * @param sessionId - 目标会话 id。
         * @returns `{ ok, reason? }`。
         */
        async clearWorkNote(sessionId) {
          let service;
          try {
            service = await waitForService(getService);
          } catch (reason) {
            return { ok: false, reason: errorText(reason) };
          }
          if (service === undefined || service === null) return { ok: false, reason: 'notMounted' };
          try {
            const result = await service.removeWorkNote({ sessionId });
            if (result === undefined || result === null) return { ok: false, reason: 'notMounted' };
            if (!result.ok) {
              return { ok: false, reason: result.error === undefined || result.error === null ? 'removeWorkNote failed' : result.error.message };
            }
            return { ok: true };
          } catch (reason) {
            return { ok: false, reason: errorText(reason) };
          }
        },

        async loadLayout() {
          let service;
          try {
            service = await waitForService(getService, 6, 100);
          } catch {
            return undefined;
          }
          if (service === undefined || service === null) return undefined;
          try {
            const result = await service.readLayout({});
            if (result === undefined || result === null) return undefined;
            if (!result.ok) {
              const code = result.error === undefined || result.error === null ? undefined : result.error.code;
              // 老版本 Host 没有布局方法：当作“没有保存过”，让界面回到默认播种，
              // 不要每 300ms 重试到超时。
              if (code === 'gateway/invocation-unavailable') return null;
              return undefined;
            }
            return result.value ?? null;
          } catch {
            return undefined;
          }
        },

        /**
         * 把布局写到 Host。
         *
         * @param {object} payload - 客户端保存结构。
         * @returns {{ok: boolean, reason?: string}}
         */
        async saveLayout(payload) {
          let service;
          try {
            service = await waitForService(getService);
          } catch (reason) {
            return { ok: false, reason: errorText(reason) };
          }
          if (service === undefined || service === null) return { ok: false, reason: 'notMounted' };
          try {
            const result = await service.writeLayout({ layout: payload });
            if (result === undefined || result === null) return { ok: false, reason: 'notMounted' };
            if (!result.ok) {
              return { ok: false, reason: result.error === undefined || result.error === null ? 'writeLayout failed' : result.error.message };
            }
            // Host 方法没有抛错、远程 result.ok 为真，就已经完成落盘。
            // 不再额外要求 value 必须是某个具体形状：Typert 的 src-json 对原始
            // 布尔值/对象包装的返回不完全一致，按 value 判断会把已经写成功的保存
            // 误报成失败。
            return { ok: true };
          } catch (reason) {
            return { ok: false, reason: errorText(reason) };
          }
        },
      };
    }

    return {
      errorText,
      readBindings,
      writeBindings,
      pullDispatchVisual,
      readDispatchStates,
      createDispatchSync,
    };
  },
});