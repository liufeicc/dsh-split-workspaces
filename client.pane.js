/**
 * 平铺面板的窗格块：一个窗格的标题栏，以及它内部对话的挂载点。
 *
 * 从 client.view.js 拆出来，是因为视图块一度超过 800 行，而「一个窗格自己怎么显示」
 * 与「整块棋盘怎么排布」本来就是两件事。标题栏里的图标与弹出菜单来自菜单块，
 * 这里不再重复实现。
 *
 * 本块同时持有「把键盘光标送进某个窗格的输入框」这件 DOM 小事（`focusPaneInput`）：
 * 它的两个调用方都在这里或从这里出发 —— 窗格被点亮时（本文件），以及 `Alt+方向键`
 * 切窗格时（视图块通过入口注入的 `pane.focusPaneInput` 取用）。
 *
 * 「拖动标题栏交换两个窗格的位置」也在这里：手势属于标题栏，落点判定（命中测试）
 * 与交换后的光标安放也都跟着它，视图块只负责把共用的拖动状态（谁在被拖、指针在谁
 * 上面）传下来做视觉反馈。
 *
 * 「替换工作区」同样属于标题栏：每格一个图标，两级菜单 —— 第一级选工作区
 * （**全部**工作区，含已经铺在别的格子里的），第二级选这个工作区的会话
 * （第一条永远是「新建会话」）。选中后工作区与会话在**同一次 publish** 里换掉，
 * 那一格的**位置**、布局树与暂存模式都不动。
 *
 * 「切换会话」下拉里除了「新建会话」与会话列表，每一行末尾还有一个「删除会话」按钮。
 * 删除本身不在这里实现：入口块惰性解析 `@local/dsh-session-delete` 的客户端服务入口，
 * 把「哪一行、叫什么名字」交给它那扇确认弹窗（见 `requestSessionDelete`）。删成功后
 * 窗格怎么收场也由入口块决定 —— 把钉着这个会话的窗格全部松开。
 *
 * 依赖由入口块注入（DSH 的包内代码块之间不能互相 require）：
 * createPane({ css, cx, errorText, model, presets, menu, paneSlot })。
 *
 * 加载方式：入口 client.js 用 require.async('./client.pane.js') 取得本块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.pane.js',
  factory(require) {
    const React = require('react');
    const { memo, useCallback, useEffect, useRef, useState } = React;
    const h = React.createElement;

    /**
     * 组装窗格组件。
     *
     * @param deps.css - class 名对照表（来自样式块）。
     * @param deps.cx - class 名拼接工具（来自样式块）。
     * @param deps.errorText - 把抛出物转成可读文本（来自入口块）。
     * @param deps.model - 纯模型块（分屏方向表、会话引用来源标记等）。
     * @param deps.presets - 模式块（读模式名、应用模式）。
     * @param deps.menu - 菜单块（弹出菜单与图标）。
     * @param deps.paneSlot - 本插件声明的窗格子槽位名（对话本体挂在这里）。
     */
    function createPane({ css, cx, errorText, model, presets, menu, skill, header, menus, focus, paneSlot }) {
      const { SplitGlyph, FolderGlyph, ReplaceGlyph, Popover, MenuItem, MenuDeleteButton, McpGlyph } = menu;
      /*
       * 技能勾选列表由 `client.skill.js` 造。依赖从外面递进去（而不是那个块自己去 require
       * 菜单块）：DSH 的包内代码块之间不能互相 require，只能由入口装配。
       */
      const skillControl = skill.createSkillControl({ css, cx, menu });
      /** 分屏方向 → 词典键，四行菜单的文案。 */
      const SPLIT_LABEL_KEYS = {
        left: 'pane.splitLeft',
        right: 'pane.splitRight',
        up: 'pane.splitUp',
        down: 'pane.splitDown',
      };

      /**
       * 「这次交互的落点是不是控件」的判定用选择器。
       *
       * 三类元素算控件：
       *   1. 原生可聚焦元素 —— 按钮、有地址的链接、表单控件；
       *   2. 把自己声明成控件的 ARIA 角色 —— 菜单项、标签页、复选框之类；
       *   3. 可编辑区 `[contenteditable]` —— 它把**对话输入框本身**也覆盖了，这正是
       *      想要的：用户点在输入框的某个字上时，插入点该落在他点的那个字上，
       *      我们再去 `focus()` 一次反而会把插入点挪走。
       *
       * `[tabindex]` 刻意不在列表里：会话滚动区、代码块这类容器常常带 `tabindex`
       * （很多是 `-1`，只为能被程序聚焦），把它们当控件会把「点消息区就把光标送回
       * 输入框」这个主要场景整个废掉 —— 那正是用户报回来的痛点。
       */
      /*
       * 焦点与指针工具在 client.pane.focus.js；解构回原名，下面的调用点不变。
       */
      const {
        isControlTarget, isDragExcluded, paneKeyAtPoint, setDragChrome,
        currentDocument, isSelectingText, focusPaneInput, afterFrame,
        focusAfterCommit, useSessionReference,
      } = focus;

      const PaneFrame = memo(function PaneFrame({ pane, grow, tint, workspace, workspaceChoices = [], replaceChoices = [], workspaceSessions = new Map(), reusableBlankByWorkspace = new Map(), rows, sessionId, summary, reusableBlankId, active, dragging = false, dropTarget = false, floating = false, t, paneActions, sessions, uiWorkspace, createWorkspaceFromDirectory, describeAddError, openWorkspaceDirectory, requestSessionDelete, agentPresets, presetOptions, presetDefaultId, mcpServers = [], mcpStatus, mcpError, mcpByWorkspace, skillStatus, skills = [], skillDir, skillErrors = [], skillError, skillByWorkspace, SessionProvider, renderSlot, onPaneDragStart, onPaneDragOver, onPaneDragEnd }) {
        const [busy, setBusy] = useState(false);
        const [error, setError] = useState(null);
        /**
         * 「新建」选择框：`{ workspaceId, mode }`。`mode` 是 `pane`（当前窗格普通新建）
         * 或 `replace`（替换工作区的第二步新建）。`null` 表示没打开。
         */
        const [newSessionChoice, setNewSessionChoice] = useState(null);
        /** 目标创建后的轻提示；几秒后自动消失。 */
        const [notice, setNotice] = useState(null);
        const noticeTimerRef = useRef(null);
        /** 「打开工作区目录」正在等 Host 回话（按钮在这期间禁用，免得连点弹出两扇窗）。 */
        const [openBusy, setOpenBusy] = useState(false);
        /**
         * 分屏菜单的两段状态：`splitOpen` 是菜单开关（受控，见 Popover），
         * `splitDirection` 是第二步里已经选定的方向，`null` 表示还停在第一步。
         * 关闭菜单时方向一起清掉，下次打开永远是干净的四个方向。
         */
        const [splitOpen, setSplitOpen] = useState(false);
        const [splitDirection, setSplitDirection] = useState(null);
        /** 第二步里「新建工作区…」是否正在等文件夹选择器 / 建工作区。 */
        const [workspaceBusy, setWorkspaceBusy] = useState(false);
        /** 「替换工作区 → 新建工作区…」是否正在等文件夹选择器 / 建工作区。 */
        const [replaceBusy, setReplaceBusy] = useState(false);
        /**
         * 「替换工作区」的两级菜单：`replaceOpen` 是受控开关，`replaceTarget` 是
         * 第二级选中的工作区 id（`null` = 还停在第一级）。
         *
         * 关闭菜单时 `replaceTarget` 一起清掉，下次打开永远从第一级开始 —— 否则
         * 上次停在某个工作区的会话列表里，用户会以为菜单“打不开”。
         */
        const [replaceOpen, setReplaceOpen] = useState(false);
        const [replaceTarget, setReplaceTarget] = useState(null);
        const reference = useSessionReference(sessions, sessionId, model.SESSION_SOURCE);
        const current = summary;
        /**
         * 正在进行的标题栏拖动；`null` 表示没在拖。字段含义：
         * `pointerId` 只认发起这次拖动的那根手指 / 那支笔，`x`/`y` 是按下时的起点
         * （用来判定「这是单击还是拖动」），`over` 是当前落点窗格的 key（null = 不在
         * 任何窗格上），`started` 表示位移是否已经越过阈值（越过之前棋盘一无所知，
         * 于是「按一下就松」仍然是原来的单击语义）。
         */
        const dragRef = useRef(null);
        /** 刚拖完的那一次 click 不再抢键盘光标（光标已由拖动收尾在下一帧安放好）。 */
        const draggedRef = useRef(false);
        /** 标题栏元素本身：指针捕获要有一个具体的元素可抓。 */
        const headRef = useRef(null);

        /** 窗格显示的模式：会话自己的记录优先，其次本窗格暂存的，最后才是 Host 默认。 */
        const sessionPreset = presets.presetOfSession(summary);
        const stagedPresetId = pane.preset === null || pane.preset === undefined ? undefined : pane.preset;
        const shownPresetId = sessionPreset ?? stagedPresetId ?? presetDefaultId;
        const shownPreset = presetOptions.find((option) => option.id === shownPresetId);
        const presetLabel = shownPreset !== undefined ? presets.presetName(shownPreset, t) : shownPresetId;
        /** Host 只允许给还没跑过回合的会话换模式。 */
        const presetLocked = summary !== undefined && summary.blank !== true;
        /** 分屏新开、还没选会话的窗格。 */
        const awaitingPick = pane.follow === false && sessionId === undefined;

        /**
         * 选一个模式：先暂存在窗格上；如果眼前的会话还是空白的，顺手应用上去。
         * 已经开始过的会话保持原有组合，暂存的模式留给该窗格的下一个会话。
         */
        const pickPreset = useCallback((presetId) => {
          paneActions.setPreset(pane.key, presetId);
          if (summary === undefined || summary.blank !== true) return;
          setError(null);
          presets.selectPreset(agentPresets, summary.id, presetId).then((result) => {
            if (!result.ok) setError(t('pane.presetFailed') + ': ' + result.reason);
          });
        }, [summary, paneActions, pane.key, agentPresets, t]);

        /**
         * 把这一格暂存的 Agent 模式应用到目标会话上；没有暂存值就什么都不做。
         *
         * 抽成独立的回调，「切换会话」里的新建与「替换工作区」里的新建共用同一份，
         * 免得两条路对「新会话该用什么模式」给出不同答案。
         * 包一层 `Promise.resolve()`：`selectPreset` 同步抛错时也能走同一条 `.catch`。
         */
        const applyStagedPreset = useCallback((targetId) => {
          const staged = pane.preset;
          if (staged === null || staged === undefined || staged === '') return Promise.resolve();
          return Promise.resolve()
            .then(() => presets.selectPreset(agentPresets, targetId, staged))
            .then((result) => {
              if (!result.ok) setError(t('pane.presetFailed') + ': ' + result.reason);
            });
        }, [pane.preset, agentPresets, presets, t]);

        /**
         * 在这个窗格里新建一个会话，并把暂存的模式带上。
         *
         * 「新建」分两种情况，关键差别是**要不要让 Host 真的创建一条记录**：
         *   1. 本工作区已有可复用的空白会话（`reusableBlankId`）—— 直接切过去，
         *      仍应用暂存模式。这样反复点「新建会话」最多只回到同一个空会话，
         *      不会在 Host 的会话表里堆出一串没人用的空壳；
         *   2. 没有可复用的 —— 才调 `uiWorkspace.connectWorkspace` 真正新建。
         *
         * 当前这一格本来就是一个空白会话时（`reusable === sessionId`）直接收手：
         * 它已经是一个「新会话」，再建一条或再切回自己都不会产生任何可见变化。
         */
        const createSession = useCallback(() => {
          if (workspace === undefined || busy) return;
          const reusable = reusableBlankId;
          if (reusable !== undefined && reusable !== null) {
            if (reusable === sessionId) return;
            setBusy(true);
            setError(null);
            applyStagedPreset(reusable)
              .then(() => {
                paneActions.setSession(pane.key, reusable);
              })
              .catch((reason) => {
                setError(t('pane.failed') + ': ' + errorText(reason));
              })
              .finally(() => {
                setBusy(false);
              });
            return;
          }
          setBusy(true);
          setError(null);
          uiWorkspace.connectWorkspace(workspace.workspaceId)
            .then(async (createdId) => {
              await applyStagedPreset(createdId);
              paneActions.setSession(pane.key, createdId);
            })
            .catch((reason) => {
              setError(t('pane.failed') + ': ' + errorText(reason));
            })
            .finally(() => {
              setBusy(false);
            });
        }, [workspace, busy, uiWorkspace, paneActions, pane.key, applyStagedPreset, t, reusableBlankId, sessionId]);

        /**
         * 把这一格换成「目标工作区 + 目标会话」。
         *
         * 选的是当前工作区时只 `setSession`，不动工作区（避免一次无意义的
         * workspace 变更）；选的是别的工作区时用一次 publish 同时改两者，
         * 中间不会闪出「新工作区的最新会话」。
         */
        const replaceWithSession = useCallback((workspaceId, targetSessionId) => {
          if (workspace !== undefined && workspace.workspaceId === workspaceId) {
            paneActions.setSession(pane.key, targetSessionId);
            return;
          }
          paneActions.replaceWorkspaceWithSession(pane.key, workspaceId, targetSessionId);
        }, [workspace, paneActions, pane.key]);

        /**
         * 在目标工作区里新建一个会话，然后把这一格换过去。
         *
         * 目标就是当前工作区时直接复用 `createSession`（那里已经处理了「复用空白
         * 会话」与「应用暂存模式」）。目标在别的工作区时：
         *   1. 先看 `reusableBlankByWorkspace` 里有没有没被别的窗格钉住的空白会话；
         *   2. 没有才 `uiWorkspace.connectWorkspace(workspaceId)` 真正新建；
         *   3. 应用暂存模式后，一次 publish 同时换工作区与会话。
         *
         * 会话创建期间菜单已经关闭，失败时在窗格错误行里说清；这一格保持原样。
         */
        const createSessionInWorkspace = useCallback((workspaceId) => {
          if (replaceBusy) return;
          if (workspace !== undefined && workspace.workspaceId === workspaceId) {
            createSession();
            return;
          }
          setReplaceBusy(true);
          setError(null);
          const reusable = reusableBlankByWorkspace.get(workspaceId);
          const created = reusable !== undefined && reusable !== null
            ? Promise.resolve(reusable)
            : Promise.resolve().then(() => uiWorkspace.connectWorkspace(workspaceId));
          created
            .then(async (createdId) => {
              if (createdId === undefined || createdId === null || createdId === '') {
                throw new Error('目标工作区没有返回新会话');
              }
              await applyStagedPreset(createdId);
              paneActions.replaceWorkspaceWithSession(pane.key, workspaceId, createdId);
            })
            .catch((reason) => {
              setError(t('pane.failed') + ': ' + errorText(reason));
            })
            .finally(() => {
              setReplaceBusy(false);
            });
        }, [replaceBusy, workspace, createSession, reusableBlankByWorkspace, uiWorkspace, applyStagedPreset, paneActions, pane.key, t]);

        /** 几秒后自动消失的轻提示；连续操作时重置计时器。 */
        const showNotice = useCallback((text) => {
          setNotice(text);
          if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current);
          noticeTimerRef.current = setTimeout(() => {
            noticeTimerRef.current = null;
            setNotice(null);
          }, 4200);
        }, []);

        useEffect(() => () => {
          if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current);
        }, []);

        /**
         * 打开「新建会话 / 新建目标」选择框。
         *
         * @param workspaceId - 目标工作区；为空时用当前窗格的工作区。
         * @param mode - `pane`（当前窗格普通新建）或 `replace`（替换工作区的第二步）。
         */
        const chooseNewSession = useCallback((workspaceId, mode) => {
          setError(null);
          setNewSessionChoice({
            workspaceId: workspaceId === undefined || workspaceId === null ? pane.workspaceId : workspaceId,
            mode: mode === 'replace' ? 'replace' : 'pane',
          });
        }, [pane.workspaceId]);

        /**
         * 选择框确认。
         *
         *   - `session`：原来的普通新建 —— 当前窗格走覆用逻辑，替换菜单走目标工作区；
         *   - `target`：创建一个新的派单目标。目标不占用当前窗格，也不切换模式，
         *     只给一句提示；它由 Host 目标记录持久化，刷新后仍在。
         */
        const confirmNewSession = useCallback((kind) => {
          const choice = newSessionChoice;
          if (choice === null) return;
          setNewSessionChoice(null);
          if (kind === 'target') {
            if (typeof paneActions.createTarget !== 'function') {
              setError(t('pane.targetFailed') + ': unavailable');
              return;
            }
            Promise.resolve(paneActions.createTarget(choice.workspaceId, uiWorkspace))
              .then(async (result) => {
                /*
                 * 目标也要像普通新建一样进入当前窗格：用户点「新建目标」的预期是
                 * 眼前立刻出现输入框，而不是留一个空窗格去任务分派里找。
                 */
                const createdId = result !== undefined && result !== null && typeof result.sessionId === 'string'
                  ? result.sessionId
                  : '';
                if (createdId !== '') {
                  await applyStagedPreset(createdId);
                  paneActions.setSession(pane.key, createdId);
                }
                if (result !== undefined && result !== null && result.ok === true) {
                  showNotice(t('pane.targetCreated'));
                  return;
                }
                const reason = result !== undefined && result !== null && typeof result.reason === 'string'
                  ? result.reason
                  : 'unknown error';
                setError(t('pane.targetFailed') + ': ' + reason);
              })
              .catch((reason) => {
                setError(t('pane.targetFailed') + ': ' + errorText(reason));
              });
            return;
          }
          if (choice.mode === 'replace') {
            createSessionInWorkspace(choice.workspaceId);
            return;
          }
          createSession();
        }, [newSessionChoice, paneActions, showNotice, t, createSessionInWorkspace, createSession, applyStagedPreset, pane.key]);

        /**
         * 删除会话列表里的某一项 —— 不必是当前显示的那一个。
         *
         * 真正动手的是 `@local/dsh-session-delete` 的确认弹窗（入口块惰性解析后把入口
         * 当成 `requestSessionDelete` 交下来）：永久删除是不可恢复的破坏性操作，确认、
         * 「运行中先停止」、删完通知会话列表这几件事都在那一份实现里，这里只负责把
         * 「哪一行、叫什么名字」告诉它。删成功之后怎么收场由入口块那边决定
         * （把钉着这个会话的窗格全部松开），窗格这一层不需要知道。
         *
         * 服务不在（没装那个插件、或它的客户端半边没挂上）时**不假装删掉了**：在窗格
         * 自己的错误行里说清楚 —— 与「打开工作区目录」那条路同一个处理方式。
         *
         * @param targetId - 要删除的会话 id。
         * @param displayTitle - 它的显示名，用于确认框；可以是 undefined。
         */
        const requestDeleteSession = useCallback((targetId, displayTitle) => {
          if (targetId === undefined || targetId === null) return;
          setError(null);
          if (typeof requestSessionDelete === 'function' && requestSessionDelete(targetId, displayTitle) === true) return;
          setError(t('pane.deleteUnavailable'));
        }, [requestSessionDelete, t]);

        /**
         * 用系统文件管理器打开这个窗格的工作区目录。
         *
         * 这里只管「忙碌 + 报错」这两件属于窗格的事；真正把路径交出去的实现在入口块里
         * （`openWorkspaceDirectory`，走 dsh 自带的 Session 远端命名空间）。失败原因由入口块
         * 翻成**一整句话**，直接进错误行 —— 与「切换模式失败」共用一个位置，
         * 因此两边给的都必须是完整句子。
         */
        const openWorkspace = useCallback(() => {
          if (workspace === undefined || openBusy) return;
          setOpenBusy(true);
          setError(null);
          Promise.resolve()
            .then(() => openWorkspaceDirectory(workspace.path))
            .then((result) => {
              if (result !== undefined && result.ok !== true) setError(result.reason);
            })
            .catch((reason) => {
              setError(t('pane.openFailed') + ': ' + errorText(reason));
            })
            .finally(() => {
              setOpenBusy(false);
            });
        }, [workspace, openBusy, openWorkspaceDirectory, t]);

        const sessionLabel = current === undefined
          ? (sessionId === undefined ? t('pane.noSession') : String(sessionId))
          : (current.blank === true && current.target === true
              ? t('pane.untitledTarget')
              : (current.displayTitle === undefined || current.displayTitle === '' ? t('pane.untitled') : current.displayTitle));

        /** 没有会话时窗格里的兜底内容：跟随不到会话就给「新建」，分屏新开就提示先选。 */
        const emptyBody = sessionId !== undefined
          ? () => h('div', { className: css.paneEmpty }, h('span', null, t('pane.loading')))
          : () => h('div', { className: css.paneEmpty },
              h('span', null, awaitingPick ? t('pane.chooseSession') : t('pane.noSession')),
              h('button', {
                type: 'button',
                className: cx(css.button, css.primary),
                disabled: busy || workspace === undefined,
                onClick: () => chooseNewSession(pane.workspaceId, 'pane'),
              }, busy ? t('pane.creating') : t('pane.createSession')));

        /**
         * 第二步里选「新建工作区…」：选出目录、注册成工作区，再把它切进新窗格。
         *
         * 方向必须**先**抓在局部变量里：调用方会顺手关菜单，而关菜单会把
         * `splitDirection` 复位成 null，等选择器回来时已经读不到了。
         * 用户取消（返回 undefined）时什么也不做，棋盘保持原样。
         */
        const splitIntoNewWorkspace = useCallback(() => {
          const direction = splitDirection;
          if (direction === null || workspaceBusy) return;
          setWorkspaceBusy(true);
          setError(null);
          Promise.resolve()
            .then(() => createWorkspaceFromDirectory())
            .then((createdId) => {
              if (createdId === undefined) return;
              paneActions.splitPane(pane.key, direction, createdId);
            })
            .catch((reason) => {
              setError(describeAddError(reason));
            })
            .finally(() => {
              setWorkspaceBusy(false);
            });
        }, [splitDirection, workspaceBusy, createWorkspaceFromDirectory, paneActions, pane.key, describeAddError]);

        /**
         * 替换流程的报错文案。
         *
         * 「选择器打不开」与「工作区换不过去」是两件不同的事，用户能做的也不一样，
         * 因此分别说 —— 判定方式与面板顶部的添加流程一致（`createWorkspaceFromDirectory`
         * 会给选择器本身的失败打上 `pickerFailed`）。
         */
        const describeReplaceError = useCallback((reason) => {
          const headline = reason !== null && typeof reason === 'object' && reason.pickerFailed === true
            ? t('panel.pickerFailed')
            : t('pane.replaceFailed');
          return headline + ': ' + errorText(reason);
        }, [t]);

        /**
         * 「替换工作区 → 新建工作区…」：选出目录、注册成工作区，再用它替掉这一格。
         *
         * 与分屏菜单那条路共用 `createWorkspaceFromDirectory`（Desktop 的 preload 桥、
         * web 的选择器、失败处理因此都只有一份实现）。用户取消（返回 undefined）时
         * 什么也不做，棋盘保持原样。
         */
        const replaceWithNewWorkspace = useCallback(() => {
          if (replaceBusy) return;
          setReplaceBusy(true);
          setError(null);
          Promise.resolve()
            .then(() => createWorkspaceFromDirectory())
            .then((createdId) => {
              if (createdId === undefined) return;
              paneActions.replaceWorkspace(pane.key, createdId);
            })
            .catch((reason) => {
              setError(describeReplaceError(reason));
            })
            .finally(() => {
              setReplaceBusy(false);
            });
        }, [replaceBusy, createWorkspaceFromDirectory, paneActions, pane.key, describeReplaceError]);

        /**
         * 「替换工作区」菜单：两级。
         *
         * 第一级 ——「新建工作区…」+ **全部**工作区（`replaceChoices` 由视图块算好
         * 传下来，已铺开的带 `open: true`，只用来显示「已打开」，不参与过滤）。
         * 选中一个工作区不立刻替换，而是记住它、切到第二级。
         *
         * 第二级 ——「返回」+ 第一行「新建会话」+ 这个工作区的会话。选已有会话时，
         * 工作区与会话在同一次 publish 里换掉；选「新建会话」时优先复用该工作区里
         * 没被别的窗格钉住的空白会话，没有才真的新建。
         *
         * 关菜单（点别处 / Esc）时由 Popover 的 `onOpenChange` 把 `replaceTarget`
         * 清掉，下次打开从第一级开始。
         *
         * @param close - Popover 给的关闭函数；选中后先关菜单再替换。
         */
        /*
         * 两个两段式菜单的渲染在 client.pane.menus.js；状态与动作仍在这里。
         */
        const renderReplaceMenu = (close) => menus.renderReplaceMenu({
          close, t, css, MenuItem, replaceBusy, replaceTarget, replaceChoices,
          setReplaceTarget, workspace, workspaceSessions, sessionId,
          chooseNewSession, replaceWithSession, replaceWithNewWorkspace,
        });
        const renderSplitMenu = (close) => menus.renderSplitMenu({
          close, t, css, MenuItem, splitDirection, setSplitDirection, model,
          SPLIT_LABEL_KEYS, workspaceBusy, workspaceChoices, splitIntoNewWorkspace,
          paneActions, pane,
        });


        /*
         * ## 拖动标题栏交换窗格位置
         *
         * 为什么自己写指针拖动、不用 HTML5 的 dragstart/drop：
         *   1. 标题栏里全是按钮与下拉，HTML5 拖放要求元素 `draggable`，会把「选中标题栏
         *      文字」和「点按钮」一起搅进来；
         *   2. 我们需要一个**中间态**：位移没越过阈值就还是单击（点亮窗格、送光标），
         *      越过阈值才算拖动。原生 `dragstart` 没有这个中间态，一点就拖。
         *
         * 指针捕获在**按下的那一刻**就抓在这个标题栏上，理由与分隔条相同：拖动途中指针
         * 一定会跑到别的窗格、甚至棋盘之外，事件必须一直送到我们手里。代价是别的窗格
         * 收不到 `pointerover`，所以「指针底下是谁」改用命中测试回答（见 `paneKeyAtPoint`）。
         */

        /** 松开这次拖动：释放指针捕获，撤掉拖动期间给整个文档加的临时约束。 */
        const stopDrag = () => {
          const drag = dragRef.current;
          dragRef.current = null;
          const head = headRef.current;
          if (drag !== null && head !== null && head !== undefined && typeof head.releasePointerCapture === 'function') {
            try {
              head.releasePointerCapture(drag.pointerId);
            } catch (error) {
              // 指针早就被系统或浏览器自己释放了（例如窗口失去焦点），忽略即可。
            }
          }
          setDragChrome(false);
          return drag;
        };

        /**
         * 在标题栏上按下：记下起点，等位移告诉我们这是单击还是拖动。
         *
         * 落点是控件或展开的菜单面板时**完全不参与**拖动：那是用户在按那个按钮 /
         * 在读那段菜单文字，抢过来会把标题栏的键盘可达性与弹出菜单一起毁掉。
         */
        const onHeadPointerDown = (event) => {
          if (event.pointerType === 'mouse' && event.button !== 0) return;
          if (isDragExcluded(event.target)) return;
          const head = headRef.current;
          if (head === null || head === undefined || typeof head.setPointerCapture !== 'function') return;
          dragRef.current = {
            pointerId: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            over: null,
            started: false,
          };
          head.setPointerCapture(event.pointerId);
        };

        /**
         * 拖动中：越过阈值才通知棋盘「开始拖了」，此后一路更新落点高亮。
         *
         * 越过阈值的那一次移动顺手就把落点算出来，于是第一次高亮不会慢半拍。
         */
        const onHeadPointerMove = (event) => {
          const drag = dragRef.current;
          if (drag === null || drag.pointerId !== event.pointerId) return;
          if (drag.started !== true) {
            if (model.paneDragExceeded(drag.x, drag.y, event.clientX, event.clientY) !== true) return;
            drag.started = true;
            setDragChrome(true);
            onPaneDragStart(pane.key);
          }
          const hit = paneKeyAtPoint(currentDocument(), event.clientX, event.clientY);
          // 落在自己身上等于没有落点：松手时什么都不会发生，也不该给自己画一圈高亮。
          const over = hit === null || hit === pane.key ? null : hit;
          if (over === drag.over) return;
          drag.over = over;
          onPaneDragOver(over);
        };

        /**
         * 松手：落在**另一个**窗格上就交换两个窗格的位置。
         *
         * 交换之后必须**等一帧**再把键盘光标送进被拖动的窗格：DOM 刚被 React 搬到新位置，
         * 立刻 `focus()` 只会聚焦到一个正在被搬走的输入框上，搬完就没了（与关窗格那条路
         * 是同一个理由，见 `focusAfterCommit`）。紧随其后的那次 click 因此也一律挡掉
         * （`draggedRef`），否则它会在同一个任务里抢着聚焦一次。
         *
         * 没越过阈值（只是按了一下）时什么都不做：让后面那次 click 走原来的语义。
         */
        const onHeadPointerUp = (event) => {
          const drag = dragRef.current;
          if (drag === null || drag.pointerId !== event.pointerId) return;
          stopDrag();
          if (drag.started !== true) return;
          const target = drag.over;
          onPaneDragEnd();
          if (target === null) return;
          if (paneActions.swapPanes(pane.key, target) !== true) return;
          draggedRef.current = true;
          focusAfterCommit(currentDocument(), pane.key);
          /*
           * 「刚拖完」这个标记只活到这一帧结束。紧随其后的那次 click 一定在它之前到，
           * 但万一下一次 click 压根没派发到窗格上（松手时指针已经落在棋盘空白处，
           * `click` 会派发给按下与松开的共同祖先），也绝不能让它一直挂着，把用户
           * 之后第一次点击本该有的「送光标」吞掉。
           */
          afterFrame(() => { draggedRef.current = false; });
        };

        /** 拖动被系统打断（`pointercancel` / 指针捕获被夺走）：当作放弃落点。 */
        const onHeadPointerCancel = (event) => {
          const drag = dragRef.current;
          if (drag === null || drag.pointerId !== event.pointerId) return;
          stopDrag();
          if (drag.started === true) onPaneDragEnd();
        };

        /**
         * 窗格在拖动途中被卸载（关窗格、切主面板）：把给文档加的临时约束撤掉，
         * 否则「整页不能选文字、光标一直是抓住」会留在页面上。
         */
        useEffect(() => () => {
          dragRef.current = null;
          setDragChrome(false);
        }, []);

        /**
         * 点亮这个窗格，并在用户是「点到窗格上」时把键盘光标送进它的输入框。
         *
         * 这里守着一条不变量：**蓝色标题栏与键盘光标永远在同一个窗格**。
         * 只切高亮不搬光标会出一种很难自查的错：用户点开右边窗格的消息区，
         * 以为在跟它说话，打出来的字却进了别的地方。
         *
         * **为什么挂在 `click` 而不是 `pointerdown`**（真实 Chrome 实测）：单击一个
         * 不可聚焦的元素（消息段落就是）时，`mousedown` 的默认动作会把当前焦点抹成
         * `body` —— 在 `pointerdown` 里 `focus()` 出来的光标，紧接着就被这一步擦掉。
         * 挂到 `click` 上才留得住（`click` 之后没有会改焦点的默认动作）。
         *
         * 两种情形**只切高亮**：
         *   1. 落点是控件（按钮、链接、菜单项、输入框、可编辑区）—— 用户正在操作它，
         *      抢焦点会毁掉标题栏的键盘可达性（Tab 刚落到按钮上就被拽走）、让弹出菜单
         *      失焦，也会把用户点在输入框里那一下的插入点挪走；
         *   2. 用户刚拖选/双击选了一段文字（选区非折叠）—— 实测此时 `focus()`
         *      会把那段选区整段抹掉，等于把「选中复制」这个动作废掉。
         *
         * 窗格没有可打字的输入框时（还没会话、宿主 inert）由 `focusPaneInput` 自己放手，
         * 于是「只切高亮」这套旧语义完整保留。
         *
         * @param event - 点击事件；只用到它的落点。
         */
        const activate = (event) => {
          /*
           * 浮窗不在棋盘布局里，点它不能把 activeKey 改成浮窗 key —— 否则切回平铺时
           * 没有哪一格是 active。焦点照常送进输入框（后半段）。
           */
          if (floating !== true) paneActions.setActive(pane.key);
          /*
           * 刚拖完的那一次 click 不抢键盘光标：光标已经由拖动收尾在下一帧安放进这个
           * 窗格（那时 DOM 才搬到新位置）。不挡的话，它会在同一个任务里对**还没搬走**
           * 的那个输入框聚焦一次，白做一遍，还可能把焦点丢给搬运动作。
           */
          if (draggedRef.current === true) {
            draggedRef.current = false;
            return;
          }
          const target = event === null || event === undefined ? null : event.target;
          if (isControlTarget(target)) return;
          const doc = currentDocument();
          if (isSelectingText(doc)) return;
          focusPaneInput(doc, pane.key);
        };

        /*
         * 标题栏里每个孩子都带固定 key。
         *
         * 这不是洁癖：焦点变化、模式清单载入都会让「可选孩子」出现或消失。
         * React 对没有 key 的兄弟节点是按位置匹配的，位置一错位，它会把用户
         * 刚按下鼠标的那个按钮复用成别的控件，`click` 于是落到错误的处理函数上。
         * 之前的症状就是「点『向下分屏』却变成向右分屏、点『向右分屏』没反应」。
         */
        /*
         * 标题栏渲染在 client.pane.header.js：状态与回调仍在本组件，
         * 只把「画一排按钮和菜单」这一段交出去。
         */
        const headChildren = header.renderPaneHeader({
          t, css, cx, Popover, MenuItem, MenuDeleteButton,
          SplitGlyph, FolderGlyph, ReplaceGlyph, McpGlyph,
          pane, workspace, floating, openBusy, openWorkspace,
          replaceBusy, busy, replaceOpen, setReplaceOpen, setReplaceTarget, renderReplaceMenu,
          splitOpen, setSplitOpen, splitDirection, setSplitDirection, renderSplitMenu,
          presetOptions, presetLabel, presetLocked, sessionPreset, stagedPresetId,
          shownPresetId, pickPreset, presets, mcpStatus, mcpByWorkspace, mcpServers,
          mcpError, setError, paneActions, skillStatus, skillByWorkspace, skills,
          skillError, skillDir, skillErrors, skillControl, sessionLabel, rows, sessionId,
          chooseNewSession, requestDeleteSession, focusAfterCommit, currentDocument,
        });


        /*
         * 出错提示与对话本体同样带 key，出错提示出现/消失也不会挪动对话本体的位置。
         *
         * 错误行显示的是**生产错误的那一处给的一整句话**：这里不再统一加前缀。
         * 三个来源（新建会话、切模式、加工作区）本来就会说清自己是什么失败，
         * 统一加「打开会话失败」会把它们一律说成别人的错。
         */
        const paneChildren = [h('div', {
          key: 'head',
          className: css.paneHead,
          ref: headRef,
          /*
           * 标题栏的指针处理就是「拖动交换位置」那一整套，见上面那段说明。
           * `pointercancel` 与 `lostpointercapture` 都当「放弃这次拖动」：
           * 前者是系统收回指针（触摸被手势接管），后者是指针捕获被夺走，
           * 两种情况下都不该留下半截拖动状态。
           *
           * 浮窗不在棋盘里，没有「交换位置」可做；它的拖动由浮窗外层的拖动条负责，
           * 所以这里整组不绑，免得两套拖动抢同一个手势。
           */
          onPointerDown: floating === true ? undefined : onHeadPointerDown,
          onPointerMove: floating === true ? undefined : onHeadPointerMove,
          onPointerUp: floating === true ? undefined : onHeadPointerUp,
          onPointerCancel: floating === true ? undefined : onHeadPointerCancel,
          onLostPointerCapture: floating === true ? undefined : onHeadPointerCancel,
        }, headChildren)];
        if (notice !== null) {
          paneChildren.push(h('div', { key: 'notice', className: css.paneNotice, role: 'status' }, notice));
        }
        const choiceNode = header.renderNewSessionChoice({
          css, t, newSessionChoice, confirmNewSession, setNewSessionChoice,
        });
        if (choiceNode !== null) paneChildren.push(choiceNode);
        if (error !== null) paneChildren.push(h('div', { key: 'error', className: css.paneError }, error));
        paneChildren.push(h('div', { key: 'body', className: css.paneBody },
          h(SessionProvider, {
            session: reference ?? undefined,
            empty: emptyBody,
          }, renderSlot(paneSlot, { paneKey: pane.key, workspaceId: pane.workspaceId }))));

        return h('section', {
          className: css.pane,
          'data-pane': pane.key,
          'data-floating': floating === true ? 'true' : 'false',
          'data-active': active === true ? 'true' : 'false',
          /*
           * 两个视觉标记只管拖动这一件事：
           *   - `data-dragging`：这一格正被搬动（整格淡下去，看得出「被拎起来了」）；
           *   - `data-drop`：松手就落在这里（亮一圈强调色）。被拖的那一格自己不会同时
           *     是落点 —— 落在自己身上等于没拖，落点判定里已经把它排除了。
           */
          'data-dragging': dragging === true ? 'true' : 'false',
          'data-drop': dropTarget === true ? 'true' : 'false',
          /* 配色 id 只用于调试与离线断言；真正染色的是下面那个 CSS 变量。 */
          'data-tint': tint === undefined ? undefined : tint.id,
          /*
           * 分屏里占的比例。整块棋盘上只有一个窗格时没有分屏，这个值不传，
           * 窗格靠自己的 `flex:1 1 0` 撑满。
           *
           * 配色变量与比例写在同一个 style 对象里。变量挂在这一层而不是 `.paneBody`
           * 元素上：内容区里的会话视图是共享组件，让变量在窗格根节点上继承进去，
           * 比要求共享组件配合传参干净得多。
           */
          style: grow === undefined && tint === undefined ? undefined : {
            ...(grow === undefined ? {} : { flexGrow: grow }),
            ...(tint === undefined ? {} : { '--dshSplitWs-pane-tint': tint.value }),
          },
          /*
           * 三个焦点相关的处理，分工是明确的：
           *   - `pointerdown`：按下就点亮（高亮要跟手，不能等到松开）；
           *   - `click`：点亮 + 送光标（只有这里送得住，见 activate 的说明）；
           *   - `focus`：Tab 或程序把焦点送进这个窗格时点亮。**这里不搬光标**：
           *     Tab 的落点是浏览器的地盘，落到标题栏按钮上是用户想用键盘走一遍标题栏，
           *     落到会话区里别的可聚焦元素上也可能是有意为之，抢走等于毁掉键盘可达性。
           */
          onPointerDownCapture: floating === true ? undefined : () => paneActions.setActive(pane.key),
          onClickCapture: activate,
          onFocusCapture: floating === true ? undefined : () => paneActions.setActive(pane.key),
        }, paneChildren);
      });
      PaneFrame.displayName = 'PaneFrame';

      return { PaneFrame, focusPaneInput };
    }

    return { createPane };
  },
});
