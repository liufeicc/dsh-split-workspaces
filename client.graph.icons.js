/**
 * 任务分派画布的图标与装饰常量。
 *
 * 这些函数只负责「画一个小 svg / 摆一组装饰节点」，不持有状态、不认识图谱模型。
 * 从 `client.graph.view.js` 拆出来的理由：画布、选择器、弹层三处都要用同一套图标，
 * 放在一起时改一个颜色要翻过 800 行画布代码；拆开后图标只有一份，三处通过
 * `icons` 对象注入。
 *
 * 所有图标都用内联 svg + `currentColor`：主题切换、悬停变色都跟着走，也不会在
 * 不同平台被渲染成彩色 emoji。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.graph.icons.js')` 取得本块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.graph.icons.js',
  factory(require) {
    const React = require('react');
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

    /** 小人 SVG 按 css 缓存：它没有随卡片变化的数据，重复构建 20 多个节点没有必要。 */
    const agentGlyphCache = new WeakMap();

    /** 渲染左侧的状态小人；`aria-hidden` 是因为它就是装饰，状态本身另有文字徽标。 */
    function agentGlyph(css) {
      const cacheKey = css !== null && typeof css === 'object' ? css : null;
      const cached = cacheKey === null ? undefined : agentGlyphCache.get(cacheKey);
      if (cached !== undefined) return cached;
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

      const glyph = h('svg', {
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
      if (cacheKey !== null) agentGlyphCache.set(cacheKey, glyph);
      return glyph;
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
     * 卡片「说话 / 嘘」小图标，使用同一套 Nodo Icons（MIT）保持视觉一致：
     *   - 说话：`nodo:user-voice`（人物 + 声波）；
     *   - 嘘：`nodo:shush`（手指竖在嘴前的人脸）。
     * 两者都是 24×24 描边图标，统一转成 currentColor 的内联 SVG。
     *
     * @param speaking - 是否处于说话状态。
     * @returns 一个 14×14 的内联 svg。
     */
    const talkIconCache = new Map();

    function talkIcon(speaking) {
      const cacheKey = speaking === true;
      const cached = talkIconCache.get(cacheKey);
      if (cached !== undefined) return cached;
      const icon = speaking === true ? buildTalkIcon(true) : buildTalkIcon(false);
      talkIconCache.set(cacheKey, icon);
      return icon;
    }

    function buildTalkIcon(speaking) {
      if (speaking) {
        return h('svg', {
          width: 14,
          height: 14,
          viewBox: '0 0 24 24',
          fill: 'none',
          'aria-hidden': true,
        }, h('g', {
          stroke: 'currentColor',
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          strokeWidth: 1.5,
        },
          h('circle', { cx: 9, cy: 8, r: 3.5 }),
          h('path', { d: 'M2.5 20.5C2.5 17.2 5.4 15 9 15s6.5 2.2 6.5 5.5Z' }),
          h('path', { d: 'M15 5.5a3.5 3.5 0 0 1 0 5m3-7a6.5 6.5 0 0 1 0 9' })));
      }
      return h('svg', {
        width: 14,
        height: 14,
        viewBox: '0 0 24 24',
        fill: 'none',
        'aria-hidden': true,
      }, h('g', {
        stroke: 'currentColor',
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        strokeWidth: 1.5,
      },
        h('path', { d: 'M8.48 20.28a9 9 0 0 1-5.46-8.91 9 9 0 0 1 6.65-8.06 9 9 0 0 1 9.79 3.66 9 9 0 0 1-.27 10.45' }),
        h('path', { d: 'M10.75 20v-6.5a1.25 1.25 0 0 1 2.5 0v3.25h1.5a2.5 2.5 0 0 1 2.5 2.5v.25a2.5 2.5 0 0 1-2.5 2.5h-2a2 2 0 0 1-2-2' }),
        h('circle', { cx: 9, cy: 9.5, r: 0.75 }),
        h('circle', { cx: 15, cy: 9.5, r: 0.75 }),
        h('path', { d: 'M7.5 15.75h1.25M15.25 15.75h1.25' })));
    }

    return {
      SESSION_DRAG_MIME,
      EDGE_PALETTE,
      accentFor,
      MASON_BRICKS,
      MASON_SWEATS,
      zzzGlyph,
      agentGlyph,
      stateBadges,
      createSessionIcon,
      renameIcon,
      workNoteIcon,
      createTargetIcon,
      talkIcon,
    };
  },
});
