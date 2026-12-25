/**
 * 多工作区平铺 —— 客户端入口块。
 *
 * ## 构建标记
 *
 * DSH 的客户端代码块 `rev` 只跟**入口文件**的 mtime/ctime/size 走；只改子块
 * （`client.view.js` 等）不会让浏览器重新拉取带 `immutable` 缓存的旧 chunk。
 * 因此每次改客户端都要动一下本文件。唯一的版本号是下面常量区的 `CLIENT_BUILD`，
 * 画布左下角的自诊断会显示它 —— 页面跑的是不是最新代码，一眼就能看出来。
 * 这里是它**唯一**的定义处，其他块通过注入拿到，避免两处手写版本号漂移。
 *
 *
 * 它在 Web 界面里提供三样东西：
 *   1. 侧边栏的一行图标（`sidebar.panellist`），点开把主区切到本面板；
 *   2. 主面板本身（`main`，key = `split-workspaces`）：一块可以上下左右平铺、
 *      拖动分隔条改大小的棋盘，每个窗格是一个工作区的对话；
 *   3. 每个窗格里的对话本体（`split-workspaces.pane` 子槽位）：在显式的
 *      `SessionProvider` 绑定下复用共享的 `conversation.content` Factory。
 *
 * 每个窗格各自持有一个会话引用（`ctx.sessions.retain`，来源标记 `splitWorkspaces`），
 * 所以侧边栏的主选择不受影响，多个会话可以同时开着。
 *
 * 每个窗格的「对话内容区」还会分到一层半透明的渐变色（按会话稳定、同一屏不重复），
 * 像一块带色温的玻璃：左上角有柔光、向下淡出，一眼就能分清哪一格是哪段对话；
 * 标题栏保持原样。
 *
 * 平铺面板的标题/按钮/菜单使用自带的「站酷快乐体」（字体文件在 `fonts/`，Host 半边用
 * `/split-workspaces-fonts` 路由提供）；会话正文保持系统原字体。主界面与平铺面板的
 * 助手正文按段落/列表项逐块淡入上浮（每块 2 秒），用户消息/工具行/思考过程保持静态。
 *
 * 派单时还会播放青金色流星：主窗格边框亮 → 带柔光/尾迹的流星直线飞向目标窗格内的
 * 随机落点（约 2.4 秒）→ 目标边框亮、窗格抖动、半透明白光同时发生并缓慢消失；多目标串行发射，
 * 不画轨迹线。实现见 `client.fx.js`。Host 热重载会让视觉事件序号归零，轮询侧会
 * 检测到序号回退并重置水位，避免新派单被旧的已读位置过滤掉。
 * 分配在 `client.model.js` 的 `assignPaneTints`，染色在 `client.styles.js` 的
 * `.dshSplitWs_paneBody`。
 *
 * 另外它给面板提供一个 `openWorkspaceDirectory(path)`：窗格标题栏上的文件夹按钮用它
 * 把该窗格的工作区目录交给系统文件管理器。实现走已经装好的 Session 命名空间
 * （`canOpenWorkspacePath` + `openWorkspacePath`），Host 半边不需要任何新代码，
 * 理由见下面那组常量的注释。
 *
 * ## 代码分块
 * DSH 的浏览器模块系统支持「包内代码块」：入口用 `require.async('./client.xxx.js')`
 * 请求同目录下的文件，宿主按 `/plugins/<包名>/client.xxx.js?rev=<版本>` 提供。
 * 于是这个插件的源码被拆成职责单一的几个文件：
 *   - `client.shared.js`  客户端公共工具（错误文本、延时、等远端挂载）；
 *   - `client.styles.js`  样式表与 class 名；
 *   - `client.dicts.js`   中英文案；
 *   - `client.model.js`   布局树、面板存储、会话解析（纯逻辑，可脱浏览器测试）；
 *   - `client.presets.js` Agent 模式（预设）的读取与应用；
 *   - `client.view.js`    React 组件；
 *   - 本文件             装载以上各块、注册插槽、注入样式。
 * 由于代码块之间不能互相 require，本文件负责把样式、模型、模式工具注入视图块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces',
  factory(require) {
    /** 主面板 key，同时也是侧边栏那一行的 id（两者必须一致：那一行就是选它）。 */
    const PANEL_ID = 'split-workspaces';
    /** 本面板声明、由每个窗格占用的子槽位。 */
    const PANE_SLOT = 'split-workspaces.pane';
    /** 本插件拥有的词典命名空间。 */
    const NS = 'split-workspaces';
    /** 注入样式表的身份标记。 */
    const CSS_ID = '@local/dsh-split-workspaces/client.css';
    const PLUGIN_ID = '@local/dsh-split-workspaces';

    /**
     * 客户端构建标记（全插件唯一一处）。
     *
     * 每次改客户端就往后推一位。它是排障时的可靠锚点：页面跑的是不是最新代码，
     * 看一眼画布左下角那行自诊断就知道。视图块通过 `createView({ build })` 拿到它，
     * 不自己再存一份 —— 两处手写正是版本号漂移的来源。
     */
    const CLIENT_BUILD = '2026-12-25b';

    /*
     * 「用文件管理器打开目录」用的是 dsh 自带的 Session 远端命名空间
     * （`@deepseek-ai/dsh-api-session-controller`，它的客户端半边本来就在本插件的注入
     * 列表里）那两个方法：
     *   - `canOpenWorkspacePath()` —— 这个部署能不能把路径交给桌面（没有图形环境的
     *     Linux 容器会答 false，那正是「你面前没有文件管理器」的意思）；
     *   - `openWorkspacePath({ path })` —— 先在组合文件系统里**校验**这个路径确实是
     *     Host 上的一个目录，再按操作系统的关联打开它；目录的关联就是文件管理器
     *     （Linux `xdg-open`、macOS Finder、Windows 资源管理器）。
     * 所以本插件不需要自己的 Host 半边，也不需要猜「这台机器上该跑哪条命令」。
     */
    const SESSION_REMOTE_KEY = 'remote.session';

    /**
     * 「删除一个会话」的客户端服务键，由 `@local/dsh-session-delete` 的客户端半边用
     * `ctx.provide` 发布，形状是 `{ request({ sessionId, displayTitle, onDeleted }) }`。
     *
     * 与上面那个 Session 命名空间、以及 MCP 策略服务一样，它**不能**写进本插件的
     * inject 列表：inject 是「本插件激活的前置条件」，而提供方是另一个插件的客户端
     * 半边，写进去就成了先有鸡还是先有蛋。因此只在用户真的点了「删除会话」时用
     * `ctx.get` 惰性解析一次；取不到就明说「删除功能还没准备好」，而不是假装删掉了。
     *
     * 为什么删除要绕道那个插件的服务、而不是本插件直接调 `remote.sessionDelete`：
     * 永久删除不是一次远端调用就完了 —— 确认、运行中先停止、删完通知会话列表都在那扇
     * 窗后面。这是一条不可恢复的破坏性操作，实现只该有一份。
     */
    const SESSION_DELETE_UI_KEY = 'sessionDeleteUi';

    /**
     * `openWorkspacePath` 的失败码 → 词典键。
     *
     * 三个码是网关/控制器自己给的：路径验不过（`bad-request`）、底层打开命令失败
     * （`internal`）、这次调用被取消（`cancelled`）。本地化说法在前，Host 的原文当
     * 细节附在后面：用户先看到自己认得的语言，需要深究时细节也在。
     */
    const OPEN_ERROR_KEYS = {
      'gateway/bad-request': 'pane.openBadPath',
      'gateway/internal': 'pane.openLaunchFailed',
      'gateway/cancelled': 'pane.openCancelled',
    };

    /**
     * 把一次打开的失败翻成**一整句**给用户看的话。
     *
     * 返回整句而不是半句，是因为窗格的错误行直接显示这句话：那句行上同时会出现
     * 「新建会话失败」「切换模式失败」等别的失败，前缀必须由各自的生产者给，
     * 不能由渲染处统一加（否则「打开会话失败: 目录不存在」这种张冠李戴的句子就出来了）。
     *
     * @param error - 远端结果的 `error`（`{ code, message }`）。
     * @param t - 本插件的翻译函数。
     * @returns 可直接显示的文案。
     */
    function openFailureText(error, t) {
      const code = error === null || error === undefined ? undefined : error.code;
      const message = error === null || error === undefined ? undefined : error.message;
      const key = OPEN_ERROR_KEYS[code];
      const headline = t('pane.openFailed') + (key === undefined ? '' : ': ' + t(key));
      return headline + (typeof message === 'string' && message !== '' ? ' (' + message + ')' : '');
    }

    /**
     * `Alt+方向键` 的四条固定快捷键声明：id、词典键、物理键码。
     *
     * 键位本身由棋盘自己的键盘处理实现（见 `client.view.js` 的 `onKeyDownCapture`）；
     * 这里把它们登记进框架的快捷键名册，是为了让用户在「设置 → 快捷键」里**看得见**
     * 这组键，同时让框架把它们记为已占用 —— 谁想把 Alt+方向键配给别的命令都会看到冲突。
     */
    const PANE_FOCUS_SHORTCUTS = [
      { id: 'fixed.split-pane-left', label: 'pane.focusLeft', code: 'ArrowLeft' },
      { id: 'fixed.split-pane-right', label: 'pane.focusRight', code: 'ArrowRight' },
      { id: 'fixed.split-pane-up', label: 'pane.focusUp', code: 'ArrowUp' },
      { id: 'fixed.split-pane-down', label: 'pane.focusDown', code: 'ArrowDown' },
    ];

    /** 各代码块的文件名；顺序与 `loadChunks` 里解构的一致。 */
    const CHUNK_FILES = [
      './client.shared.js',
      './client.styles.js',
      './client.dicts.js',
      './client.model.js',
      './client.model.tints.js',
      './client.model.choices.js',
      './client.model.sessions.js',
      './client.layout.js',
      './client.presets.js',
      './client.mcp.js',
      './client.skill.js',
      './client.dispatch.js',
      './client.dispatch.remote.js',
      './client.targets.js',
      './client.overlays.js',
      './client.workspace-api.js',
      './client.ops.js',
      './client.graph.model.js',
      './client.graph.store.js',
      './client.graph.icons.js',
      './client.graph.card.js',
      './client.graph.hover.js',
      './client.graph.picker.js',
      './client.graph.dialogs.js',
      './client.graph.rail.state.js',
      './client.graph.geometry.js',
      './client.graph.reorder.js',
      './client.graph.view.js',
      './client.graph.rail.js',
      './client.graph.goalwall.js',
      './client.graph.goalwall.parts.js',
      './client.graph.meeting.js',
      './client.menu.js',
      './client.pane.js',
      './client.pane.header.js',
      './client.pane.menus.js',
      './client.pane.focus.js',
      './client.views.js',
      './client.fx.js',
      './client.view.plan.js',
      './client.view.keys.js',
      './client.view.boot.js',
      './client.view.dispatch.js',
      './client.view.floating.js',
      './client.view.save.js',
      './client.view.header.js',
      './client.view.board.js',
      './client.view.js',
    ];

    /**
     * 装载本插件的全部代码块，按名字打包返回。
     *
     * 加载在校验阶段就开始（不等到 `apply`），因此面板第一次渲染时通常已经就绪。
     * 任何一个块加载失败都会让整块棋盘不可用，所以失败时要让错误浮出来，
     * 而不是留下一个永远转圈的面板。
     */
    function loadChunks(require) {
      if (typeof require.async !== 'function') {
        return Promise.reject(new Error('client module loader 不支持包内代码块（require.async 缺失）'));
      }
      return Promise.all(CHUNK_FILES.map((file) => require.async(file)))
        .then(([shared, styles, dicts, model, modelTints, modelChoices, modelSessions, layout, presets, mcp, skill, dispatch, dispatchRemote, targets, overlays, workspaceApi, ops, graphModel, graphStoreChunk, graphIcons, graphCard, graphHover, graphPicker, graphDialogs, graphRailState, graphGeometry, graphReorder, graphView, graphRail, graphGoalWall, graphGoalWallParts, graphMeeting, menu, pane, paneHeader, paneMenus, paneFocus, views, fx, viewPlan, viewKeys, viewBoot, viewDispatch, viewFloating, viewSave, viewHeader, viewBoard, view]) => {
          const mods = {
            shared, styles, dicts, model, modelTints, modelChoices, modelSessions, layout, presets, mcp, skill, dispatch, dispatchRemote, targets, overlays, workspaceApi, ops, graphModel, graphIcons, graphCard, graphHover, graphPicker, graphDialogs, graphRailState, graphGeometry, graphReorder, graphView, graphRail, graphGoalWall, graphGoalWallParts, graphMeeting, menu, pane, paneHeader, paneMenus, paneFocus, views, fx, viewPlan, viewKeys, viewBoot, viewDispatch, viewFloating, viewSave, viewHeader, viewBoard, view,
          };
          /*
           * 纯模型块按职责拆成三份，这里合并回 `mods.model`：布局树与窗格 store
           * 留在 client.model.js，配色、候选、会话选择各自独立。调用方（视图与
           * 测试）仍然只认 `mods.model.xxx`，签名不变；合并必须发生在 loadChunks
           * 内部，测试拿到的 `mod.test.chunks` 才会包含拆分出去的函数。
           */
          Object.assign(mods.model, mods.modelTints, mods.modelChoices, mods.modelSessions);
          /*
           * 图的 store 从 `client.graph.model.js` 拆出（原文件超过 800 行上限），
           * 同样合并回 `mods.graphModel`：调用方与测试仍只认
           * `mods.graphModel.createGraphStore`，签名不变。
           */
          Object.assign(mods.graphModel, graphStoreChunk);
          return mods;
        });
    }

    /** 本次插件实例的代码块装载（每个 factory 执行一次）。 */
    const chunks = loadChunks(require);

    /**
     * 在任务分派画布的空白处按住拖动，平移画布视角（上下左右均可）。
     *
     * 为什么挂在文档上：画布由 GraphBoard 渲染，入口拿不到它的节点；事件委托还能
     * 同时覆盖所有画布实例。只处理主指针、只认画布内容上的按下，卡片、连线按钮、
     * 箭头编辑面板和表单控件都留给原交互。拖动过程用窗口监听，松手即清理。
     * 同时处理纵向滚动：宽窗口下画布横向可能没有溢出，但纵向仍可能还有卡片。
     *
     * @param doc - 文档对象。
     * @param win - 窗口对象。
     * @returns 卸载函数；缺少 DOM 时返回空函数。
     */
    function installGraphPan(doc, win) {
      if (doc === null || doc === undefined || win === null || win === undefined) return () => {};
      if (typeof doc.addEventListener !== 'function' || typeof win.addEventListener !== 'function') return () => {};
      /** 当前这次拖动的收尾函数；没有拖动时为 null。 */
      let stopActive = null;

      const onPointerDown = (event) => {
        if (event === null || event === undefined) return;
        if (event.isPrimary === false) return;
        if (event.button !== undefined && event.button !== 0) return;
        const target = event.target;
        if (target === null || target === undefined || typeof target.closest !== 'function') return;
        /* 只认画布内容里的按下；滚动条、面板 padding 等不参与。 */
        if (target.closest('.dshSplitWs_graphCanvas') === null) return;
        /*
         * 卡片、连线删除按钮、箭头编辑面板、说明标签和所有表单控件都不抢：
         * 用户是在操作那个元素，不是在拖画布。说明标签本身 pointer-events:none，
         * 留在这里作为浏览器差异的兜底。
         */
        if (target.closest('.dshSplitWs_graphCard, .dshSplitWs_graphEdgeEdit, .dshSplitWs_graphEdgeNote, .dshSplitWs_graphEdgeEditor, [role="button"], button, a, input, textarea, select, label') !== null) return;
        if (stopActive !== null) return;
        const scroll = target.closest('.dshSplitWs_graphScroll');
        if (scroll === null || scroll === undefined) return;
        const startX = event.clientX;
        const startY = event.clientY;
        const startLeft = scroll.scrollLeft;
        const startTop = scroll.scrollTop;
        if (!Number.isFinite(startX) || !Number.isFinite(startY) || !Number.isFinite(startLeft) || !Number.isFinite(startTop)) return;
        event.preventDefault();
        if (scroll.dataset !== undefined) scroll.dataset.panning = 'true';
        const move = (moveEvent) => {
          if (moveEvent === null || typeof moveEvent !== 'object') return;
          if (!Number.isFinite(moveEvent.clientX) || !Number.isFinite(moveEvent.clientY)) return;
          /* 内容跟着指针走：向右/下拖露出左侧/上方内容，反之露出右侧/下方内容。 */
          scroll.scrollLeft = startLeft - (moveEvent.clientX - startX);
          scroll.scrollTop = startTop - (moveEvent.clientY - startY);
        };
        const finish = () => {
          stopActive = null;
          if (scroll.dataset !== undefined) delete scroll.dataset.panning;
          win.removeEventListener('pointermove', move);
          win.removeEventListener('pointerup', finish);
          win.removeEventListener('pointercancel', finish);
        };
        stopActive = finish;
        win.addEventListener('pointermove', move);
        win.addEventListener('pointerup', finish);
        win.addEventListener('pointercancel', finish);
      };

      doc.addEventListener('pointerdown', onPointerDown);
      return () => {
        doc.removeEventListener('pointerdown', onPointerDown);
        if (stopActive !== null) stopActive();
      };
    }

    /**
     * 客户端主流程。
     *
     * 这是一个 async 函数：插件注册插槽前先等代码块到位，这样插槽的 `inject`
     * 面里拿到的就是已经建好的面板存储与模式存储（框架会按 registration 缓存
     * inject 结果，所以这里必须一次给对）。
     */
    async function apply(ctx) {
      const mods = await chunks;
      const css = mods.styles.css;
      const cx = mods.styles.cx;
      // 三个块各自只认自己需要的依赖：菜单零件不碰模型，窗格不碰布局树，
      // 棋盘（view）再把另外两块用在它需要的地方。
      const menu = mods.menu.createMenu({ css, cx });
      const pane = mods.pane.createPane({
        css,
        cx,
        errorText: mods.presets.errorText,
        model: mods.model,
        presets: mods.presets,
        menu,
        skill: mods.skill,
        header: mods.paneHeader,
        menus: mods.paneMenus,
        focus: mods.paneFocus,
        paneSlot: PANE_SLOT,
      });
      /*
       * 会话视图清单：每个窗格的标签栏都从这一个源读取。它只订阅注册表 / 语言 /
       * 开发者工具开关，不持有任何插件自己的组件；没有额外视图插件时清单里只有
       * Chat（或为空），窗格行为与改造前一致。
       */
      const viewTabs = mods.views.createViewTabs(ctx);
      const view = mods.view.createView({
        ctx,
        css,
        cx,
        build: CLIENT_BUILD,
        errorText: mods.presets.errorText,
        model: mods.model,
        menu,
        pane,
        graph: {
          /*
           * 任务分派画布按职责拆成四块：图标、选择器、弹层、画布。
           * 包内代码块之间不能互相 require，所以在这里组装成一个对象注入视图块；
           * 画布再把 icons 传给选择器，三者用同一套图标与文案。
           */
          GraphBoard: mods.graphView.GraphBoard,
          GraphCard: mods.graphCard.GraphCard,
          hoverPreview: mods.graphHover,
          /*
           * 目标墙的展示组件拆在 parts 块里：包内代码块之间不能互相 require，
           * 所以在这里组装成完整组件再交给视图块。
           */
          GoalWall: mods.graphGoalWall.createGoalWall(mods.graphGoalWallParts),
          MeetingPanel: mods.graphMeeting.MeetingPanel,
          icons: mods.graphIcons,
          picker: { GraphPicker: mods.graphPicker.GraphPicker },
          dialogs: {
            GraphRenameDialog: mods.graphDialogs.GraphRenameDialog,
            GraphWorkNoteDialog: mods.graphDialogs.GraphWorkNoteDialog,
          },
          railState: mods.graphRailState,
          geometry: { edgeGeometry: mods.graphGeometry.edgeGeometry },
        },
        graphRail: mods.graphRail,
        views: mods.views,
        fx: mods.fx,
        viewTabs,
        /*
         * 视图块的协作方：纯计算、键盘/分隔条、启动、派单接线、浮窗、保存、顶部栏。
         * 它们都由入口装载后注入，彼此之间不 require（包内代码块约束）。
         */
        plan: mods.viewPlan,
        keys: mods.viewKeys,
        boot: mods.viewBoot,
        wiring: mods.viewDispatch,
        floating: mods.viewFloating,
        save: mods.viewSave,
        header: mods.viewHeader,
        board: mods.viewBoard,
      });

      // 样式表：同一个页面重复加载时复用标签并刷新内容（热重载也能拿到新样式）。
      ctx.effect(() => {
        if (typeof document === 'undefined') return () => {};
        const existing = document.querySelector('style[data-plugin-css=' + JSON.stringify(CSS_ID) + ']');
        if (existing !== null) { existing.textContent = mods.styles.CSS; return () => {}; }
        const tag = document.createElement('style');
        tag.dataset.plugin = PLUGIN_ID;
        tag.dataset.pluginCss = CSS_ID;
        tag.textContent = mods.styles.CSS;
        document.head.appendChild(tag);
        return () => {
          tag.remove();
        };
      }, 'split-workspaces: styles');

      /* 任务分派画布空白处的左右拖动平移；事件委托在文档上，插件卸载时一并清理。 */
      ctx.effect(() => installGraphPan(
        typeof document === 'undefined' ? undefined : document,
        typeof window === 'undefined' ? undefined : window,
      ), 'split-workspaces: graph pan');

      ctx.effect(() => ctx.locale.register(NS, { zh: mods.dicts.zh, en: mods.dicts.en }), 'split-workspaces: dictionaries');
      const t = ctx.locale.bind(NS);

      const paneStore = mods.model.createPaneStore();
      const agentPresets = ctx.remote.agentPresets;
      const presetStore = mods.presets.createPresetStore(agentPresets);
      /*
       * MCP 策略服务由 @local/dsh-mcp-workspace-policy 的客户端半边挂载，**不能**写进
       * 本插件的 inject 列表（那时它还没挂上，会形成先有鸡还是先有蛋）；因此惰性解析：
       * 每次需要时才 ctx.get 一次，取不到就按「没就绪」静默处理。
       */
      const mcpStore = mods.mcp.createMcpStore(() => ctx.get(mods.mcp.MCP_REMOTE_KEY));
      /*
       * 技能库服务同理，由 @local/dsh-skill-workspace 的客户端半边挂载。惰性解析：
       * 没装那个插件时这里取到 undefined，窗格里的 SKILL 按钮就整体不显示 ——
       * 与「本来就没有技能库」是同一种静默处理。
       */
      const skillStore = mods.skill.createSkillStore(() => ctx.get(mods.skill.SKILL_REMOTE_KEY));
      /*
       * 设计模式的三个零件，各自的职责边界很清楚：
       *   - `viewModeStore`  当前看的是「平铺」还是「设计」；
       *   - `graphStore`     箭头本身（只存窗格 key 对，不认识会话）；
       *   - `dispatchSync`   把箭头换算出来的绑定表推给 Host。
       * 之所以拆成三个而不是一个：模式与图是两种完全不同的状态，绑定的去向又是第三种
       * （远端），混在一起会让每个改动都牵连一片重算。
       */
      const viewModeStore = mods.graphModel.createViewModeStore();
      const graphStore = mods.graphModel.createGraphStore();
      /* 卡片拖动排序：树整块 / 待连线按工作区整组上下移动（事件委托在文档上）。 */
      ctx.effect(() => mods.graphReorder.installGraphReorder({
        doc: typeof document === 'undefined' ? undefined : document,
        win: typeof window === 'undefined' ? undefined : window, store: graphStore, graphModel: mods.graphModel,
      }), 'split-workspaces: graph reorder');
      /*
       * 「视频逐帧查看」浮窗的调用入口，由 @local/dsh-video-frame-viewer 的客户端
       * 半边用 ctx.provide 发布 `{ open(), close(), toggle() }`。
       *
       * 与删除会话服务同一套规矩：不能写进本插件的 inject 列表（那会把另一个
       * 插件的加载顺序变成自己的前置条件），点击时惰性 ctx.get；取不到就
       * 不渲染按钮（见下方 store 与 GraphBoard 的条件渲染），而不是假装打开了。
       *
       * 可用性单独用一个小 store 镜像：按钮要能实时从禁用变可用（两个插件谁先
       * 加载不确定），而 ctx.inject 恰好在服务出现/消失时回调，正好用来更新它。
       */
      /*
       * 视频逐帧查看与图片编辑两个浮窗入口。服务由其它插件用 ctx.provide 发布，
       * 本插件不把它们写进 inject（避免加载顺序变成前置条件），只镜像可用性。
       */
      const overlays = mods.overlays.createOverlays({ ctx });
      const { videoViewerStore, openVideoViewer, imageEditorStore, openImageEditor } = overlays;

      /**
       * paneDispatch 命名空间服务。
       *
       * 不能用 `ctx.get('remote.paneDispatch')`：$mount 把服务注册在网关 ctx 的
       * 子 fiber 上，插件 ctx 的 get 沿祖先链找不到它。DSH 官方的做法是用
       * `ctx.inject([...])` 等依赖就绪，回调里拿到的子 ctx 才能解析该服务。
       */
      let dispatchService;
      const dispatchServiceKey = mods.dispatchRemote?.DISPATCH_REMOTE_KEY ?? 'remote.paneDispatch';
      /*
       * 取 paneDispatch 命名空间服务。
       *
       * 三条路依次尝试：
       *   1. `ctx.inject` 回调里拿到的服务（正常路径）；
       *   2. `ctx.remote.paneDispatch`（$mount 成功后命名空间直接挂在 remote 上）；
       *   3. `ctx.get('remote.paneDispatch')`（测试替身 / 旧版兜底）。
       *
       * 第 2 条必须检查 `list` 是函数：服务还没挂好时这个属性可能是占位，
       * 直接调用会让同步永远停在 loading。
       */
      const getDispatchService = () => {
        if (dispatchService !== undefined && dispatchService !== null) return dispatchService;
        const direct = ctx.remote === undefined || ctx.remote === null ? undefined : ctx.remote.paneDispatch;
        if (direct !== undefined && direct !== null && typeof direct.list === 'function') return direct;
        return ctx.get(dispatchServiceKey);
      };
      const dispatchSync = mods.dispatch.createDispatchSync(
        getDispatchService,
        mods.shared.waitForService,
      );
      /*
       * 派单目标记录：Host 落盘、客户端镜像。目标创建即存在，不靠保存画布；
       * 空白目标因此能在任务分派和平铺菜单里显示为「未命名目标」。
       */
      const targetStore = mods.targets.createTargetStore({
        load: () => dispatchSync.loadTargets(),
        add: (sessionId, workspaceId) => dispatchSync.addTarget(sessionId, workspaceId),
        remove: (sessionId) => dispatchSync.removeTarget(sessionId),
      });
      Promise.resolve(targetStore.load()).catch(() => {});

      /*
       * 布局保存/恢复的存储层。
       *
       * 只有 Host 磁盘这一份持久化。桌面版每次启动端口可能变，浏览器的
       * localStorage 按 origin 隔离，存两份反而会出现“Ctrl+R 能恢复、关掉重开
       * 读的是另一份”的不一致；所以浏览器完全不存，Host 是唯一事实来源。
       *
       * 读 Host 是异步的，自动恢复流程会等它一次；保存也等待 Host 确认后再显示
       * “已保存”，避免只写进内存/浏览器就以为持久化成功了。
       */
      /*
       * 业务动作层：布局读写、窗格动作、分派图动作。
       * 它们依赖 store 与远端同步器，但不依赖 React；从入口拆出去之后，
       * 入口只负责装配与注册，改一个动作不必通读整个 apply。
       */
      const workspaceApi = mods.workspaceApi.createWorkspaceApi({
        ctx, t, mods, openFailureText, sessionRemoteKey: SESSION_REMOTE_KEY,
      });
      const ops = mods.ops.createOps({
        mods,
        ctx,
        t,
        paneStore,
        graphStore,
        presetStore,
        mcpStore,
        skillStore,
        dispatchSync,
        dispatchRemote: mods.dispatchRemote,
        getDispatchService,
        targetStore,
        createBlankSessionInWorkspace: workspaceApi.createBlankSessionInWorkspace,
      });
      const { paneActions, graphActions } = ops;
      const { openWorkspaceDirectory } = workspaceApi;


      /*
       * 挂载 `remote.paneDispatch` 命名空间（Host 那一半由 index.js 提供）。
       *
       * 与 MCP / SKILL 两个服务一样**不能**写进 inject：那样插件激活会依赖远端挂载完成，
       * 而远端挂载又发生在本插件 apply 之后，形成死锁。所以这里自己挂、自己卸，
       * 调用点再用 `ctx.get` 惰性解析。
       */
      /*
       * 挂载 paneDispatch 命名空间。
       *
       * 必须在 apply 阶段直接发起：包在 ctx.effect 里时，$mount 内部的
       * callerCtx.effect 会嵌套在插件的 effect 生命周期中，热重载后
       * mountContribution 可能永远不开始，命名空间一直「未就绪」。
       * 这里只把卸载交给 effect。
       */
      let unmountDispatch;
      console.warn('[split-workspaces] 开始挂载 paneDispatch，descriptors=',
        mods.dispatchRemote.REMOTE_DESCRIPTORS.length);
      try {
        /*
         * 照官方插件的写法在 apply 里 await：$mount 内部用 callerCtx.effect
         * 包住 mountContribution，如果发起后不等 apply 返回，挂载 effect 可能
         * 随插件生命周期一起被撤销，命名空间就永远「未就绪」。
         * 加超时保护：网关异常时最多等 5 秒，不让整个面板卡死。
         */
        const mounted = await Promise.race([
          ctx.remote.$mount({
            package: PLUGIN_ID,
            descriptors: mods.dispatchRemote.REMOTE_DESCRIPTORS,
          }),
          new Promise((resolve) => setTimeout(() => resolve('timeout'), 5000)),
        ]);
        if (mounted === 'timeout') {
          console.error('[split-workspaces] 挂载 paneDispatch 超时，卡片状态将不可用');
        } else {
          unmountDispatch = mounted;
          console.warn('[split-workspaces] paneDispatch 命名空间挂载完成');
        }
      } catch (error) {
        console.error('[split-workspaces] 挂载 paneDispatch 命名空间失败:', error);
      }
      ctx.effect(() => () => {
        if (unmountDispatch !== undefined) void unmountDispatch();
      }, 'split-workspaces: paneDispatch namespace');
      /*
       * 等 paneDispatch 命名空间真正可用。回调用子 ctx 解析服务，并把首次
       * 绑定表加载放在这里：$mount 之前 load 时服务还没注册，那次必然失败。
       */
      ctx.inject([dispatchServiceKey], (child) => {
        dispatchService = child.get(dispatchServiceKey);
        console.warn('[split-workspaces] paneDispatch 服务已注入:', typeof dispatchService);
        if (dispatchService !== undefined && dispatchService !== null) void dispatchSync.load();
      });


      // 连接重建后 Host 的模式清单可能变了，重新读一次（技能库同理：目录可能刚被改过）。
      // 绑定表也要重读：Host 重启后内存里的绑定是空的，而页面上还画着箭头 ——
      // 不重读的话「箭头在、工具说没绑定」会一直卡到下次改边。
      ctx.effect(() => ctx.on('connection/reset', () => {
        presetStore.load();
        mcpStore.load();
        skillStore.load();
        dispatchSync.load();
        targetStore.load();
      }), 'split-workspaces: preset roster refresh');


      /**
       * 请求删除一个会话：交给 `@local/dsh-session-delete` 已经装好的确认弹窗。
       *
       * 这里只做三件事，而且都是**同步**的（点一下按钮就出确认框，不该有一次远端往返的
       * 等待）：惰性取一次服务入口、把请求转给它、顺手挂上「删成功之后」的收尾。
       *
       * 收尾为什么是 `paneStore.forgetSession` 而不是「清掉发起删除的那一格」：同一个
       * 会话可能同时显示在好几格上（跟随型窗格会自动选中本工作区最新的会话），而
       * `resolvePaneSessionId` 对「钉住的会话已经不在会话表里」照样返回它。按会话 id
       * 一次松开所有窗格，删除之后才不会有格子卡在「正在打开会话…」。
       *
       * @param sessionId - 要删除的会话 id。
       * @param displayTitle - 它的显示名，给确认框用；可以是 undefined。
       * @returns 确认框是否已经弹出；服务不在时返回 false，由窗格在自己的错误行里说明。
       */
      const requestSessionDelete = (sessionId, displayTitle) => {
        const ui = ctx.get(SESSION_DELETE_UI_KEY);
        if (ui === undefined || ui === null || typeof ui.request !== 'function') return false;
        return ui.request({
          sessionId,
          displayTitle,
          /*
           * 删成功之后两个 store 都要收尾：窗格松手 + 清掉这个会话牵涉的委派箭头。
           * 这里必须走 `paneActions.forgetSession`（它带 graphStore 清理），而不是直接
           * 调 `paneStore.forgetSession` —— 后者会把箭头留在图里，成为一个指向已删会话
           * 的悬空节点。
           */
          onDeleted: (deletedId) => {
            const id = deletedId === undefined ? sessionId : deletedId;
            paneActions.forgetSession(id);
            // 目标记录也要跟着删，否则任务分派会一直留着一张指向已删会话的空卡。
            if (targetStore.isTarget(id)) {
              Promise.resolve(targetStore.removeTarget(id)).catch(() => {});
            }
          },
        }) === true;
      };

      /*
       * 把 Alt+方向键登记成「固定快捷键」。
       *
       * 固定键位不可改绑，但会出现在「设置 → 快捷键」的参考列表里；框架同时把它们
       * 记成已占用，于是别的命令不会被悄悄绑到同一组键上。
       *
       * 这里用 `ctx.inject` 而不是把 `shortcuts` 写进插件的 inject 列表：少了快捷键
       * 服务的部署（离线契约测试、精简宿主）照样能用这组键 —— 键位是下面那个
       * `installPaneKeys` 自己实现的 —— 只是「设置 → 快捷键」里少一行参考，
       * 而不是整个面板加载不出来。
       */
      ctx.inject(['shortcuts'], (scope) => {
        for (const row of PANE_FOCUS_SHORTCUTS) {
          scope.effect(() => scope.shortcuts.registerFixed({
            id: row.id,
            label: () => t(row.label),
            keys: scope.shortcuts.describeBinding({ code: row.code, modifiers: ['alt'] }).keys,
            bindings: [{ code: row.code, modifiers: ['alt'] }],
            group: 'application',
          }), 'split-workspaces: ' + row.id);
        }
      });

      /*
       * 真正干活的键盘处理：在文档的**捕获**阶段接住 Alt+方向键，把焦点搬到那个方向上
       * 「相应位置」的窗格。
       *
       * 为什么在文档上而不是棋盘节点上：面板里的按键不一定以面板内的元素为事件目标 ——
       * 点过棋盘空白之后焦点落到 `document.body`，刚用侧边栏图标切过来时焦点还在侧边栏
       * 按钮上，这两种情况下事件都不流经棋盘节点，挂在那里的处理收不到。用户要的是
       * 「只要这个面板在屏幕上，Alt+方向键就管用」；面板没在屏幕上时，处理函数凭棋盘
       * 根节点的标记判断出来，安静放行（见 view 里的 `installPaneKeys`）。
       *
       * 与上面那组固定键位是同一件事的两半：那边让它在「设置 → 快捷键」里有名分，
       * 这边让它真的动起来 —— 所以少了快捷键服务的部署照样能用这组键。
       */
      ctx.effect(() => view.installPaneKeys(
        typeof document === 'undefined' ? undefined : document,
        paneStore,
      ), 'split-workspaces: pane focus keys');

      ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: 20,
        label: () => t('panel.title'),
      }, menu.PanelIcon)), 'split-workspaces: sidebar row');

      /*
       * 默认进入「任务分派」：面板注册完之后主动选中一次，刷新/启动后直接落在这里。
       *
       * 三个关键点：
       *   1. 服务必须声明在 inject 里 —— Cordis 里读未声明的服务属性会直接抛
       *      "cannot get property ... without inject"（踩过）；
       *   2. 取值只走 ctx.get('layout')，并整段包 try/catch，异常不冒成 uncaught；
       *   3. 首屏顺序不保证，所以一秒内重试 4 次；已经在本面板就停。
       *
       * 插件没启用时这段代码不会执行，界面保持原样。
       */
      ctx.effect(() => {
        const attempts = [60, 200, 500, 1000];
        const timers = attempts.map((delay) => setTimeout(() => {
          try {
            const layout = typeof ctx.get === 'function' ? ctx.get('layout') : undefined;
            if (layout === undefined || layout === null || typeof layout.selectPanel !== 'function') {
              /* 只记最后一次，避免离线测试/未装载布局时刷屏。 */
              if (delay === attempts[attempts.length - 1]) {
                console.warn('[split-workspaces] 默认视图：layout 服务不可用');
              }
              return;
            }
            let active;
            try {
              active = layout.panelInfo === undefined || layout.panelInfo === null
                ? undefined
                : (typeof layout.panelInfo.getSnapshot === 'function'
                  ? layout.panelInfo.getSnapshot().activePanelId
                  : layout.panelInfo.activePanelId);
            } catch {
              active = undefined;
            }
            /*
             * 面板内部的默认标签也切到「任务分派」：面板默认是平铺模式，
             * 只选面板不切模式的话，刷新后看到的是平铺。
             */
            viewModeStore.setMode(mods.graphModel.MODE_GRAPH);
            if (active === PANEL_ID) return;
            layout.selectPanel(PANEL_ID);
          } catch (reason) {
            console.warn('[split-workspaces] 默认视图切换失败：',
              reason instanceof Error ? reason.message : String(reason));
          }
        }, delay));
        return () => {
          for (const timer of timers) clearTimeout(timer);
        };
      }, 'split-workspaces: default view');

      ctx.effect(() => ctx.slots.inject(PANE_SLOT, () => ctx.slots.register({
        name: PANE_SLOT,
        locale: NS,
      }, view.PaneBody)), 'split-workspaces: pane body');

      ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: PANEL_ID,
        locale: NS,
        children: { [PANE_SLOT]: { kind: 'single', scope: 'session-maybe' } },
        inject: () => ({
          paneStore,
          paneActions,
          presetStore,
          mcpStore,
          skillStore,
          agentPresets,
          sessions: ctx.sessions,
          sessionList: ctx.sessions.list,
          workspaces: ctx.workspaces,
          uiWorkspace: ctx.uiWorkspace,
          openWorkspaceDirectory,
          requestSessionDelete,
          viewModeStore,
          videoViewerStore,
          openVideoViewer,
          imageEditorStore,
          openImageEditor,
          graphStore,
          graphModel: mods.graphModel,
          dispatchStore: dispatchSync,
          targetStore,
          graphActions,
        }),
      }, view.SplitPanel)), 'split-workspaces: main panel');
    }

    return {
      inject: ['slots', 'locale', 'sessions', 'workspaces', 'uiWorkspace', 'remote', 'remote.agentPresets', 'layout'],
      apply,
      /** 离线契约测试用的入口：`chunks` 解析出各代码块，其余是可直接断言的对象。 */
      test: {
        chunks,
        CHUNK_FILES,
        PANEL_ID,
        PANE_SLOT,
        NS,
        PANE_FOCUS_SHORTCUTS,
        loadChunks,
        installGraphPan,
        SESSION_REMOTE_KEY,
        SESSION_DELETE_UI_KEY,
        OPEN_ERROR_KEYS,
        openFailureText,
      },
    };
  },
});

