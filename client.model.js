/**
 * 平铺面板的模型块：布局树、面板存储、「窗格显示哪个会话」的判定，
 * 以及分屏菜单第二步用的候选工作区。
 *
 * 这一块是纯逻辑，不依赖 React，也不碰 DOM，因此可以在 Node 里直接测。
 *
 * ## 布局树
 * 二叉树：`leaf` 放一个窗格；`split` 用 `dir`（row/col）与 `ratio` 描述两块。
 * 每次修改返回新树，未改动的子树保持同一对象（结构共享）。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.model.js')` 取得本块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.model.js',
  factory() {
    /** 会话引用的来源标记，用于 `sessions.retain` 记账。 */
    const SESSION_SOURCE = 'splitWorkspaces';
    /** 拖动时任一窗格至少要留住的最小宽度（像素）。 */
    const SPLIT_MIN_PX = 160;
    /** 无论指针怎么拖，比例都不会越过的静态边界。 */
    const SPLIT_MIN_RATIO = 0.06;
    const SPLIT_MAX_RATIO = 0.94;
    /** 新建或均分时分隔条回到的位置。 */
    const SPLIT_EVEN_RATIO = 0.5;

    /**
     * 每个窗格「对话内容区」的背景色板。
     *
     * 这里只存**色相**，不直接当底色用：样式块会把色相掺进一层半透明的径向 /
     * 线性渐变（见 `client.styles.js` 的 `.dshSplitWs_paneBody`），会话根再保留
     * 一部分深色遮罩，因此每个窗格拿到的是一块「带色温的玻璃」，而不是亮色块：
     *   - 正文 `#dceaf7` 与次要文字 `#9fb6c9` 的对比度仍远高于 WCAG AA；
     *   - 八个色相在深色底上彼此可辨，又不会抢走消息内容的注意力。
     *
     * 色板里刻意没有橙色：活动窗格的标题栏用橙色高亮，内容区再出现一片橙会让人
     * 误以为两格都是当前窗格。
     */

    /** 四个分屏方向，菜单按这个顺序排列。 */
    /** 造一个叶子节点。 */
    function leafNode(paneKey) {
      return { type: 'leaf', paneKey };
    }

    /** 收集树里所有叶子的 key，顺序是「从左到右、从上到下」。 */
    function collectLeaves(node, found = []) {
      if (node === null || node === undefined) return found;
      if (node.type === 'leaf') {
        found.push(node.paneKey);
        return found;
      }
      collectLeaves(node.a, found);
      collectLeaves(node.b, found);
      return found;
    }

    /** 数一棵子树里有几个窗格。 */
    function countLeaves(node) {
      if (node === null || node === undefined) return 0;
      if (node.type === 'leaf') return 1;
      return countLeaves(node.a) + countLeaves(node.b);
    }

    /** 树里是否存在分隔条（单个窗格没有）。 */
    function hasSplit(node) {
      if (node === null || node === undefined || node.type === 'leaf') return false;
      return true;
    }

    /**
     * 把某个窗格的叶子换成另一棵子树（分屏时用）。
     * 找不到目标窗格时原样返回；只重建路径上的节点，其余分支复用。
     */
    function replaceLeaf(node, paneKey, replacement) {
      if (node === null || node === undefined) return node;
      if (node.type === 'leaf') return node.paneKey === paneKey ? replacement : node;
      const a = replaceLeaf(node.a, paneKey, replacement);
      const b = replaceLeaf(node.b, paneKey, replacement);
      if (a === node.a && b === node.b) return node;
      return { ...node, a, b };
    }

    /**
     * 摘掉一个叶子，并把它留下的分屏「折叠」掉：只剩一边的分屏直接由那一边顶替，
     * 因此不会留下一边空着的分隔条。
     * @returns 新的树；最后一个窗格被摘掉时返回 null。
     */
    function removeLeaf(node, paneKey) {
      if (node === null || node === undefined) return null;
      if (node.type === 'leaf') return node.paneKey === paneKey ? null : node;
      const a = removeLeaf(node.a, paneKey);
      const b = removeLeaf(node.b, paneKey);
      if (a === null) return b;
      if (b === null) return a;
      if (a === node.a && b === node.b) return node;
      return { ...node, a, b };
    }

    /**
     * 交换树里两个叶子的位置 —— 「拖动窗格标题栏交换位置」的落点实现。
     *
     * 只换 key，不动别的任何结构：分屏的层级与比例原样留在原地，两个窗格记录
     * （工作区、会话引用、暂存模式、跟随标记）也一动不动。于是「交换位置」在 React
     * 眼里就只是**同一层里的两个兄弟节点换了 key**，它会整体搬动那两棵子树而不是
     * 卸载重建 —— 会话引用因此一次都不会松手（松手的代价见 `createPaneStore` 里
     * `swapPanes` 的说明）。
     *
     * **先确认两个 key 都在树上**才动手：只按 keyA 找到叶子就换成 keyB，遇到
     * keyB 不在树上的输入会把那个叶子换成一个谁也不认识的幽灵节点。不在树上（以及
     * 两个 key 相同）时原样返回 —— 调用方凭「返回的是不是同一个对象」就能判断
     * 这次交换到底成没成，未触及的分支也天然保持同一个对象（结构共享）。
     */
    function swapLeaves(node, keyA, keyB) {
      if (node === null || node === undefined) return node;
      if (keyA === keyB) return node;
      const leaves = collectLeaves(node);
      if (!leaves.includes(keyA) || !leaves.includes(keyB)) return node;
      const walk = (current) => {
        if (current.type === 'leaf') {
          if (current.paneKey !== keyA && current.paneKey !== keyB) return current;
          return leafNode(current.paneKey === keyA ? keyB : keyA);
        }
        const a = walk(current.a);
        const b = walk(current.b);
        if (a === current.a && b === current.b) return current;
        return { ...current, a, b };
      };
      return walk(node);
    }

    /** 把所有分隔条拉回中间。 */
    function balanceTree(node) {
      if (node === null || node === undefined || node.type === 'leaf') return node;
      const a = balanceTree(node.a);
      const b = balanceTree(node.b);
      if (a === node.a && b === node.b && node.ratio === SPLIT_EVEN_RATIO) return node;
      return { ...node, ratio: SPLIT_EVEN_RATIO, a, b };
    }

    /** 按 id 改某一条分隔条的比例；没有这条分隔条时原样返回。 */
    function setSplitRatio(node, splitId, ratio) {
      if (node === null || node === undefined || node.type === 'leaf') return node;
      if (node.id === splitId) return { ...node, ratio };
      const a = setSplitRatio(node.a, splitId, ratio);
      const b = setSplitRatio(node.b, splitId, ratio);
      if (a === node.a && b === node.b) return node;
      return { ...node, a, b };
    }

    /** 把任意输入收敛成一个合法比例。 */
    function clampRatio(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return SPLIT_EVEN_RATIO;
      return Math.min(SPLIT_MAX_RATIO, Math.max(SPLIT_MIN_RATIO, value));
    }

    /**
     * 一条分隔条在给定容器尺寸下允许的比例范围：两边都要留住最小窗格宽度。
     * 容器本来就小到放不下两个最小窗格时，退回静态边界，而不是让上下界交叉。
     */
    function ratioLimits(sizePx) {
      const size = typeof sizePx === 'number' && Number.isFinite(sizePx) && sizePx > 0 ? sizePx : 0;
      const share = size === 0 ? 0.5 : SPLIT_MIN_PX / size;
      if (share >= 0.5) return { min: SPLIT_MIN_RATIO, max: SPLIT_MAX_RATIO };
      return { min: Math.max(SPLIT_MIN_RATIO, share), max: Math.min(SPLIT_MAX_RATIO, 1 - share) };
    }

    /**
     * 指针沿分隔条自己的方向移动 `deltaPx` 之后，分隔条应该落在的比例：
     * 起始比例 + 位移占容器的比例，最后钳制到允许范围。
     * 尺寸未知时返回起始比例（宁可不动，也不要算出 NaN）。
     */
    function nextRatio(startRatio, deltaPx, sizePx) {
      const limits = ratioLimits(sizePx);
      const moved = typeof sizePx === 'number' && Number.isFinite(sizePx) && sizePx > 0
        ? startRatio + deltaPx / sizePx
        : startRatio;
      return Math.min(limits.max, Math.max(limits.min, moved));
    }

    /*
     * ## 拖动窗格：先分清「单击」与「拖动」
     *
     * 标题栏上按下鼠标有两重含义：按一下就松（点亮窗格、把键盘光标送进它的输入框），
     * 以及按住拖到别处（交换两个窗格的位置）。区分这两者的唯一依据是**位移**：
     * 手抖一两像素绝不该把布局换掉。阈值放在模型里（而不是组件里），是为了让
     * 「多少算拖动」这条规则能在 Node 里直接测。
     */

    /** 指针离开起点多少像素才算「在拖」，否则按单击处理。 */
    const PANE_DRAG_THRESHOLD_PX = 4;

    /**
     * 指针从起点移动的距离够不够判为「拖动」。
     *
     * 用曼哈顿距离：算式简单、也没有「斜着挪 3 像素算不算」的模糊地带。这个尺度下
     * 两种距离的差别无关紧要，重要的是**按下那一刻的抖动不会触发交换**。
     */
    function paneDragExceeded(startX, startY, x, y) {
      return Math.abs(x - startX) + Math.abs(y - startY) >= PANE_DRAG_THRESHOLD_PX;
    }

    /*
     * ## 窗格几何：把布局树换算成矩形，再按矩形找「相应位置」的邻居
     *
     * 焦点快捷键（Alt+方向键）要回答的问题是「我这个窗格的右边 / 下面是谁」。布局树本身
     * 只记了嵌套关系，直接按树找邻居得处理「另一侧的父节点」「兄弟的子树」这类绕来绕去的
     * 情况；换成矩形之后就只剩比较坐标，规则也能用一句话说清 —— 这正是它值得单独成段的
     * 原因，也是它保持纯粹（不读 DOM、不知道窗口多大）的原因。
     */

    /** 判定矩形相邻时允许的浮点误差（比例是除出来的，边缘常有 1e-17 级的偏差）。 */
    const RECT_EPSILON = 1e-9;

    /**
     * 方向 → 「沿哪个轴比较 + 往哪一侧找」。
     * `axis: 'x'` 是左右，`'y'` 是上下；`forward` 表示要找坐标更大的那一侧（右 / 下）。
     */
    const PANE_DIRECTIONS = {
      right: { axis: 'x', forward: true },
      left: { axis: 'x', forward: false },
      down: { axis: 'y', forward: true },
      up: { axis: 'y', forward: false },
    };

    /**
     * 把布局树换算成每个窗格的矩形，坐标归一化到 0~1（整块棋盘就是 1x1）。
     *
     * 分隔条本身那几像素忽略不计：它不影响「谁在谁右边」的判定，忽略之后这段逻辑就是
     * 纯算术 —— 既不用读 DOM，也不用知道窗口多大，于是能在 Node 里直接测。
     *
     * @param layout - 布局树（可以为 null，此时返回空表）。
     * @returns Map<paneKey, { x, y, w, h }>。
     */
    function layoutRects(layout) {
      const rects = new Map();
      const walk = (node, rect) => {
        if (node === null || node === undefined) return;
        if (node.type === 'leaf') {
          rects.set(node.paneKey, rect);
          return;
        }
        // 比例照旧钳制一次：外部来的快照里可能是不合法的值，
        // 算出负宽度的矩形会让后面的比较全部失去意义。
        const ratio = clampRatio(node.ratio);
        const rest = 1 - ratio;
        if (node.dir === 'col') {
          walk(node.a, { x: rect.x, y: rect.y, w: rect.w, h: rect.h * ratio });
          walk(node.b, { x: rect.x, y: rect.y + rect.h * ratio, w: rect.w, h: rect.h * rest });
          return;
        }
        walk(node.a, { x: rect.x, y: rect.y, w: rect.w * ratio, h: rect.h });
        walk(node.b, { x: rect.x + rect.w * ratio, y: rect.y, w: rect.w * rest, h: rect.h });
      };
      walk(layout, { x: 0, y: 0, w: 1, h: 1 });
      return rects;
    }

    /** 两个候选谁更该当选（true 表示 left 更好）：距离近 → 重叠多 → 中心更对齐。 */
    function closerPane(left, right) {
      if (left.gap !== right.gap) return left.gap < right.gap;
      if (left.overlap !== right.overlap) return left.overlap > right.overlap;
      return left.offset < right.offset;
    }

    /**
     * 找 `activeKey` 在 `direction` 方向上的邻居窗格；一个合适的都没有时返回 undefined。
     *
     * 三条判定，缺一不可：
     *   1. **必须整个在那个方向之外** —— 向右找就要求候选的左边缘不小于当前的右边缘。
     *      于是「右下角那一块」不会被当成左上角窗格的右邻居。
     *   2. **垂直于该方向的轴上必须有重叠** —— 重叠为 0 的窗格不算「相应位置」。
     *      于是左下角窗格按 Alt+↑ 只落到左上角，不会落到横跨右上角的那一块。
     *   3. 排序：**方向轴上离得近的优先** → 垂直重叠多的优先 → 中心更对齐的优先。
     *      距离优先让「A | X | B」这种三连排里，A 往右先到紧挨着的 X，而不是跳过它直奔 B。
     *
     * 一条都不满足时返回 undefined —— 走到最边上再按就**不动**，不绕回对面：
     * 循环会让人在满屏窗格之间迷失方向，而不动至少是可预期的。
     *
     * @param layout - 布局树。
     * @param activeKey - 当前焦点窗格的 key。
     * @param direction - `left` / `right` / `up` / `down`。
     */
    function neighborPane(layout, activeKey, direction) {
      const spec = PANE_DIRECTIONS[direction];
      if (spec === undefined) return undefined;
      const rects = layoutRects(layout);
      const from = rects.get(activeKey);
      if (from === undefined) return undefined;
      const axis = spec.axis;
      const cross = axis === 'x' ? 'y' : 'x';
      const size = axis === 'x' ? 'w' : 'h';
      const crossSize = cross === 'x' ? 'w' : 'h';
      const fromNear = from[axis];
      const fromFar = fromNear + from[size];
      const fromCrossCenter = from[cross] + from[crossSize] / 2;
      let best;
      // 按布局树的叶子顺序遍历，于是所有条件都并列时结果稳定（先出现的赢）。
      for (const key of collectLeaves(layout)) {
        if (key === activeKey) continue;
        const to = rects.get(key);
        if (to === undefined) continue;
        const gap = spec.forward ? to[axis] - fromFar : fromNear - (to[axis] + to[size]);
        if (gap < -RECT_EPSILON) continue;
        const overlap = Math.min(from[cross] + from[crossSize], to[cross] + to[crossSize]) - Math.max(from[cross], to[cross]);
        if (overlap <= 0) continue;
        const candidate = {
          key,
          gap: gap < 0 ? 0 : gap,
          overlap,
          offset: Math.abs(to[cross] + to[crossSize] / 2 - fromCrossCenter),
        };
        if (best === undefined || closerPane(candidate, best)) best = candidate;
      }
      return best === undefined ? undefined : best.key;
    }

    /**
     * 棋盘的状态：打开的窗格列表 + 布局树 + 当前焦点。
     *
     * 它由插件自己持有（而不是 React），所以切换主面板、组件重新挂载都不会丢；
     * 对外只暴露不可变快照 + 订阅，配合 `useSyncExternalStore` 使用。
     */
    /**
     * 方向 → 「分割轴 + 新窗格放哪一侧」。
     *
     * 补上 left / up 之后，任意二分树排列都能拼出来。
     *
     * `row` / `col` 是只给轴的旧写法，等价于 `right` / `down`，保留兼容。
     */
    const SPLIT_PLACEMENTS = {
      left: { dir: 'row', newFirst: true },
      right: { dir: 'row', newFirst: false },
      up: { dir: 'col', newFirst: true },
      down: { dir: 'col', newFirst: false },
      row: { dir: 'row', newFirst: false },
      col: { dir: 'col', newFirst: false },
    };
    function createPaneStore() {
      let snapshot = { panes: [], layout: null, activeKey: null, initialized: false, nextKey: 1, nextSplit: 1 };
      const listeners = new Set();

      /** 发布下一个不可变快照，并唤醒所有订阅者。 */
      const publish = (next) => {
        snapshot = next;
        for (const listener of [...listeners]) listener();
      };

      /**
       * 造一个窗格记录。
       * `follow` 决定「没有指定会话时显示什么」：跟随型窗格显示该工作区最新的会话
       * （添加工作区就是为了盯它），而分屏刚切出来的窗格先空着等用户选，
       * 免得两个窗格莫名其妙地显示同一段对话。
       */
      const createPane = (key, workspaceId, sessionId, follow) => ({
        key,
        workspaceId,
        sessionId: sessionId ?? null,
        preset: null,
        follow,
      });

      return {
        getSnapshot: () => snapshot,
        subscribe: (listener) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },

        /**
         * 登记一个**不占棋盘布局**的浮动窗格。
         *
         * 浮窗要复用 PaneFrame 的完整交互（输入、切换会话、新建、替换工作区），
         * 那些操作都按 pane key 读写 paneStore，所以它必须是真实注册的窗格。但它不能
         * 进入 `layout` 树：平铺棋盘按布局树渲染，进了树就会在棋盘上多出一格。
         *
         * 因此这里只把 pane 放进 `panes`，不动 `layout` / `activeKey`；序列化时
         * `client.layout.js` 会按 `floating` 标记跳过它，刷新后不会恢复成棋盘格子。
         *
         * @param workspaceId - 这个浮窗显示哪个工作区的会话。
         * @param sessionId - 要显示的会话。
         * @returns 新窗格的 key（`float-` 前缀，和棋盘格子的 `pane-` 区分开）。
         */
        addFloatingPane(workspaceId, sessionId) {
          const key = 'float-' + String(snapshot.nextKey);
          const pane = {
            ...createPane(key, workspaceId, sessionId, false),
            floating: true,
          };
          publish({
            ...snapshot,
            panes: [...snapshot.panes, pane],
            initialized: true,
            nextKey: snapshot.nextKey + 1,
          });
          return key;
        },

        /**
         * 把一个工作区铺成窗格；该工作区已经在棋盘上时复用它。
         * 新窗格接在棋盘的右边。
         * @returns 窗格 key；什么都没变时返回已有窗格的 key。
         */
        addPane(workspaceId, sessionId) {
          const existing = snapshot.panes.find((pane) => pane.workspaceId === workspaceId);
          if (existing !== undefined) {
            if (sessionId === undefined || sessionId === null) return existing.key;
            publish({
              ...snapshot,
              panes: snapshot.panes.map((pane) => (pane.key === existing.key ? { ...pane, sessionId } : pane)),
            });
            return existing.key;
          }
          const key = 'pane-' + String(snapshot.nextKey);
          const pane = createPane(key, workspaceId, sessionId, true);
          const layout = snapshot.layout === null
            ? leafNode(key)
            : {
                type: 'split',
                id: 'split-' + String(snapshot.nextSplit),
                dir: 'row',
                ratio: SPLIT_EVEN_RATIO,
                a: snapshot.layout,
                b: leafNode(key),
              };
          publish({
            panes: [...snapshot.panes, pane],
            layout,
            activeKey: snapshot.activeKey,
            initialized: true,
            nextKey: snapshot.nextKey + 1,
            nextSplit: snapshot.layout === null ? snapshot.nextSplit : snapshot.nextSplit + 1,
          });
          return key;
        },

        /**
         * 把一个窗格切成两半，`dir` 是 `left` / `right` / `up` / `down`，
         * 新的一半接手焦点。
         * 新窗格的工作区由调用方给出（界面上是分屏菜单第二步选出来的）；不传时
         * 仍沿用原窗格的工作区，这是给旧调用点与离线测试保留的默认语义。
         * 新窗格一律等用户自己选会话，因此不会镜像隔壁窗格的对话。
         * @returns 新窗格的 key；原窗格不存在时返回 undefined。
         */
        splitPane(key, dir, workspaceId) {
          const source = snapshot.panes.find((pane) => pane.key === key);
          if (source === undefined) return undefined;
          const newKey = 'pane-' + String(snapshot.nextKey);
          const target = workspaceId === undefined || workspaceId === null ? source.workspaceId : workspaceId;
          const pane = createPane(newKey, target, null, false);
          const placement = SPLIT_PLACEMENTS[dir] ?? SPLIT_PLACEMENTS.right;
          const layout = replaceLeaf(snapshot.layout, key, {
            type: 'split',
            id: 'split-' + String(snapshot.nextSplit),
            dir: placement.dir,
            ratio: SPLIT_EVEN_RATIO,
            // 新窗格在左/上时当第一个孩子，在右/下时当第二个孩子。
            a: leafNode(placement.newFirst ? newKey : key),
            b: leafNode(placement.newFirst ? key : newKey),
          });
          publish({
            ...snapshot,
            panes: [...snapshot.panes, pane],
            layout,
            activeKey: newKey,
            initialized: true,
            nextKey: snapshot.nextKey + 1,
            nextSplit: snapshot.nextSplit + 1,
          });
          return newKey;
        },

        /**
         * 把某个窗格换成另一个工作区 —— 「替换工作区」。
         *
         * 语义是**位置不变、内容换掉**：只改这一格的记录，布局树一个节点都不动
         * （分隔条的层级与比例因此原样留着，窗格在屏幕上的位置也不变）。
         *
         * 三件事必须一起做，少一件都会留下半截状态：
         *   1. `workspaceId` 换成新的；
         *   2. `sessionId` 清成 null —— 不清的话 `resolvePaneSessionId` 会继续把这一格
         *      钉在**旧工作区的那个会话**上（它还在，能解析出来），于是「工作区换了、
         *      对话还是上一个工作区的」，看着就像替换没生效；
         *   3. `follow` 归位成 true —— 与原「添加工作区」同一个语义：跟随新工作区
         *      最近更新的会话（旧值可能是分屏新窗格的 false，那会让这一格空着等选）。
         *
         * 会话引用（`useSessionReference`）由 `sessionId` 的变化自然收尾：旧引用被释放，
         * 新会话被持有 —— 用户要的「关闭原来的工作区」就是这一步，本存储不自己动引用。
         *
         * 暂存的模式（`preset`）**保留**：它是「这个窗格下一个会话用什么模式」的用户选择，
         * 换工作区不该把它偷偷改回默认。
         *
         * @returns 真的换了返回 true；窗格不存在、或换的还是同一个工作区时返回 false
         *   （两者都不产生新快照，调用方据此决定要不要报错）。
         */
        replaceWorkspace(key, workspaceId) {
          const pane = snapshot.panes.find((candidate) => candidate.key === key);
          if (pane === undefined || pane.workspaceId === workspaceId) return false;
          publish({
            ...snapshot,
            panes: snapshot.panes.map((candidate) => (candidate.key === key
              ? { ...candidate, workspaceId, sessionId: null, follow: true }
              : candidate)),
          });
          return true;
        },

        /**
         * 把某个窗格换成「指定工作区 + 指定会话」—— 替换菜单第二层选已有会话。
         *
         * 与 `replaceWorkspace` 的区别只有一处：工作区与会话在**同一次 publish**
         * 里改完。分两次改（先换工作区再 setSession）会让中间那一拍按新工作区的
         * 最新会话渲染一次，用户会看到一格闪过去的别的对话；`resolvePaneSessionId`
         * 也会在那拍把「跟随」解析成另一个会话。
         *
         * `follow` 置 false：用户已经亲手选了会话，这一格就该钉在它上面；那个会话
         * 被删掉时回到空态，而不是悄悄换成同工作区的另一段对话（与「切换会话」
         * 里点一个具体会话的语义一致）。暂存的 Agent 模式照旧保留。
         *
         * 同一个工作区再开一格是允许的：`workspaceId` 只用来选数据源，不要求全局
         * 唯一。同一个会话同时出现在两格也允许（本插件本来就这样）。
         *
         * @param key - 窗格 key。
         * @param workspaceId - 目标工作区。
         * @param sessionId - 要钉住的会话。
         * @returns 真的改了返回 true；窗格不存在、或已经是这个组合时返回 false。
         */
        replaceWorkspaceWithSession(key, workspaceId, sessionId) {
          const pane = snapshot.panes.find((candidate) => candidate.key === key);
          if (pane === undefined) return false;
          if (pane.workspaceId === workspaceId && pane.sessionId === sessionId) return false;
          publish({
            ...snapshot,
            panes: snapshot.panes.map((candidate) => (candidate.key === key
              ? { ...candidate, workspaceId, sessionId, follow: false }
              : candidate)),
          });
          return true;
        },

        /**
         * 交换两个窗格的**位置**：布局树里两个叶子的 key 互换，其余一切（工作区、
         * 会话、暂存模式、跟随标记）都跟着各自的窗格走。
         *
         * 为什么不去改窗格记录里的 `workspaceId` / `sessionId`（那样看着更直接）：
         * 改记录等于让每个槽位都换成另一段对话，`useSessionReference` 的 effect 会成对
         * 重跑 —— 而 DSH 的 `SessionReference.release` 契约是「最后一次释放会拆掉会话的
         * 本地作用域与历史」，两边会同时重开一遍（滚动位置与输入框草稿一起丢）。
         * 只换布局树就没有这个问题：窗格记录不动，React 按 pane key 就能把已挂载的
         * 子树整体搬过去。
         *
         * 焦点（`activeKey`）**不动**：它记的是窗格 key，于是高亮与键盘光标跟着被拖动的
         * 窗格落到新位置。
         *
         * @returns 真的换了返回 true；同一个窗格、或两方有一个不在树上时返回 false
         *   （调用方据此决定要不要把键盘光标搬过去）。
         */
        swapPanes(keyA, keyB) {
          const layout = swapLeaves(snapshot.layout, keyA, keyB);
          if (layout === snapshot.layout) return false;
          publish({ ...snapshot, layout });
          return true;
        },

        /**
         * 关掉一个窗格：它所在的分屏折叠，焦点若在它身上就交给顶替它位置的窗格。
         *
         * @returns 接手焦点的窗格 key。只有**被关掉的正是当前焦点窗格**、且棋盘还有别的
         *   窗格时才有值 —— 调用方据此决定要不要把键盘光标也搬过去（关掉一个不相干的
         *   窗格时，光标必须原地不动）。没有接手者（关的不是焦点窗格、或棋盘因此空了）
         *   返回 undefined。
         */
        removePane(key) {
          if (!snapshot.panes.some((pane) => pane.key === key)) return undefined;
          const before = collectLeaves(snapshot.layout);
          const index = before.indexOf(key);
          const layout = removeLeaf(snapshot.layout, key);
          const after = collectLeaves(layout);
          const fallback = after.length === 0
            ? null
            : after[Math.min(Math.max(index, 0), after.length - 1)];
          const tookOver = snapshot.activeKey === key ? fallback : null;
          publish({
            ...snapshot,
            initialized: true,
            panes: snapshot.panes.filter((pane) => pane.key !== key),
            layout,
            activeKey: snapshot.activeKey === key ? fallback : snapshot.activeKey,
          });
          return tookOver === null ? undefined : tookOver;
        },

        /**
         * 移除一个浮动窗格的登记；只允许删 `floating` 窗格。
         *
         * 不动 `layout` / `activeKey`：浮窗从来没有进过布局树，删它不应该让棋盘
         * 少一格或换焦点。
         *
         * @param key - `addFloatingPane` 返回的 key。
         * @returns 是否真的删掉了一个浮窗。
         */
        removeFloatingPane(key) {
          const target = snapshot.panes.find((pane) => pane.key === key);
          if (target === undefined || target.floating !== true) return false;
          publish({
            ...snapshot,
            panes: snapshot.panes.filter((pane) => pane.key !== key),
          });
          return true;
        },

        /** 关掉所有窗格。 */
        closeAll() {
          publish({
            panes: [],
            layout: null,
            activeKey: null,
            initialized: true,
            nextKey: snapshot.nextKey + 1,
            nextSplit: snapshot.nextSplit + 1,
          });
        },

        /** 把某个窗格钉在一个具体会话上。 */
        setSession(key, sessionId) {
          publish({
            ...snapshot,
            panes: snapshot.panes.map((pane) => (pane.key === key ? { ...pane, sessionId } : pane)),
          });
        },

        /**
         * 松开所有钉在某个会话上的窗格 —— 那个会话已经被永久删除了。
         *
         * 为什么不是「删它的那个窗格自己清一下」：同一个会话可以同时显示在好几格上
         * （跟随型窗格会自动选中本工作区最新的会话，于是很可能与旁边那一格是同一段
         * 对话），而 `resolvePaneSessionId` 对「钉住的会话已经不在会话表里」是**照样
         * 返回它**（那一条是给刚建、还没来得及进列表的会话留的）。所以只清自己那一格，
         * 别的格子会一直指着一个已经不存在的会话，面板就卡在「正在打开会话…」。
         * 在这里按会话 id 一次清干净，调用方是谁都不影响结果。
         *
         * `follow` 刻意不动：跟随型窗格随即回退到本工作区最新的会话（那是它的本分），
         * 而用户亲手选过会话的分屏窗格回到「选择会话 / 新建会话」的空态 —— 空态问的
         * 正是「接下来看哪个」，比替用户随手挑一段新对话诚实。
         *
         * @param sessionId - 已经被删除的会话 id。
         * @returns 真的改动了快照返回 true；没有任何窗格钉着它时返回 false。
         */
        forgetSession(sessionId) {
          if (sessionId === null || sessionId === undefined) return false;
          if (!snapshot.panes.some((pane) => pane.sessionId === sessionId)) return false;
          publish({
            ...snapshot,
            panes: snapshot.panes.map((pane) => (pane.sessionId === sessionId ? { ...pane, sessionId: null } : pane)),
          });
          return true;
        },

        /** 记下该窗格下次新建会话要用的模式；null 表示跟随 Host 默认值。 */
        setPreset(key, preset) {
          publish({
            ...snapshot,
            panes: snapshot.panes.map((pane) => (pane.key === key ? { ...pane, preset } : pane)),
          });
        },

        /** 把焦点给某个窗格；同样值或未知窗格都不产生新快照。 */
        setActive(key) {
          if (snapshot.activeKey === key) return;
          if (!snapshot.panes.some((pane) => pane.key === key)) return;
          publish({ ...snapshot, activeKey: key });
        },

        /** 设置某条分隔条的比例（自动钳制）。 */
        setRatio(splitId, ratio) {
          const layout = setSplitRatio(snapshot.layout, splitId, clampRatio(ratio));
          if (layout === snapshot.layout) return;
          publish({ ...snapshot, layout });
        },

        /** 所有分隔条回到中间。 */
        balance() {
          const layout = balanceTree(snapshot.layout);
          if (layout === snapshot.layout) return;
          publish({ ...snapshot, layout });
        },

        /**
         * 用一份已经校验/剪枝过的布局整体替换当前棋盘。
         *
         * 只由入口的「恢复保存的布局」调用：传入的快照必须已经由
         * `client.layout.js` 校验过（窗格 key 唯一、布局树只引用存在的窗格）；
         * 这里只做最后一道形状保护，不再猜测业务含义。空窗格返回 false，让调用方
         * 回退到 `ensureInitialized` 的默认播种，而不是把面板变成一块空白。
         *
         * @param state - `{ panes, layout, activeKey, nextKey, nextSplit }`。
         * @returns 是否真的替换了棋盘。
         */
        restore(state) {
          if (state === null || state === undefined || typeof state !== 'object') return false;
          if (!Array.isArray(state.panes) || state.panes.length === 0) return false;
          if (state.layout === null || state.layout === undefined || typeof state.layout !== 'object') return false;
          const nextKey = Number.isInteger(state.nextKey) && state.nextKey > 0 ? state.nextKey : 1;
          const nextSplit = Number.isInteger(state.nextSplit) && state.nextSplit > 0 ? state.nextSplit : 1;
          publish({
            panes: state.panes,
            layout: state.layout,
            activeKey: typeof state.activeKey === 'string' ? state.activeKey : null,
            initialized: true,
            nextKey,
            nextSplit,
          });
          return true;
        },

        /**
         * 第一次打开棋盘时播种：当前会话所在的工作区排第一，再补一个别的，
         * 于是打开就是两个窗格并排，而不是一块空白。
         */
        ensureInitialized(currentWorkspaceId, workspaceIds) {
          if (snapshot.initialized || snapshot.panes.length > 0 || workspaceIds.length === 0) return;
          const first = currentWorkspaceId !== undefined && workspaceIds.includes(currentWorkspaceId) ? currentWorkspaceId : workspaceIds[0];
          const second = workspaceIds.find((id) => id !== first);
          const chosen = second === undefined ? [first] : [first, second];
          const panes = chosen.map((workspaceId, index) => createPane('pane-' + String(index + 1), workspaceId, null, true));
          const layout = panes.length === 1
            ? leafNode(panes[0].key)
            : {
                type: 'split',
                id: 'split-' + String(snapshot.nextSplit),
                dir: 'row',
                ratio: SPLIT_EVEN_RATIO,
                a: leafNode(panes[0].key),
                b: leafNode(panes[1].key),
              };
          publish({
            panes,
            layout,
            activeKey: panes[0].key,
            initialized: true,
            nextKey: chosen.length + 1,
            nextSplit: panes.length === 1 ? snapshot.nextSplit : snapshot.nextSplit + 1,
          });
        },
      };
    }

    /**
     * 某个工作区里「可以选」的会话：非归档、非子代理，默认还要求**已经聊过内容**，
     * 最近更新的排前面。
     *
     * 空白会话（`summary.blank === true`，用户建了会话但一条消息都没发过）默认不列：
     * 它在 Host 里只是一条「新会话占位」，没有历史可回看。DSH 原生侧边栏对空白会话的
     * 规则是「只显示当前选中的那一个」，但平铺面板的会话菜单第一项本来就是「新建会话」，
     * 再列一堆同名占位行只会让菜单变成一长串「新会话」—— 用户要的是历史对话，不是
     * 每次误点留下的空壳。
     *
     * 跟随型窗格也吃这条规则：它显示的「本工作区最新会话」只会在真实对话里挑，
     * 于是新铺开一格时看到的是上一段对话，而不是一个空的「新会话」。
     *
     * **任务分派是唯一的例外**：目标是「先建好一个空会话，再把活派进去」，所以它把
     * `options.includeBlank` 打开，让新建但还没输入内容的会话也能作为可连线的节点。
     * 这只影响左侧选择器，不会把空白会话塞进 `切换会话` 菜单或跟随型窗格的选择。
     *
     * @param workspace - 工作区行（含 `sessionIds`）。
     * @param sessionState - 会话快照（`sessions.list` 的 `byId`）。
     * @param archivedSessionIds - 归档会话 id。
     * @param options - 可选：`{ includeBlank: true }` 时也返回空白会话（任务分派用）。
     */

    return {
      SESSION_SOURCE,
      SPLIT_MIN_PX,
      SPLIT_MIN_RATIO,
      SPLIT_MAX_RATIO,
      SPLIT_EVEN_RATIO,
      leafNode,
      collectLeaves,
      countLeaves,
      hasSplit,
      replaceLeaf,
      removeLeaf,
      swapLeaves,
      balanceTree,
      setSplitRatio,
      clampRatio,
      ratioLimits,
      nextRatio,
      PANE_DRAG_THRESHOLD_PX,
      paneDragExceeded,
      RECT_EPSILON,
      PANE_DIRECTIONS,
      layoutRects,
      neighborPane,
      SPLIT_PLACEMENTS,
      createPaneStore,
    };
  },
});
