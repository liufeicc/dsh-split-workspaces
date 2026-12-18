/**
 * 画布右侧「目标墙」：总目标 → 阶段目标 → 执行目标。
 * 阶段手风琴折叠，标题右侧显示五种状态的任务数量；执行目标默认折叠。
 * 阶段卡片内、负责人下面是「验收」：一段验收描述 + 验收负责人。
 * 执行目标五种状态，点击状态图标循环切换；删除阶段/目标都要二次确认。
 *
 * 展示组件（编辑弹框 / 删除确认 / 验收块）由 `client.graph.goalwall.parts.js`
 * 提供、在入口 `client.js` 组装时传入 —— 包内代码块之间不能互相 require。
 *
 * 加载方式：入口 `client.js` 用 `require.async('./client.graph.goalwall.js')`。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.graph.goalwall.js',
  factory(require) {
    const React = require('react');
    const { memo, useCallback, useEffect, useRef, useState } = React;
    const h = React.createElement;

    /** 状态展示顺序：点击一次切到下一个；统计也按这个顺序排列。 */
    const STATUS_CYCLE = Object.freeze({ todo: 'doing', doing: 'done', done: 'settled', settled: 'closed', closed: 'todo' });
    const STATUS_ORDER = Object.freeze(['todo', 'doing', 'done', 'settled', 'closed']);

    /**
     * 创建目标墙组件。
     *
     * @param parts - 展示组件：`{ GoalEditor, DeleteConfirm, GoalAcceptance }`，
     *   由入口从 `client.graph.goalwall.parts.js` 传入。
     * @returns 目标墙组件（props 与原签名一致）。
     */
    function createGoalWall(parts) {
      const { GoalEditor, DeleteConfirm, GoalAcceptance, withAcceptanceText, withAcceptanceOwner } = parts;
    /**
     * 目标墙面板。
     *
     * @param props.actions - 目标墙动作（loadGoalWall / saveGoalWall / addGoalPhase / addGoalTask）。
     * @param props.workspaceId - 当前画布所属工作区。
     * @param props.t - 文案函数。
     * @param props.css / props.cx - class 名。
     * @returns React 元素。
     */
    const GoalWall = memo(function GoalWall(props) {
      const { actions, t, css, cx, workspaceId, workspaceOptions, workspaceSessions } = props;
      /**
       * 取正文的第一行，用作卡片标题。
       *
       * 剥掉 Markdown 标记（`#`、`**`、反引号、链接）再看：卡片是标题栏，
       * 不是正文预览，带一堆语法符号反而看不清。原来的实现在
       * `client.graph.markdown.js` 里，那个块随「卡片不显示正文」一起删了，
       * 这里保留等价逻辑。
       */
      const firstLineOf = (text) => {
        const line = String(text ?? '').split('\n').find((row) => row.trim() !== '') ?? '';
        return line
          .replace(/^#{1,4}\s+/, '')
          .replace(/\*\*(.+?)\*\*/g, '$1')
          .replace(/\*(.+?)\*/g, '$1')
          .replace(/`(.+?)`/g, '$1')
          .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
          .trim();
      };
      /*
       * 目标墙当前显示哪个工作区。默认跟随画布所属工作区，但用户可以用
       * 头部下拉切到别的 —— 目标墙是全工作区共用的面板，不该被画布锁死。
       */
      const [activeWorkspace, setActiveWorkspace] = useState(workspaceId);
      /**
       * 当前工作区的同步副本。
       *
       * 异步写返回时必须确认「发起时的工作区」还是当前这个：A 的保存还在飞时
       * 用户切到 B，若把 A 的响应装进面板，下一次编辑就会把 A 的树写进 B。
       */
      const activeWorkspaceRef = useRef(workspaceId);
      const [tree, setTree] = useState(null);
      /**
       * 最新树的同步副本。
       *
       * 状态变量在同一个事件循环里不会立刻更新，所以「连点两次状态图标」时
       * 第二次读到的是旧树，算出来的新树会把第一次的结果盖掉 —— 表现为
       * 点两下只前进一步。计算前一律读这个 ref。
       */
      const treeRef = useRef(null);
      /**
       * 写树：state 与 ref 一起更新。
       *
       * 只 setTree 的话 ref 会落后一帧，紧随其后的计算仍会读到旧树。
       */
      const applyTree = useCallback((next) => {
        treeRef.current = next;
        setTree(next);
      }, []);
      /**
       * 写队列：所有整树写都串到这条链上。
       *
       * 不串行的话，两个请求并发写入，后到的响应会把先到的覆盖掉。
       * 链尾接 catch 复位，避免一次失败让后续写全部跳过。
       */
      const saveQueue = useRef(Promise.resolve());
      const [failure, setFailure] = useState('');
      /**
       * 大编辑弹框：`{ kind: 'total' | 'phase', phaseId?, title, value }`。
       *
       * 总目标和阶段目标内容长，统一走弹框；执行目标仍用行内输入。
       */
      const [editor, setEditor] = useState(null);
      /**
       * 正在编辑负责人的阶段 id；空串表示都不在编辑态。
       *
       * 负责人平时只显示名字，点齿轮才切成下拉。
       */
      const [ownerEditing, setOwnerEditing] = useState('');
      /**
       * 正在编辑验收负责人的阶段 id；空串表示都不在编辑态。
       *
       * 与阶段负责人分开一份状态：同一张卡片里两行负责人可以各自展开，
       * 但用不同 key（阶段 id 相同），若共用状态会一起被打开。
       */
      const [acceptanceOwnerEditing, setAcceptanceOwnerEditing] = useState('');
      /** 展开的阶段 id 集合：默认只展开第一个。 */
      const [expanded, setExpanded] = useState(() => new Set());
      /** 阶段目标的显示顺序；默认倒序，点击排序按钮后切换。 */
      const [phaseOrder, setPhaseOrder] = useState('desc');
      /** 待确认删除：`{ kind, phaseId?, taskId? }`。 */
      const [pendingDelete, setPendingDelete] = useState(null);
      const [busy, setBusy] = useState(false);

      /*
       * `actions` / `t` 每次父组件重渲染都可能换新引用（拖动窗格、改布局都会），
       * 如果把它们写进 effect 依赖，每拖一下就会重新拉一次目标树、并因为
       * `setTree(null)` 闪回「正在读取目标」。这里用 ref 保存最新引用，
       * effect 只跟 `workspaceId` 走：只有真的换工作区才重读。
       */
      const actionsRef = useRef(actions);
      actionsRef.current = actions;
      const tRef = useRef(t);
      tRef.current = t;

      /* 画布所属工作区变了 → 下拉回到那一项。 */
      useEffect(() => {
        setActiveWorkspace(workspaceId);
        activeWorkspaceRef.current = workspaceId;
      }, [workspaceId]);

      /**
       * 读一次目标树。
       *
       * **切换工作区时必须先清空 tree**：否则新工作区的数据还没回来时，界面上
       * 显示的还是上一个工作区的树，此时任何编辑都会把「新工作区 id + 旧树内容」
       * 写回去，两个工作区的目标就串了（这个 bug 真实发生过）。
       *
       * 清空后 `tree === null` 会走加载态，编辑入口不存在，天然安全。
       */
      useEffect(() => {
        let alive = true;
        applyTree(null);
        setExpanded(new Set());
        setOwnerEditing('');
        setAcceptanceOwnerEditing('');
        void Promise.resolve(actionsRef.current.loadGoalWall?.(activeWorkspace))
          .then((result) => {
            if (!alive) return;
            if (result !== undefined && result !== null && result.ok === true) {
              applyTree(result.tree ?? { total: { text: '', updatedAt: 0 }, phases: [] });
              /* 默认展开第一个阶段。 */
              const first = result.tree?.phases?.[0]?.id;
              setExpanded(first === undefined ? new Set() : new Set([first]));
              setFailure('');
            } else {
              setFailure(typeof result?.reason === 'string' ? result.reason : tRef.current('graph.goals.loadFailed'));
            }
          })
          .catch((reason) => {
            if (alive) setFailure(reason instanceof Error ? reason.message : tRef.current('graph.goals.loadFailed'));
          });
        /* 轮询远端变化：agent 的 goal_wall 写入不经过本面板，界面靠 rev 跟上。 */
        const timer = setInterval(() => void Promise.resolve(actionsRef.current.loadGoalWall?.(activeWorkspace)).then((result) => {
          if (!alive || result?.ok !== true || result.tree === undefined || result.tree === null) return;
          const localRev = Number.isFinite(treeRef.current?.rev) ? treeRef.current.rev : -1;
          if ((Number.isFinite(result.tree.rev) ? result.tree.rev : 0) > localRev) applyTree(result.tree);
        }), 800);
        return () => { alive = false; clearInterval(timer); };
      }, [activeWorkspace]);

      /**
       * 保存整棵树。
       *
       * @param next - 新树。
       * @returns 是否成功。
       */
      const persist = useCallback((next) => {
        /*
         * 排队执行：同一时刻只有一个整树写在飞。
         *
         * 用户连点状态图标时，第二次计算必须基于「第一次的结果」，否则两棵树
         * 各带着自己的快照并发上传，后到的会把先到的盖掉。
         */
        const run = async () => {
          /*
           * 记下发起时的工作区：响应回来时面板可能已经切走了，那种情况下
           * 结果属于旧工作区，不能装进当前面板。
           */
          const target = activeWorkspace;
          setBusy(true);
          const result = await actionsRef.current.saveGoalWall?.(target, next);
          setBusy(false);
          if (result === undefined || result === null || result.ok !== true) {
            if (activeWorkspaceRef.current !== target) return false;
            /*
             * 冲突说明别的写入方（agent 的 goal_wall、另一个标签页）已经改过。
             * 用服务端的最新树刷新面板，避免用户继续基于过期快照操作。
             */
            if (result?.conflict === true && result.tree !== undefined) {
              applyTree(result.tree);
              setFailure(tRef.current('graph.goals.conflict'));
              return false;
            }
            setFailure(typeof result?.reason === 'string' ? result.reason : tRef.current('graph.goals.saveFailed'));
            return false;
          }
          /* 面板已经切到别的工作区：这次结果不属于它，直接丢弃。 */
          if (activeWorkspaceRef.current !== target) return false;
          const saved = result.tree ?? next;
          applyTree(saved);
          setFailure('');
          return true;
        };
        const chained = saveQueue.current.then(run).catch(() => false);
        saveQueue.current = chained.catch(() => undefined);
        return chained;
        /*
         * 依赖必须是 activeWorkspace 而不是 workspaceId：函数体里写的是
         * activeWorkspace，依赖写错会让闭包一直指向切换前的旧值，
         * 于是「切到新工作区后保存」写回的还是旧工作区。
         */
      }, [activeWorkspace, applyTree]);

      /** 当前工作区可选的负责人会话。 */
      const ownerRows = workspaceSessions instanceof Map
        ? (workspaceSessions.get(activeWorkspace) ?? [])
        : [];

      /**
       * 给阶段设置 / 清除负责人。
       *
       * @param phaseId - 阶段 id。
       * @param ownerId - 会话 id；空串表示清除。
       * @param ownerLabel - 会话标题（只用于让模型看得懂是谁，不参与判断）。
       */
      const persistOwner = useCallback(async (phaseId, ownerId, ownerLabel) => {
        /* 读 ref 而不是 state：连点两次时 state 还是旧值。 */
        const base = treeRef.current ?? { total: { text: '', updatedAt: 0 }, phases: [] };
        await persist({
          ...base,
          phases: base.phases.map((phase) => (phase.id === phaseId
            ? { ...phase, ownerId, ownerLabel, updatedAt: Date.now() }
            : phase)),
        });
      }, [persist]);

      /**
       * 给阶段的验收指定 / 清除负责人。
       *
       * 与阶段负责人同一套交互与存储方式；验收对象始终存在，这里只改
       * 它的负责人字段，验收正文和 updatedAt 一起保留。
       *
       * @param phaseId - 阶段 id。
       * @param ownerId - 会话 id；空串表示清除。
       * @param ownerLabel - 会话标题（只用于显示与让模型看懂，不参与判断）。
       */
      const persistAcceptanceOwner = useCallback(async (phaseId, ownerId, ownerLabel) => {
        /* 读 ref 而不是 state：连点两次时 state 还是旧值。 */
        const base = treeRef.current ?? { total: { text: '', updatedAt: 0 }, phases: [] };
        await persist(withAcceptanceOwner(base, phaseId, ownerId, ownerLabel, Date.now()));
      }, [persist]);

      /**
       * 改阶段的验收正文（怎么验收这个阶段）。
       *
       * 允许清空：清空只表示「还没写验收」，不代表删除阶段；这一点与
       * 阶段正文/执行目标正文不同（那两者清空会被 Host 丢掉整个节点）。
       *
       * @param phaseId - 阶段 id。
       * @param text - 验收正文。
       */
      const commitAcceptance = useCallback(async (phaseId, text) => {
        setEditor(null);
        /* 读 ref 而不是 state：连点两次时 state 还是旧值。 */
        const base = treeRef.current ?? { total: { text: '', updatedAt: 0 }, phases: [] };
        await persist(withAcceptanceText(base, phaseId, text.trim(), Date.now()));
      }, [persist]);

      /** 打开总目标的编辑弹框。 */
      const openTotalEditor = () => setEditor({
        kind: 'total',
        title: t('graph.goals.editTotal'),
        value: tree?.total?.text ?? '',
      });

      /** 切换阶段展开 / 折叠。 */
      const togglePhase = useCallback((phaseId) => {
        setExpanded((current) => {
          const next = new Set(current);
          if (next.has(phaseId)) next.delete(phaseId);
          else next.add(phaseId);
          return next;
        });
      }, []);

      /** 改总目标正文。 */
      const commitTotal = useCallback(async (text) => {
        setEditor(null);
        /* 读 ref 而不是 state：连点两次时 state 还是旧值。 */
        const base = treeRef.current ?? { total: { text: '', updatedAt: 0 }, phases: [] };
        await persist({ ...base, total: { text, updatedAt: Date.now() } });
      }, [persist]);

      /**
       * 改阶段目标正文。
       *
       * @param phaseId - 阶段 id。
       * @param text - 新正文。
       */
      const commitPhase = useCallback(async (phaseId, text) => {
        setEditor(null);
        /*
         * 清空正文**不写**：Host 的归一化会把空正文的节点整个丢掉，
         * 那等于「把标题删空」= 连带删掉这个阶段和它下面所有执行目标，
         * 而且绕过删除的二次确认。删除只走 `×` 那条带确认的路径。
         */
        if (text.trim() === '') return;
        /* 读 ref 而不是 state：连点两次时 state 还是旧值。 */
        const base = treeRef.current ?? { total: { text: '', updatedAt: 0 }, phases: [] };
        await persist({
          ...base,
          phases: base.phases.map((phase) => (phase.id === phaseId
            ? { ...phase, text, updatedAt: Date.now() }
            : phase)),
        });
      }, [persist]);

      /**
       * 改执行目标正文。
       *
       * @param phaseId - 阶段 id。
       * @param taskId - 执行目标 id。
       * @param text - 新正文。
       */
      const commitTask = useCallback(async (phaseId, taskId, text) => {
        setEditor(null);
        /* 清空正文不写：见 `commitPhase`，删除只走带确认的 `×`。 */
        if (text.trim() === '') return;
        /* 读 ref 而不是 state：连点两次时 state 还是旧值。 */
        const base = treeRef.current ?? { total: { text: '', updatedAt: 0 }, phases: [] };
        await persist({
          ...base,
          phases: base.phases.map((phase) => (phase.id === phaseId
            ? {
                ...phase,
                tasks: phase.tasks.map((task) => (task.id === taskId
                  ? { ...task, text, updatedAt: Date.now() }
                  : task)),
              }
            : phase)),
        });
      }, [persist]);

      /**
       * 切换执行目标状态：未开始 → 进行中 → 已完成 → 未开始。
       *
       * @param phaseId - 阶段 id。
       * @param taskId - 执行目标 id。
       */
      const cycleTask = useCallback(async (phaseId, taskId) => {
        /* 读 ref 而不是 state：连点两次时 state 还是旧值。 */
        const base = treeRef.current ?? { total: { text: '', updatedAt: 0 }, phases: [] };
        await persist({
          ...base,
          phases: base.phases.map((phase) => (phase.id === phaseId
            ? {
                ...phase,
                tasks: phase.tasks.map((task) => (task.id === taskId
                  ? { ...task, status: STATUS_CYCLE[task.status] ?? 'todo', updatedAt: Date.now() }
                  : task)),
              }
            : phase)),
        });
      }, [persist]);

      /** 执行一次已经确认过的删除。 */
      const confirmDelete = useCallback(async () => {
        const target = pendingDelete;
        setPendingDelete(null);
        if (target === null) return;
        /* 读 ref 而不是 state：连点两次时 state 还是旧值。 */
        const base = treeRef.current ?? { total: { text: '', updatedAt: 0 }, phases: [] };
        if (target.kind === 'phase') {
          await persist({ ...base, phases: base.phases.filter((phase) => phase.id !== target.phaseId) });
          return;
        }
        await persist({
          ...base,
          phases: base.phases.map((phase) => (phase.id === target.phaseId
            ? { ...phase, tasks: phase.tasks.filter((task) => task.id !== target.taskId) }
            : phase)),
        });
      }, [pendingDelete, persist]);

      /**
       * 从弹框新增阶段 / 执行目标。
       *
       * @param kind - `'phase'` 表示新增阶段；否则是目标阶段的 id（新增执行目标）。
       * @param text - 正文。
       */
      const createFromEditor = useCallback(async (kind, text) => {
        setEditor(null);
        const body = text.trim();
        if (body === '') return;
        setBusy(true);
        const result = kind === 'phase'
          ? await actionsRef.current.addGoalPhase?.(activeWorkspace, body)
          : await actionsRef.current.addGoalTask?.(activeWorkspace, kind, body);
        setBusy(false);
        if (result === undefined || result === null || result.ok !== true) {
          setFailure(typeof result?.reason === 'string' ? result.reason : t('graph.goals.saveFailed'));
          return;
        }
        if (result.tree !== undefined) applyTree(result.tree);
        /* 新增执行目标后自动展开它所在的阶段，否则用户看不见刚加的那条。 */
        if (kind !== 'phase') setExpanded((current) => new Set(current).add(kind));
      }, [activeWorkspace]);

      if (tree === null) {
        return h('div', { className: css.goalWall },
          h('div', { className: css.goalEmpty }, failure === '' ? t('graph.goals.loading') : failure));
      }

      const phases = tree.phases ?? [];
      /*
       * 只改变显示顺序；标签仍用原始 phaseIndex，否则倒序后「阶段目标1」
       * 会跑到最前面的另一条上，序号就和内容错位了。
       */
      const orderedPhases = phases.map((phase, phaseIndex) => ({ phase, phaseIndex }));
      if (phaseOrder === 'desc') orderedPhases.reverse();
      return h('div', { className: css.goalWall },
        /* 头部：标题 + 工作区下拉框（目标墙按工作区区分）。 */
        h('div', { key: 'head', className: css.goalHead },
          h('span', { key: 'title', className: css.goalTitle }, t('graph.goals.title')),
          (workspaceOptions ?? []).length <= 1
            ? null
            : h('select', {
                key: 'ws',
                className: css.goalWsSelect,
                value: activeWorkspace,
                title: t('graph.goals.pickWorkspace'),
                onChange: (event) => setActiveWorkspace(event.target.value),
              },
                (workspaceOptions ?? []).map((option) => h('option', {
                  key: option.id,
                  value: option.id,
                }, option.label)))),

        failure === '' ? null : h('div', { key: 'fail', className: css.goalError }, failure),

        /* 总目标：第一行是标签与操作，第二行才是正文，正文用大字号。 */
        h('div', { key: 'total', className: css.goalTotal },
          h('div', { key: 'head', className: css.goalCardHead },
            h('span', { key: 'label', className: css.goalTotalLabel }, t('graph.goals.totalLabel')),
            h('button', {
              key: 'add-phase',
              type: 'button',
              className: css.goalAddInline,
              title: t('graph.goals.addPhase'),
              'aria-label': t('graph.goals.addPhase'),
              onClick: () => setEditor({
                kind: 'phase',
                mode: 'create',
                title: t('graph.goals.addPhase'),
                value: '',
              }),
            }),
            /* 占位：和阶段卡片的「×」等宽，保证两处「+」在同一条竖线上。 */
            h('span', { key: 'slot', className: css.goalActionSlot, 'aria-hidden': 'true' })),
          h('button', {
            key: 'text',
            type: 'button',
            className: cx(css.goalOneLine, css.goalTotalText, (tree.total?.text ?? '') === '' ? css.goalPlaceholder : null),
            title: tree.total?.text ?? '',
            onClick: openTotalEditor,
          }, (tree.total?.text ?? '') === ''
            ? t('graph.goals.totalPlaceholder')
            : firstLineOf(tree.total.text)),
        ),

        /* 排序控件：放在总目标与阶段树之间，最右侧；默认倒序，点一下切正序。 */
        phases.length === 0 ? null : h('div', { key: 'sort', className: css.goalSortBar },
          h('button', {
            type: 'button', className: css.goalSort, 'data-order': phaseOrder,
            title: t('graph.goals.sortHint.' + phaseOrder), 'aria-label': t('graph.goals.sortHint.' + phaseOrder),
            onClick: () => setPhaseOrder((current) => (current === 'desc' ? 'asc' : 'desc')),
          }, h('svg', { width: 18, height: 18, viewBox: '0 0 20 20', fill: 'none', 'aria-hidden': true },
            h('path', { d: 'M2.5 2.5h8L14 6.5v11H2.5zM10.5 2.5v4h3.5M5.2 9.5h5.5M5.2 12.5h4', stroke: 'currentColor', strokeWidth: 1.3, strokeLinejoin: 'round' }),
            h('path', { d: phaseOrder === 'desc' ? 'M17.2 4.5v8.2M17.2 16.6l-2.4-3h4.8z' : 'M17.2 15.5v-8.2M17.2 3.4l-2.4 3h4.8z', stroke: 'currentColor', strokeWidth: 1.25, strokeLinecap: 'round', strokeLinejoin: 'round', fill: 'currentColor' })))),

        /* 树：阶段是枝干，执行目标是叶子。 */
        h('div', { key: 'tree', className: css.goalTree },
          phases.length === 0
            ? h('div', { key: 'empty', className: css.goalTreeEmpty }, t('graph.goals.phasePlaceholder'))
            : null,

          orderedPhases.map(({ phase, phaseIndex }) => {
            const open = expanded.has(phase.id);
            const phaseStatus = typeof phase.status === 'string' ? phase.status : 'todo';
            const tasks = Array.isArray(phase.tasks) ? phase.tasks : [];
            const counts = { todo: 0, doing: 0, done: 0, settled: 0, closed: 0 };
            for (const task of tasks) counts[STATUS_ORDER.includes(task?.status) ? task.status : 'todo'] += 1;
            const countSummary = STATUS_ORDER.map((status) => t('graph.goals.status.' + status) + ' ' + String(counts[status])).join(' · ');
            /*
             * 验收：一个阶段最多一个。旧数据/旧服务端可能没有这个字段，
             * 这里当场补空对象，渲染逻辑不用到处判空。
             */
            const acceptance = phase.acceptance !== null && typeof phase.acceptance === 'object'
              ? phase.acceptance
              : { text: '', ownerId: '', ownerLabel: '', updatedAt: 0 };
            const acceptanceText = typeof acceptance.text === 'string' ? acceptance.text : '';
            return h('div', {
              key: phase.id,
              className: cx(css.goalNode, css.goalPhaseCard, open ? css.goalPhaseCardOpen : null),
              'data-open': open ? 'true' : 'false',
            },
              /* 第一行：展开箭头 + 「阶段目标」标签 + 操作按钮，和总目标同一套骨架。 */
              h('div', { key: 'head', className: cx(css.goalCardHead, css.goalPhaseHead) },
                h('button', {
                  key: 'twisty',
                  type: 'button',
                  className: css.goalTwisty,
                  'aria-expanded': open,
                  'aria-label': open ? t('graph.goals.collapseNode') : t('graph.goals.expandNode'),
                  onClick: () => togglePhase(phase.id),
                }, open ? '▾' : '▸'),
                h('span', { key: 'status', className: cx(css.goalStatus, css.goalPhaseStatus), 'data-status': phaseStatus, title: t('graph.goals.status.' + phaseStatus), 'aria-label': t('graph.goals.status.' + phaseStatus), role: 'img' }),
                h('span', { key: 'label', className: cx(css.goalCardLabel, css.goalPhaseLabel) },
                  t('graph.goals.phaseLabel') + String(phaseIndex + 1)),
                h('span', {
                  key: 'counts',
                  className: css.goalPhaseCounts,
                  role: 'group',
                  'aria-label': t('graph.goals.taskCounts') + '：' + countSummary,
                  title: t('graph.goals.taskCounts') + '：' + countSummary,
                },
                  STATUS_ORDER.map((status) => h('span', {
                    key: status,
                    className: css.goalCountItem,
                    'data-status': status,
                    'data-zero': counts[status] === 0 ? 'true' : undefined,
                    title: t('graph.goals.status.' + status) + '：' + String(counts[status]),
                    'aria-label': t('graph.goals.status.' + status) + '：' + String(counts[status]),
                    role: 'img',
                  },
                    h('span', { key: 'dot', className: cx(css.goalStatus, css.goalCountDot), 'data-status': status, 'aria-hidden': 'true' }),
                    h('span', { key: 'n', className: css.goalCountNumber }, String(counts[status]))))),
                h('span', { key: 'spacer', className: css.goalPhaseSpacer, 'aria-hidden': 'true' }),
                h('button', {
                  key: 'add-task',
                  type: 'button',
                  className: cx(css.goalAddInline, css.goalAddWarm),
                  title: t('graph.goals.addTask'),
                  'aria-label': t('graph.goals.addTask'),
                  onClick: () => {
                    /* 点「+」顺手展开这一阶段，否则新加的叶子看不见。 */
                    setExpanded((current) => new Set(current).add(phase.id));
                    setEditor({
                      kind: 'task',
                      mode: 'create',
                      phaseId: phase.id,
                      title: t('graph.goals.addTask'),
                      value: '',
                    });
                  },
                }),
                /* 「×」固定在最右：删除是这个层级最后一个动作。 */
                h('button', {
                  key: 'del',
                  type: 'button',
                  className: css.goalDelete,
                  title: t('graph.goals.delete'),
                  'aria-label': t('graph.goals.delete'),
                  onClick: () => setPendingDelete({ kind: 'phase', phaseId: phase.id }),
                })),

              /* 第二行：阶段正文，单行省略（序号已经并进上面的标签）。 */
              h('button', {
                key: 'text',
                type: 'button',
                className: cx(css.goalOneLine, css.goalPhaseTitle),
                title: phase.text,
                onClick: () => setEditor({
                  kind: 'phase',
                  phaseId: phase.id,
                  title: t('graph.goals.editPhase'),
                  value: phase.text,
                }),
              }, firstLineOf(phase.text)),

              /*
               * 负责人：这个阶段由哪个会话来拆解。
               *
               * 指定之后，只有该会话的 agent 能往这个阶段加执行目标（界面不受限）；
               * 没指定时任何会话都能加 —— 先用一个宽口径，等真正多人协作了再收紧。
               */
              h('div', { key: 'owner', className: css.goalOwnerRow },
                h('span', { key: 'label', className: css.goalOwnerLabel }, t('graph.goals.ownerLabel')),
                /*
                 * 平时只显示负责人的名字，点右侧齿轮才展开下拉。
                 *
                 * 一直摆着 `<select>` 会让每个阶段都多一根很显眼的控件，
                 * 而「换负责人」是低频动作 —— 名字 + 图标已经够读，
                 * 需要改的时候再点开。
                 */
                ownerEditing === phase.id
                  ? h('select', {
                      key: 'pick',
                      className: css.goalOwnerSelect,
                      value: phase.ownerId ?? '',
                      title: t('graph.goals.ownerHint'),
                      autoFocus: true,
                      /* 选完就收起，回到「名字 + 齿轮」的常态。 */
                      onChange: (event) => {
                        const id = event.target.value;
                        const row = (ownerRows ?? []).find((item) => item.id === id);
                        setOwnerEditing('');
                        void persistOwner(phase.id, id, row?.title ?? '');
                      },
                    },
                      h('option', { key: 'none', value: '' }, t('graph.goals.ownerNone')),
                      (ownerRows ?? []).map((row) => h('option', {
                        key: row.id,
                        value: row.id,
                      }, row.title === undefined || row.title === '' ? row.id.slice(0, 12) : row.title)))
                  : h('span', {
                      key: 'name',
                      className: cx(css.goalOwnerName, (phase.ownerId ?? '') === '' ? css.goalPlaceholder : null),
                      title: phase.ownerLabel !== undefined && phase.ownerLabel !== '' ? phase.ownerLabel : undefined,
                    }, (phase.ownerId ?? '') === ''
                      ? t('graph.goals.ownerNone')
                      : (phase.ownerLabel !== undefined && phase.ownerLabel !== '' ? phase.ownerLabel : String(phase.ownerId).slice(0, 12))),
                h('button', {
                  key: 'edit',
                  type: 'button',
                  className: cx(css.goalOwnerEdit, ownerEditing === phase.id ? css.goalOwnerEditActive : null),
                  title: t('graph.goals.ownerHint'),
                  'aria-label': t('graph.goals.ownerLabel'),
                  onClick: () => setOwnerEditing(ownerEditing === phase.id ? '' : phase.id),
                })),

              /*
               * 验收：列在阶段负责人下面，不随执行目标的展开/折叠隐藏 ——
               * 「这个阶段怎么算做完」和「谁来做」一样，是阶段本身的信息。
               * 展示交给 `GoalAcceptance`，这里只负责开编辑框和写负责人。
               */
              h(GoalAcceptance, {
                key: 'acceptance',
                acceptance,
                summary: acceptanceText === '' ? '' : firstLineOf(acceptanceText),
                editing: acceptanceOwnerEditing === phase.id,
                ownerRows,
                t,
                css,
                cx,
                onEditText: () => setEditor({
                  kind: 'acceptance',
                  phaseId: phase.id,
                  title: t('graph.goals.editAcceptance'),
                  value: acceptanceText,
                }),
                onToggleOwner: () => setAcceptanceOwnerEditing(acceptanceOwnerEditing === phase.id ? '' : phase.id),
                onPickOwner: (id, label) => {
                  setAcceptanceOwnerEditing('');
                  void persistAcceptanceOwner(phase.id, id, label);
                },
              }),

              pendingDelete?.kind === 'phase' && pendingDelete.phaseId === phase.id
                ? h(DeleteConfirm, {
                    key: 'confirm',
                    t,
                    css,
                    onConfirm: confirmDelete,
                    onCancel: () => setPendingDelete(null),
                  })
                : null,

              /*
               * 卡片只显示标题：正文一律不在这里展开。
               *
               * 目标正文可能很长（几千字的结构分析），铺在卡片里会把整棵树
               * 挤得看不见结构；要看全文点标题进编辑弹框。
               */
              open
                ? h('div', { key: 'children', className: css.goalChildren },
                    tasks.map((task, taskIndex) => h('div', {
                      key: task.id,
                      className: css.goalLeaf,
                      'data-status': task.status,
                    },
                      /* 序号在左、状态在右：序号回答「第几条」，状态回答「到哪一步」。 */
                      h('span', { key: 'seq', className: css.goalSeq }, String(taskIndex + 1)),
                      h('button', {
                        key: 'status',
                        type: 'button',
                        className: css.goalStatus,
                        'data-status': task.status,
                        title: t('graph.goals.status.' + task.status),
                        'aria-label': t('graph.goals.status.' + task.status),
                        onClick: () => cycleTask(phase.id, task.id),
                      }),
                      h('button', {
                        key: 'text',
                        type: 'button',
                        className: cx(css.goalLeafText, task.status === 'done' ? css.goalLeafDone : null),
                        title: task.text,
                        onClick: () => setEditor({
                          kind: 'task',
                          phaseId: phase.id,
                          taskId: task.id,
                          title: t('graph.goals.editTask'),
                          value: task.text,
                        }),
                      }, firstLineOf(task.text)),
                      h('button', {
                        key: 'del',
                        type: 'button',
                        className: css.goalDelete,
                        title: t('graph.goals.delete'),
                        'aria-label': t('graph.goals.delete'),
                        onClick: () => setPendingDelete({ kind: 'task', phaseId: phase.id, taskId: task.id }),
                      }),

                      pendingDelete?.kind === 'task' && pendingDelete.taskId === task.id
                        ? h(DeleteConfirm, {
                            key: 'confirm',
                            t,
                            css,
                            onConfirm: confirmDelete,
                            onCancel: () => setPendingDelete(null),
                          })
                        : null)),
)
                : null);
          }),

          ),

        /* 大编辑弹框：总目标、阶段目标、执行目标与验收共用，挂在最外层保证能盖住整块面板。 */
        editor === null
          ? null
          : h(GoalEditor, {
              key: 'editor',
              title: editor.title,
              value: editor.value,
              placeholder: editor.kind === 'total'
                ? t('graph.goals.totalPlaceholder')
                : (editor.kind === 'task'
                  ? t('graph.goals.taskPlaceholder')
                  : (editor.kind === 'acceptance'
                    ? t('graph.goals.acceptancePlaceholder')
                    : t('graph.goals.phasePlaceholder'))),
              allowEmpty: editor.kind === 'acceptance',
              t,
              css,
              onCancel: () => setEditor(null),
              onSave: (text) => {
                if (editor.mode === 'create') {
                  createFromEditor(editor.kind === 'phase' ? 'phase' : editor.phaseId, text);
                  return;
                }
                if (editor.kind === 'total') commitTotal(text);
                else if (editor.kind === 'task') commitTask(editor.phaseId, editor.taskId, text);
                else if (editor.kind === 'acceptance') commitAcceptance(editor.phaseId, text);
                else commitPhase(editor.phaseId, text);
              },
            }));
    });
    GoalWall.displayName = 'GoalWall';
      return GoalWall;
    }

    return { createGoalWall };
  },
});