/**
 * 会话选择与浮窗尺寸：某个工作区可选哪些会话、可复用哪条空白会话、
 * 窗格该解析到哪条会话，以及浮窗拖拽后的矩形钳制。
 *
 * 全部是纯函数（只读会话表快照与窗格），不依赖 `createPaneStore`。拆出来后
 * 入口合并回 `mods.model`，调用方签名不变。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.model.sessions.js')` 取得本块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.model.sessions.js',
  factory() {
    function selectableSessions(workspace, sessionState, archivedSessionIds, options) {
      if (workspace === undefined) return [];
      const includeBlank = options?.includeBlank === true;
      /*
       * 目标会话是「有用途的空白会话」：普通空白会话默认不显示（避免空壳刷屏），
       * 但带目标记录的空白会话必须显示，名字由视图层写成「未命名目标」。
       * 传 Set 而不是布尔值，因为这里要逐条判断哪个 id 是目标。
       */
      const includeTargets = options?.includeTargets instanceof Set ? options.includeTargets : new Set();
      const rows = [];
      for (const id of workspace.sessionIds) {
        const summary = sessionState.byId[id];
        if (summary === undefined || summary.origin === 'subagent') continue;
        const target = includeTargets.has(id);
        if (includeBlank !== true && summary.blank === true && !target) continue;
        if (archivedSessionIds.includes(id)) continue;
        // target 标记留在行上：窗格菜单与任务分派都靠它决定「未命名目标」/是否显示。
        rows.push(target ? { ...summary, target: true } : summary);
      }
      rows.sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0));
      return rows;
    }

    /**
     * 本工作区里「可以复用的空白会话」—— 点「新建会话」时优先切到它，而不是再让
     * Host 新建一条。
     *
     * 为什么需要它：`uiWorkspace.connectWorkspace` 每次调用都走 `sessions.create`，
     * 即使工作区里已经躺着一个没人用过的空白会话。于是「点新建 → 不输入 → 再点新建」
     * 会一条条堆出永远不用的空会话（它们不再出现在会话菜单里，但确实占着 Host 的
     * 会话表与磁盘）。复用之后，反复点「新建会话」最多只回到同一个空白会话。
     *
     * 判定条件（全部满足才算候选）：
     *   1. 是空白会话、没归档、不是子代理会话；
     *   2. **没有被别的窗格钉住** —— 正在某一格里显示的空白会话不能被抢走，
     *      否则那一格会被悄悄换成别的对话；
     *   3. 最近更新的优先（与 `selectableSessions` 同一套排序，行为可预期）。
     *
     * 当前窗格自己钉着的空白会话**算**候选：那一格本来就是一个新会话，再建一条
     * 没有意义；调用方据返回值与自己当前的 `sessionId` 相等就能直接收手。
     *
     * @param workspace - 工作区行。
     * @param sessionState - 会话快照。
     * @param archivedSessionIds - 归档会话 id。
     * @param occupiedSessionIds - 其它窗格钉住的会话 id（可以包含当前窗格自己）。
     * @returns 可复用的空白会话 id；没有时返回 undefined。
     */
    function reusableBlankSession(workspace, sessionState, archivedSessionIds, occupiedSessionIds, excludedSessionIds) {
      if (workspace === undefined) return undefined;
      const occupied = new Set(occupiedSessionIds ?? []);
      /*
       * 目标不能被普通「新建会话」复用：目标已经有明确用途（等连线/等派单），
       * 被切走会让用户在任务分派里画的节点悄悄换了会话。
       */
      const excluded = new Set(excludedSessionIds ?? []);
      let best;
      for (const id of workspace.sessionIds) {
        const summary = sessionState.byId[id];
        if (summary === undefined || summary.origin === 'subagent') continue;
        if (summary.blank !== true) continue;
        if (archivedSessionIds.includes(id)) continue;
        if (occupied.has(id) || excluded.has(id)) continue;
        if (best === undefined || (summary.updatedAt ?? 0) > (best.updatedAt ?? 0)) best = summary;
      }
      return best === undefined ? undefined : best.id;
    }

    /**
     * 一个窗格该显示哪个会话：
     *   1. 它自己钉住的会话（只要那个会话还在；刚建的会话可能还没进 Workspace 行）；
     *   2. 只有「跟随型」窗格才退回到该工作区最新的会话；
     *   3. 分屏新开的窗格什么都不显示，等用户自己选。
     */
    function resolvePaneSessionId(pane, rows, sessionState, archivedSessionIds) {
      const explicit = pane.sessionId;
      if (explicit !== null && explicit !== undefined && !archivedSessionIds.includes(explicit)) {
        const summary = sessionState.byId[explicit];
        if (summary === undefined || summary.origin !== 'subagent') return explicit;
      }
      if (pane.follow === false) return undefined;
      return rows.length === 0 ? undefined : rows[0].id;
    }

    /** 浮窗缩放的最小尺寸与离面板边缘的安全距离。 */
    const FLOATING_MIN_WIDTH = 360;
    const FLOATING_MIN_HEIGHT = 260;
    const FLOATING_EDGE_MARGIN = 12;

    /**
     * 把浮窗外框钳制回面板可视区。
     *
     * 窗口从宽屏缩小时浮窗的 state 不会变，于是它会跑到面板外、连关闭按钮都
     * 看不见，拖动也拉不回来。这里统一处理「位置 + 尺寸」：
     *   1. 宽高先缩到面板能容纳的范围（面板比最小尺寸还小时允许更小，
     *      否则约束会互相打架、盒子必然越界）；
     *   2. 再把 x/y 夹进 `[margin, 面板 - 尺寸 - margin]`。
     *
     * @param box - `{ x, y, width, height }`。
     * @param bounds - `{ width, height }` 面板尺寸。
     * @returns 钳制后的新盒子；入参不改。
     */
    function clampFloatingBox(box, bounds) {
      const panelWidth = bounds !== undefined && bounds !== null && Number.isFinite(bounds.width) && bounds.width > 0
        ? bounds.width
        : 1200;
      const panelHeight = bounds !== undefined && bounds !== null && Number.isFinite(bounds.height) && bounds.height > 0
        ? bounds.height
        : 800;
      const room = (total) => Math.max(120, total - FLOATING_EDGE_MARGIN * 2);
      const maxWidth = room(panelWidth);
      const maxHeight = room(panelHeight);
      const width = Math.round(Math.min(
        Math.max(Number.isFinite(box?.width) ? box.width : 640, 240),
        maxWidth,
      ));
      const height = Math.round(Math.min(
        Math.max(Number.isFinite(box?.height) ? box.height : 480, 200),
        maxHeight,
      ));
      const x = Math.round(Math.min(
        Math.max(Number.isFinite(box?.x) ? box.x : FLOATING_EDGE_MARGIN, FLOATING_EDGE_MARGIN),
        Math.max(FLOATING_EDGE_MARGIN, panelWidth - width - FLOATING_EDGE_MARGIN),
      ));
      const y = Math.round(Math.min(
        Math.max(Number.isFinite(box?.y) ? box.y : FLOATING_EDGE_MARGIN, FLOATING_EDGE_MARGIN),
        Math.max(FLOATING_EDGE_MARGIN, panelHeight - height - FLOATING_EDGE_MARGIN),
      ));
      return { x, y, width, height };
    }

    /**
     * 按拖动方向缩放一个浮窗盒子。
     *
     * 支持八个方向：n / e / s / w 四条边 + ne / nw / se / sw 四个角。
     * 顶部条本身是「拖动移动」，它的最上面 5px 才用于向上缩放（见样式），
     * 剩下的条体仍是移动手势。
     *
     * 约束：
     *   - 宽高不小于 `FLOATING_MIN_WIDTH` / `FLOATING_MIN_HEIGHT`；
     *   - 盒子始终留在面板内（离四边至少 `FLOATING_EDGE_MARGIN`）；
     *   - 拖左边缘时右边界固定，拖上边缘时下边界固定。
     *
     * 纯函数，视图只负责把指针位移换算成 dx/dy 再喂进来，离线测试可直接断言。
     *
     * @param box - `{ x, y, width, height }`。
     * @param dir - `n` / `e` / `s` / `w` / `ne` / `nw` / `se` / `sw`。
     * @param dx - 指针相对起点的水平位移。
     * @param dy - 指针相对起点的垂直位移。
     * @param bounds - 面板尺寸 `{ width, height }`。
     * @returns 新的 `{ x, y, width, height }`。
     */
    function resizeFloatingBox(box, dir, dx, dy, bounds) {
      const panelWidth = bounds !== undefined && bounds !== null && Number.isFinite(bounds.width) ? bounds.width : 1200;
      const panelHeight = bounds !== undefined && bounds !== null && Number.isFinite(bounds.height) ? bounds.height : 800;
      const originX = box !== undefined && box !== null && Number.isFinite(box.x) ? box.x : FLOATING_EDGE_MARGIN;
      const originY = box !== undefined && box !== null && Number.isFinite(box.y) ? box.y : FLOATING_EDGE_MARGIN;
      /* 兜底尺寸与 `openFloatingPane` 的开窗默认值保持一致。 */
      const originWidth = box !== undefined && box !== null && Number.isFinite(box.width) ? box.width : 960;
      const originHeight = box !== undefined && box !== null && Number.isFinite(box.height) ? box.height : 700;
      const moveX = Number.isFinite(dx) ? dx : 0;
      const moveY = Number.isFinite(dy) ? dy : 0;
      const direction = typeof dir === 'string' ? dir : 'se';
      let x = originX;
      let y = originY;
      let width = originWidth;
      let height = originHeight;
      const right = originX + originWidth;
      const bottom = originY + originHeight;
      if (direction.includes('e')) {
        const maxWidth = Math.max(FLOATING_MIN_WIDTH, panelWidth - FLOATING_EDGE_MARGIN - originX);
        width = Math.round(Math.min(Math.max(originWidth + moveX, FLOATING_MIN_WIDTH), maxWidth));
      }
      if (direction.includes('w')) {
        const maxWidth = Math.max(FLOATING_MIN_WIDTH, right - FLOATING_EDGE_MARGIN);
        width = Math.round(Math.min(Math.max(originWidth - moveX, FLOATING_MIN_WIDTH), maxWidth));
        x = Math.round(right - width);
      }
      if (direction.includes('s')) {
        const maxHeight = Math.max(FLOATING_MIN_HEIGHT, panelHeight - FLOATING_EDGE_MARGIN - originY);
        height = Math.round(Math.min(Math.max(originHeight + moveY, FLOATING_MIN_HEIGHT), maxHeight));
      }
      if (direction.includes('n')) {
        /*
         * 向上缩放时底边固定：高度减小多少，y 就往上挪多少。
         * 上限是「底边减去安全边距」，保证 y 不会跑出面板顶部。
         */
        const maxHeight = Math.max(FLOATING_MIN_HEIGHT, bottom - FLOATING_EDGE_MARGIN);
        height = Math.round(Math.min(Math.max(originHeight - moveY, FLOATING_MIN_HEIGHT), maxHeight));
        y = Math.round(bottom - height);
      }
      return { x, y, width, height };
    }

    /**
     * 目标墙的工作区下拉选项。
     *
     * 工作区对象只有 `workspaceId` 与 `path`，没有单独的显示名；用路径末段
     * 当显示名，重名时补序号区分。
     *
     * @param items - 工作区清单。
     * @returns `[{ id, label }]`。
     */
    function workspaceOptions(items) {
      const seen = new Map();
      return (Array.isArray(items) ? items : []).map((item) => {
        const path = typeof item.path === 'string' ? item.path : '';
        const parts = path.split(/[\\/]/).filter((part) => part !== '');
        const base = parts.length === 0 ? item.workspaceId : parts[parts.length - 1];
        const count = (seen.get(base) ?? 0) + 1;
        seen.set(base, count);
        return { id: item.workspaceId, label: count === 1 ? base : base + ' (' + String(count) + ')' };
      });
    }

    return {
      workspaceOptions,
      selectableSessions,
      reusableBlankSession,
      resolvePaneSessionId,
      resizeFloatingBox,
      clampFloatingBox,
    };
  },
});
