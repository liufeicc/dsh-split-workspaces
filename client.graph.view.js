/**
 * 平铺面板的「任务分派」视图块：把会话画成卡片，用箭头连成有向树。
 *
 * 箭头方向就是委派方向：**A → B 表示会话 A 可以把任务派给会话 B**。
 *
 * 卡片是**会话**不是窗格（这条改过一次，理由见 `client.graph.model.js` 文件头）：
 * 同一个会话即使同时开在两个窗格里也只有一张卡片，关掉窗格也不会拆掉关系。
 *
 * ## 交互：先选会话，再连线
 *
 * 画布不再把全部会话平铺出来 —— 会话一多就没法找。现在分成左右两块：
 *
 *   1. **左侧选择器**：先选工作区（默认折叠），再选会话；会话条目可以**拖到右侧画布**，
 *      也可以直接点一下加入。
 *   2. **右侧画布**：只显示已经拖进来的卡片和已经连好的树。连一条边仍然按住卡片右边缘
 *      那个圆点，拖到另一张卡片上松手；删一条边点箭头中点那个小叉。
 *
 * 拖进来的卡片先停在左列「待连线」，连上箭头后才进入右侧的树；两者因此一眼可分。
 *
 * 之所以从「右边缘圆点」起手、而不是「按住卡片本体拖」：卡片本体还要能点（点一下
 * 切回平铺并聚焦那一格），两种拖动挤在同一个手势上会互相打架 —— 这一点在平铺模式的
 * 标题栏拖动里已经吃过一次亏（见 README 的坑 6）。圆点是个明确的起手区。
 *
 * ## 命中测试为什么是算出来的、不是 `elementFromPoint`
 *
 * 卡片的位置是 `layoutGraph` 算好的绝对坐标，指针在画布里的坐标也是算出来的，所以
 * 「落在哪张卡片上」只需要比一比矩形。用 `elementFromPoint` 反而要多处理几层
 * 嵌套（SVG 层压在上面、文字节点、滚动偏移），而且离线测试没法模拟。
 *
 * ## 校验在这一层做，但规则在模型里
 *
 * 成环、第二个上级这两条不变量属于「图」的定义，归 `client.graph.model.js` 的
 * `validateEdge`。这里只负责把拒绝原因翻译成人话，摆在画布底部。
 *
 * 加载方式：入口 `client.js` 用 `require.async('./client.graph.view.js')` 取得本块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.graph.view.js',
  factory(require) {
    const React = require('react');
    const { useCallback, useEffect, useMemo, useRef, useState } = React;
    const h = React.createElement;

    /**
     * 把左侧会话条目拖到画布时使用的私有 MIME。
     *
     * 自定义类型是为了让画布只接受「从本选择器拖来的会话」，而不是任何一段文本；
     * 同时再写一份 `text/plain` 作为兼容兜底（某些平台会过滤私有类型）。
     */
    const SESSION_DRAG_MIME = 'application/x-dsh-split-workspace-session';

    /**
     * 霓虹调色板：卡片与关系按来源稳定取色。
     *
     * 取色的目的不是装饰，而是**帮助区分不同的树和不同的源会话**：同一个工作区的卡片、
     * 同一条源会话发出的箭头用同一种颜色，不同的源/工作区换一种。颜色由 key 的哈希决定，
     * 所以刷新后不会变，同一个对象永远同一个颜色。
     */
    const EDGE_PALETTE = ['#5ee7ff', '#a78bfa', '#ff7ad9', '#ffd166', '#6ef0b8', '#ff9f6e'];

    /** 给一个稳定的 key 挑一种霓虹色（同一 key 永远同一色）。 */
    function accentFor(key) {
      const text = typeof key === 'string' ? key : '';
      let hash = 2166136261;
      for (let index = 0; index < text.length; index += 1) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
      }
      return EDGE_PALETTE[(hash >>> 0) % EDGE_PALETTE.length];
    }

    /**
     * 卡片左侧的像素小人：静止时是原来的 12×16 剪影，会话运行中时播放「砌墙」动画。
     *
     * ## 为什么动画全在 CSS 里，这里只摆结构
     *
     * 卡片可能有十几张，如果每张都在 React 里跑 rAF 更新时间轴，既费电又容易和
     * 面板的其它重绘打架。这个动画拆成了几段互相独立的 CSS animation（见
     * `client.styles.js` 的 `dshSplitWsMason*`）：
     *
     *   - 人物（back）固定不动，只在每块砖落下时往下压 1px；
     *   - 墙（wall）负责「砌满后整面淡出」，一个 5.6s 的循环；
     *   - 每块砖（brick）用同一条 keyframes，靠内联的 `--brick-delay` 错开出现时刻；
     *   - 墙底（base）用 scaleY 跟着砌到的层数往上长；
     *   - 汗滴（sweat）各自错开相位，向下淌。
     *
     * 只有 `[data-running=true]` 的卡片会挂上这些 animation，其它状态只剩静态剪影。
     *
     * ## 坐标
     *
     * 网格 16×18（viewBox 从 y=6 裁到 y=24）。人物脚 y=23 与墙底 y=23 对齐，
     * 七块砖分三层砌到 y=15（肩膀）。眼睛用卡片底色挖空，所以整块剪影是连续的。
     */
    const MASON_BRICKS = [
      { x: 2,  y: 21, w: 5 },
      { x: 8,  y: 21, w: 5 },
      { x: 2,  y: 18, w: 2 },
      { x: 5,  y: 18, w: 5 },
      { x: 11, y: 18, w: 2 },
      { x: 2,  y: 15, w: 5 },
      { x: 8,  y: 15, w: 5 },
    ];

    /**
     * 八滴汗的起点与相位。
     *
     * 位置都在头部两侧（头是 x=5..11、y=7..13），display 时长 1.5s，八滴错开
     * 约 0.15s，所以任意时刻画面里都有三四滴在往下淌。
     */
    const MASON_SWEATS = [
      { x: 4,  y: 8,  sway: -1, delay: 0 },
      { x: 11, y: 8,  sway: 1,  delay: 0.165 },
      { x: 3,  y: 9,  sway: -1, delay: 0.375 },
      { x: 12, y: 9,  sway: 1,  delay: 0.54 },
      { x: 4,  y: 11, sway: -1, delay: 0.75 },
      { x: 11, y: 11, sway: 1,  delay: 0.915 },
      { x: 4,  y: 12, sway: -1, delay: 1.125 },
      { x: 11, y: 12, sway: 1,  delay: 1.29 },
    ];

    /** 一个像素 Z：三横一斜，3×3 网格；外层定位，内层挂 CSS 动画。 */
    function zzzGlyph(css, x, y, scale, delay) {
      return h('g', { key: 'zzz-' + delay, transform: `translate(${x} ${y})` },
        h('g', {
          className: css.masonZzz,
          style: { '--zzz-delay': delay + 's', '--zzz-scale': String(scale) },
        },
          /* 3×5 的细长 Z：顶横、右竖、斜点、左竖、底横，笔画只有 1px */
          h('rect', { x: 0, y: 0, width: 3, height: 1 }),
          h('rect', { x: 2, y: 1, width: 1, height: 1 }),
          h('rect', { x: 1, y: 2, width: 1, height: 1 }),
          h('rect', { x: 0, y: 3, width: 1, height: 1 }),
          h('rect', { x: 0, y: 4, width: 3, height: 1 })));
    }

    /** 渲染左侧的状态小人；`aria-hidden` 是因为它就是装饰，状态本身另有文字徽标。 */
    function agentGlyph(css) {
      const bricks = MASON_BRICKS.map((brick, index) => h('g', {
        key: 'brick-' + index,
        className: css.masonBrick,
        style: {
          // 每块砖用自己的 keyframes（0..6 号），出现时间直接写死在百分比里。
          // 不能用 animation-delay：正延迟只在第一轮生效，后面每轮砖的周期
          // 会和墙错开，导致第二轮「先挂着上一轮的墙，再开始砌」。
          '--brick-anim': 'dshSplitWsMasonBrick' + index,
        },
      },
        /* 先铺一层不透明底色：上面的砖色是半透明的，没有这层会把人物透出来 */
        h('rect', { className: css.masonBrickBase, x: brick.x, y: brick.y, width: brick.w, height: 2 }),
        h('rect', { className: css.masonBrickTop, x: brick.x, y: brick.y, width: brick.w, height: 1 }),
        h('rect', { className: css.masonBrickFace, x: brick.x, y: brick.y + 1, width: brick.w, height: 1 }),
        h('rect', { className: css.masonBrickShadow, x: brick.x, y: brick.y + 2, width: brick.w, height: 1 })));

      const sweats = MASON_SWEATS.map((drop, index) => h('rect', {
        key: 'sweat-' + index,
        className: css.masonSweat,
        x: drop.x,
        y: drop.y,
        width: 1,
        height: 1,
        style: {
          '--sweat-delay': drop.delay + 's',
          '--sweat-sway': drop.sway + 'px',
        },
      }));

      return h('svg', {
        viewBox: '0 4 16 20',
        role: 'presentation',
        'aria-hidden': 'true',
        shapeRendering: 'crispEdges',
        className: css.mason,
      },
        h('g', { key: 'back', className: css.masonBack },
          /* 腿（脚 y=23，与墙底对齐） */
          h('rect', { className: css.masonBody, x: 5, y: 19, width: 2, height: 4 }),
          h('rect', { className: css.masonBody, x: 9, y: 19, width: 2, height: 4 }),
          /* 躯干、双臂、头 */
          h('rect', { className: css.masonBody, x: 5, y: 14, width: 6, height: 5 }),
          h('rect', { className: css.masonBody, x: 3, y: 14, width: 2, height: 4 }),
          h('rect', { className: css.masonBody, x: 11, y: 14, width: 2, height: 4 }),
          h('rect', { className: css.masonBody, x: 5, y: 7, width: 6, height: 6 }),
          /* 眼睛：运行中每 2.9 秒眨一次 */
          h('rect', { className: css.masonEye, x: 6, y: 10, width: 1, height: 1 }),
          h('rect', { className: css.masonEye, x: 9, y: 10, width: 1, height: 1 })),
        h('g', { key: 'wall', className: css.masonWall },
          /* 不要整块深色墙底：它会先于砖出现，看起来像「墙先在人物背后」。
           * 改成每块砖自带 1px 阴影，砖落下时才挡住砖缝里的腿。 */
          ...bricks),
        /* 汗滴容器：只在砌墙窗口内可见（见 client.styles.js 的 SweatWindow） */
        h('g', { key: 'sweat', className: css.masonSweatLayer }, ...sweats),
        /* 非运行状态：人物保持站立，只有三个 Z 从头顶向右上飘 */
        h('g', { key: 'zzz' },
          zzzGlyph(css, 10, 8, 0.5, 0),
          zzzGlyph(css, 11, 6, 0.65, 0.8),
          zzzGlyph(css, 12, 4, 0.8, 1.6)));
    }

    /**
     * 把 Host 读回的卡片状态翻成界面徽标。
     *
     * 状态来源有两块（见 Host 的 `readStates`）：
     *   - `goal`：这个会话自己的目标阶段（running / paused / blocked / complete）；
     *   - `reviewOwned` / `reviewWaiting`：待审核关系里自己作为发起方/目标的计数。
     *
     * 「不管有没有连线都显示」：这里只关心会话自己的状态，不要求它在图里有什么边。
     *
     * @param state - `{ goal, reviewOwned, reviewWaiting }`，可能 undefined。
     * @param t - 翻译函数。
     * @returns `[{ key, label, tone }]`。
     */
    function stateBadges(state, t) {
      if (state === undefined || state === null || typeof state !== 'object') return [];
      const badges = [];
      if (state.goal === 'running') badges.push({ key: 'goal-running', label: t('graph.goalRunning'), tone: 'running' });
      else if (state.goal === 'paused') badges.push({ key: 'goal-paused', label: t('graph.goalPaused'), tone: 'paused' });
      else if (state.goal === 'blocked') badges.push({ key: 'goal-blocked', label: t('graph.goalBlocked'), tone: 'blocked' });
      else if (state.goal === 'complete') badges.push({ key: 'goal-complete', label: t('graph.goalComplete'), tone: 'complete' });
      if (Number(state.reviewOwned) > 0) badges.push({ key: 'review-owned', label: t('graph.reviewOwned'), tone: 'review' });
      if (Number(state.reviewWaiting) > 0) badges.push({ key: 'review-waiting', label: t('graph.reviewWaiting'), tone: 'review' });
      return badges;
    }

    /**
     * 工作区行右侧的「创建会话」图标：对话气泡里一个加号。
     *
     * 用内联 svg 而不是字符/emoji：主题切换时图标跟着 `currentColor` 走，也不会
     * 在不同平台被渲染成不同的彩色 emoji。
     */
    function createSessionIcon() {
      return h('svg', { width: 13, height: 13, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('path', {
          d: 'M2.2 3.1h11.6v7.2H7.4l-3.5 2.9v-2.9H2.2z',
          stroke: 'currentColor',
          strokeWidth: 1.1,
          strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M8 4.7v3.4M6.3 6.4h3.4',
          stroke: 'currentColor',
          strokeWidth: 1.1,
          strokeLinecap: 'round',
        }));
    }

    /**
     * 「改卡片名称」的铅笔图标。
     *
     * 与其它图标一样用内联 svg + `currentColor`：主题切换、悬停变色都跟着走，
     * 不同平台也不会被渲染成彩色 emoji。
     */
    function renameIcon() {
      return h('svg', { width: 11, height: 11, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('path', {
          d: 'M3 13h2.6l7-7-2.6-2.6-7 7V13z',
          stroke: 'currentColor',
          strokeWidth: 1.2,
          strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M9.6 3.8l2.6 2.6',
          stroke: 'currentColor',
          strokeWidth: 1.2,
          strokeLinecap: 'round',
        }));
    }

    /** 工作说明按钮的图标：一页带横线的文档，和改名/删除的小圆点区分开。 */
    function workNoteIcon() {
      return h('svg', { width: 11, height: 11, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('path', {
          d: 'M4 2.5h5.5L12 5v8.5H4z',
          stroke: 'currentColor',
          strokeWidth: 1.2,
          strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M6 6.5h4M6 9h4M6 11.5h2.5',
          stroke: 'currentColor',
          strokeWidth: 1.1,
          strokeLinecap: 'round',
        }));
    }

    /** 工作区行右侧的「创建员工」图标：人形加号。 */
    function createTargetIcon() {
      return h('svg', { width: 13, height: 13, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('circle', { cx: 6.3, cy: 5.1, r: 2.3, stroke: 'currentColor', strokeWidth: 1.1 }),
        h('path', {
          d: 'M2.2 13.1c.3-2.5 2-4 4.1-4 1.2 0 2.2.4 3 1.1',
          stroke: 'currentColor',
          strokeWidth: 1.1,
          strokeLinecap: 'round',
        }),
        h('path', {
          d: 'M12 9.4v4M10 11.4h4',
          stroke: 'currentColor',
          strokeWidth: 1.1,
          strokeLinecap: 'round',
        }));
    }

    /**
     * 左侧的二级会话选择器。
     *
     * 第一级是工作区（默认**全部折叠**，一行一个），点开后才列出该工作区的会话；
     * 会话以**卡片**形式展示，可以拖到右侧画布，也可以点一下加入。已经加入画布的
     * 会话不会留在这里（见 `client.view.js` 的 `pickerGroups`），所以列表永远只
     * 包含「还能加进去的」，不需要额外的状态标记。
     *
     * 每个工作区行右侧有两个入口：
     *   - **创建会话**：在本工作区里建一条普通会话（已有空白会话时复用）；
     *   - **创建员工**：建一条新的空白会话并登记成派单目标。
     * 两张新卡片都会出现在该工作区下面，所以创建前先把组展开。
     *
     * 每张会话卡片右上角都有删除按钮：普通会话、空白会话、员工目标走同一套确认框，
     * 目标删除后由 `client.js` 的 `onDeleted` 顺手清掉目标记录与牵涉的箭头。
     *
     * @param props.groups - `[{ key, label, items: [{ key, label, workspaceTitle, running }] }]`。
     * @param props.onStage - 把会话拖/点进画布。
     * @param props.onCreateSession - 在工作区里创建普通会话；收回执 Promise。
     * @param props.onCreateTarget - 在工作区里创建员工目标；收回执 Promise。
     * @param props.onDeleteSession - 删除卡片对应的会话。
     * @param props.t / props.css / props.cx - 文案、class 表、class 拼接。
     * @param props.dragMime - 拖拽时写入的私有 MIME。
     */
    function GraphPicker(props) {
      const { groups, onStage, t, css, cx, dragMime, states, onCollapse, onDeleteSession, onCreateSession, onCreateTarget, onRenameSession } = props;
      /** 展开的工作区 key 集合；默认全折叠，先让用户选工作区。 */
      const [open, setOpen] = useState(() => new Set());
      /**
       * 正在执行的创建动作，形如 `session:ws-a` / `target:ws-a`。
       *
       * 创建要等 Host 回执：期间把两个图标一起禁用，避免连点「创建员工」建出
       * 两条目标、或者「会话 + 员工」同时挤进同一个工作区。空值表示空闲。
       */
      const [busy, setBusy] = useState(null);
      const toggle = (key) => {
        setOpen((current) => {
          const next = new Set(current);
          if (next.has(key)) next.delete(key);
          else next.add(key);
          return next;
        });
      };
      /** 确保某个工作区是展开的（创建后要立刻看到新卡片）。 */
      const expand = (key) => {
        setOpen((current) => {
          if (current.has(key)) return current;
          const next = new Set(current);
          next.add(key);
          return next;
        });
      };
      /**
       * 触发一次创建。先展开再调用，成功与否都由调用方（视图层）写错误行；
       * 这里只负责防重入与收尾 —— 接住异常只是避免出现未处理的 Promise，
       * 具体的失败原因已经由视图层写进面板顶部的错误行。
       */
      const runCreate = (kind, key) => {
        const callback = kind === 'session' ? onCreateSession : onCreateTarget;
        if (typeof callback !== 'function' || busy !== null) return;
        setBusy(kind + ':' + key);
        expand(key);
        Promise.resolve()
          .then(() => callback(key))
          .catch(() => undefined)
          .finally(() => setBusy(null));
      };

      const rows = [];
      for (const group of groups) {
        const expanded = open.has(group.key);
        const accent = accentFor(group.key);
        /* 未归属工作区没有可创建的目标：它不是真实注册过的工作区。 */
        const canCreate = group.key !== '';
        rows.push(h('div', { key: 'g-' + group.key, className: css.graphPickerGroup },
          h('div', {
            key: 'head',
            className: cx(css.graphPickerGroupHead, expanded ? css.graphPickerGroupOpen : null),
            style: { '--pick-accent': accent },
            /*
             * 组行本身负责展开/收起。展开按钮与两个创建图标都在这一层里面：
             * 图标点击会 stopPropagation，所以不会顺带折叠/展开；测试与键盘仍能
             * 直接对组行触发点击。
             */
            onClick: () => toggle(group.key),
          },
            h('button', {
              key: 'toggle',
              type: 'button',
              className: css.graphPickerGroupToggle,
              'aria-expanded': expanded,
              title: t('graph.pickerGroupHint', { title: group.label }),
            },
              h('svg', {
                key: 'chevron',
                className: css.graphPickerChevron,
                width: 8,
                height: 8,
                viewBox: '0 0 8 8',
                'aria-hidden': true,
              }, h('path', {
                d: 'M2.5 1l3.5 3-3.5 3',
                fill: 'none',
                stroke: 'currentColor',
                strokeWidth: 1.3,
                strokeLinecap: 'round',
                strokeLinejoin: 'round',
              })),
              h('span', { key: 'label', className: css.graphPickerGroupLabel }, group.label),
              h('span', {
                key: 'dot',
                className: css.graphPickerDot,
                style: { background: accent, boxShadow: '0 0 8px ' + accent },
                'aria-hidden': true,
              })),
            canCreate
              ? h('span', { key: 'actions', className: css.graphPickerGroupActions },
                  h('button', {
                    key: 'create-session',
                    type: 'button',
                    draggable: false,
                    className: css.graphPickerGroupAction,
                    'data-group': group.key,
                    'data-kind': 'session',
                    title: t('graph.createSession'),
                    'aria-label': t('graph.createSession'),
                    disabled: busy !== null,
                    onPointerDown: (event) => event.stopPropagation(),
                    onClick: (event) => {
                      event.stopPropagation();
                      runCreate('session', group.key);
                    },
                  }, createSessionIcon()),
                  h('button', {
                    key: 'create-target',
                    type: 'button',
                    draggable: false,
                    className: css.graphPickerGroupAction,
                    'data-group': group.key,
                    'data-kind': 'target',
                    title: t('graph.createTarget'),
                    'aria-label': t('graph.createTarget'),
                    disabled: busy !== null,
                    onPointerDown: (event) => event.stopPropagation(),
                    onClick: (event) => {
                      event.stopPropagation();
                      runCreate('target', group.key);
                    },
                  }, createTargetIcon()))
              : null),
          expanded ? h('div', { key: 'items', className: css.graphPickerItems },
            group.items.map((item) => {
              const badges = stateBadges(states === undefined || states === null ? undefined : states[item.key], t);
              return h('div', {
                key: item.key,
                className: css.graphPickerItem,
                style: { '--pick-accent': accent },
                role: 'button',
                tabIndex: 0,
                draggable: true,
                'data-session': item.key,
                'data-blank': item.blank === true ? 'true' : undefined,
                title: t('graph.pickerItemHint', { title: item.label }),
                onDragStart: (event) => {
                  event.dataTransfer.setData(dragMime, item.key);
                  event.dataTransfer.setData('text/plain', item.key);
                  event.dataTransfer.effectAllowed = 'copy';
                },
                onClick: () => onStage(item.key),
                onKeyDown: (event) => {
                  if (event.key !== 'Enter' && event.key !== ' ') return;
                  event.preventDefault();
                  onStage(item.key);
                },
              },
                h('div', {
                  key: 'top',
                  className: typeof onDeleteSession === 'function' || typeof onRenameSession === 'function'
                    ? cx(css.graphPickerCardTop, css.graphPickerCardTopWithDelete)
                    : css.graphPickerCardTop,
                },
                  h('span', { key: 'ws', className: css.graphPickerCardWorkspace }, item.workspaceTitle),
                  badges.length > 0
                    ? h('span', {
                      key: 'state',
                      className: css.graphPickerCardState,
                      'data-tone': badges[0].tone,
                    }, badges[0].label)
                    : null,
                  item.running === true
                    ? h('span', { key: 'run', className: css.graphPickerCardRun, title: t('pane.running') })
                    : null),
                h('div', { key: 'label', className: css.graphPickerCardTitle }, item.label),
                h('div', { key: 'hint', className: css.graphPickerCardHint },
                  h('span', { key: 'text', className: css.graphPickerCardHintText }, t('graph.pickerDrag')),
                  h('svg', {
                    key: 'arrow',
                    className: css.graphPickerCardArrow,
                    width: 12,
                    height: 12,
                    viewBox: '0 0 12 12',
                    'aria-hidden': true,
                  }, h('path', {
                    d: 'M3 9L9 3M4.2 3H9v4.8',
                    fill: 'none',
                    stroke: 'currentColor',
                    strokeWidth: 1.2,
                    strokeLinecap: 'round',
                    strokeLinejoin: 'round',
                  }))),
                /*
                 * 右上角动作区：改名 + 删除。
                 *
                 * 所有卡片都能删：空白会话与普通会话在平台原生侧边栏里要么不显示、
                 * 要么入口很远；员工目标更是只存在本面板。统一走平台的删除确认框，
                 * 删除目标时 onDeleted 会顺手清目标记录与箭头。
                 *
                 * 改名与画布卡片上的铅笔是同一个入口（都由 GraphBoard 的弹层处理），
                 * 两处名字永远一致。
                 */
                (typeof onRenameSession === 'function' && item.renameable !== false)
                  || typeof onDeleteSession === 'function'
                  ? h('div', { key: 'actions', className: css.graphPickerActions },
                    typeof onRenameSession === 'function' && item.renameable !== false
                      ? h('button', {
                          key: 'rename-session',
                          type: 'button',
                          draggable: false,
                          className: css.graphPickerRename,
                          title: t('graph.renameCard'),
                          'aria-label': t('graph.renameNamed', { title: item.label }),
                          onPointerDown: (event) => {
                            event.preventDefault();
                            event.stopPropagation();
                          },
                          onClick: (event) => {
                            event.stopPropagation();
                            onRenameSession(item.key, item.renameTitle);
                          },
                        }, renameIcon())
                      : null,
                    typeof onDeleteSession === 'function'
                      ? h('button', {
                          key: 'delete-session',
                          type: 'button',
                          draggable: false,
                          className: css.graphPickerDelete,
                          title: t('graph.deleteSessionNamed', { title: item.label }),
                          'aria-label': t('graph.deleteSessionNamed', { title: item.label }),
                          onPointerDown: (event) => {
                            event.preventDefault();
                            event.stopPropagation();
                          },
                          onClick: (event) => {
                            event.stopPropagation();
                            onDeleteSession(item.key, item.label);
                          },
                        }, h('svg', { width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
                          h('path', {
                            d: 'M3 4.5h10M6 4.5V3h4v1.5M5 4.5l.6 8h4.8l.6-8',
                            stroke: 'currentColor',
                            strokeWidth: 1.2,
                            strokeLinecap: 'round',
                            strokeLinejoin: 'round',
                          })))
                      : null)
                  : null);
              })
            ) : null));
      }

      return h('aside', { className: css.graphPicker },
        h('div', { key: 'head', className: css.graphPickerHead },
          h('div', { key: 'headTop', className: css.graphPickerHeadTop },
            h('div', { key: 'title', className: css.graphPickerTitle }, t('graph.pickerTitle')),
            typeof onCollapse === 'function'
              ? h('button', {
                  key: 'collapse',
                  type: 'button',
                  className: css.graphPickerCollapse,
                  title: t('graph.pickerCollapse'),
                  'aria-label': t('graph.pickerCollapse'),
                  onClick: onCollapse,
                }, '‹')
              : null),
          h('div', { key: 'hint', className: css.graphPickerHint }, t('graph.pickerHint'))),
        h('div', { key: 'scroll', className: css.graphPickerScroll },
          groups.length === 0
            ? h('div', { key: 'empty', className: css.graphPickerEmpty }, t('graph.pickerEmpty'))
            : rows));
    }
    GraphPicker.displayName = 'GraphPicker';

    /**
     * 改卡片名称的弹层。
     *
     * 卡片与左侧选择器共用同一个弹层（都由 `GraphBoard` 托管状态），所以两处点了
     * 之后看到的是**同一套**输入、校验与错误提示，不会各写一份行为还不一致。
     *
     * 交互约定：
     *   - 打开时输入框自动获得焦点并全选，直接输入就是替换旧名；
     *   - `Enter` 保存、`Escape` 取消；点遮罩取消、点面板内部不取消；
     *   - 名称只做 `trim`，空名称当场拒绝（不发请求）；
     *   - 保存中禁用按钮（连点不会发两次请求），失败时把平台给的原因原样显示在面板里，
     *     面板保持打开，用户可以改完再试。
     *
     * @param props.request - `{ sessionId, title }`：改哪个会话、当前显示名。
     * @param props.onSubmit - `(sessionId, title) => Promise<{ ok, reason? }>`。
     * @param props.onClose - 关闭弹层（取消、成功、点遮罩都走它）。
     * @param props.t / props.css / props.cx - 文案、class 表、class 拼接。
     */
    function GraphRenameDialog(props) {
      const { request, onSubmit, onClose, t, css, cx } = props;
      const [draft, setDraft] = useState(() => (typeof request.title === 'string' ? request.title : ''));
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState(null);
      const inputRef = useRef(null);
      /** 卸载后不再写 state：成功时父组件会立刻关掉弹层。 */
      const aliveRef = useRef(true);
      useEffect(() => () => {
        aliveRef.current = false;
      }, []);

      /*
       * 打开时聚焦并全选。用 ref 而不是 `autoFocus`：测试替身没有 DOM 时
       * `autoFocus` 会变成渲染树里的一个属性，看起来「做了」但其实没验证过；
       * 这里显式调用，测试也能对着同一个入口断言。
       */
      useEffect(() => {
        const node = inputRef.current;
        if (node === null || node === undefined) return;
        if (typeof node.focus === 'function') node.focus();
        if (typeof node.select === 'function') node.select();
      }, []);

      const submit = async () => {
        if (busy) return;
        const text = typeof draft === 'string' ? draft.trim() : '';
        if (text === '') {
          setError(t('graph.renameEmpty'));
          return;
        }
        setBusy(true);
        setError(null);
        try {
          const result = await onSubmit(request.sessionId, text);
          if (result !== undefined && result !== null && result.ok === true) {
            if (aliveRef.current) onClose();
            return;
          }
          const reason = result !== undefined && result !== null && typeof result.reason === 'string'
            ? result.reason
            : '';
          if (!aliveRef.current) return;
          setError(t('graph.renameFailed') + (reason === '' ? '' : ': ' + reason));
        } catch (reason) {
          if (!aliveRef.current) return;
          const message = reason instanceof Error ? reason.message : String(reason);
          setError(t('graph.renameFailed') + (message === '' ? '' : ': ' + message));
        } finally {
          if (aliveRef.current) setBusy(false);
        }
      };

      const onKeyDown = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          if (!busy) onClose();
          return;
        }
        if (event.key === 'Enter' && event.shiftKey !== true) {
          event.preventDefault();
          void submit();
        }
      };

      return h('div', {
        key: 'rename-backdrop',
        className: css.graphRenameBackdrop,
        // 点遮罩 = 取消；保存中不给关，避免「已提交但面板没了」。
        onPointerDown: (event) => {
          event.stopPropagation();
          if (!busy) onClose();
        },
      },
        h('div', {
          key: 'rename-panel',
          className: css.graphRenamePanel,
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': t('graph.renameTitle'),
          onPointerDown: (event) => event.stopPropagation(),
          onClick: (event) => event.stopPropagation(),
          onKeyDown,
        },
          h('div', { key: 'title', className: css.graphRenameTitle }, t('graph.renameTitle')),
          h('div', { key: 'hint', className: css.graphRenameHint }, t('graph.renameHint')),
          h('input', {
            key: 'input',
            className: css.graphRenameInput,
            ref: inputRef,
            type: 'text',
            value: draft,
            // 与平台重命名的输入上限一致：Host 还会再归一化一次。
            maxLength: 80,
            placeholder: t('graph.renamePlaceholder'),
            disabled: busy,
            'aria-label': t('graph.renameTitle'),
            onChange: (event) => setDraft(event.target.value),
          }),
          error === null ? null : h('div', {
            key: 'error',
            className: css.graphRenameError,
            role: 'alert',
          }, error),
          h('div', { key: 'actions', className: css.graphRenameActions },
            h('button', {
              key: 'save',
              type: 'button',
              className: cx(css.button, css.primary),
              disabled: busy,
              onClick: () => { void submit(); },
            }, busy ? t('graph.renameSaving') : t('graph.renameSave')),
            h('button', {
              key: 'cancel',
              type: 'button',
              className: css.button,
              disabled: busy,
              onClick: onClose,
            }, t('graph.renameCancel')))));
    }

    /**
     * 一张卡片的「工作说明」弹层。
     *
     * 说明由 Host 持久化，并在目标会话的每次模型请求前注入；这里只负责编辑。
     * 文本为空时保存等同清空，界面会显示一条「已清空」的开发者占位消息。
     *
     * @param props - `{ request, onLoad, onSave, onClear, onClose, t, css, cx }`。
     * @returns React 元素。
     */
    function GraphWorkNoteDialog(props) {
      const { request, onLoad, onSave, onClear, onClose, t, css, cx } = props;
      const [draft, setDraft] = useState('');
      const [busy, setBusy] = useState(false);
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState(null);
      const textareaRef = useRef(null);
      useEffect(() => {
        let alive = true;
        setLoading(true);
        setError(null);
        void Promise.resolve(onLoad(request.sessionId))
          .then((result) => {
            if (!alive) return;
            if (result !== undefined && result !== null && result.ok === true) {
              setDraft(typeof result.text === 'string' ? result.text : '');
            } else {
              setError(result !== undefined && result !== null && typeof result.reason === 'string'
                ? result.reason
                : t('graph.workNoteFailed'));
            }
          })
          .catch((reason) => {
            if (!alive) return;
            setError(reason instanceof Error ? reason.message : t('graph.workNoteFailed'));
          })
          .finally(() => {
            if (alive) setLoading(false);
          });
        return () => { alive = false; };
      }, [request.sessionId, onLoad, t]);
      useEffect(() => {
        const node = textareaRef.current;
        if (loading || node === null || node === undefined) return;
        if (typeof node.focus === 'function') node.focus();
      }, [loading]);
      const save = async () => {
        if (busy) return;
        const text = draft.trim();
        if (text.length > 2000) {
          setError(t('graph.workNoteTooLong'));
          return;
        }
        setBusy(true);
        setError(null);
        try {
          const result = await onSave(request.sessionId, text);
          if (result !== undefined && result !== null && result.ok === true) {
            onClose();
            return;
          }
          setError(result !== undefined && result !== null && typeof result.reason === 'string'
            ? result.reason
            : t('graph.workNoteFailed'));
        } catch (reason) {
          setError(reason instanceof Error ? reason.message : t('graph.workNoteFailed'));
        } finally {
          setBusy(false);
        }
      };
      const clear = async () => {
        if (busy) return;
        setBusy(true);
        setError(null);
        try {
          const result = await onClear(request.sessionId);
          if (result !== undefined && result !== null && result.ok === true) {
            onClose();
            return;
          }
          setError(result !== undefined && result !== null && typeof result.reason === 'string'
            ? result.reason
            : t('graph.workNoteFailed'));
        } catch (reason) {
          setError(reason instanceof Error ? reason.message : t('graph.workNoteFailed'));
        } finally {
          setBusy(false);
        }
      };
      return h('div', {
        key: 'work-note-backdrop',
        className: css.graphRenameBackdrop,
        onPointerDown: (event) => {
          event.stopPropagation();
          if (!busy) onClose();
        },
      },
        h('div', {
          key: 'work-note-panel',
          className: cx(css.graphRenamePanel, css.graphWorkNotePanel),
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': t('graph.workNoteTitle'),
          onPointerDown: (event) => event.stopPropagation(),
          onClick: (event) => event.stopPropagation(),
        },
          h('div', { key: 'title', className: css.graphRenameTitle }, t('graph.workNoteTitle')),
          h('div', { key: 'hint', className: css.graphRenameHint }, t('graph.workNoteHint')),
          h('textarea', {
            key: 'input',
            className: cx(css.graphRenameInput, css.graphWorkNoteInput),
            ref: textareaRef,
            value: draft,
            maxLength: 2000,
            rows: 8,
            placeholder: t('graph.workNotePlaceholder'),
            disabled: busy || loading,
            'aria-label': t('graph.workNoteTitle'),
            onChange: (event) => setDraft(event.target.value),
          }),
          h('div', { key: 'count', className: css.graphWorkNoteCount },
            t('graph.workNoteCount', { count: draft.length })),
          error === null ? null : h('div', {
            key: 'error',
            className: css.graphRenameError,
            role: 'alert',
          }, error),
          h('div', { key: 'actions', className: css.graphRenameActions },
            h('button', {
              key: 'save',
              type: 'button',
              className: cx(css.button, css.primary),
              disabled: busy || loading,
              onClick: () => { void save(); },
            }, busy ? t('graph.workNoteSaving') : t('graph.workNoteSave')),
            draft.trim() === '' ? null : h('button', {
              key: 'clear',
              type: 'button',
              className: css.button,
              disabled: busy || loading,
              onClick: () => { void clear(); },
            }, t('graph.workNoteClear')),
            h('button', {
              key: 'cancel',
              type: 'button',
              className: css.button,
              disabled: busy,
              onClick: onClose,
            }, t('graph.workNoteCancel')))));
    }

    /**
     * 一条边的几何：起点在源卡片右边缘中点，终点在目标卡片左边缘偏里一点。
     *
     * 用三次贝塞尔而不是直线：树里同一层到下一层经常有纵向偏移，直线会从卡片
     * 中间穿过，看起来像两条线交叉；贝塞尔从两侧水平进出，一眼能看出谁连谁。
     *
     * @param from - 源卡片矩形 `{ x, y, w, h }`。
     * @param to - 目标卡片矩形。
     * @returns `{ d, mx, my, ax, ay }` —— 路径、中点（放删除按钮）、箭头尖。
     */
    function edgeGeometry(from, to) {
      const x1 = from.x + from.w;
      const y1 = from.y + from.h / 2;
      const ax = to.x - 7;
      const ay = to.y + to.h / 2;
      const dx = Math.max(38, Math.abs(ax - x1) * 0.45);
      const c1x = x1 + dx;
      const c1y = y1;
      const c2x = ax - dx;
      const c2y = ay;
      const d = 'M ' + x1 + ' ' + y1 + ' C ' + c1x + ' ' + c1y + ', ' + c2x + ' ' + c2y + ', ' + ax + ' ' + ay;
      // 三次贝塞尔在 t=0.5 处的点：(P0 + 3P1 + 3P2 + P3) / 8。
      const mx = (x1 + 3 * c1x + 3 * c2x + ax) / 8;
      const my = (y1 + 3 * c1y + 3 * c2y + ay) / 8;
      return { d, mx, my, ax, ay };
    }

    /**
     * 设计模式的整块画布。
     *
     * @param props.cards - 卡片数组 `[{ key, label, workspaceTitle, running, inPane }]`，
     *   `key` 就是会话 id（由调用方按「当前铺开的工作区里的真实会话」算好）。
     * @param props.edges - 边数组，两端都是会话 id。
     * @param props.layout - `{ items, width, height }`（由调用方用模型算好，避免这里再依赖模型块）。
     * @param props.graph - 模型块（只用 `validateEdge` 与 `sameBindings` 之外的纯函数）。
     * @param props.actions - `{ addEdge, removeEdge, setNote, openPane }`。
     * @param props.t - 翻译函数。
     * @param props.css - class 名表。
     * @param props.cx - class 拼接工具。
     * @param props.degraded - 绑定服务没就绪时为真，画布顶部给一行说明。
     */
    function GraphBoard(props) {
      const rail = props.rail;
      const { cards: cardList, states, edges, layout, graph, actions, pickerGroups, t, css, cx, degraded, diagnostic, videoViewerAvailable, onOpenVideoViewer, imageEditorAvailable, onOpenImageEditor } = props;
      const canvasRef = useRef(null);
      /**
       * 真正负责滚动的容器（`graphScroll`，`overflow:auto`）。
       *
       * 不能拿 `canvasRef` 代替：它指向里面的 `graphCanvas` 内容层，那一层的
       * `scrollTop` 永远是 0。自动滚动必须改这个容器的 `scrollLeft` / `scrollTop`。
       */
      const scrollRef = useRef(null);
      /** 正在拉的那条线：`{ from, x, y }`，`x` / `y` 是画布坐标。 */
      const [drag, setDrag] = useState(null);
      /**
       * 拖拽期间的原始指针位置（视口坐标）。自动滚动循环每帧都要用它算速度，
       * 所以不能只存在 state 里 —— state 是画布坐标，且更新是异步的。
       */
      const pointerRef = useRef({ x: 0, y: 0, valid: false });
      /**
       * 与 `drag` 同步的引用。自动滚动每帧都要读最新端点，不能依赖 effect 闭包里
       * 捕获的旧 `drag`；`onUp` 也从这里拿起点，避免 effect 因每次 pointermove
       * 重建监听（那会让 rAF 反复取消/重启）。
       */
      const dragRef = useRef(null);
      /** 自动滚动循环的 rAF id；拖拽结束/取消时停掉。 */
      const autoScrollRef = useRef(null);
      /** 上一次被拒绝的原因码；下一次成功连边或换手势时清掉。 */
      const [rejectCode, setRejectCode] = useState(null);
      /** 正在编辑说明的那条边 `{ from, to }`；null 表示没有在编辑。 */
      const [editing, setEditing] = useState(null);
      /**
       * 正在改名的目标 `{ sessionId, title }`；null 表示弹层关着。
       *
       * 卡片与左侧选择器共用这一份状态：两处点铅笔打开的是同一个弹层，
       * 输入、校验与错误提示只有一套。
       */
      /**
       * 右侧栏是否折叠。只活在客户端：它和浮窗一样是临时视图偏好，不写进布局文件。
       */
      const [railCollapsed, setRailCollapsed] = useState(false);
      /**
       * 右侧栏宽度（像素）。用户可以拖动左边缘调整；范围夹在 240~620 之间，
       * 记在 localStorage 里，刷新后保持。
       */
      const [railWidth, setRailWidth] = useState(() => {
        try {
          /*
           * 默认给到最大宽度：便签是两列排布，窄栏会把每张纸压成一条。
           * 键名带 v2：旧版本存过 318，换键之后老值不再生效，用户第一次看到的就是新默认。
           */
          const raw = Number(window.localStorage?.getItem('dsh.splitWorkspaces.railWidth.v2'));
          return Number.isFinite(raw) && raw >= 240 && raw <= 620 ? raw : 620;
        } catch {
          return 620;
        }
      });
      /** 拖动中的最新宽度：`pointerup` 闭包里读 state 会拿到旧值，所以另存一份。 */
      const railWidthRef = useRef(railWidth);
      railWidthRef.current = railWidth;
      const [railResizing, setRailResizing] = useState(false);

      /** 拖动右侧栏左边缘改宽度；松手时落 localStorage。 */
      const beginRailResize = useCallback((event) => {
        if (event.button !== undefined && event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        const startX = event.clientX;
        const startWidth = railWidthRef.current;
        setRailResizing(true);
        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';
        const move = (moveEvent) => {
          const next = Math.min(620, Math.max(240, startWidth - (moveEvent.clientX - startX)));
          setRailWidth(next);
        };
        const up = () => {
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
          window.removeEventListener('pointercancel', up);
          setRailResizing(false);
          document.body.style.cursor = '';
          document.body.style.userSelect = '';
          try {
            window.localStorage?.setItem('dsh.splitWorkspaces.railWidth.v2', String(railWidthRef.current));
          } catch {
            /* 隐私模式下 localStorage 会抛，忽略即可 */
          }
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', up);
      }, []);
      const [renameTarget, setRenameTarget] = useState(null);
      /**
       * 工作说明弹层的目标：`{ sessionId, title }`。
       *
       * 与改名弹层分开：一个是改显示名，一个是写长期规则；两者可以同时存在，
       * 但同一时刻只打开一个。
       */
      const [workNoteTarget, setWorkNoteTarget] = useState(null);
      const openWorkNote = useCallback((sessionId, title) => {
        if (typeof sessionId !== 'string' || sessionId === '') return;
        setEditing(null);
        setRejectCode(null);
        setWorkNoteTarget({ sessionId, title: typeof title === 'string' && title !== '' ? title : sessionId });
      }, []);
      const closeWorkNote = useCallback(() => setWorkNoteTarget(null), []);
      const openRename = useCallback((sessionId, title) => {
        if (typeof sessionId !== 'string' || sessionId === '') return;
        setEditing(null);
        setRejectCode(null);
        setRenameTarget({
          sessionId,
          title: typeof title === 'string' ? title : '',
        });
      }, []);
      const closeRename = useCallback(() => setRenameTarget(null), []);
      /** 当前部署/宿主是否支持改名；不支持时整块图标不渲染，而不是留一个点了没反应的按钮。 */
      const canRename = typeof actions.renameSession === 'function';
      /** 编辑中的说明草稿。 */
      const [draft, setDraft] = useState('');
      /** 左侧会话正被拖到画布上方；用来给画布加一圈高亮。 */
      const [dropActive, setDropActive] = useState(false);
      /** 左侧「会话节点」栏是否收起；收起后画布占满，左上角保留一个展开按钮。 */
      const [pickerCollapsed, setPickerCollapsed] = useState(false);
      const itemsByKey = useMemo(() => {
        const index = new Map();
        for (const item of layout.items) index.set(item.key, item);
        return index;
      }, [layout]);

      /** 画布坐标：把视口坐标减去内容层在视口里的位置，再补上滚动容器的偏移。 */
      const toCanvas = useCallback((event) => {
        const canvas = canvasRef.current;
        if (canvas === null) return { x: 0, y: 0 };
        const scroll = scrollRef.current;
        const rect = canvas.getBoundingClientRect();
        return {
          x: event.clientX - rect.left + (scroll === null ? 0 : scroll.scrollLeft),
          y: event.clientY - rect.top + (scroll === null ? 0 : scroll.scrollTop),
        };
      }, []);

      const onPortDown = useCallback((event, paneKey) => {
        event.preventDefault();
        event.stopPropagation();
        setRejectCode(null);
        const point = toCanvas(event);
        pointerRef.current = { x: event.clientX, y: event.clientY, valid: true };
        dragRef.current = { from: paneKey, x: point.x, y: point.y };
        setDrag(dragRef.current);
      }, [toCanvas]);

      /*
       * 从左侧选择器拖会话到画布。
       *
       * 只接受本选择器写的私有 MIME（外加 text/plain 兜底），不接任何一段外部文本：
       * 画布上出现的每一张卡片都必须对应一个真实会话 id，否则布局里查不到它，
       * 用户会看到一张拖不动的空卡。
       */
      const onDragOver = useCallback((event) => {
        const types = event.dataTransfer === undefined || event.dataTransfer === null
          ? []
          : Array.from(event.dataTransfer.types ?? []);
        if (!types.includes(SESSION_DRAG_MIME) && !types.includes('text/plain')) return;
        event.preventDefault();
        if (event.dataTransfer !== undefined && event.dataTransfer !== null) event.dataTransfer.dropEffect = 'copy';
        setDropActive(true);
      }, []);
      const onDragLeave = useCallback((event) => {
        // 在画布内部的子元素之间移动也会触发 dragleave，不能因此把高亮撤掉。
        if (event.relatedTarget !== null && event.relatedTarget !== undefined && event.currentTarget.contains(event.relatedTarget)) return;
        setDropActive(false);
      }, []);
      const onDrop = useCallback((event) => {
        event.preventDefault();
        setDropActive(false);
        const transfer = event.dataTransfer;
        if (transfer === undefined || transfer === null) return;
        const id = transfer.getData(SESSION_DRAG_MIME) || transfer.getData('text/plain');
        if (typeof id !== 'string' || id === '') return;
        actions.stageSession(id);
      }, [actions]);

      /*
       * 拖动期间的监听挂在 window 上，而不是画布节点上：指针一旦移出画布（用户往往
       * 正是拖到边缘那张卡片上），画布自己就收不到 move / up 了，拖动会卡在半路。
       */
      /** 是否正在拉线；用它做 effect 依赖，避免每次 pointermove 都重挂监听。 */
      const dragging = drag !== null;
      useEffect(() => {
        if (!dragging) return undefined;
        const onMove = (event) => {
          pointerRef.current = { x: event.clientX, y: event.clientY, valid: true };
          const point = toCanvas(event);
          if (dragRef.current === null) return;
          dragRef.current = { ...dragRef.current, x: point.x, y: point.y };
          setDrag(dragRef.current);
        };
        const finish = (event) => {
          const current = dragRef.current;
          dragRef.current = null;
          pointerRef.current = { ...pointerRef.current, valid: false };
          setDrag(null);
          if (current === null) return;
          /*
           * 判定整个交给模型里的纯函数（`resolveDrop`）：命中哪张卡片、这条边能不能加，
           * 两个问题的答案都只取决于数据，因此可以在离线测试里逐条喂。视图这边只负责
           * 把指针换算成画布坐标。
           */
          const resolved = graph.resolveDrop(edges, layout, current.from, toCanvas(event));
          if (resolved.over === null) return;
          if (resolved.verdict.ok === true) {
            setRejectCode(null);
            actions.addEdge(current.from, resolved.over);
            return;
          }
          setRejectCode(resolved.verdict.code);
        };
        const onUp = (event) => finish(event);
        const onCancel = () => {
          dragRef.current = null;
          pointerRef.current = { ...pointerRef.current, valid: false };
          setDrag(null);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onCancel);
        /*
         * 拖到画布边缘时自动滚动。
         *
         * 为什么不在 `onMove` 里做：指针停在边缘不动时不会再触发 pointermove，
         * 而用户恰恰需要「停住、让画布继续滚」。所以用一个 rAF 循环，每帧按
         * 指针与视口的距离算速度；滚动后同步更新连线端点，线会跟着卡片走。
         */
        const tick = () => {
          const scroll = scrollRef.current;
          const canvas = canvasRef.current;
          const pointer = pointerRef.current;
          if (scroll !== null && canvas !== null && pointer.valid) {
            /*
             * 边缘检测用**滚动容器的视口矩形**（用户看到的那块区域）；
             * 坐标换算再用内容层矩形（它带 padding，且会随滚动移动）。
             */
            const viewport = scroll.getBoundingClientRect();
            const velocity = typeof graph.edgeScrollVelocity === 'function'
              ? graph.edgeScrollVelocity(viewport, { x: pointer.x, y: pointer.y })
              : { dx: 0, dy: 0 };
            if (velocity.dx !== 0 || velocity.dy !== 0) {
              const beforeX = scroll.scrollLeft;
              const beforeY = scroll.scrollTop;
              scroll.scrollLeft += velocity.dx;
              scroll.scrollTop += velocity.dy;
              /*
               * 滚到顶/底时 scrollTop 不再变化，此时不能更新端点：
               * 否则线会在视觉上「追着指针跑」，但卡片其实没动。
               */
              if (scroll.scrollLeft !== beforeX || scroll.scrollTop !== beforeY) {
                const current = dragRef.current;
                if (current !== null) {
                  const canvasRect = canvas.getBoundingClientRect();
                  const next = {
                    ...current,
                    x: pointer.x - canvasRect.left + scroll.scrollLeft,
                    y: pointer.y - canvasRect.top + scroll.scrollTop,
                  };
                  dragRef.current = next;
                  setDrag(next);
                }
              }
            }
          }
          autoScrollRef.current = requestAnimationFrame(tick);
        };
        if (typeof requestAnimationFrame === 'function') {
          autoScrollRef.current = requestAnimationFrame(tick);
        }
        return () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onCancel);
          if (autoScrollRef.current !== null) {
            if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(autoScrollRef.current);
            autoScrollRef.current = null;
          }
        };
      }, [dragging, toCanvas, layout, edges, graph, actions]);

      /** 打开某条边的说明编辑器，草稿从这条边现有的说明起头。 */
      const openEditor = (edge) => {
        setRejectCode(null);
        setEditing({ from: edge.from, to: edge.to });
        setDraft(typeof edge.note === 'string' ? edge.note : '');
      };
      const saveNote = () => {
        if (editing === null) return;
        actions.setNote(editing.from, editing.to, draft);
        setEditing(null);
      };
      const removeEditing = () => {
        if (editing === null) return;
        actions.removeEdge(editing.from, editing.to);
        setEditing(null);
      };

      const rejectText = rejectCode === null ? null : (
        rejectCode === 'cycle' ? t('graph.rejectCycle')
          : rejectCode === 'has-parent' ? t('graph.rejectHasParent')
            : rejectCode === 'duplicate' ? t('graph.rejectDuplicate')
              : t('graph.rejectGeneric')
      );

      const cards = cardList.map((card) => {
        const item = itemsByKey.get(card.key);
        if (item === undefined) return null;
        /*
         * 未命名会话不给改名；未命名员工可以（先起名再连到画布）。
         * 能不能改由视图层的 `renameable` 决定，这里只负责不给入口 ——
         * 判断只在**一处**，卡片与左侧列表用的是同一份数据。
         */
        const canRenameCard = canRename && card.renameable !== false;
        /** 工作说明只依赖 Host 的读写方法；老 Host 没挂上时按钮不出现。 */
        const canWorkNoteCard = typeof actions.readWorkNote === 'function'
          && typeof actions.saveWorkNote === 'function'
          && typeof actions.clearWorkNote === 'function';
        /*
         * 「待连线」以布局结果为准，而不是看 staged 集合：会话连上箭头之后仍会留在
         * 集合里（删掉箭头要能回到待连线），但布局已经把它当成树节点，卡片就不该
         * 再显示虚线边框和移除按钮。
         */
        const isStaged = item.staged === true;
        /** 这张卡片右上角有没有动作按钮；有的话正文要给按钮让出一列，标题不会被压住。 */
        const hasActions = canRenameCard
          || canWorkNoteCard
          || isStaged
          || (card.target === true && typeof actions.deleteSession === 'function');
        const label = card.label === undefined || card.label === '' ? t('pane.untitled') : card.label;
        const badges = stateBadges(states === undefined || states === null ? undefined : states[card.key], t);
        return h('div', {
          key: card.key,
          className: css.graphCard,
          style: {
            left: item.x + 'px',
            top: item.y + 'px',
            width: item.w + 'px',
            height: item.h + 'px',
            // 同一个工作区同一色；顶层光条、悬停边框和出线端口都跟着它走。
            '--card-accent': accentFor(card.workspaceKey === undefined || card.workspaceKey === '' ? card.key : card.workspaceKey),
          },
          'data-session': card.key,
          'data-running': card.running === true ? 'true' : 'false',
          'data-staged': isStaged ? 'true' : 'false',
          'data-actions': hasActions ? 'true' : undefined,
          /*
           * 点卡片 = 打开这张卡片对应会话的浮动窗格（输入、切会话都照旧）。
           * 不再切回平铺：任务分派里点开一段对话看细节，不该把画布本身关掉。
           */
          onClick: () => actions.openFloating(card.key),
          title: isStaged ? t('graph.stagedHint') : t('graph.openFloatingHint'),
        },
          /*
           * 卡片左侧的小人与右侧内容分成两块：小人块固定在最左边，用一条竖线
           * 与内容隔开。竖线只占视觉宽度，不参与点击（agent 整块 pointer-events:none）。
           */
          h('div', { key: 'agent', className: css.graphCardAgent }, agentGlyph(css)),
          h('div', { key: 'body', className: css.graphCardBody },
            h('div', { key: 'ws', className: css.graphCardWorkspace }, card.workspaceTitle),
            h('div', { key: 'title', className: css.graphCardTitle }, label),
            h('div', { key: 'meta', className: css.graphCardMeta },
              card.running === true
                ? h('span', { key: 'dot', className: css.graphCardRunning }, t('pane.running'))
                : null,
              badges.map((badge) => h('span', {
                key: badge.key,
                className: css.graphCardState,
                'data-tone': badge.tone,
              }, badge.label)),
              isStaged
                ? h('span', { key: 'staged', className: css.graphCardStaged }, t('graph.stagedBadge'))
                : null)),
          /*
           * 右上角的一列动作按钮。
           *
           * 放进同一个纵向容器（而不是各自 absolute 定位）有两个好处：
           *   - 谁出现谁消失都不用重算「下一个按钮放第几行」，卡片状态再多也不会叠住；
           *   - 悬停/聚焦时整块一起变清楚，视觉上是一个动作区而不是几个散落的点。
           *
           * 顺序固定：改名 → 移出画布（待连线） → 删除（目标）。
           */
          hasActions
            ? h('div', { key: 'actions', className: css.graphCardActions },
              canRenameCard
                ? h('button', {
                    key: 'rename',
                    type: 'button',
                    className: css.graphCardRename,
                    title: t('graph.renameCard'),
                    'aria-label': t('graph.renameNamed', { title: label }),
                    onPointerDown: (event) => {
                      // 阻止卡片开始拖动；点击落到按钮上时不该同时打开浮窗。
                      event.preventDefault();
                      event.stopPropagation();
                    },
                    onClick: (event) => {
                      event.stopPropagation();
                      openRename(card.key, card.renameTitle);
                    },
                  }, renameIcon())
                : null,
              canWorkNoteCard
                ? h('button', {
                    key: 'work-note',
                    type: 'button',
                    className: css.graphCardWorkNote,
                    title: t('graph.workNote'),
                    'aria-label': t('graph.workNoteNamed', { title: label }),
                    onPointerDown: (event) => {
                      event.preventDefault();
                      event.stopPropagation();
                    },
                    onClick: (event) => {
                      event.stopPropagation();
                      openWorkNote(card.key, label);
                    },
                  }, workNoteIcon())
                : null,
              /*
               * 待连线卡片右上角的「移出画布」。连上箭头之后它就不再是待连线，
               * 这个按钮也跟着消失 —— 移除关系走箭头上的编辑面板，两个动作不混。
               */
              isStaged
                ? h('button', {
                    key: 'remove',
                    type: 'button',
                    className: css.graphCardRemove,
                    title: t('graph.removeStaged'),
                    'aria-label': t('graph.removeStaged'),
                    onPointerDown: (event) => event.stopPropagation(),
                    onClick: (event) => {
                      event.stopPropagation();
                      actions.unstageSession(card.key);
                    },
                  }, h('svg', { width: 9, height: 9, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
                    h('path', {
                      d: 'M4 4l8 8M12 4l-8 8',
                      stroke: 'currentColor',
                      strokeWidth: 1.6,
                      strokeLinecap: 'round',
                    })))
                : null,
              /*
               * 目标卡片的删除入口。空目标不会出现在平台会话列表里，所以画布/左侧
               * 必须给一个删除位置；已连线的目标也允许从这里删，边会随会话一起清掉。
               */
              card.target === true && typeof actions.deleteSession === 'function'
                ? h('button', {
                    key: 'delete-target',
                    type: 'button',
                    className: css.graphCardDelete,
                    title: t('graph.deleteSessionNamed', { title: label }),
                    'aria-label': t('graph.deleteSessionNamed', { title: label }),
                    onPointerDown: (event) => event.stopPropagation(),
                    onClick: (event) => {
                      event.stopPropagation();
                      actions.deleteSession(card.key, label);
                    },
                  }, h('svg', { width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
                    h('path', {
                      d: 'M3 4.5h10M6 4.5V3h4v1.5M5 4.5l.6 8h4.8l.6-8',
                      stroke: 'currentColor',
                      strokeWidth: 1.2,
                      strokeLinecap: 'round',
                      strokeLinejoin: 'round',
                    })))
                : null)
            : null,
          /*
           * 出线端口：拖动起点。用 `pointerdown` 而不是 `click`，因为这是一次拖动；
           * `stopPropagation` 保证它不会顺带把卡片自己的点击也点出去。
           */
          h('button', {
            key: 'port',
            type: 'button',
            className: css.graphPort,
            title: t('graph.dragHint'),
            'aria-label': t('graph.dragHint'),
            onPointerDown: (event) => onPortDown(event, card.key),
            onClick: (event) => event.stopPropagation(),
          }));
      });

      const lines = edges.map((edge, index) => {
        const from = itemsByKey.get(edge.from);
        const to = itemsByKey.get(edge.to);
        if (from === undefined || to === undefined) return null;
        const geometry = edgeGeometry(from, to);
        /*
         * 同一条源会话发出的箭头同色，不同的源换一种色：整张图因此能一眼分出
         * “这几条线是同一个上级派出去的”，也顺带满足视觉上的色彩层次。
         * 基础线用 60% 透明度的同色，叠一条流动的高光，光点沿箭头方向滑动。
         */
        const color = accentFor(edge.from);
        return h('g', { key: edge.from + '>' + edge.to },
          h('path', {
            key: 'line',
            d: geometry.d,
            className: css.graphEdge,
            fill: 'none',
            stroke: color + '99',
          }),
          h('path', {
            key: 'flow',
            d: geometry.d,
            className: css.graphEdgeFlow,
            fill: 'none',
            stroke: color,
            /*
             * `pathLength="100"` 把每条边的长度归一化：CSS 里只要写 `2 98`，
             * 无论实际路径多长，同一时刻路径上都**只有一个光点**在跑。
             * 不归一化的话，短边上会挤好几个点，看起来像一串虚线。
             */
            pathLength: '100',
            style: { animationDelay: (-index * 0.55) + 's' },
          }),
          h('polygon', {
            points: geometry.ax + ',' + geometry.ay + ' ' + (geometry.ax - 7) + ',' + (geometry.ay - 4) + ' ' + (geometry.ax - 7) + ',' + (geometry.ay + 4),
            className: css.graphArrow,
            fill: color,
          }),
          /*
           * 中点按钮 = 「编辑这条关系」。删除挪进了编辑面板里 —— 一个位置只放一个动作，
           * 免得误点；而「给这条箭头写说明」才是这里最常做的事。
           */
          h('g', {
            className: css.graphEdgeEdit,
            role: 'button',
            'aria-label': t('graph.editEdge'),
            onClick: (event) => {
              event.stopPropagation();
              openEditor(edge);
            },
            transform: 'translate(' + geometry.mx + ',' + geometry.my + ')',
          },
            h('circle', { r: 9 }),
            h('circle', { cx: -3.2, cy: 0, r: 1.25 }),
            h('circle', { cx: 0, cy: 0, r: 1.25 }),
            h('circle', { cx: 3.2, cy: 0, r: 1.25 })));
      });

      /*
       * 边上的说明标签：**只显示一个「说明」小徽标**，不铺开正文。
       *
       * 正文往往很长（“你负责接收主会话的任务，根据主会话要求……”），而两列卡片之间
       * 只有 84px，铺开必然压住左右两侧的卡片标题。折叠成小徽标后，线的中点只占一个
       * 圆角小胶囊；完整说明放在悬停提示里，点击徽标直接打开编辑面板看全文。
       */
      const noteLabels = edges.map((edge) => {
        if (typeof edge.note !== 'string' || edge.note === '') return null;
        const from = itemsByKey.get(edge.from);
        const to = itemsByKey.get(edge.to);
        if (from === undefined || to === undefined) return null;
        const geometry = edgeGeometry(from, to);
        const color = accentFor(edge.from);
        const open = (event) => {
          event.stopPropagation();
          openEditor(edge);
        };
        return h('div', {
          key: 'note-' + edge.from + '>' + edge.to,
          className: css.graphEdgeNote,
          role: 'button',
          tabIndex: 0,
          title: edge.note,
          style: {
            left: geometry.mx + 'px',
            top: (geometry.my - 18) + 'px',
            // 说明标签左边用箭头同色，扫一眼就能把标签和线对上。
            borderLeftColor: color,
            borderLeftWidth: '2px',
          },
          onPointerDown: (event) => event.stopPropagation(),
          onClick: open,
          onKeyDown: (event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            open(event);
          },
        },
          h('span', { key: 'dot', className: css.graphEdgeNoteDot, 'aria-hidden': true }),
          h('span', { key: 'text', className: css.graphEdgeNoteText }, t('graph.noteBadge')));
      });

      /*
       * 说明编辑面板。挂在画布上（而不是弹到窗口里）：它的位置就是那条边中点的位置，
       * 用户不会搞不清自己在改哪一条。
       */
      const editor = editing === null ? null : (() => {
        const edge = edges.find((item) => item.from === editing.from && item.to === editing.to);
        if (edge === undefined) return null;
        const from = itemsByKey.get(edge.from);
        const to = itemsByKey.get(edge.to);
        if (from === undefined || to === undefined) return null;
        const geometry = edgeGeometry(from, to);
        return h('div', {
          key: 'editor',
          className: css.graphEdgeEditor,
          style: { left: geometry.mx + 'px', top: geometry.my + 'px' },
          onPointerDown: (event) => event.stopPropagation(),
          onClick: (event) => event.stopPropagation(),
        },
          h('div', { key: 'title', className: css.graphEdgeEditorTitle }, t('graph.noteTitle')),
          h('div', { key: 'hint', className: css.graphEdgeEditorHint }, t('graph.noteHint')),
          h('textarea', {
            key: 'input',
            className: css.graphEdgeEditorInput,
            value: draft,
            maxLength: graph.EDGE_NOTE_MAX,
            placeholder: t('graph.notePlaceholder'),
            onChange: (event) => setDraft(event.target.value),
          }),
          h('div', { key: 'actions', className: css.graphEdgeEditorActions },
            h('button', {
              key: 'save',
              type: 'button',
              className: cx(css.button, css.primary),
              onClick: saveNote,
            }, t('graph.noteSave')),
            h('button', {
              key: 'delete',
              type: 'button',
              className: css.button,
              onClick: removeEditing,
            }, t('graph.removeEdge')),
            h('button', {
              key: 'cancel',
              type: 'button',
              className: css.button,
              onClick: () => setEditing(null),
            }, t('graph.noteCancel'))));
      })();

      return h('div', { className: css.graphWrap },
        h('div', { className: css.graphBar },
          /*
           * 两个入口并排放在左侧组里。
           *
           * 视频按钮原本自带 `margin-right:auto`，用来把右侧的错误/降级提示推开；
           * 直接复用到第二个按钮会把图片编辑推到画布中间。把 auto 外边距移到组上，
           * 两个按钮就始终相邻靠左。
           */
          h('div', { className: css.graphActions },
          /*
           * 原来这里是一行拖拽说明，现在换成「视频逐帧查看」按钮：
           * 点击后由视频插件在 shell.overlay 上开出浮动窗口，平铺面板本身不卸载。
           *
           * 视频插件没安装 / 还没就绪时**整个按钮都不渲染** —— 用户要求
           * 「没有这个插件就不显示」，而不是留一个灰按钮或报错。可用性由
           * client.js 里的 ctx.inject 维护，缺失时它保持 false。
           */
          videoViewerAvailable === true
            ? h('button', {
                type: 'button',
                className: css.graphVideoButton,
                title: t('graph.openVideoHint'),
                'aria-label': t('graph.openVideo'),
                onClick: () => {
                  if (typeof onOpenVideoViewer === 'function') onOpenVideoViewer();
                },
              },
                h('span', { className: css.graphVideoIcon, 'aria-hidden': true },
                  h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
                    h('rect', { x: 2, y: 2.5, width: 12, height: 11, rx: 2, stroke: 'currentColor', strokeWidth: 1.3 }),
                    h('path', { d: 'M2 6h12M2 10h12', stroke: 'currentColor', strokeWidth: 1.1, opacity: 0.55 }),
                    h('path', { d: 'M6.6 6.7 10.4 8l-3.8 1.4Z', fill: 'currentColor' }))),
                t('graph.openVideo'))
            : null,
          /*
           * 「图片编辑」入口：与平铺模式标题栏那个按钮走同一个客户端服务。
           * 同样遵守「插件不在就不渲染」，而不是留一个灰按钮。
           */
          imageEditorAvailable === true
            ? h('button', {
                type: 'button',
                className: css.graphVideoButton,
                title: t('graph.openImageEditorHint'),
                'aria-label': t('graph.openImageEditor'),
                onClick: () => {
                  if (typeof onOpenImageEditor === 'function') onOpenImageEditor();
                },
              },
                h('span', { className: css.graphVideoIcon, 'aria-hidden': true },
                  h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
                    h('rect', { x: 1.6, y: 2.4, width: 12.8, height: 10.8, rx: 2, stroke: 'currentColor', strokeWidth: 1.25 }),
                    h('path', {
                      d: 'M2.2 10.9 5.9 7.2l2.1 2.1 1.8-1.7 3.5 3.4',
                      stroke: 'currentColor',
                      strokeWidth: 1.15,
                      strokeLinecap: 'round',
                      strokeLinejoin: 'round',
                      opacity: 0.6,
                    }),
                    h('path', {
                      d: 'M9.9 13.6 13.8 9.7l.9.9-3.9 3.9-1.7.5z',
                      fill: 'currentColor',
                      stroke: 'currentColor',
                      strokeWidth: 0.8,
                      strokeLinejoin: 'round',
                    }))),
                t('graph.openImageEditor'))
            : null),
          rejectText === null ? null : h('span', { className: css.graphReject, role: 'alert' }, rejectText),
          degraded === true ? h('span', { className: css.graphDegraded }, t('pane.dispatchUnavailable')) : null),
        h('div', { className: css.graphBody },
          pickerCollapsed
            ? h('button', {
                key: 'picker-expand',
                type: 'button',
                className: css.graphPickerExpand,
                title: t('graph.pickerExpand'),
                'aria-label': t('graph.pickerExpand'),
                onClick: () => setPickerCollapsed(false),
              }, '›')
            : h(GraphPicker, {
                groups: pickerGroups,
                states,
                onStage: actions.stageSession,
                onCollapse: () => setPickerCollapsed(true),
                onDeleteSession: actions.deleteSession,
                onCreateSession: actions.createSession,
                onCreateTarget: actions.createTarget,
                // 左侧铅笔与画布卡片共用同一个改名弹层。
                onRenameSession: canRename ? openRename : undefined,
                t,
                css,
                cx,
                dragMime: SESSION_DRAG_MIME,
              }),
          h('div', {
            className: css.graphScroll,
            ref: scrollRef,
            'data-drop': dropActive ? 'true' : 'false',
            onDragOver,
            onDragLeave,
            onDrop,
          },
            h('div', {
              className: css.graphCanvas,
              ref: canvasRef,
              style: { width: layout.width + 'px', height: layout.height + 'px' },
              onPointerDown: () => setRejectCode(null),
            },
              h('svg', { className: css.graphSvg, width: layout.width, height: layout.height },
                lines,
                drag === null ? null : (() => {
                  const from = itemsByKey.get(drag.from);
                  if (from === undefined) return null;
                  const x1 = from.x + from.w;
                  const y1 = from.y + from.h / 2;
                  const dx = Math.max(38, Math.abs(drag.x - x1) * 0.45);
                  return h('path', {
                    key: 'pending',
                    d: 'M ' + x1 + ' ' + y1 + ' C ' + (x1 + dx) + ' ' + y1 + ', ' + (drag.x - dx) + ' ' + drag.y + ', ' + drag.x + ' ' + drag.y,
                    className: cx(css.graphEdge, css.graphEdgePending),
                    fill: 'none',
                  });
                })()),
              cards,
              noteLabels,
              editor,
              layout.items.length === 0
                ? h('div', { key: 'empty', className: css.graphEmpty }, t('graph.emptyCanvas'))
                : null),
            diagnostic === undefined ? null : h('div', { key: 'diag', className: css.graphDiagnostic }, diagnostic)),
          /*
           * 右侧栏：便签墙（上）+ 活动流（下）。作为画布的兄弟节点固定宽度，
           * 画布自己 `flex:1` 收窄，不需要重算布局。
           */
          typeof rail === 'function'
            ? h('div', {
                key: 'rail-wrap',
                className: cx(css.railWrap, railResizing ? css.railResizing : null),
                style: railCollapsed ? { width: '24px' } : { width: railWidth + 'px' },
              },
                /*
                 * 拖动条只有展开时才有意义：折叠后整栏只有一个「›」按钮。
                 */
                railCollapsed ? null : h('div', {
                  key: 'rail-resize',
                  className: css.railResize,
                  role: 'separator',
                  'aria-orientation': 'vertical',
                  title: t('graph.rail.dragWidth'),
                  onPointerDown: beginRailResize,
                }),
                h(rail, {
                  key: 'rail',
                  actions,
                  t,
                  cards: cardList,
                  live: props.live,
                  collapsed: railCollapsed,
                  onToggle: () => setRailCollapsed((value) => !value),
                }))
            : null,
          /*
           * 改名弹层挂在 `graphBody` 之内、画布之外：它能盖住左侧选择器与画布，
           * 又不会跑到面板外面去（`graphWrap` 就是这块面板的边界）。
           */
          renameTarget === null
            ? null
            : h(GraphRenameDialog, {
                key: 'rename',
                request: renameTarget,
                onSubmit: actions.renameSession,
                onClose: closeRename,
                t,
                css,
                cx,
              }),
          workNoteTarget === null
            ? null
            : h(GraphWorkNoteDialog, {
                key: 'work-note',
                request: workNoteTarget,
                onLoad: actions.readWorkNote,
                onSave: actions.saveWorkNote,
                onClear: actions.clearWorkNote,
                onClose: closeWorkNote,
                t,
                css,
                cx,
              })));
    }
    GraphBoard.displayName = 'GraphBoard';

    return { GraphBoard, GraphPicker, edgeGeometry, SESSION_DRAG_MIME };
  },
});