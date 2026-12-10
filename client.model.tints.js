/**
 * 窗格内容区的配色：按会话稳定取色，同一屏内不重复。
 *
 * 从 `client.model.js` 拆出来的理由：它是一张色板加两个纯函数，与布局树、窗格
 * store 没有任何依赖；放在一起时改一个色相要翻过几段树算法。入口装载后用
 * `Object.assign` 合并回 `mods.model`，调用方签名不变。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.model.tints.js')` 取得本块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.model.tints.js',
  factory() {
    const PANE_TINTS = [
      { id: 'cyan', value: '#5ee7ff' },
      { id: 'azure', value: '#4d93f8' },
      { id: 'violet', value: '#a78bfa' },
      { id: 'magenta', value: '#ff7ad9' },
      { id: 'green', value: '#4ed17e' },
      { id: 'teal', value: '#2dd4bf' },
      { id: 'amber', value: '#f7ad31' },
      { id: 'slate', value: '#8fa8bd' },
    ];

    /**
     * 32 位 FNV-1a：只用来把「会话」稳定地映射到色板下标。
     *
     * 不需要抗碰撞 —— 真的要撞色时，`assignPaneTints` 还会在同一屏内往后找空位；
     * 这里只需要「同一段文本每次都得到同一个数」。
     *
     * @param text - 会话 id / 工作区 id 拼出来的种子。
     */
    function tintHash(text) {
      let hash = 0x811c9dc5;
      for (let index = 0; index < text.length; index += 1) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193);
      }
      return hash >>> 0;
    }

    /**
     * 给每个窗格分一个内容区背景色。
     *
     * 三条约定：
     *   1. **颜色跟会话走**：同一段对话换到哪个窗格、刷新页面、拖动交换窗格，颜色
     *      都不变 —— 种子优先取 `sessionId`，还没选会话的空窗格退回 `workspaceId`，
     *      两者都没有时退回窗格 key；
     *   2. **同一屏不重复**：首选下标被别的窗格占了，就顺着色板往后找第一个空位；
     *      只有窗格数超过色板大小时才允许复用（这时重复无法避免）；
     *   3. **冲突消解不看布局顺序**：先按 `pane.key` 排序再分配。`key` 属于窗格本身，
     *      拖动交换的是布局树里的位置，不会改 key —— 所以交换两个窗格之后，同一段
     *      对话的颜色不会突然变成另一个。
     *
     * @param panes - 窗格记录数组（`{ key, workspaceId, sessionId }`）。
     * @returns 每个 `pane.key` 对应的色板项；没有窗格时是空 Map。
     */
    function assignPaneTints(panes) {
      const tints = new Map();
      const ordered = [...panes].sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0));
      const used = new Set();
      for (const pane of ordered) {
        const seed = pane.sessionId === null || pane.sessionId === undefined
          ? 'workspace:' + String(pane.workspaceId)
          : 'session:' + String(pane.sessionId);
        let index = tintHash(seed) % PANE_TINTS.length;
        let probe = 0;
        while (used.has(index) && probe < PANE_TINTS.length) {
          index = (index + 1) % PANE_TINTS.length;
          probe += 1;
        }
        used.add(index);
        tints.set(pane.key, PANE_TINTS[index]);
      }
      return tints;
    }

    return { PANE_TINTS, tintHash, assignPaneTints };
  },
});
