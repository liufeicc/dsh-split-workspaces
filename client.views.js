/**
 * 平铺面板的「会话视图」块：每个窗格自己的视图标签栏。
 *
 * 背景：窗格里的对话本体复用共享的 `conversation.content` Factory，而 Git 面板等
 * 插件注册的是 `conversation.view` 子槽位（主对话 header 里的“对话 / 轨迹 / Git”
 * 那排标签）。平铺窗格不渲染主对话 header，于是这些视图在窗格里根本没有入口。
 *
 * 本块只做两件事，且都不复制任何插件自己的界面：
 *   1. 从 `conversation.view` 槽位读出当前已注册的视图清单（id + 标签），包装成
 *      一个可订阅的小数据源；注册表或语言变化时通知窗格重渲染；
 *   2. 生成窗格主体：在 Factory 内容上方加一条标签栏，把用户选中的视图 id 作为
 *      owner prop 传给 `conversation.session`（平台的默认视图区正是读这个 prop）。
 *
 * “轨迹”只在主对话里提供，平铺窗格的标签栏固定不列它：窗格本来就窄，轨迹是逐事件
 * 调试视图，用户明确要求从平铺里去掉；主对话的轨迹不受影响。
 *
 * 关键的零影响约束：没装额外视图插件时，槽位里只有 Chat 一个视图（甚至一个都没有）。
 * 这时本块不渲染标签栏，并且仍然把 `chat`（或什么都不传）交给平台 —— 与改造前
 * 写死 Chat 的行为完全一致，平铺面板不会因为“没装 Git 插件”而变样。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.views.js')` 取得本块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.views.js',
  factory(require) {
    const React = require('react');
    const { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore } = React;
    const h = React.createElement;

    /**
     * 轮次导航桥：平台 ChatView 通过它发布「每一轮问答」的数据（问题、锚点、跳转函数）。
     *
     * 为什么走全局对象：数据在平台聊天视图的闭包里（`navigation.items()`、
     * `navigateToTurn`），插件跨包拿不到；平台那边已经加了极小的发布口
     * （见 tools/dsh-turnrail-patch.mjs）。没有补丁时这里拿不到东西，标签栏
     * 只是不显示方格，其他行为不变。
     *
     * @returns 桥对象；没有 window 时 undefined。
     */
    function ensureTurnRailBridge() {
      if (typeof window === 'undefined') return undefined;
      const existing = window.__dshTurnRailBridge;
      if (existing !== undefined && existing !== null) return existing;
      const sessions = new Map();
      const paneSessions = new Set();
      const selectedTurns = new Map();
      const listeners = new Set();
      const notify = () => {
        for (const listener of [...listeners]) {
          try {
            listener();
          } catch {
            /* 单个订阅者坏了不能影响其他窗格 */
          }
        }
      };
      const bridge = {
        /**
         * 注册某个会话的轮次数据。
         *
         * @param sessionId - 会话 id。
         * @param api - `{ items, activeTurn, busyTurn, navigate, t }`。
         * @returns 注销函数。
         */
        register(sessionId, api) {
          sessions.set(sessionId, api);
          notify();
          return () => {
            if (sessions.get(sessionId) === api) sessions.delete(sessionId);
            notify();
          };
        },
        get(sessionId) {
          return sessions.get(sessionId);
        },
        /**
         * 标记某个会话是否正显示在平铺窗格里。
         *
         * 平台 ChatView 用它决定要不要「只渲染当前轮」——主对话不标记，
         * 所以主对话的完整历史不受影响。
         *
         * @param sessionId - 会话 id。
         * @param on - 是否属于平铺窗格。
         */
        markPane(sessionId, on) {
          if (on === true) paneSessions.add(sessionId);
          else paneSessions.delete(sessionId);
          notify();
        },
        isPane(sessionId) {
          return paneSessions.has(sessionId);
        },
        /**
         * 记录平铺窗格里用户点选的那一轮。
         *
         * 单轮渲染不能用「滚动位置」判断：一旦只渲染当前轮，别的轮次的节点
         * 就不在 DOM 里，滚动定位不到它，会永远停在原来那一轮。所以由点击
         * 方框显式记录选择。
         *
         * @param sessionId - 会话 id。
         * @param turn - 轮次号；undefined 表示回到完整列表。
         */
        selectTurn(sessionId, turn) {
          if (typeof turn === 'number') selectedTurns.set(sessionId, turn);
          else selectedTurns.delete(sessionId);
          notify();
        },
        getSelected(sessionId) {
          return selectedTurns.get(sessionId);
        },
        subscribe(listener) {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
      };
      window.__dshTurnRailBridge = bridge;
      /* 让晚于桥创建的界面（如输入框工具行的「删除本轮对话」按钮）能重新订阅。 */
      if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        window.dispatchEvent(new CustomEvent('dsh-turnrail-bridge-ready'));
      }
      return bridge;
    }

    /**
     * 解析槽位注册项上的 `label`。
     *
     * 平台自己的解析规则就是“函数就调用一次、否则原样返回”（见
     * `@deepseek-ai/dsh-client-ui-slots` 的 `resolveSlotLabel`）。这里不 require 那个
     * 模块，只复刻这一行行为：少一个运行时依赖，插件在精简客户端里也能加载。
     * 标签函数抛错或返回空值时回落到视图 id —— 标签栏上宁可见到一个 id，也不能
     * 因为某个第三方视图的文案函数坏了就让整条标签栏消失。
     *
     * @param entry - `conversation.view` 的已注册项（`{ options }`）。
     * @returns 可显示的文字。
     */
    function labelOf(entry) {
      const id = entry.options.id;
      const label = entry.options.label;
      try {
        const value = typeof label === 'function' ? label() : label;
        return typeof value === 'string' && value !== '' ? value : id;
      } catch {
        return id;
      }
    }

    /**
     * 建一个“当前有哪些会话视图”的小数据源。
     *
     * 为什么不用 React state 存在某个组件里：视图清单是全局注册表的事实，任何窗格
     * 都可能同时需要它；做成 source 后，每个窗格各自订阅、各自重渲染，注册表变化
     * 时不会互相牵动。`getVersion()` 返回单调递增的整数，正好满足
     * `useSyncExternalStore` 对“快照必须可比较”的要求；真正的清单由 `read()` 现算，
     * 因为标签文案可能随语言变化。
     *
     * @param ctx - 插件上下文（需要 `slots` / `locale`）。
     * @returns `{ subscribe, getVersion, read }`。
     */
    function createViewTabs(ctx) {
      let version = 0;
      const listeners = new Set();
      const bump = () => {
        version += 1;
        // 复制一份再遍历：订阅者在通知里退订时不能影响这一轮通知。
        for (const listener of [...listeners]) {
          try {
            listener();
          } catch {
            /* 某个窗格的重渲染出错不该拖垮其它窗格 */
          }
        }
      };
      const subscribe = (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      };
      const getVersion = () => version;

      /** 现算当前可显示的视图清单，顺序沿用槽位注册表自己的顺序。 */
      const read = () => {
        const tabs = [];
        for (const entry of ctx.slots.entries('conversation.view')) {
          const id = entry.options?.id;
          // 平台只投影带 id 的注册项；没有 id 的条目无法被 `only` 选中。
          if (id === undefined) continue;
          // 轨迹是主对话的逐事件调试视图；平铺窗格固定不列出它。
          if (id === 'trajectory') continue;
          tabs.push({ id, label: labelOf(entry) });
        }
        return tabs;
      };

      /*
       * 订阅两个会改变清单外观的来源：
       *   - 视图注册表：装/卸插件时增删标签；
       *   - 语言：标签函数返回的文案会变。
       *
       * 全部挂在本插件自己的 effect 生命周期里，插件卸载时一次清干净。
       */
      const disposers = [];
      if (typeof ctx.slots.subscribe === 'function') {
        disposers.push(ctx.slots.subscribe('conversation.view', bump));
      }
      if (typeof ctx.locale?.subscribe === 'function') {
        disposers.push(ctx.locale.subscribe(bump));
      }
      ctx.effect(() => () => {
        for (const dispose of disposers.splice(0)) {
          try {
            dispose();
          } catch {
            /* 卸载阶段服务可能已经先走，清理失败不需要再把插件拖垮 */
          }
        }
        listeners.clear();
      }, 'split-workspaces: view tabs');

      return { subscribe, getVersion, read };
    }

    /**
     * 生成窗格主体组件。
     *
     * @param deps.css - class 名对照表。
     * @param deps.cx - class 名拼接工具。
     * @param deps.viewTabs - `createViewTabs` 的返回值。
     * @returns 注册到 `split-workspaces.pane` 的 React 组件。
     */
    function createPaneBody({ ctx, css, cx, viewTabs }) {
      /**
       * 建一个只负责“把当前选中的视图 id 传给平台会话区”的局部视图组件。
       *
       * 为什么每次选中变化都生成一个新组件：平台 Factory 的 `views` 局部槽位是
       * 一个组件类型，选中视图是它闭包里的常量；换视图换组件类型，平台会重新
       * 挂载视图区，正好让 Git 面板按自己的生命周期初始化。它不复制 Git 面板，
       * 只把 `view` 这个 owner prop 递给 `conversation.session`。
       *
       * @param activeId - 当前选中的视图 id，`null` 表示交给平台默认解析。
       */
      function makeViews(activeId) {
        function PaneConversationViews(props) {
          return props.renderSlot('conversation.session', activeId === null ? {} : { view: activeId });
        }
        PaneConversationViews.displayName = 'PaneConversationViews';
        return PaneConversationViews;
      }

      /**
       * 窗格主体。
       *
       * 标签栏只在“有会话、会话不空白、至少两个视图”时出现；其余情况只是把
       * 原来的 Factory 内容包在一个布局壳里，壳本身不改变任何视觉。
       */
      const PaneBody = memo(function PaneBody(props) {
        // 订阅视图清单：注册表 / 语言 / 开发者工具变化时本组件重渲染。
        useSyncExternalStore(viewTabs.subscribe, viewTabs.getVersion, viewTabs.getVersion);
        const tabs = viewTabs.read();
        const [selectedId, setSelectedId] = useState(null);
        /*
         * 选中的视图可能刚刚被卸载（例如 Git 插件被停用），也可能初始时还没拿到清单。
         * 回退顺序与平台一致：用户选过的 → Chat → 第一个可用视图 → 交给平台默认。
         */
        const active = tabs.find((tab) => tab.id === selectedId)
          ?? tabs.find((tab) => tab.id === 'chat')
          ?? tabs[0]
          ?? null;
        const activeId = active === null ? null : active.id;
        const views = useMemo(() => makeViews(activeId), [activeId]);
        const factoryOptions = useMemo(() => ({ slots: { views } }), [views]);
        /*
         * 只订阅 `openState` 和 `blank` 两个字段，不订阅整个会话快照。
         *
         * 这个组件每重渲染一次，就会把下面整个 `conversation.content` Factory
         * 重新渲染一遍；而流式输出时会话快照每个 token 都会变。四个窗格同时
         * 输出时，按整个快照订阅等于每个 token 都多跑一遍对话视图的渲染。
         * `useSession` 是带选择器的（`Object.is` 比较结果），这里返回的都是
         * 原始值，所以只有会话开关 / 空白状态真正变化时才会重渲染。
         */
        const openState = props.useSession((value) => value?.openState);
        const blank = props.useSession((value) => value?.blank === true);
        /*
         * 「正在打开」不等于「还在等第一条消息」。
         *
         * 平台在 `data-content-phase=settling` 时会把**整块输入区**隐藏
         * （`[data-content-phase=settling] .composerSeat{visibility:hidden}`），
         * 于是目标栏、任务栏、token 速率栏会跟着一起消失。主对话的判定是
         * 「会话还是空白 + 正在打开」（见 `ConversationMainPanel`），不是只要
         * `openState === 'loading'` 就算 —— 已有历史的会话在重连/重新打开时，
         * 内容可以照常显示，把输入区藏掉只会造成几秒钟的闪烁。
         *
         * `blank` 初值是 true，但平台在 retain / 列表同步时会先按会话表校正
         * （`handleBlank`），所以已有历史的会话不会被误判成空白。
         */
        const settling = openState === undefined
          || (openState === 'loading' && blank === true);
        /*
         * 空白会话不显示标签栏：与主对话 header 的规则一致（第一条消息发出前
         * 只有 Hero 和输入框，没有视图标签）。会话一开始，标签栏自动出现。
         */
        const showTabs = !settling && blank !== true && tabs.length > 1;
        /*
         * 轮次导航：平台聊天视图把每一轮问答发布到全局桥上，这里订阅后
         * 自己画一排小方框（悬停看问题、点击跳转并按需加载）。
         */
        const bridge = useMemo(() => ensureTurnRailBridge(), []);
        const [rail, setRail] = useState(null);        /*
         * 轮次栏的可见性与标签栏**无关**。
         *
         * 平台默认只有 chat 一个视图时 `showTabs` 是 false，早先整条轨道嵌在
         * 标签栏里，于是「没有第二个 view 插件」的部署等于没有轮次导航。
         */
        const showRail = !settling && blank !== true
          && rail !== null && Array.isArray(rail.items) && rail.items.length > 1;
        const railRef = useRef(null);
        /* 对话区右键菜单：位置、选中文本、所属窗格。 */
        const [menu, setMenu] = useState(null);
        const menuRef = useRef(null);
        useEffect(() => {
          if (menu === null) return undefined;
          const close = (event) => {
            if (menuRef.current !== null && typeof menuRef.current.contains === 'function'
              && menuRef.current.contains(event.target)) return;
            setMenu(null);
          };
          /*
           * 用冒泡阶段的 click，不用捕获阶段的 mousedown。
           *
           * 捕获阶段的 mousedown 会先于菜单项的 onClick 执行；一旦菜单被卸载，
           * onClick 就永远不会触发——「通俗解释」点了没反应正是这个原因。
           */
          window.addEventListener('click', close);
          window.addEventListener('scroll', close, true);
          return () => {
            window.removeEventListener('click', close);
            window.removeEventListener('scroll', close, true);
          };
        }, [menu]);
        /* 上一次看到的最后一轮/轮次数：用来发现「又开了一轮新的问答」。 */
        const lastRailTurnRef = useRef(undefined);
        const lastRailCountRef = useRef(0);
        /* 点击轮次方框期间抑制自动滚动：navigate 会重载 items，容易被误判成新消息。 */
        const suppressRailScrollRef = useRef(false);
        /* 每次桥通知都递增：选区变了但 rail 对象没变时，也要让 ChatView 重渲染。 */
        const [, setRailTick] = useState(0);
        useEffect(() => {
          /* 重新打开窗格时清掉上一次的固定轮次，默认回到「跟随最新」。 */
          if (bridge !== undefined && typeof bridge.selectTurn === 'function'
            && typeof props.sessionId === 'string' && props.sessionId !== '') {
            bridge.selectTurn(props.sessionId, undefined);
          }
          if (bridge === undefined || typeof props.sessionId !== 'string' || props.sessionId === '') {
            setRail(null);
            return undefined;
          }
          const read = () => {
            const api = bridge.get(props.sessionId) ?? null;
            setRail(api);
            /* 选区/轮次数据变化时，让 ChatView 跟着重渲染。 */
            setRailTick((value) => value + 1);
            /*
             * 又开了一轮新的问答：说明用户刚发了新消息。
             * 这时把「固定到某一轮」清掉，回到自动跟随最新，并把这排方框滚到最右。
             */
            const items = api !== null && Array.isArray(api.items) ? api.items : [];
            const lastTurn = items.length === 0 ? undefined : items[items.length - 1].turn;
            /*
             * 只有「最后一轮的 turn 变大」才算新消息。
             *
             * 不能用 `items.length` 增长：点击某个轮次方框会触发 navigate 加载历史，
             * 数组变长但最新一轮没变，旧逻辑会把它误判成新消息 —— 清掉用户的固定
             * 选择、再把视野拉回最右。这就是「点一下就被拽回去」的来源。
             */
            const grew = typeof lastTurn === 'number'
              && (typeof lastRailTurnRef.current !== 'number' || lastTurn > lastRailTurnRef.current);
            /*
             * 首次加载：轮次栏从「没有/一轮」变成多轮时，滚到最右（最新）。
             * 之前只靠 effect 滚，但 effect 在 rail 还没渲染时执行、直接 return，
             * 等 rail 出现时依赖没变，就再也不会滚了 —— 新打开会话看到最新内容，
             * 小图标却停在最左。
             */
            const firstLoad = lastRailCountRef.current <= 1 && items.length > 1;
            lastRailCountRef.current = items.length;
            /*
             * 只记录「见过的最大轮次」，不要直接赋 lastTurn。
             *
             * 滚到中间/加载历史时 items 的最后一项会变成较旧的轮次，直接赋值会让
             * 记录值变小；之后再滚回最新，`lastTurn > 记录值` 就被误判成新消息，
             * 于是自动跳到最新。保持只增不减，滚动来回都不会触发 grew。
             */
            if (typeof lastTurn === 'number') {
              lastRailTurnRef.current = typeof lastRailTurnRef.current === 'number'
                ? Math.max(lastRailTurnRef.current, lastTurn)
                : lastTurn;
            }
            if (grew && suppressRailScrollRef.current !== true) {
              /*
               * grew 只表示「最后一轮的 turn 变大」，也就是用户刚发了新消息；
               * 点击轮次改的是 selected，不会让 lastTurn 变大，且点击期间
               * suppressRailScrollRef 会挡住 navigate 触发的重载。
               *
               * 所以这里必须无条件清掉固定并跟到最新：发送消息后用户期望看到
               * 刚发出的这一轮，哪怕之前固定过某一轮。
               */
              if (typeof bridge.selectTurn === 'function') {
                bridge.selectTurn(props.sessionId, undefined);
              }
              requestAnimationFrame(() => {
                const element = railRef.current;
                if (element !== null) element.scrollLeft = element.scrollWidth;
              });
            }
            if (firstLoad && suppressRailScrollRef.current !== true) {
              const selected = typeof bridge.getSelected === 'function'
                ? bridge.getSelected(props.sessionId)
                : undefined;
              if (selected === undefined) {
                requestAnimationFrame(() => {
                  const element = railRef.current;
                  if (element !== null) element.scrollLeft = element.scrollWidth;
                });
              }
            }
          };
          read();
          /* 热更新时 window 上可能还留着旧版桥对象：方法不存在就跳过。 */
          if (typeof bridge.markPane === 'function') bridge.markPane(props.sessionId, true);
          const unsubscribe = bridge.subscribe(read);
          return () => {
            if (typeof bridge.markPane === 'function') bridge.markPane(props.sessionId, false);
            unsubscribe();
          };
        }, [bridge, props.sessionId]);
        /*
         * 切换会话时把轮次栏滚到最新一轮；**不要依赖 `rail`**。
         *
         * `read()` 每次订阅回调都会 setRail(api)，rail 引用一变这个 effect 就重跑，
         * 于是用户点某个轮次方框（只是想固定看那一轮）也会被拉回最右。
         * 「发送新消息后滚到最右」由 read() 里的 grew 分支负责，这里只处理
         * 会话切换/首次挂载。
         */
        useEffect(() => {
          const element = railRef.current;
          if (element === null) return;
          if (typeof bridge.getSelected === 'function' && bridge.getSelected(props.sessionId) !== undefined) return;
          const frame = requestAnimationFrame(() => {
            element.scrollLeft = element.scrollWidth;
          });
          return () => cancelAnimationFrame(frame);
        }, [bridge, props.sessionId]);
        /**
         * 对话区右键菜单。
         *
         * 选中文本时多出「解释所选内容」：派发 `dsh-btw:explain`，由旁注插件
         * 打开它自己的浮层、预填并自动发送（旁注不打断对话）。
         * 「通俗解释」要按用户输入发送：写入当前窗格的 composer 并回车。
         */
        const openContextMenu = (event) => {
          if (typeof window === 'undefined') return;
          const selection = typeof window.getSelection === 'function' ? window.getSelection() : null;
          const selected = String(selection?.toString() ?? '').trim().slice(0, 500);
          event.preventDefault();
          const pane = typeof event.currentTarget.closest === 'function'
            ? event.currentTarget.closest('[data-pane]')
            : null;
          setMenu({ x: event.clientX, y: event.clientY, selected, pane });
        };
        /**
         * 把文本写进 composer 并回车，等价于用户输入后发送。
         *
         * React 受控输入框不能直接改 `value`：必须走原型上的 setter 再派发
         * input 事件，React 才会把新值收进 state，随后 Enter 才会真的提交。
         */
        const sendPlain = (text) => {
          const sessionId = props.sessionId;

          if (typeof sessionId !== 'string' || sessionId === '') return;
          /*
           * 直接走 Host 的 session.prompt，不经过 composer。
           *
           * 之前尝试“写入输入框 + 合成 Enter”，但平台 composer 既不认
           * `data-composer-input`，也不响应合成的键盘事件，消息根本发不出去。
           * `sessionController` 的远程命名空间是 `session`，`prompt` 接受
           * `{ sessionId, content: [{ type: 'text', text }] }`，等价于用户发言。
           */
          /*
           * 只能用 ctx.get 查服务，不能写 `ctx.remote.session`：
           * Cordis 要求把带点的远程服务键写进插件 inject，否则访问属性会直接
           * 抛 "cannot get property remote.session without inject"，连回退都走不到。
           */
          const session = typeof ctx.get === 'function' ? ctx.get('remote.session') : undefined;
          if (session === undefined || session === null || typeof session.prompt !== 'function') {
            console.warn('[split-workspaces] 发送普通消息失败：remote.session 未就绪',
              typeof session, typeof session?.prompt);
            return;
          }
          void session.prompt({
            /*
             * SessionPromptRequest 的四个必填字段：requestId / sessionId /
             * mode / content。少 requestId 或 mode 会被 Typert 网关注回
             * `wire field "request" failed boundary validation`。
             */
            requestId: 'split-workspaces-' + String(Date.now()) + '-' + Math.random().toString(36).slice(2, 10),
            sessionId,
            mode: 'queue',
            content: [{ type: 'text', text }],
          }).then((result) => {
            /*
             * 远程调用失败时返回 `{ ok: false, error }`，不会 reject；
             * 只挂 catch 会漏掉这种失败，消息看起来“点了没反应”。
             */
            if (result === undefined || result === null || result.ok !== true) {
              console.warn('[split-workspaces] 发送普通消息被拒绝:', result?.error ?? result);
            }
          }).catch((error) => {
            console.warn('[split-workspaces] 发送普通消息失败:', error);
          });
        };
        /*
         * `data-turnrail="ready"` 让 CSS 知道「自定义轮次栏真的显示了」。
         * 补丁没打、只有一轮、或者正在 settling 时它不存在，那时必须保留平台
         * 自带的「加载更早」按钮作为兜底 —— 早先是无条件隐藏，三者任一不成立
         * 就再也加载不了更早的历史。
         */
        const content = h('div', {
          className: css.paneViewContent,
          'data-turnrail': showRail ? 'ready' : undefined,
          onContextMenu: openContextMenu,
        },
          props.renderFactorySlot('conversation.content', {
            variant: 'embedded',
            phase: settling ? 'settling' : 'active',
            hero: false,
          }, factoryOptions));
        return h('div', { className: css.paneViewShell },
          showTabs || showRail
            ? h('div', {
                className: css.paneViewTabs,
                role: showTabs ? 'tablist' : undefined,
                'aria-label': props.t('pane.views'),
              },
                /* 单视图时不渲染标签列表，但轨道照常显示。 */
                showTabs ? h('div', { key: 'tabs', className: css.paneViewTabList },
                  tabs.map((tab) => h('button', {
                    key: tab.id,
                    type: 'button',
                    role: 'tab',
                    'aria-selected': tab.id === activeId,
                    className: cx(css.paneViewTab, tab.id === activeId && css.paneViewTabActive),
                    onClick: () => setSelectedId(tab.id),
                  }, tab.label))) : null,
                showRail
                  ? h('div', { key: 'railwrap', className: css.turnRailWrap },
                    h('button', {
                      key: 'prev',
                      type: 'button',
                      className: css.turnRailArrow,
                      'aria-label': props.t('pane.turnsPrev'),
                      onClick: () => {
                        const element = railRef.current;
                        if (element !== null) element.scrollLeft -= Math.max(120, element.clientWidth * 0.8);
                      },
                    }, '‹'),
                    h('div', {
                      key: 'rail',
                      ref: railRef,
                      className: css.turnRail,
                      role: 'tablist',
                      'aria-label': props.t('pane.turns'),
                    }, rail.items.map((item, index) => {
                      const isLast = index === rail.items.length - 1;
                      const isSelected = typeof bridge.getSelected === 'function'
                        && bridge.getSelected(props.sessionId) === item.turn;
                      const unloaded = item.anchor?.kind === 'unloaded';
                      return h('button', {
                        key: item.turn,
                        type: 'button',
                        role: 'tab',
                        title: typeof item.prompt === 'string' && item.prompt !== ''
                          ? item.prompt.slice(0, 200)
                          : String(index + 1),
                        'aria-selected': isSelected,
                        'aria-label': String(index + 1),
                        className: cx(
                          css.turnRailMark,
                          unloaded && css.turnRailMarkUnloaded,
                          isLast && css.turnRailMarkLast,
                          isSelected && css.turnRailMarkSelected,
                        ),
                        onClick: () => {
                          /*
                           * 点击轮次只做「固定到这一轮」，不把视野拉回最右。
                           *
                           * navigate 会重载 items，read() 可能把它当成新消息而清掉
                           * 固定并滚到最右；这里先记下当前横向位置、抑制自动滚动，
                           * 下一帧再恢复，用户点哪个就停在哪个。
                           */
                          const element = railRef.current;
                          const keepLeft = element === null ? undefined : element.scrollLeft;
                          suppressRailScrollRef.current = true;
                          /*
                           * navigate 可能在异步加载完历史轮次后再滚一次，晚于一个
                           * requestAnimationFrame。恢复窗口拉到 400ms，期间持续
                           * 压住自动滚动，用户点哪个就停在哪个。
                           */
                          const restore = () => {
                            if (keepLeft !== undefined && railRef.current !== null) {
                              railRef.current.scrollLeft = keepLeft;
                            }
                          };
                          /* 再点一次当前轮：取消固定，回到「自动跟随最新轮」。 */
                          const already = typeof bridge.getSelected === 'function'
                            && bridge.getSelected(props.sessionId) === item.turn;
                          if (typeof bridge.selectTurn === 'function') {
                            bridge.selectTurn(props.sessionId, already ? undefined : item.turn);
                          }
                          if (!already && typeof rail.navigate === 'function') rail.navigate(item);
                          restore();
                          requestAnimationFrame(restore);
                          setTimeout(restore, 80);
                          setTimeout(restore, 240);
                          setTimeout(() => {
                            suppressRailScrollRef.current = false;
                          }, 400);
                        },
                      });
                    })),
                    h('button', {
                      key: 'next',
                      type: 'button',
                      className: css.turnRailArrow,
                      'aria-label': props.t('pane.turnsNext'),
                      onClick: () => {
                        const element = railRef.current;
                        if (element !== null) element.scrollLeft += Math.max(120, element.clientWidth * 0.8);
                      },
                    }, '›'),
                    h('button', {
                      key: 'latest',
                      type: 'button',
                      className: css.turnRailArrow,
                      title: props.t('pane.turnsLatest'),
                      'aria-label': props.t('pane.turnsLatest'),
                      onClick: () => {
                        /*
                         * `»` 只做一件事：清掉固定、跟到最新一轮，并把轮次栏滚到最右。
                         * 不提供 `«`（跳到最旧）：回到开头用左侧翻页按钮就够了。
                         */
                        if (typeof bridge.selectTurn === 'function') {
                          bridge.selectTurn(props.sessionId, undefined);
                        }
                        requestAnimationFrame(() => {
                          const element = railRef.current;
                          if (element !== null) element.scrollLeft = element.scrollWidth;
                        });
                      },
                    }, '»'),
                    /*
                     * 回合计数：`当前 / 总数`。
                     *
                     * 「当前」优先取用户固定的那一轮；没有固定时就是自动跟到的最新轮，
                     * 此时显示 `总数 / 总数` —— 和右侧高亮的最后一格是同一个含义。
                     */
                    (() => {
                      const total = rail.items.length;
                      const fixed = typeof bridge.getSelected === 'function'
                        ? bridge.getSelected(props.sessionId)
                        : undefined;
                      const hit = fixed === undefined
                        ? -1
                        : rail.items.findIndex((item) => item.turn === fixed);
                      const current = hit >= 0 ? hit + 1 : total;
                      return h('span', {
                        key: 'count',
                        className: cx(css.turnRailCount, hit >= 0 && css.turnRailCountPinned),
                        title: props.t('pane.turnsCountHint', { current: String(current), total: String(total) }),
                      }, String(current) + ' / ' + String(total));
                    })())
                  : null)
            : null,
          content,
          menu !== null ? h('div', {
            className: css.contextMenu,
            ref: menuRef,
            style: { left: String(menu.x) + 'px', top: String(menu.y) + 'px' },
            onMouseDown: (event) => event.preventDefault(),
          }, [
            menu.selected !== '' ? h('button', {
              key: 'explain',
              type: 'button',
              className: css.contextMenuItem,
              onClick: () => {
                if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
                  window.dispatchEvent(new CustomEvent('dsh-btw:explain', {
                    detail: {
                      sessionId: props.sessionId,
                      text: props.t('pane.explainPrompt', { text: menu.selected }),
                    },
                  }));
                }
                setMenu(null);
              },
            }, props.t('pane.explainSelection')) : null,
            h('button', {
              key: 'plain',
              type: 'button',
              className: css.contextMenuItem,
              onClick: () => { sendPlain(props.t('pane.plainPrompt')); setMenu(null); },
            }, props.t('pane.plainExplain')),
          ]) : null,
        );
      });
      PaneBody.displayName = 'PaneBody';
      return PaneBody;
    }

    return { createViewTabs, createPaneBody };
  },
});
