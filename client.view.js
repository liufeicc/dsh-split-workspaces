/**
 * 平铺面板的视图块：整块棋盘的排布 —— 分隔条、按布局树渲染窗格、面板顶部动作。
 *
 * 单个窗格（PaneFrame）在 client.pane.js，弹出菜单与图标在 client.menu.js；
 * 三块都由入口 client.js 装载后注入，因为 DSH 的包内代码块之间不能互相 require。
 *
 * 组件分工：
 *   - Splitter：可拖动、可键盘微调的分隔条；
 *   - PaneBody：窗格里的对话本体（复用共享的 conversation.content Factory）；
 *   - SplitPanel：整块棋盘，按布局树渲染出窗格与分隔条；
 *   - installPaneKeys：装上 `Alt+方向键` 的焦点切换（文档级监听，入口在面板挂载期间装）。
 *
 * 加载方式：入口 client.js 用 require.async('./client.view.js') 取得本块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.view.js',
  factory(require) {
    const React = require('react');
    const { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } = React;
    const h = React.createElement;

    /** 稳定的 subscribe 函数缓存：每个可观察源只绑定一次，避免 uSES 反复订阅。 */
    const sourceSubscriptions = new WeakMap();

    /** 说话状态在浏览器里的兜底镜像：Host 新接口未就绪时，至少当前页面刷新不丢。 */
    const TALKERS_STORAGE_KEY = 'dshSplitWs.talkers.v1';

    /** 两个卡片对象的所有字段是否完全相同（字段都是原始值）；相同就复用旧对象让 memo 生效。 */
    function sameCardRecord(left, right) {
      if (left === right) return true;
      const leftKeys = Object.keys(left);
      if (leftKeys.length !== Object.keys(right).length) return false;
      for (const key of leftKeys) {
        if (!Object.prototype.hasOwnProperty.call(right, key) || left[key] !== right[key]) return false;
      }
      return true;
    }

    /** 从 localStorage 读回说话会话 id；读不到或格式不对按空集合处理。 */
    function readStoredTalkers() {
      const result = new Set();
      try {
        if (typeof window === 'undefined' || window.localStorage === undefined) return result;
        const raw = window.localStorage.getItem(TALKERS_STORAGE_KEY);
        if (typeof raw !== 'string' || raw === '') return result;
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return result;
        for (const id of parsed) {
          if (typeof id === 'string' && id !== '') result.add(id);
        }
      } catch {
        /* localStorage 禁用或内容损坏时按空集合处理 */
      }
      return result;
    }

    /** 把说话会话 id 写入 localStorage 兜底镜像。 */
    function writeStoredTalkers(ids) {
      try {
        if (typeof window === 'undefined' || window.localStorage === undefined) return;
        window.localStorage.setItem(TALKERS_STORAGE_KEY, JSON.stringify([...ids]));
      } catch {
        /* 写不进去不影响本次打开页面内的行为 */
      }
    }

    /** 把一个裸可观察源的 subscribe 包成 uSES 需要的稳定函数。 */
    function subscribeTo(source) {
      let bound = sourceSubscriptions.get(source);
      if (bound === undefined) {
        bound = (listener) => source.subscribe(listener);
        sourceSubscriptions.set(source, bound);
      }
      return bound;
    }

    /** 订阅一个裸可观察源（快照 + 订阅）。 */
    function useSource(source) {
      return useSyncExternalStore(
        subscribeTo(source),
        () => source.getSnapshot(),
        () => source.getSnapshot(),
      );
    }

    /**
     * 组装视图组件。
     *
     * @param deps.css - class 名对照表（来自样式块）。
     * @param deps.cx - class 名拼接工具（来自样式块）。
     * @param deps.build - 客户端构建标记（入口块的唯一一份，显示在自诊断里）。
     * @param deps.errorText - 把抛出物转成可读文本（来自入口块）。
     * @param deps.model - 纯模型块（布局树工具、分屏候选、`createPaneStore` 等）。
     * @param deps.menu - 菜单块（弹出菜单与菜单行）。
     * @param deps.pane - 窗格块（`PaneFrame` 与「把光标送进某个窗格输入框」的 `focusPaneInput`）。
     * @param deps.views - 会话视图块（`createPaneBody`：带视图标签栏的窗格主体）。
     * @param deps.viewTabs - 会话视图清单源（入口块用 `createViewTabs` 建好）。
     * @param deps.plan - 派生数据计算块（窗格计划、卡片、布局、分组、绑定）。
     * @param deps.keys - 键盘切窗格与分隔条块。
     * @param deps.boot - 布局启动 hook。
     * @param deps.wiring - 派单接线 hook。
     * @param deps.floating - 浮窗 hook。
     * @param deps.save - 保存 hook。
     * @param deps.header - 顶部栏组件块。
     */
    function createView({ ctx, css, cx, build, errorText, model, menu, pane, graph, graphRail, views, fx, viewTabs, plan, keys, boot, wiring, floating, save, header, board }) {
      const { Popover, MenuItem } = menu;
      // 设计模式画布：只画卡片和箭头，校验与布局都在 `client.graph.model.js` 里算好。
      // 图标、选择器、弹层由入口分别装载后组装成 `graph` 对象传进来。
      const { GraphBoard, GraphCard, hoverPreview, GoalWall, MeetingPanel, icons: graphIcons, picker: graphPicker, dialogs: graphDialogs, railState: graphRailState, geometry: graphGeometry } = graph;
      const { GraphRail } = graphRail;
      const { renderPanelHeader } = header.createPanelHeader({ css, cx, menu });
      // 窗格块同时给出「把光标送进某个窗格的输入框」这件事：键盘切窗格与窗格被点亮
      // 两条路用的是同一份实现，只有一份「找不到输入框 / 宿主不可编辑就放手」的守卫。
      const { PaneFrame, focusPaneInput } = pane;
      /*
       * 键盘切窗格与分隔条拖动是独立交互，拆在 client.view.keys.js。
       * 这里传入 css / model / focusPaneInput，返回两个可直接渲染/注册的实现。
       */
      const { Splitter, installPaneKeys, BOARD_MARKER } = keys.createViewKeys({ css, cx, model, focusPaneInput });


      /**
       * 窗格主体：共享的 Conversation Factory，用 embedded 变体。
       *
       * 视图标签栏与“把选中的视图 id 传给平台”这两件事都在 `client.views.js` 里：
       * 本块只负责把清单源交过去。没有额外视图插件时它不会渲染标签栏，窗格行为
       * 与改造前一致。
       */
      const PaneBody = views.createPaneBody({ ctx, css, cx, viewTabs });

      /** 整块棋盘。 */
      function SplitPanel(props) {
        const { t, renderSlot, SessionProvider, paneStore, paneActions, presetStore, mcpStore, skillStore, sessions, sessionList, workspaces, uiWorkspace, openWorkspaceDirectory, requestSessionDelete, agentPresets, viewModeStore, videoViewerStore, openVideoViewer, imageEditorStore, openImageEditor, graphStore, graphModel, dispatchStore, targetStore, graphActions } = props;
        const paneState = useSource(paneStore);
        const workspaceState = useSource(workspaces.list);
        const sessionState = useSource(sessionList);
        const presetState = useSource(presetStore);
        const mcpState = useSource(mcpStore);
        const skillState = useSource(skillStore);
        const modeState = useSource(viewModeStore);
        const videoViewerState = useSource(videoViewerStore);
        const imageEditorState = useSource(imageEditorStore);
        const graphState = useSource(graphStore);
        const dispatchState = useSource(dispatchStore);
        const targetState = useSource(targetStore);
        const items = workspaceState.items;
        const archivedSessionIds = workspaceState.archivedSessionIds;
        const panes = paneState.panes;
        /** 目标 id 集合：决定哪些空白会话要显示成「未命名目标」。 */
        const targetIds = useMemo(() => new Set(targetState.ids), [targetState.ids]);
        /*
         * 每个窗格内容区的背景色：跟着会话走、同屏不重复（见 `assignPaneTints`）。
         */
        const paneTints = useMemo(() => model.assignPaneTints(panes), [panes]);
        const presetOptions = presetState.options;
        const presetDefaultId = presetState.defaultId;

        /*
         * 这份组件实例是否已经用“保存的布局”接管过任务分派图。
         *
         * Host 自己也存着一份绑定表（`paneDispatch`）；没有保存布局时靠它恢复箭头。
         * 但用户一旦保存过布局，图就是那份快照的一部分：即使保存的是空图，也不能让
         * Host 上的旧绑定在下面那个兜底效果里把它填回来。用 ref 而不是 state，是因为
         * 读取发生在异步 loadDispatch 的回调里，只需要“当前值”，不需要触发渲染。
         */
        /**
         * 用户从左侧选择器拖进画布、但还没连线的会话。
         *
         * 它住在模块级 graphStore 里（和边同级），**不再用组件 state**：主面板切到
         * 别的页面时本组件会被卸载，切回重新挂载时只有 store 里的这份不会丢；
         * 这份状态也会随「保存画布」写进 graph.staged，刷新后恢复。
         */
        const stagedSessions = graphState.staged;
        /** 用户手动拖动得到的块顺序（树根 / 待连线工作区分组），传给布局计算。 */
        const treeOrder = graphState.treeOrder;
        const workspaceOrder = graphState.workspaceOrder;
        /*
         * 卡片「说话」状态：默认闭嘴；本地缓存先给出初值，Host 读到后再覆盖。
         * 布局恢复也会调用 applyRestoredTalkers，把保存那一刻的说话卡片还原出来。
         */
        const [talkers, setTalkers] = useState(() => readStoredTalkers());
        const applyRestoredTalkers = useCallback((ids) => {
          const next = new Set();
          for (const id of Array.isArray(ids) ? ids : []) {
            if (typeof id === 'string' && id !== '') next.add(id);
          }
          const before = readStoredTalkers();
          writeStoredTalkers(next);
          setTalkers(next);
          /*
           * 布局是恢复时的权威快照：把差异同步回 Host，避免下一次 Host 读取又用
           * 旧的说话状态把布局恢复出来的结果盖掉。Host 接口不可用时静默跳过。
           */
          if (typeof paneActions.setTalker === 'function') {
            for (const id of before) {
              if (!next.has(id)) void Promise.resolve(paneActions.setTalker(id, false)).catch(() => {});
            }
            for (const id of next) {
              if (!before.has(id)) void Promise.resolve(paneActions.setTalker(id, true)).catch(() => {});
            }
          }
        }, [paneActions]);

        /*
         * 启动流程（布局读取、清单等待、播种/恢复）在独立 hook 里，
         * 这里只接收它算好的状态（待连线节点已由 restoreSavedLayout 写回 graphStore）。
         */
        const bootState = boot.useLayoutBoot({
          paneActions, paneState, items, sessionState, archivedSessionIds,
          presetState, applyRestoredTalkers,
        });
        const {
          savedLayoutAvailable, setSavedLayoutAvailable, layoutLookupDone,
          presetDeadlinePassed, graphReadyForSave, setGraphReadyForSave,
          savedGraphOwned, workspaceIds, currentWorkspaceId,
        } = bootState;

        const workspaceById = useMemo(() => {
          const index = new Map();
          for (const item of items) index.set(item.workspaceId, item);
          return index;
        }, [items]);

        const workspaceOptions = model.workspaceOptions(items);




        const openWorkspaceIds = useMemo(() => panes.map((pane) => pane.workspaceId), [panes]);
        /* 「还没铺开的工作区」：面板顶部「添加工作区」用。 */
        const addable = useMemo(() => model.unopenedWorkspaces(items, openWorkspaceIds), [items, openWorkspaceIds]);

        /** 分屏菜单第二步的候选：未铺开的在前，已铺开的标「已打开」。 */
        const splitChoices = useMemo(() => model.splitCandidates(items, openWorkspaceIds), [items, openWorkspaceIds]);

        /*
         * 「替换工作区」的候选：**全部**工作区，按侧边栏顺序。已经铺在别的格子里
         * 的工作区也必须出现 —— 同一个工作区换一个会话是合理用法，第一级选中它之后
         * 到第二级选会话。标记 `open` 只用于「已打开」提示，不参与过滤。
         */
        const replaceChoices = useMemo(
          () => model.workspaceCandidates(items, openWorkspaceIds),
          [items, openWorkspaceIds],
        );

        /*
         * 每个工作区可选的会话列表。替换菜单第二级直接用它；每个窗格自己的 `rows`
         * 仍然由 `panePlan` 单独算（那份只关心这一格当前的工作区）。
         */
        const workspaceSessions = useMemo(() => {
          const map = new Map();
          for (const item of items) {
            map.set(item.workspaceId, model.selectableSessions(item, sessionState, archivedSessionIds, { includeTargets: targetIds }));
          }
          return map;
        }, [items, sessionState, archivedSessionIds, targetIds]);

        /* 每个工作区里可复用的空白会话：排除被任何窗格占用的。 */
        const occupiedSessionIds = useMemo(
          () => panes.map((pane) => pane.sessionId).filter((id) => id !== null && id !== undefined),
          [panes],
        );
        const reusableBlankByWorkspace = useMemo(() => {
          const map = new Map();
          for (const item of items) {
            map.set(item.workspaceId, model.reusableBlankSession(
              item,
              sessionState,
              archivedSessionIds,
              occupiedSessionIds,
              targetIds,
            ));
          }
          return map;
        }, [items, sessionState, archivedSessionIds, occupiedSessionIds, targetIds]);

        const [addBusy, setAddBusy] = useState(false);
        const [addError, setAddError] = useState(null);

        /*
         * 自动加速开关与 Host 内存占用：默认打开；Host 是唯一事实来源。
         * 挂载时读一次开关和内存，之后每 5 分钟只刷新内存显示（百分比或 MB 变化才重渲染）。
         * 读取失败（远端命名空间还没挂上）短暂重试，不阻塞界面。
         */
        const [accelerateEnabled, setAccelerateEnabled] = useState(true);
        const [accelerateBusy, setAccelerateBusy] = useState(false);
        const [memoryInfo, setMemoryInfo] = useState(null);
        useEffect(() => {
          let alive = true;
          let retryTimer = null;
          let pollTimer = null;
          let tries = 0;
          /** 只接受带 percent 的内存快照；百分比或 RSS 没变就不重渲染整块棋盘。 */
          const applyMemory = (result) => {
            const memory = result?.memory;
            if (memory === null || memory === undefined || typeof memory.percent !== 'number') return;
            if (!Number.isFinite(memory.percent)) return;
            setMemoryInfo((previous) => {
              if (previous !== null
                && Math.round(previous.percent) === Math.round(memory.percent)
                && Math.round((previous.rss ?? 0) / 1048576) === Math.round((memory.rss ?? 0) / 1048576)) {
                return previous;
              }
              return memory;
            });
          };
          const startPolling = () => {
            if (pollTimer !== null || typeof paneActions.readAccelerate !== 'function') return;
            pollTimer = setInterval(() => {
              Promise.resolve(paneActions.readAccelerate()).then((result) => {
                if (alive) applyMemory(result);
              }).catch(() => {});
            }, 5 * 60 * 1000);
            /* Node 测试环境里让定时器不拖住进程退出；浏览器里这是数字，没有 unref。 */
            if (pollTimer !== null && typeof pollTimer === 'object') pollTimer.unref?.();
          };
          const load = () => {
            if (typeof paneActions.readAccelerate !== 'function') return;
            Promise.resolve(paneActions.readAccelerate()).then((result) => {
              if (!alive) return;
              if (result !== undefined && result !== null && result.ok === true) {
                setAccelerateEnabled(result.enabled !== false);
                applyMemory(result);
                startPolling();
                return;
              }
              if (tries < 10) {
                tries += 1;
                retryTimer = setTimeout(load, 300);
                if (retryTimer !== null && typeof retryTimer === 'object') retryTimer.unref?.();
              }
            }).catch(() => {
              if (alive && tries < 10) {
                tries += 1;
                retryTimer = setTimeout(load, 300);
                if (retryTimer !== null && typeof retryTimer === 'object') retryTimer.unref?.();
              }
            });
          };
          load();
          return () => {
            alive = false;
            if (retryTimer !== null) clearTimeout(retryTimer);
            if (pollTimer !== null) clearInterval(pollTimer);
          };
        }, [paneActions]);

        /*
         * 任务分派卡片的「说话」状态：默认闭嘴；列表从 Host 读回，点击时乐观更新
         * 并落盘。说话中的会话在回答完成后由下面的自动打开 effect 处理。
         */
        useEffect(() => {
          let alive = true;
          let retryTimer = null;
          let tries = 0;
          const load = () => {
            if (typeof paneActions.loadTalkers !== 'function') return;
            Promise.resolve(paneActions.loadTalkers()).then((result) => {
              if (!alive) return;
              if (result !== undefined && result !== null && result.ok === true) {
                const next = new Set(Array.isArray(result.ids) ? result.ids : []);
                writeStoredTalkers(next);
                setTalkers(next);
                return;
              }
              if (tries < 10) {
                tries += 1;
                retryTimer = setTimeout(load, 300);
                if (retryTimer !== null && typeof retryTimer === 'object') retryTimer.unref?.();
              }
            }).catch(() => {
              if (alive && tries < 10) {
                tries += 1;
                retryTimer = setTimeout(load, 300);
                if (retryTimer !== null && typeof retryTimer === 'object') retryTimer.unref?.();
              }
            });
          };
          load();
          return () => {
            alive = false;
            if (retryTimer !== null) clearTimeout(retryTimer);
          };
        }, [paneActions]);

        /** 切换一张卡片的说话/闭嘴状态；Host 写失败时回滚并提示。 */
        const toggleTalker = useCallback(async (sessionId) => {
          if (typeof sessionId !== 'string' || sessionId === '') return;
          const speaking = !talkers.has(sessionId);
          const apply = (value) => setTalkers((current) => {
            const next = new Set(current);
            if (value) next.add(sessionId);
            else next.delete(sessionId);
            writeStoredTalkers(next);
            return next;
          });
          apply(speaking);
          /*
           * Host 新接口还没加载（老 Host / 尚未重启）时保留本地状态并继续可用；
           * Host 重启后再点一次会把状态写进 Host 的持久化文件。
           */
          try {
            if (typeof paneActions.setTalker !== 'function') return;
            const result = await paneActions.setTalker(sessionId, speaking);
            if (result !== undefined && result !== null && result.ok === true) return;
          } catch {
            /* 保留本地状态，不因为 Host 接口暂时不可用而让开关失效 */
          }
        }, [talkers, paneActions, t]);

        /** 切换自动加速：先乐观更新，Host 写盘失败再回滚并提示。 */
        const toggleAccelerate = useCallback(async () => {
          if (accelerateBusy) return;
          const next = !accelerateEnabled;
          setAccelerateBusy(true);
          setAccelerateEnabled(next);
          try {
            const result = typeof paneActions.writeAccelerate === 'function'
              ? await paneActions.writeAccelerate(next)
              : { ok: false, reason: 'notMounted' };
            if (result !== undefined && result !== null && result.ok === true) {
              setAccelerateEnabled(result.enabled !== false);
            } else {
              setAccelerateEnabled(!next);
              setAddError(t('panel.autoAccelerateFailed'));
            }
          } catch {
            setAccelerateEnabled(!next);
            setAddError(t('panel.autoAccelerateFailed'));
          } finally {
            setAccelerateBusy(false);
          }
        }, [accelerateBusy, accelerateEnabled, paneActions, t]);

        /**
         * 拖动窗格标题栏交换位置的状态：`{ from, over }`。
         *   - `from`：正在被拖动的窗格（松手时参与交换的那一个）；
         *   - `over`：指针当前落在的窗格（`null` = 没落在任何窗格上，松手即放弃）。
         *
         * 这**只是视觉状态**：拖动过程中一格都不换，真正的位置交换发生在松手那一刻
         * （由窗格块调用 `paneActions.swapPanes`）。因此指针扫过一串窗格不会连锁换位，
         * 中途后悔只要把指针移到空白处松开。
         */
        const [drag, setDrag] = useState(null);
        const dragFrom = drag === null ? null : drag.from;
        const dragOver = drag === null ? null : drag.over;

        /** 进入拖动（指针已越过阈值）：记下被拖的窗格，落点先清空。 */
        const startPaneDrag = useCallback((key) => setDrag({ from: key, over: null }), []);

        /** 指针换到了另一个窗格上（或离开了所有窗格）：只改落点高亮。 */
        const hoverPane = useCallback((over) => setDrag((current) => (current === null || current.over === over
          ? current
          : { ...current, over })), []);

        /** 拖动结束（松手 / 取消）：落点高亮一律清掉，交换本身由窗格块完成。 */
        const endPaneDrag = useCallback(() => setDrag(null), []);

        /** 真正显示焦点环的窗格：存储里的选择还在就用它，否则退回第一个窗格。 */
        const activeKey = useMemo(() => {
          const leaves = model.collectLeaves(paneState.layout);
          if (leaves.length === 0) return null;
          return leaves.includes(paneState.activeKey) ? paneState.activeKey : leaves[0];
        }, [paneState.layout, paneState.activeKey]);

        /** 把一个工作区铺到棋盘上（不会创建会话）。 */
        const adoptWorkspace = useCallback((workspaceId) => {
          paneActions.addPane(workspaceId);
        }, [paneActions]);

        /**
         * 任务分派左侧工作区行上的「创建会话」。
         *
         * 规则与窗格里的「新建会话」一致：本工作区已有普通空白会话就直接复用它，
         * 只有没有时才让 Host 真正新建。差别只是**不切换任何窗格** —— 新会话会作为
         * 一张「未命名会话」卡片出现在左侧列表里，等用户自己拖进画布。
         *
         * 目标（员工）不参与复用：它已经有明确用途，被普通新建抢走会让画布上的
         * 节点悄悄换会话。
         *
         * @param workspaceId - 在哪个工作区里创建。
         * @returns `{ ok, sessionId?, reason? }`；失败时同时写面板顶部错误行。
         */
        const createPickerSession = useCallback(async (workspaceId) => {
          setAddError(null);
          const workspace = workspaceById.get(workspaceId);
          if (workspace === undefined) {
            setAddError(t('graph.createSessionFailed') + ': ' + t('pane.unknownWorkspace'));
            return { ok: false, reason: 'unknown workspace' };
          }
          const reusable = model.reusableBlankSession(
            workspace,
            sessionState,
            archivedSessionIds,
            [],
            targetIds,
          );
          if (reusable !== undefined) {
            // 已经有空白会话：不惊动 Host，卡片本来就会出现在左侧列表里。
            return { ok: true, sessionId: reusable, reused: true };
          }
          if (typeof paneActions.createSession !== 'function') {
            setAddError(t('graph.createSessionFailed') + ': ' + t('graph.createUnavailable'));
            return { ok: false, reason: 'create session unavailable' };
          }
          try {
            const result = await paneActions.createSession(workspaceId, uiWorkspace);
            if (result === undefined || result === null || result.ok !== true) {
              const reason = result !== undefined && result !== null && typeof result.reason === 'string'
                ? result.reason
                : 'unknown error';
              setAddError(t('graph.createSessionFailed') + ': ' + reason);
            }
            return result;
          } catch (reason) {
            setAddError(t('graph.createSessionFailed') + ': ' + errorText(reason));
            return { ok: false, reason: errorText(reason) };
          }
        }, [workspaceById, model, sessionState, archivedSessionIds, targetIds, paneActions, uiWorkspace, t]);

        /**
         * 任务分派左侧工作区行上的「创建员工」。
         *
         * 每次都必须得到一条**新的**空白会话，再登记成目标（员工）；登记成功后它会
         * 以「未命名员工」卡片出现在该工作区下面，用户可以直接拖进画布连线。
         *
         * @param workspaceId - 员工所属工作区。
         * @returns `{ ok, sessionId?, reason? }`；失败时同时写面板顶部错误行。
         */
        const createPickerTarget = useCallback(async (workspaceId) => {
          setAddError(null);
          if (typeof paneActions.createTarget !== 'function') {
            setAddError(t('graph.createTargetFailed') + ': ' + t('graph.createUnavailable'));
            return { ok: false, reason: 'create target unavailable' };
          }
          try {
            const result = await paneActions.createTarget(workspaceId, uiWorkspace);
            if (result === undefined || result === null || result.ok !== true) {
              const reason = result !== undefined && result !== null && typeof result.reason === 'string'
                ? result.reason
                : 'unknown error';
              setAddError(t('graph.createTargetFailed') + ': ' + reason);
            }
            return result;
          } catch (reason) {
            setAddError(t('graph.createTargetFailed') + ': ' + errorText(reason));
            return { ok: false, reason: errorText(reason) };
          }
        }, [paneActions, uiWorkspace, t]);

        /**
         * 文件夹选择器的失败带一个标记，好让调用方说清是「选择器打不开」还是
         * 「工作区建不出来」——这两种失败用户能做的事不一样。
         */
        const pickerFailure = (reason) => {
          const error = new Error(errorText(reason));
          error.pickerFailed = true;
          return error;
        };

        /** 添加流程的报错文案：选择器本身的失败单独说。 */
        const describeAddError = useCallback((reason) => {
          const headline = reason !== null && typeof reason === 'object' && reason.pickerFailed === true
            ? t('panel.pickerFailed')
            : t('panel.addFailed');
          return headline + ': ' + errorText(reason);
        }, [t]);

        /**
         * 打开文件夹选择器，把选中的目录注册成工作区。
         *
         * 面板顶部的「添加工作区」与窗格分屏菜单第二步的「新建工作区…」共用这一段，
         * 于是 Desktop 的 preload 桥、web 的选择器、失败处理都只有一份实现。
         *
         * @returns 新工作区的 id；用户取消时返回 undefined。
         */
        const createWorkspaceFromDirectory = useCallback(async () => {
          const desktop = typeof globalThis === 'undefined' ? undefined : globalThis.__DSH_DIRECTORY_PICKER__;
          const external = desktop !== undefined && desktop !== null && typeof desktop.pick === 'function' ? desktop.pick() : undefined;
          let picked;
          if (external === undefined) {
            try {
              picked = await uiWorkspace.pickDirectory();
            } catch (reason) {
              throw pickerFailure(reason);
            }
          } else {
            picked = await external;
          }
          if (picked === null || picked === undefined || picked === '') return undefined;
          const created = await workspaces.create({ path: picked });
          return created.workspaceId;
        }, [uiWorkspace, workspaces]);

        /** 统一处理「忙碌 + 报错」的添加动作。 */
        const runAdd = useCallback((task) => {
          setAddError(null);
          setAddBusy(true);
          Promise.resolve().then(task)
            .catch((reason) => {
              setAddError(describeAddError(reason));
            })
            .finally(() => {
              setAddBusy(false);
            });
        }, [describeAddError]);

        /** 选一个文件夹注册成新工作区，并铺到棋盘上。 */
        const pickWorkspace = useCallback(() => {
          runAdd(async () => {
            const createdId = await createWorkspaceFromDirectory();
            if (createdId === undefined) return;
            adoptWorkspace(createdId);
          });
        }, [runAdd, createWorkspaceFromDirectory, adoptWorkspace]);

        /** 每个窗格该显示哪个会话、有哪些可选会话、可复用哪个空白会话，一次算好。 */
        const panePlan = useMemo(() => plan.buildPanePlan({
          panes, workspaceById, sessionState, archivedSessionIds, targetIds, model,
        }), [panes, workspaceById, sessionState, archivedSessionIds, targetIds, model]);

        /**
         * 任务分派里的卡片 = **会话**，不是窗格。
         *
         * 候选范围是「全部已存在的会话」（归档、子代理会话不算；新建但没输入内容的
         * 空白会话**算**，方便先建好目标再连线派活）。这样：
         *   - 同一个会话开在两格里只出现一张卡片；
         *   - 关掉窗格、换掉某格的会话，卡片与箭头都不受影响；
         *   - **没在棋盘上打开的会话也能被连上** —— 第一版把卡片绑在窗格上时，
         *     「A 没开在棋盘里就连不出箭头」是真实踩过的坑。
         *
         * `inPane` 只决定「点卡片能不能跳过去看」，与能不能连箭头无关。
         */
        const graphCardCacheRef = useRef(new Map());
        const graphCards = useMemo(() => {
          const next = plan.buildGraphCards({
            panes, panePlan, items, sessionState, archivedSessionIds, targetIds,
            targetState, stagedSessions, t, model,
          });
          const previous = graphCardCacheRef.current;
          const stable = next.map((card) => {
            const old = previous.get(card.key);
            return old !== undefined && sameCardRecord(old, card) ? old : card;
          });
          /*
           * 会话标题/状态变化时，绝大多数卡片本身没变。复用旧卡片对象后，
           * GraphCard 的 memo 才能跳过这些卡片；只更新真正变化的卡片。
           */
          graphCardCacheRef.current = new Map(stable.map((card) => [card.key, card]));
          return stable;
        }, [panes, panePlan, items, sessionState, archivedSessionIds, targetIds, targetState, stagedSessions, t, model]);
        /** 卡片（按会话 id）的索引，换算绑定表时用它取显示名。 */
        const graphCardById = useMemo(() => plan.buildGraphCardById(graphCards), [graphCards]);
        /*
         * 卡片悬停预览的本地秒显数据：只看画布上的卡片，不再遍历整张会话表。
         * Host 返回的完整问答由 GraphBoard 自己缓存并覆盖，避免一次 hover 重渲染整个面板。
         */
        const previewObjectCacheRef = useRef(new Map());
        const sessionPreviews = useMemo(() => {
          const map = new Map();
          const previous = previewObjectCacheRef.current;
          for (const card of graphCards) {
            const id = card.key;
            const summary = sessionState.byId[id];
            const turns = summary?.projectionValues?.turnOutline
              ?? sessionState.projectionsBySession?.[id]?.values?.turnOutline;
            if (!Array.isArray(turns)) continue;
            let latest;
            for (let index = turns.length - 1; index >= 0; index -= 1) {
              const turn = turns[index];
              if (turn === null || typeof turn !== 'object') continue;
              if (typeof turn.prompt !== 'string' && typeof turn.response !== 'string') continue;
              latest = turn;
              break;
            }
            if (latest === undefined) continue;
            const prompt = typeof latest.prompt === 'string' ? latest.prompt : '';
            const response = typeof latest.response === 'string' ? latest.response : '';
            const nextPreview = {
              turn: Number.isFinite(latest.turn) ? latest.turn : null,
              prompt,
              response,
              replying: response === '' && summary?.running === true,
            };
            const old = previous.get(id);
            map.set(id, old !== undefined && sameCardRecord(old, nextPreview) ? old : nextPreview);
          }
          previewObjectCacheRef.current = map;
          return map;
        }, [sessionState, graphCards]);

        /**
         * 把一个真实会话加入画布。
         *
         * 判据是**会话真实存在**，而不是「此刻在 `graphCards` 里」：普通空白会话可能
         * 因为同工作区还有更新的一条而暂时不在候选列表里；用户已经把它拖进画布时
         * 必须留下 —— 先让它进 `stagedSessions`，`graphCards` 会按上面的规则把它保下来。
         */
        const stageSession = useCallback((sessionId) => {
          if (typeof sessionId !== 'string' || sessionId === '') return;
          const summary = sessionState.byId[sessionId];
          /*
           * 目标（员工）记录可能比会话表先到：这时 `sessionState` 里还没有它，
           * 但左侧已经有「未命名员工」卡片，必须能拖进画布。
           */
          const knownTarget = targetIds.has(sessionId);
          if (!knownTarget && (summary === undefined || summary.origin === 'subagent')) return;
          if (archivedSessionIds.includes(sessionId)) return;
          graphStore.stageSession(sessionId);
        }, [sessionState, archivedSessionIds, targetIds, graphStore]);

        /** 把待连线会话移出画布；已连线的会话不在这里移除（那要删箭头）。 */
        const unstageSession = useCallback((sessionId) => {
          graphStore.unstageSession(sessionId);
        }, [graphStore]);

        /**
         * 画布布局：左边是**用户从选择器拖进来的待连线会话**，右边是已经连成树的会话。
         *
         * 画布不再平铺全部会话：谁出现在画布上由用户在选择器里决定。待连线卡片连上
         * 箭头之后自动从左侧列进入右侧的树；删掉箭头又回到待连线列。
         */
        /*
         * 布局只依赖卡片的 key / workspaceKey，不依赖标题、running 或预览文本。
         * 用签名当依赖，避免会话状态更新时整张图重新排版、所有 item 对象换新。
         */
        const graphLayoutKey = useMemo(() => graphCards.map((card) => card.key + '\u0000'
          + (card.workspaceKey === undefined ? '' : card.workspaceKey)).join('\u0001'), [graphCards]);
        const graphLayout = useMemo(() => plan.buildGraphLayout({
          edges: graphState.edges, graphCards, graphModel, stagedSessions, treeOrder, workspaceOrder,
        }), [graphState.edges, graphLayoutKey, graphModel, stagedSessions, treeOrder, workspaceOrder]);
        /**
         * 左侧二级选择器的数据：工作区 → **还没加入画布**的会话。
         *
         * 一旦会话被拖进画布（待连线）或已经连进树，它就不再出现在左侧：列表里始终只有
         * 「还能加入的」，用户不用在已加入的条目里辨认状态。把它移出画布（卡片右上角 ×，
         * 或删掉箭头后回到待连线再移出）之后，它会重新出现在这里。
         *
         * 分组、字母排序与「空工作区补组」都交给模型（`groupSessionsByWorkspace`）。
         * **没有可选项的工作区也要保留组行**：每个工作区行右侧都有「创建会话 / 创建员工」
         * 两个入口，组一隐藏，用户就没法给这个工作区建第一张卡片。
         *
         * **空白会话**：普通空白会话（没输入过内容）也会显示成「未命名会话」卡片，
         * 方便建完马上在任务分派里看到；`graphCards` 已按工作区只保留最近更新的一条，
         * 不会把历史空壳全列出来。带目标记录的空会话仍显示成「未命名员工」。
         */
        const pickerGroups = useMemo(() => plan.buildPickerGroups({
          graphCards, graphCardById, edges: graphState.edges,
          stagedSessions, graphModel, items, t,
        }), [graphCards, graphCardById, graphState.edges, stagedSessions, graphModel, items, t]);
        /**
         * 把画出来的箭头换算成 Host 的绑定表，并在它变化时同步过去。
         *
         * 边两端就是会话 id，所以这里只需要「这个会话还在不在册、叫什么名字」——
         * 不再有「窗格 → 会话」那一层解析，换会话、关窗格都不会影响结果。
         */
        const bindings = useMemo(() => plan.buildBindings({
          edges: graphState.edges, graphCardById, graphModel,
        }), [graphState.edges, graphCardById, graphModel]);
        /*
         * 会话表到了没有。
         *
         * 刷新页面时，**箭头和会话表是两条各自异步的线**：箭头从 Host 读回来（快），
         * 会话表从会话服务读回来（慢一点）。如果箭头先回来、会话表还没到，算绑定表时
         * 两端都会「查无此会话」→ 算出来是空表 → 同步器以为用户把箭头全删了，于是把
         * Host 上存好的树清掉。**这就是「刷新一次就没了」的真正原因。**
         *
         * 所以在会话表到达之前，一次同步都不发。
         */
        const rosterReady = sessionState.ids.length > 0;
        /** Host 上一次读回来的绑定条数：判断「本地空表」是不是真的清空动作。 */
        const hostBindingCount = useRef(0);
        /** 本轮有没有用户主动加/删边的动作（由画布动作回调打标）。 */
        const edgesEdited = useRef(false);
        /*
         * 图还没有权威来源时**一次都不发**。
         *
         * `graphReadyForSave` 在两个来源之一就绪后才为真：保存的布局里有图，或 Host
         * 绑定表已经读回来。少了这道闸，刷新/重启时「会话表先到、图还没恢复」的那一小段
         * 会算出一张空表并推给 Host，把服务端存好的箭头全清掉。
         */
        const graphReady = graphReadyForSave || savedGraphOwned.current;
        /*
         * 有边指向已删除的会话时只跳过受影响的发起方，不再整轮放弃：
         * 原来一条失效边就会让用户新画的箭头全部推不上去。 */
        const brokenEdgeOwners = useMemo(() => {
          const owners = new Set();
          for (const edge of graphState.edges) {
            if (!graphCardById.has(edge.from) || !graphCardById.has(edge.to)) owners.add(edge.from);
          }
          return owners;
        }, [graphState.edges, graphCardById]);
        /*
         * 会话被删除后，画布保存的边/待连线可能还引用着它（例如从侧边栏删了会话，
         * 而任务分派画布这一轮没有人为删边）。这类悬空引用会让 `brokenEdgeOwners`
         * 永远跳过相关发起方，Host 上的旧绑定也就一直不更新，派单时才会撞上
         * `session "..." not found`。所以会话表就绪后，主动把已经不存在的会话
         * 从图/窗格里清掉：跳过该发起方的闸门随之解除，同步器会把绑定表修正。
         */
        useEffect(() => {
          if (sessionState.phase !== 'ready' || !graphReady) return;
          const stale = plan.findStaleGraphSessions({
            edges: graphState.edges, stagedSessions, treeOrder,
            sessionState, targetIds, targetState,
          });
          for (const id of stale) paneActions.forgetSession(id);
        }, [sessionState, graphReady, graphState.edges, stagedSessions, treeOrder, targetIds, targetState, paneActions, plan]);

        /* 布局树 → 元素树的三层递归在 client.view.board.js。 */
        const boardRenderer = board.createBoardRenderer({
          PaneFrame, Splitter, panes, panePlan, paneTints, workspaceById,
          splitChoices, replaceChoices, workspaceSessions, reusableBlankByWorkspace,
          activeKey, dragFrom, dragOver, startPaneDrag, hoverPane, endPaneDrag,
          paneActions, model, t, css, cx, sessions, uiWorkspace, SessionProvider, renderSlot,
          createWorkspaceFromDirectory, describeAddError, openWorkspaceDirectory,
          requestSessionDelete, agentPresets, presetOptions, presetDefaultId, mcpState, skillState,
        });
        const { renderNode, renderPane } = boardRenderer;

        /*
         * 任务分派卡片的浮动窗格。
         *
         * 浮窗不是另写一套会话视图：它把同一个 PaneFrame 渲染进一个绝对定位的容器，
         * 所以输入、切换/新建会话、替换工作区、标签栏全部照旧。它需要一个真实注册的
         * pane key（见 `paneStore.addFloatingPane`），但不在布局树里，因此不占棋盘格子。
         *
         * 位置与层级只活在客户端 state：浮窗是临时视图，不写保存布局。
         * 切回平铺模式时全部关闭，免得浮窗叠在棋盘上。
         */
        /*
         * 浮窗（打开/置顶/拖动/缩放/渲染）在独立 hook 里。它需要窗格渲染函数，
         * 因此放在 renderPane 之后调用；返回的状态供派单接线与根节点使用。
         */
        const floatingState = floating.useFloatingPanes({
          paneActions, panePlan, panes, items, model, renderPane, PaneFrame, t, css, cx,
        });
        const { floatingPanes, setFloatingPanes, rootRef, floatingNodes, openFloatingPane } = floatingState;

        /*
         * 「说话」卡片：会话从运行变为空闲（回答完成）时，如果它的会话显示窗口
         * 没有打开，就自动打开一张浮窗。
         *
         * 判断「已打开」要按当前可见的窗口来：
         *   - 任务分派画布里只有浮窗算可见；
         *   - 平铺模式里棋盘格子上的窗格也算，浮窗本来就算。
         * 只跟踪 `sessionState` 的 running 由 true → false，首次挂载只记录基线，
         * 不会把本来就空闲的说话卡片一挂载就弹窗。
         */
        const previousRunningRef = useRef(new Map());
        useEffect(() => {
          const { next, finished } = plan.talkerCompletions(previousRunningRef.current, sessionState, talkers);
          previousRunningRef.current = next;
          if (finished.length === 0) return;
          for (const id of finished) {
            const hasFloating = floatingPanes.some((entry) => panePlan.get(entry.paneKey)?.sessionId === id);
            if (hasFloating) continue;
            const hasVisibleTile = modeState.mode !== graphModel.MODE_GRAPH
              && panes.some((pane) => pane.floating !== true && panePlan.get(pane.key)?.sessionId === id);
            if (hasVisibleTile) continue;
            const card = graphCardById.get(id);
            const cardWorkspace = card === undefined || typeof card.workspaceKey !== 'string' ? '' : card.workspaceKey;
            const targetWorkspace = targetState.byId[id]?.workspaceId;
            const workspaceId = cardWorkspace !== ''
              ? cardWorkspace
              : (typeof targetWorkspace === 'string' ? targetWorkspace : '');
            openFloatingPane(id, workspaceId);
          }
        }, [sessionState, talkers, floatingPanes, panePlan, panes, modeState.mode, graphModel, graphCardById, targetState, openFloatingPane, plan]);


        /*
            onClick: () => viewModeStore.setMode(graphModel.MODE_GRAPH),
          }, t('mode.graph')));

        /**
         * 卡片上的实时状态：目标阶段 + 待审核计数。
         *
         * 只依赖会话 id 列表轮询（默认 1.5s）：目标状态活在 Host 的 goal 服务里，
         * 客户端会话列表的 `running` 看不到 paused/blocked/待审核。任务分派模式之外
         * 不轮询，切回平铺时把状态清空。
         */
        /*
         * 派单接线（绑定表读取/同步、光效、卡片状态、浮窗清理）在独立 hook 里。
         * 它只接收 store 与当前状态，不读本组件的闭包；返回轮询到的卡片状态。
         */
        const dispatchWiring = wiring.useDispatchWiring({
          fx, paneActions, panes, panePlan, graphStore, graphModel, savedGraphOwned,
          hostBindingCount, graphActions, bindings, rosterReady, graphReady,
          edgesCount: graphState.edges.length, edgesEdited, brokenEdgeOwners,
          mode: modeState.mode, floatingPanes, setFloatingPanes,
          graphCards, setGraphReadyForSave,
        });
        const { cardStates } = dispatchWiring;


        /*
         * GraphBoard 包了 memo，动作对象必须尽量稳定。titleOf / openFloating 需要读
         * 最新的卡片索引与会话表，用 ref 读取即可，不需要把 sessionState 放进依赖，
         * 否则每次会话更新都会换掉整份 actions、让画布整块重渲染。
         */
        const graphCardByIdRef = useRef(graphCardById);
        graphCardByIdRef.current = graphCardById;
        const sessionStateRef = useRef(sessionState);
        sessionStateRef.current = sessionState;
        /* 动作对象必须稳定：GraphBoard 包了 memo，actions 每次新建会让它整块重渲染。 */
        const graphBoardActions = useMemo(() => ({
            /*
             * 画布上的加/删边要打一个「用户动过图」的标：只有这种动作才有资格把
             * 空表推给 Host。冷启动时的空表一律当作「还没加载好」。
             */
            addEdge: (from, to) => {
              edgesEdited.current = true;
              return graphActions.addEdge(from, to);
            },
            removeEdge: (from, to) => {
              edgesEdited.current = true;
              return graphActions.removeEdge(from, to);
            },
            // 少了这一行：编辑器打开后点「保存」会调一个 undefined —— 什么都不发生。
            setNote: graphActions.setNote,
            /*
             * 卡片工作说明：Host 持久化，并在会话每次模型请求前注入。
             * 旧部署没有这三个方法时，卡片上的文档图标不渲染。
             */
            readWorkNote: graphActions.readWorkNote,
            saveWorkNote: graphActions.saveWorkNote,
            clearWorkNote: graphActions.clearWorkNote,
            /* 便签墙。 */
            /* 目标墙：按工作区读写三级目标树。 */
            loadGoalWall: graphActions.loadGoalWall,
            ...graphActions.meetingActions,
            saveGoalWall: graphActions.saveGoalWall,
            addGoalPhase: graphActions.addGoalPhase,
            addGoalTask: graphActions.addGoalTask,
            loadNotes: graphActions.loadNotes,
            addNote: graphActions.addNote,
            updateNote: graphActions.updateNote,
            removeNote: graphActions.removeNote,
            readActivity: graphActions.readActivity,
            /*
             * 活动流里只有会话 id，显示成人话需要标题。优先用画布卡片上已经解析好的
             * 名字；查不到时退回 id 前 12 位，别让一行里出现完整 uuid。
             */
            titleOf: (sessionId) => {
              const card = graphCardByIdRef.current.get(sessionId);
              if (card !== undefined && typeof card.label === 'string' && card.label !== '') return card.label;
              const summary = sessionStateRef.current.byId[sessionId];
              const title = summary === undefined ? undefined : summary.title;
              if (typeof title === 'string' && title !== '') return title;
              return typeof sessionId === 'string' ? sessionId.slice(0, 14) : '';
            },
            /*
             * 改卡片名称：走平台官方重命名（GraphActions 在 client.js 里实现）。
             * 画布卡片与左侧选择器共用它；旧部署没有这个方法时，两处的铅笔图标
             * 都不渲染，不会出现点了没反应的按钮。
             */
            renameSession: graphActions.renameSession,
            /*
             * 点卡片 = 打开这张卡片对应会话的浮动窗格，不再切回平铺。
             * 工作区 id 用来给浮窗里的 PaneFrame 找标题与替换菜单。
             */
            openFloating: (sessionId) => {
              const card = graphCardByIdRef.current.get(sessionId);
              openFloatingPane(sessionId, card === undefined ? '' : card.workspaceKey);
            },
            /*
             * 删除会话：左侧每一张卡片（普通会话 / 空白会话 / 目标员工）都走
             * 平台会话删除的确认弹窗；会话删掉后 client.js 的 onDeleted 会同时
             * 清掉目标记录和牵涉的箭头。
             */
            deleteSession: (sessionId, displayTitle) => {
              if (typeof requestSessionDelete !== 'function') {
                setAddError(t('graph.deleteUnavailable'));
                return;
              }
              const accepted = requestSessionDelete(sessionId, displayTitle);
              if (accepted === false) setAddError(t('graph.deleteUnavailable'));
            },
            createSession: createPickerSession,
            createTarget: createPickerTarget,
            stageSession,
            unstageSession,
            toggleTalker,
            loadLatestTurn: paneActions.readLatestTurn,
        }), [
          edgesEdited, graphActions, requestSessionDelete,
          setAddError, t, createPickerSession, createPickerTarget, stageSession,
          unstageSession, openFloatingPane, toggleTalker, paneActions.readLatestTurn,
        ]);

        const graphBoard = h(GraphBoard, {
          rail: GraphRail,
          key: 'graph',
          GraphCard,
          hoverPreview,
          icons: graphIcons,
          picker: graphPicker,
          dialogs: graphDialogs,
          railState: graphRailState,
          geometry: graphGeometry,
          cards: graphCards,
          states: cardStates,
          talkers,
          previews: sessionPreviews,
          edges: graphState.edges,
          /*
           * 一行自诊断。用户报「箭头没了」时，这一行能直接分清是：
           *   构建没更新（build 标记对不上）/ 读不到 Host 绑定表（状态不是 ready）/
           *   读到了但没恢复出来（关系数是 0）。
           */
          diagnostic: 'build ' + build
            + ' · 关系 ' + String(graphState.edges.length)
            + ' · 会话 ' + String(graphCards.length)
            + ' · 待连线 ' + String(stagedSessions.size)
            + ' · 状态 ' + String(Object.keys(cardStates).length)
            + ' · 同步 ' + dispatchState.status
            + (dispatchState.error === null || dispatchState.error === undefined ? '' : '（' + dispatchState.error + '）'),
          layout: graphLayout,
          graph: graphModel,
          pickerGroups,
          videoViewerAvailable: videoViewerState === true,
          onOpenVideoViewer: openVideoViewer,
          imageEditorAvailable: imageEditorState === true,
          onOpenImageEditor: openImageEditor,
          actions: graphBoardActions,
          workspaceId: currentWorkspaceId,
          goalWall: GoalWall, meetingPanel: MeetingPanel, workspaceOptions, workspaceSessions,
          t,
          css,
          cx,
          degraded: dispatchState.status === 'unavailable',
        });

        /**
         * 这次保存能不能带上一份可靠的分派图。
         *
         * 两个来源：
         *   - 保存结构里本来就有图，恢复后它仍是权威快照；
         *   - 或者 Host 绑定表已经成功读回、并且“反推成边”的处理已经跑完。
         */
        const graphSnapshotReady = savedGraphOwned.current
          || (dispatchState.status === 'ready' && graphReadyForSave);
        /** 这次保存写哪一部分：当前面板模式就是作用域。 */
        const saveScope = modeState.mode === 'graph' ? 'graph' : 'tiles';
        /**
         * 当前模式有没有值得保存的东西。
         *
         *   - 平铺模式：至少一个窗格（只保存棋盘布局，不再顺手写当前的图）；
         *   - 任务分派模式：图已经读回来。空图也可以保存 —— 它表示“当时确实没有
         *     箭头”，恢复时据此阻止 Host 的旧绑定把箭头填回来。
         */
        const canSaveLayout = saveScope === 'graph' ? graphSnapshotReady : panes.length > 0;
        /**
         * 有保存的布局、但还在等会话/模式清单就绪时，棋盘会暂时为空。
         * 这时显示“正在恢复…”而不是误导性的“还没有打开的工作区”。
         */
        const awaitingSavedLayout = savedLayoutAvailable
          && !paneState.initialized
          && panes.length === 0
          && workspaceIds.length > 0;

        /**
         * 保存当前模式对应的那一部分：
         *   - 平铺模式：棋盘 + 窗格会话/模式；分派图沿用上一次保存的；
         *   - 任务分派模式：分派图；棋盘沿用上一次保存的。
         *
         * 另一部分不会被这次保存清空；保存结构不记录面板模式，刷新后固定从平铺
         * 模式开始。保存失败只在这条通用错误行里说一句，不弹窗、不阻塞界面。
         */
        /*
         * 保存逻辑（读回另一部分、解析会话、等 Host 确认）在独立 hook 里。
         * 这里只传当前模式与快照，拿回按钮状态与保存动作。
         */
        const layoutSave = save.useLayoutSave({
          paneActions, paneState, panePlan, workspaceById, graphState, stagedSessions,
          talkers, sessionState, targetIds, archivedSessionIds, t, saveScope, canSaveLayout,
          setSavedLayoutAvailable, setAddError,
        });
        const { saveState, handleSaveLayout } = layoutSave;


        return h('div', { className: css.root, [BOARD_MARKER]: 'true', ref: rootRef },
          renderPanelHeader({
            t,
            modeState,
            viewModeStore,
            graphModel,
            saveState,
            canSaveLayout,
            onSave: handleSaveLayout,
            accelerateEnabled,
            accelerateBusy,
            onToggleAccelerate: toggleAccelerate,
            memoryInfo,
            addBusy,
            addable,
            items,
            onPickWorkspace: pickWorkspace,
            runAdd,
            onAdoptWorkspace: adoptWorkspace,
          }),
          addError === null ? null : h('div', { className: css.headError, role: 'alert' },
            h('span', { className: css.headErrorText }, addError),
            h('button', {
              type: 'button',
              className: css.iconButton,
              title: t('panel.dismiss'),
              'aria-label': t('panel.dismiss'),
              onClick: () => setAddError(null),
            }, h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
              h('path', { d: 'M4 4l8 8M12 4l-8 8', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' })))),
          panes.length === 0
            ? h('div', cx(css.board, css.boardEmpty),
                awaitingSavedLayout
                  ? [
                      h('strong', { key: 'restoring' }, t('board.restoring')),
                      h('span', { key: 'restoringHint' }, t('board.restoringHint')),
                    ]
                  : [
                      h('strong', { key: 'empty' }, t('board.emptyTitle')),
                      h('span', { key: 'emptyHint' }, t('board.emptyBody')),
                    ])
            : modeState.mode === graphModel.MODE_GRAPH
              ? graphBoard
              : h('div', { className: css.board },
                  h('div', { className: css.boardTree }, renderNode(paneState.layout))),
          floatingNodes);
      }
      SplitPanel.displayName = 'SplitPanel';

      return { Splitter, PaneFrame, PaneBody, SplitPanel, installPaneKeys };
    }

    return { createView };
  },
});
