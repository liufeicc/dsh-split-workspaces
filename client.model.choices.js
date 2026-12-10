/**
 * 分屏与「加工作区」的候选：方向表、分屏放置、未铺开的工作区。
 *
 * 这些函数只读工作区列表与已铺开的 id，不碰窗格 store。拆出来后入口合并回
 * `mods.model`，调用方与测试都不受影响。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.model.choices.js')` 取得本块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.model.choices.js',
  factory() {

    /** 方向 → 「分割轴 + 新窗格放哪一侧」。 */
    const SPLIT_PLACEMENTS = {
      left: { dir: 'row', newFirst: true },
      right: { dir: 'row', newFirst: false },
      up: { dir: 'col', newFirst: true },
      down: { dir: 'col', newFirst: false },
      row: { dir: 'row', newFirst: false },
      col: { dir: 'col', newFirst: false },
    };

    /** 把任意方向收敛成一个合法布置；不认识的方向按「向右」处理。 */
    function splitPlacement(direction) {
      return SPLIT_PLACEMENTS[direction] ?? SPLIT_PLACEMENTS.right;
    }

    /** 四个分屏方向；分屏菜单第一步按这个顺序列。 */
    const SPLIT_DIRECTIONS = ['left', 'right', 'up', 'down'];

    /**
     * 工作区候选：按 Host 给的顺序（与侧边栏一致）列出全部工作区，并标出哪些已经
     * 铺在棋盘上。
     *
     * 「替换工作区」用它：同一个工作区开两格看两个会话是合理用法，因此已经铺开的
     * 工作区也必须在候选里（选中后到第二级选会话）。分屏菜单也复用这份数据，只是
     * 额外把未铺开的排在前面。
     *
     * @param items - 工作区列表（`workspaces.list` 快照的 `items`）。
     * @param openWorkspaceIds - 已经铺在棋盘上的工作区 id。
     */
    function workspaceCandidates(items, openWorkspaceIds) {
      const open = new Set(openWorkspaceIds ?? []);
      return items.map((item) => ({
        workspaceId: item.workspaceId,
        title: item.title,
        path: item.path,
        open: open.has(item.workspaceId),
      }));
    }

    /**
     * 分屏菜单第二步的候选工作区 —— 「先选方向，再选往新窗格里放哪个工作区」。
     *
     * 返回**全部**工作区，但把「还没铺开」的排在前面（分屏的第一意图就是再摊开
     * 一个工作区），已经铺在别的窗格里的排在后面并把 `open` 标出来，菜单据此显示
     * 「已打开」。保留已铺开的工作区是有意的：同一个工作区开两格看两个会话是合理
     * 用法，而且所有工作区都铺开之后，分屏菜单仍然有别的工作区可选。
     *
     * `Array.prototype.sort` 是稳定的，因此两组内部都保持 Host 给的工作区顺序。
     *
     * @param items - 工作区列表（`workspaces.list` 快照的 `items`）。
     * @param openWorkspaceIds - 已经铺在棋盘上的工作区 id。
     */
    function splitCandidates(items, openWorkspaceIds) {
      return workspaceCandidates(items, openWorkspaceIds)
        .sort((left, right) => Number(left.open) - Number(right.open));
    }

    /**
     * 「还没铺在棋盘上」的工作区 —— 面板顶部「添加工作区」的候选。
     *
     * 这个动作的意图是「往棋盘上**加**一个工作区」，已经铺开的没有必要再加一次
     * （加了也只会落到同一个工作区上），所以这里只返回未铺开的部分。
     * 窗格标题栏的「替换工作区」不走这条 —— 它要支持「同一个工作区换一个会话」，
     * 候选是 `workspaceCandidates`（全量，带 `open` 标记）。
     *
     * 保持 Host 给的顺序（`filter` 是稳定的），于是菜单里的排列与侧边栏一致。
     *
     * @param items - 工作区列表（`workspaces.list` 快照的 `items`）。
     * @param openWorkspaceIds - 已经铺在棋盘上的工作区 id。
     */
    function unopenedWorkspaces(items, openWorkspaceIds) {
      const open = new Set(openWorkspaceIds ?? []);
      return items.filter((item) => !open.has(item.workspaceId));
    }

    return {
      SPLIT_DIRECTIONS,
      SPLIT_PLACEMENTS,
      splitPlacement,
      workspaceCandidates,
      splitCandidates,
      unopenedWorkspaces,
    };
  },
});
