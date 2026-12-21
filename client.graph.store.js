/**
 * 任务分派图的存储：委派边（edges）与「待连线」节点（staged）。
 *
 * ## 为什么单独一块
 *
 * 这段状态是**跨面板重挂**活下来的那一层：DSH 主面板是 keyed 槽，切到别的面板
 * 时本面板组件会被卸载，切回时重新挂载 —— 只有插件级 store 里的快照还在。
 * 从 `client.graph.model.js` 拆出来（原文件超过 800 行上限），装载时由入口
 * 合并回 `mods.graphModel`，调用方仍然只认 `mods.graphModel.createGraphStore`。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.graph.store.js')` 取得本块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.graph.store.js',
  factory() {
    /**
     * 一条委派说明的最大长度（字符）。
     *
     * 与 `client.graph.model.js` 的同名常量保持一致：那边清洗保存的边，这边写入
     * 边，两条路的长上限必须相同，否则读回来的说明长度会对不上。
     */
    const EDGE_NOTE_MAX = 200;

    /** 字符串数组是否逐项相等（用于提前挡住无变化的发布）。 */
    function sameList(left, right) {
      if (left.length !== right.length) return false;
      for (let index = 0; index < left.length; index += 1) {
        if (left[index] !== right[index]) return false;
      }
      return true;
    }

    /**
     * 委派边与「待连线」节点的存储。
     *
     * 边只存 `{ from, to }` 两个会话 id；`staged` 是用户从左侧选择器拖进画布、
     * 但还没连线的会话 id 集合。快照是不可变的：每次改动都换一个新对象、新数组 /
     * 新 Set —— 与 `paneStore` 同款，React 才能靠引用变化判断要不要重画。
     *
     * **为什么 staged 必须在这里（而不是组件的 useState）**：DSH 主面板是 keyed 槽，
     * 切到别的面板（比如插件页）时 `SplitPanel` 会被卸载，组件里的 state 随之清零；
     * 而 `graphStore` 是插件级 store，切走再切回来重新挂载时快照还在。这就跟
     * edges、paneStore、viewModeStore 一样 —— 切面板不该弄丢用户拖进画布的卡片。
     */
    function createGraphStore() {
      /*
       * `treeOrder` / `workspaceOrder` 是用户在画布上拖动卡片调整的上下顺序：
       *   - `treeOrder`：已连线的树根会话 id（拖动树里任意卡片，整棵树一起移动）；
       *   - `workspaceOrder`：待连线列里工作区分组的 key（拖动某工作区任意卡片，
       *     该工作区整组一起移动；未归属工作区的 key 是空串）。
       * 不在数组里的树/工作区按显示名稳定排在后面。
       */
      let snapshot = { edges: [], staged: new Set(), treeOrder: [], workspaceOrder: [] };
      const listeners = new Set();
      /**
       * 发布新快照：没传的那部分沿用旧快照里的值。
       * 每次都换一个新的快照对象，订阅者才认得出“变了”。
       */
      const publish = (next) => {
        snapshot = {
          edges: next.edges === undefined ? snapshot.edges : next.edges,
          staged: next.staged === undefined ? snapshot.staged : next.staged,
          treeOrder: next.treeOrder === undefined ? snapshot.treeOrder : next.treeOrder,
          workspaceOrder: next.workspaceOrder === undefined ? snapshot.workspaceOrder : next.workspaceOrder,
        };
        for (const listener of [...listeners]) listener();
      };
      return {
        getSnapshot: () => snapshot,
        subscribe: (listener) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },

        /**
         * 加一条边。**不做校验** —— 校验在 `validateEdge`，由调用方先做。
         * 这里只保护最底线的一条：不重复、不自连。
         * @returns 是否真的加了。
         */
        addEdge(from, to) {
          if (typeof from !== 'string' || typeof to !== 'string') return false;
          if (from === to) return false;
          if (snapshot.edges.some((edge) => edge.from === from && edge.to === to)) return false;
          publish({ edges: [...snapshot.edges, { from, to }] });
          return true;
        },

        /**
         * 写/清一条边的说明。
         *
         * 这段文字是**写给发起方的模型看的**：说明这个目标会话是做什么的、什么情况下
         * 该把活派给它。它会随绑定一起送到 Host，最终出现在那个会话的工具描述里
         * （见 Host 的 `dispatchDescription`）。
         *
         * @param from - 派出方会话 id。
         * @param to - 目标会话 id。
         * @param note - 说明文字；空白表示清掉。
         * @returns 是否找到并更新了那条边。
         */
        setNote(from, to, note) {
          const text = typeof note === 'string' ? note.trim().slice(0, EDGE_NOTE_MAX) : '';
          let touched = false;
          const next = snapshot.edges.map((edge) => {
            if (edge.from !== from || edge.to !== to) return edge;
            touched = true;
            if (text === '') {
              const stripped = { from: edge.from, to: edge.to };
              return stripped;
            }
            return { from: edge.from, to: edge.to, note: text };
          });
          if (!touched) return false;
          publish({ edges: next });
          return true;
        },

        /** 删一条边（按两端精确匹配）；返回是否删掉了。 */
        removeEdge(from, to) {
          const next = snapshot.edges.filter((edge) => !(edge.from === from && edge.to === to));
          if (next.length === snapshot.edges.length) return false;
          publish({ edges: next });
          return true;
        },

        /**
         * 整个替换边集合（用于从 Host 重建，或者窗格被关掉之后的清理）。
         * @param edges - 完整的新边集合；非法项被丢掉而不是让整批失败。
         */
        setEdges(edges) {
          const next = [];
          const seen = new Set();
          for (const edge of Array.isArray(edges) ? edges : []) {
            if (edge === null || typeof edge !== 'object') continue;
            if (typeof edge.from !== 'string' || typeof edge.to !== 'string') continue;
            if (edge.from === edge.to) continue;
            const id = edge.from + '\u0000' + edge.to;
            if (seen.has(id)) continue;
            seen.add(id);
            const item = { from: edge.from, to: edge.to };
            if (typeof edge.note === 'string' && edge.note.trim() !== '') item.note = edge.note.trim().slice(0, EDGE_NOTE_MAX);
            next.push(item);
          }
          publish({ edges: next });
        },

        /**
         * 把一个会话放进「待连线」列（用户从左侧选择器拖进画布）。
         *
         * 只做最底线的类型与去重检查；「这个会话是否存在 / 是否归档 / 是不是子代理」
         * 由视图层在调用前校验（那里才有会话表）。快照每次换新 Set，不原地改旧集合。
         * @param sessionId - 要放进画布的会话 id。
         * @returns 是否真的新加入了。
         */
        stageSession(sessionId) {
          if (typeof sessionId !== 'string' || sessionId === '') return false;
          if (snapshot.staged.has(sessionId)) return false;
          const next = new Set(snapshot.staged);
          next.add(sessionId);
          publish({ staged: next });
          return true;
        },

        /** 把会话移出「待连线」列；返回是否真的移除了。 */
        unstageSession(sessionId) {
          if (!snapshot.staged.has(sessionId)) return false;
          const next = new Set(snapshot.staged);
          next.delete(sessionId);
          publish({ staged: next });
          return true;
        },

        /**
         * 整体替换「待连线」集合（恢复保存的布局时用）。
         * 坏值与重复项直接丢掉，不让一份坏快照把画布弄挂。
         * @param ids - 会话 id 数组（或任意可迭代值；非数组按空处理）。
         */
        setStaged(ids) {
          const next = new Set();
          for (const id of Array.isArray(ids) ? ids : []) {
            if (typeof id === 'string' && id !== '') next.add(id);
          }
          publish({ staged: next });
        },

        /**
         * 设置已连线树的上下顺序（拖动任意一张树卡片时整棵树移动）。
         *
         * 只存根会话 id：同一棵树里的卡片共享这个顺序；坏值、重复项丢掉。
         * 不在列表里的树沿用布局的稳定排序，排在列表里的树之后。
         *
         * @param ids - 按从上到下排列的树根会话 id。
         * @returns 是否真的变化了（没变化不发布，避免无谓重渲染）。
         */
        setTreeOrder(ids) {
          const next = [];
          const seen = new Set();
          for (const id of Array.isArray(ids) ? ids : []) {
            if (typeof id !== 'string' || id === '' || seen.has(id)) continue;
            seen.add(id);
            next.push(id);
          }
          if (sameList(snapshot.treeOrder, next)) return false;
          publish({ treeOrder: next });
          return true;
        },

        /**
         * 设置待连线列里工作区分组的上下顺序（拖动某工作区任意卡片时整组移动）。
         *
         * `key` 是工作区 id；未归属工作区用空串（允许它也在列表里）。
         * 不在列表里的工作区按工作区名稳定排在后面。
         *
         * @param keys - 按从上到下排列的工作区 key。
         * @returns 是否真的变化了。
         */
        setWorkspaceOrder(keys) {
          const next = [];
          const seen = new Set();
          for (const key of Array.isArray(keys) ? keys : []) {
            if (typeof key !== 'string' || seen.has(key)) continue;
            seen.add(key);
            next.push(key);
          }
          if (sameList(snapshot.workspaceOrder, next)) return false;
          publish({ workspaceOrder: next });
          return true;
        },

        /**
         * 某个会话被**删除**时，把它牵涉的边与待连线状态一起清掉。
         *
         * 注意与「关窗格」的区别：关窗格**不清边** —— 节点是会话，窗口关掉不影响
         * 「谁能派给谁」。只有会话本身没了，那条边才真的失去意义（留着也只是悬空）。
         * @param sessionId - 被删掉的会话 id。
         */
        removeSession(sessionId) {
          const nextEdges = snapshot.edges.filter((edge) => edge.from !== sessionId && edge.to !== sessionId);
          const edgesChanged = nextEdges.length !== snapshot.edges.length;
          const stagedChanged = snapshot.staged.has(sessionId);
          const treeOrder = snapshot.treeOrder.filter((id) => id !== sessionId);
          const treeOrderChanged = treeOrder.length !== snapshot.treeOrder.length;
          if (!edgesChanged && !stagedChanged && !treeOrderChanged) return;
          let nextStaged = snapshot.staged;
          if (stagedChanged) {
            nextStaged = new Set(snapshot.staged);
            nextStaged.delete(sessionId);
          }
          publish({
            edges: edgesChanged ? nextEdges : snapshot.edges,
            staged: nextStaged,
            treeOrder: treeOrderChanged ? treeOrder : snapshot.treeOrder,
          });
        },

        /** 某个会话作为派出方的全部目标。 */
        edgesFrom(sessionId) {
          return snapshot.edges.filter((edge) => edge.from === sessionId);
        },
      };
    }

    return { createGraphStore };
  },
});