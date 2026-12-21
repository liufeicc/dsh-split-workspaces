/**
 * 任务分派画布的「拖动卡片调整上下顺序」逻辑。
 *
 * 两条规则（用户要求）：
 *   1. **已连成树的卡片**：拖动树里任意一张卡片，整棵树作为一个整体块上下移动，
 *      调整它在所有树之间的相对位置；
 *   2. **待连线卡片**：拖动某工作区任意一张卡片，该工作区的所有卡片作为一组
 *      上下移动，调整工作区分组之间的相对位置。
 *
 * 拖动反馈（用户要求）：
 *   - 被拖动的整块（整棵树 / 整个工作区分组）**虚化**（所有卡片降透明度 + 轻微模糊）；
 *   - 指针当前指向的**目标块**（另一棵树 / 另一个工作区分组）外面画**一个整体边框**，
 *     不是给每张卡片分别描边 —— 用一个覆盖在画布上的边框层（div）包住目标块的全部卡片。
 *
 * 交互方式与画布空白处拖动平移（`installGraphPan`）一致：在文档上做事件委托，
 * 不侵入卡片的 React 渲染代码（只依赖卡片上的 `data-session` / `data-staged` /
 * `data-workspace` 标记）。拖动期间不改变顺序，松手时才把整块移动到目标块旁边：
 *   - 指针在目标块上半部分 → 插到目标块前面；下半部分 → 插到目标块后面；
 *   - 指针仍在被拖动块上或画布空白处时，按「离指针最近的另一块」作为目标（松手
 *     基本会保持原顺序），不会在没对准目标时乱跳。
 *
 * 顺序状态存在 `client.graph.store.js`（`treeOrder` / `workspaceOrder`），
 * 这样会话更新导致卡片重建时不会丢失用户手动排好的位置。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.graph.reorder.js')` 取得本块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.graph.reorder.js',
  factory() {
    /** 指针移动超过这个距离才算拖动，否则仍按点击处理。 */
    const DRAG_THRESHOLD = 4;

    /**
     * 拖动结束后多长时间的点击要忽略（防止松手时顺手打开浮窗）。
     * 浏览器会在 pointerup 后紧接着派发 click，这段时间足够盖住它。
     */
    const CLICK_SUPPRESS_MS = 250;

    /** 画布卡片与画布内容层的 class（与 client.graph.view.js 的渲染保持一致）。 */
    const CARD_SELECTOR = '.dshSplitWs_graphCard';
    const CANVAS_SELECTOR = '.dshSplitWs_graphCanvas';

    /** 目标块整体边框层的 class 与它比卡片外扩的像素。 */
    const FRAME_CLASS = 'dshSplitWs_graphDropFrame';
    const FRAME_PADDING = 6;

    /**
     * 从 DOM 卡片矩形归并出当前可以上下拖动的「块」。
     *
     * 树的块 key = 根会话 id（拖动树里任意卡片都归到同一块）；
     * 待连线分组的块 key = 工作区 key（拖动某工作区任意卡片都归到同一组）。
     *
     * @param canvas - 画布内容层元素。
     * @param kind - `'tree'` 或 `'group'`。
     * @param edges - 已连接的边数组（找树根用）。
     * @param graphModel - 图模型（用 `treeRootOf`）。
     * @returns 按屏幕位置从上到下排序的块：
     *   `[{ key, top, bottom, left, right, nodes }]`（视口坐标；`nodes` 是块内所有卡片节点）。
     */
    function collectBlocksFromDom(canvas, kind, edges, graphModel) {
      if (canvas === null || canvas === undefined || typeof canvas.querySelectorAll !== 'function') return [];
      let nodes;
      try {
        nodes = Array.from(canvas.querySelectorAll(CARD_SELECTOR));
      } catch {
        return [];
      }
      const blocks = new Map();
      for (const node of nodes) {
        const dataset = node.dataset;
        if (dataset === undefined || dataset === null) continue;
        const key = dataset.session;
        if (typeof key !== 'string' || key === '') continue;
        if (typeof node.getBoundingClientRect !== 'function') continue;
        const rect = node.getBoundingClientRect();
        if (rect === null || rect === undefined || !Number.isFinite(rect.top) || !Number.isFinite(rect.bottom)) continue;
        const staged = dataset.staged === 'true';
        let blockKey;
        if (kind === 'tree') {
          if (staged) continue;
          blockKey = graphModel !== null && graphModel !== undefined && typeof graphModel.treeRootOf === 'function'
            ? graphModel.treeRootOf(edges, key)
            : key;
          if (typeof blockKey !== 'string' || blockKey === '') blockKey = key;
        } else {
          if (!staged) continue;
          blockKey = typeof dataset.workspace === 'string' ? dataset.workspace : '';
        }
        const left = Number.isFinite(rect.left) ? rect.left : 0;
        const right = Number.isFinite(rect.right) ? rect.right : left;
        const block = blocks.get(blockKey);
        if (block === undefined) {
          blocks.set(blockKey, {
            key: blockKey,
            top: rect.top,
            bottom: rect.bottom,
            left,
            right,
            nodes: [node],
          });
        } else {
          block.top = Math.min(block.top, rect.top);
          block.bottom = Math.max(block.bottom, rect.bottom);
          block.left = Math.min(block.left, left);
          block.right = Math.max(block.right, right);
          block.nodes.push(node);
        }
      }
      return [...blocks.values()].sort((left, right) => left.top - right.top);
    }

    /**
     * 选出当前的目标块（指针要放到它旁边的那一块）。
     *
     * 规则：
     *   1. 指针纵向落在某个非拖动块的范围内 → 就是它；
     *   2. 否则选纵向中线离指针最近的非拖动块（拖到列表上方/下方时仍能落到
     *      最前/最后；指针还在拖动块上时，最近的就是相邻块，松手不会乱跳）。
     *
     * @param blocks - `collectBlocksFromDom` 的结果（从上到下）。
     * @param draggedKey - 被拖动块的 key。
     * @param pointerY - 指针的视口 y。
     * @returns 目标块；没有其他块时返回 null。
     */
    function findDropTarget(blocks, draggedKey, pointerY) {
      let best = null;
      let bestDistance = Infinity;
      for (const block of blocks) {
        if (block.key === draggedKey) continue;
        if (pointerY >= block.top && pointerY <= block.bottom) return block;
        const center = (block.top + block.bottom) / 2;
        const distance = Math.abs(pointerY - center);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = block;
        }
      }
      return best;
    }

    /**
     * 松手时的最终顺序：把被拖动块移动到目标块的前面或后面。
     *
     * 指针在目标块上半部分 → 插到目标块前面；下半部分 → 插到目标块后面。
     * 目标块不参与「自己比自己」的位移，先从列表里拿掉再插入。
     *
     * @param blocks - 当前块列表（从上到下，包含被拖动块）。
     * @param draggedKey - 被拖动块的 key。
     * @param targetKey - 目标块的 key。
     * @param pointerY - 指针的视口 y。
     * @returns 新的 key 顺序；参数无效时返回 null。
     */
    function insertionOrder(blocks, draggedKey, targetKey, pointerY) {
      const from = blocks.findIndex((block) => block.key === draggedKey);
      const target = blocks.find((block) => block.key === targetKey);
      if (from < 0 || target === undefined) return null;
      const dragged = blocks[from];
      const rest = blocks.filter((block) => block.key !== draggedKey);
      const targetIndex = rest.findIndex((block) => block.key === targetKey);
      if (targetIndex < 0) return null;
      const center = (target.top + target.bottom) / 2;
      const insertAt = pointerY > center ? targetIndex + 1 : targetIndex;
      const next = rest.slice();
      next.splice(insertAt, 0, dragged);
      return next.map((block) => block.key);
    }

    /** 两个顺序数组是否逐项相同。 */
    function sameOrder(left, right) {
      if (left.length !== right.length) return false;
      for (let index = 0; index < left.length; index += 1) {
        if (left[index] !== right[index]) return false;
      }
      return true;
    }

    /** 把块顺序写进 store（树 / 工作区分组各用各的字段）。 */
    function applyBlockOrder(store, kind, order) {
      if (kind === 'tree') {
        if (typeof store.setTreeOrder === 'function') store.setTreeOrder(order);
        return;
      }
      if (typeof store.setWorkspaceOrder === 'function') store.setWorkspaceOrder(order);
    }

    /** 是不是 SVG 元素（连线组 `<g>` 要用 SVG 的 transform 属性平移）。 */
    function isSvgNode(node) {
      if (node === null || node === undefined) return false;
      if (node.namespaceURI === 'http://www.w3.org/2000/svg') return true;
      return typeof node.tagName === 'string' && node.tagName.toLowerCase() === 'g';
    }

    /** 给一个节点设置跟随指针的位移（HTML 用 style.transform，SVG 用 transform 属性）。 */
    function translateNode(node, dx, dy) {
      if (node === null || node === undefined) return;
      if (isSvgNode(node)) {
        if (typeof node.setAttribute === 'function') {
          node.setAttribute('transform', 'translate(' + dx + ' ' + dy + ')');
        }
        return;
      }
      if (node.style !== undefined && node.style !== null) {
        node.style.transform = 'translate(' + dx + 'px, ' + dy + 'px)';
      }
    }

    /** 清掉一个节点的位移。 */
    function clearTranslate(node) {
      if (node === null || node === undefined) return;
      if (isSvgNode(node)) {
        if (typeof node.removeAttribute === 'function') node.removeAttribute('transform');
        return;
      }
      if (node.style !== undefined && node.style !== null) node.style.transform = '';
    }

    /**
     * 找出被拖动块内部的连线（以及连线说明标签）。
     *
     * 连线两端都属于被拖动块时才跟着移动/虚化 —— 树的所有连线都在块内；
     * 待连线分组本来就没有连线，结果为空。
     *
     * @param canvas - 画布内容层。
     * @param draggedNodes - 被拖动块的所有卡片节点。
     * @returns 需要一起虚化/平移的连线节点数组。
     */
    function collectBlockEdgeNodes(canvas, draggedNodes) {
      if (canvas === null || canvas === undefined || typeof canvas.querySelectorAll !== 'function') return [];
      const ids = new Set();
      for (const node of Array.isArray(draggedNodes) ? draggedNodes : []) {
        const id = node !== null && node !== undefined && node.dataset !== undefined && node.dataset !== null
          ? node.dataset.session
          : undefined;
        if (typeof id === 'string' && id !== '') ids.add(id);
      }
      if (ids.size === 0) return [];
      let nodes;
      try {
        nodes = Array.from(canvas.querySelectorAll('[data-edge-from]'));
      } catch {
        return [];
      }
      const matched = [];
      for (const node of nodes) {
        const from = typeof node.getAttribute === 'function' ? node.getAttribute('data-edge-from') : null;
        const to = typeof node.getAttribute === 'function' ? node.getAttribute('data-edge-to') : null;
        if (ids.has(from) && ids.has(to)) matched.push(node);
      }
      return matched;
    }

    /**
     * 安装卡片拖动排序。
     *
     * @param options.doc - 文档对象（事件委托挂在它上面）。
     * @param options.win - 窗口对象（拖动期间挂 pointermove / pointerup / pointercancel）。
     * @param options.store - 任务分派图 store（读 edges、写 treeOrder / workspaceOrder）。
     * @param options.graphModel - 图模型（`treeRootOf`）。
     * @returns 卸载函数；缺少 DOM 时返回空函数。
     */
    function installGraphReorder(options = {}) {
      const { doc, win, store, graphModel } = options;
      if (doc === null || doc === undefined || win === null || win === undefined) return () => {};
      if (typeof doc.addEventListener !== 'function' || typeof win.addEventListener !== 'function') return () => {};
      if (store === null || store === undefined || typeof store.getSnapshot !== 'function') return () => {};

      /** 当前这次卡片拖动的现场；没有拖动时为 null。 */
      let active = null;
      /** 松手后要忽略的那一下 click：`{ key, until }`。 */
      let clickSuppress = { key: '', until: 0 };

      /** 创建目标块的整体边框层（div），追加在画布内容层里。 */
      const createFrame = (canvas) => {
        if (canvas === null || canvas === undefined || typeof doc.createElement !== 'function') return null;
        const frame = doc.createElement('div');
        frame.className = FRAME_CLASS;
        if (frame.style !== undefined && frame.style !== null) {
          frame.style.display = 'none';
          frame.style.left = '0px';
          frame.style.top = '0px';
          frame.style.width = '0px';
          frame.style.height = '0px';
        }
        if (typeof canvas.appendChild === 'function') canvas.appendChild(frame);
        return frame;
      };

      /** 把边框层挪到目标块外面（一个框包住整块的所有卡片）。 */
      const updateFrame = (frame, canvas, target) => {
        if (frame === null) return;
        if (target === null || canvas === null || canvas === undefined
          || typeof canvas.getBoundingClientRect !== 'function') {
          if (frame.style !== undefined && frame.style !== null) frame.style.display = 'none';
          return;
        }
        const canvasRect = canvas.getBoundingClientRect();
        if (frame.style === undefined || frame.style === null) return;
        frame.style.display = 'block';
        frame.style.left = String(target.left - canvasRect.left - FRAME_PADDING) + 'px';
        frame.style.top = String(target.top - canvasRect.top - FRAME_PADDING) + 'px';
        frame.style.width = String(target.right - target.left + FRAME_PADDING * 2) + 'px';
        frame.style.height = String(target.bottom - target.top + FRAME_PADDING * 2) + 'px';
      };

      /** 结束当前拖动；清理高亮；未取消且有新顺序时提交。 */
      const finishActive = (cancelled) => {
        const drag = active;
        if (drag === null) return;
        active = null;
        if (typeof drag.cleanup === 'function') drag.cleanup();
        if (drag.moved === true) {
          const nodes = Array.isArray(drag.dragNodes) ? drag.dragNodes : [drag.cardNode];
          for (const node of nodes) {
            if (node !== null && node !== undefined && typeof node.removeAttribute === 'function') {
              node.removeAttribute('data-reordering');
            }
            // 松手后去掉跟随指针用的位移，让卡片回到布局算出的位置。
            if (node !== null && node !== undefined && node.style !== undefined && node.style !== null) {
              node.style.transform = '';
            }
          }
          for (const node of Array.isArray(drag.edgeNodes) ? drag.edgeNodes : []) {
            if (typeof node.removeAttribute === 'function') node.removeAttribute('data-reordering');
            clearTranslate(node);
          }
          if (drag.canvas !== null && drag.canvas !== undefined && drag.canvas.dataset !== undefined
            && drag.canvas.dataset !== null) {
            delete drag.canvas.dataset.reordering;
          }
          if (drag.frame !== null && drag.frame !== undefined) {
            if (typeof drag.frame.remove === 'function') drag.frame.remove();
            else if (drag.canvas !== null && drag.canvas !== undefined && typeof drag.canvas.removeChild === 'function') {
              drag.canvas.removeChild(drag.frame);
            }
          }
          if (cancelled !== true && Array.isArray(drag.pendingOrder)) {
            applyBlockOrder(store, drag.kind, drag.pendingOrder);
          }
          if (cancelled !== true) {
            clickSuppress = { key: drag.cardKey, until: Date.now() + CLICK_SUPPRESS_MS };
          }
        }
      };

      const onPointerDown = (event) => {
        if (event === null || event === undefined) return;
        if (event.button !== undefined && event.button !== 0) return;
        if (event.isPrimary === false) return;
        if (active !== null) return;
        const target = event.target;
        if (target === null || target === undefined || typeof target.closest !== 'function') return;
        const card = target.closest(CARD_SELECTOR);
        if (card === null || card === undefined) return;
        /*
         * 动作按钮、出线端口等交互元素自己已经拦了 pointerdown；这里再拦一层，
         * 避免将来给卡片加新按钮时忘了拦截，拖按钮变成拖整个块。
         */
        if (target.closest('button, a, input, textarea, select') !== null) return;
        const canvas = target.closest(CANVAS_SELECTOR);
        if (canvas === null || canvas === undefined) return;
        const dataset = card.dataset;
        if (dataset === undefined || dataset === null) return;
        const cardKey = dataset.session;
        if (typeof cardKey !== 'string' || cardKey === '') return;
        if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;

        const kind = dataset.staged === 'true' ? 'group' : 'tree';
        const snapshot = store.getSnapshot();
        const edges = snapshot !== null && snapshot !== undefined && Array.isArray(snapshot.edges)
          ? snapshot.edges
          : [];
        let blockKey;
        if (kind === 'tree') {
          blockKey = graphModel !== null && graphModel !== undefined && typeof graphModel.treeRootOf === 'function'
            ? graphModel.treeRootOf(edges, cardKey)
            : cardKey;
        } else {
          blockKey = typeof dataset.workspace === 'string' ? dataset.workspace : '';
        }
        const initialOrder = collectBlocksFromDom(canvas, kind, edges, graphModel).map((block) => block.key);
        if (!initialOrder.includes(blockKey)) return;

        const drag = {
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          moved: false,
          kind,
          blockKey,
          cardKey,
          cardNode: card,
          dragNodes: null,
          edgeNodes: null,
          blocks: null,
          canvas,
          frame: null,
          targetKey: null,
          lastPointerY: event.clientY,
          pendingOrder: null,
          initialOrder,
          cleanup: null,
        };
        active = drag;

        const onMove = (moveEvent) => {
          if (active !== drag) return;
          if (moveEvent === null || moveEvent === undefined) return;
          if (drag.pointerId !== undefined && moveEvent.pointerId !== undefined
            && moveEvent.pointerId !== drag.pointerId) return;
          if (!Number.isFinite(moveEvent.clientX) || !Number.isFinite(moveEvent.clientY)) return;
          const dx = moveEvent.clientX - drag.startX;
          const dy = moveEvent.clientY - drag.startY;
          if (drag.moved !== true) {
            if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
            drag.moved = true;
            const startSnapshot = store.getSnapshot();
            const startEdges = startSnapshot !== null && startSnapshot !== undefined
              && Array.isArray(startSnapshot.edges) ? startSnapshot.edges : [];
            const startBlocks = collectBlocksFromDom(canvas, drag.kind, startEdges, graphModel);
            /*
             * 拖动期间卡片会跟着指针平移，`getBoundingClientRect()` 反映的是平移后的
             * 位置，不能再拿它算目标/顺序；这里把拖动开始时的布局几何存下来，
             * 拖动全程都用这份原始几何（顺序和别的块都不动）。
             */
            drag.blocks = startBlocks;
            const startBlock = startBlocks.find((block) => block.key === drag.blockKey);
            drag.dragNodes = startBlock !== undefined && Array.isArray(startBlock.nodes)
              ? startBlock.nodes
              : [card];
            for (const node of drag.dragNodes) {
              if (typeof node.setAttribute === 'function') node.setAttribute('data-reordering', 'dragged');
            }
            /*
             * 连线也要一起虚化并跟着走：只带上两端都在被拖动块内的边（以及边上的
             * 说明标签），别的树的连线保持原样。
             */
            drag.edgeNodes = collectBlockEdgeNodes(canvas, drag.dragNodes);
            for (const node of drag.edgeNodes) {
              if (typeof node.setAttribute === 'function') node.setAttribute('data-reordering', 'dragged');
            }
            if (canvas.dataset !== undefined && canvas.dataset !== null) canvas.dataset.reordering = 'true';
            drag.frame = createFrame(canvas);
          }
          if (typeof moveEvent.preventDefault === 'function') moveEvent.preventDefault();
          /*
           * 被拖动的整块（整棵树 / 整个工作区分组）跟着指针平移，视觉上就是
           * 一块半透明虚化的“影子”在移动；位移是相对按下点的增量，块内各卡片
           * 平移量一致，所以树/组的形状不变。
           */
          for (const node of drag.dragNodes) {
            if (node !== null && node !== undefined && node.style !== undefined && node.style !== null) {
              node.style.transform = 'translate(' + dx + 'px, ' + dy + 'px)';
            }
          }
          for (const node of Array.isArray(drag.edgeNodes) ? drag.edgeNodes : []) {
            translateNode(node, dx, dy);
          }
          const blocks = Array.isArray(drag.blocks) ? drag.blocks : [];
          const target = findDropTarget(blocks, drag.blockKey, moveEvent.clientY);
          drag.lastPointerY = moveEvent.clientY;
          drag.targetKey = target === null ? null : target.key;
          if (drag.frame === null) drag.frame = createFrame(canvas);
          updateFrame(drag.frame, canvas, target);
        };
        const onUp = (upEvent) => {
          if (upEvent !== null && upEvent !== undefined
            && drag.pointerId !== undefined && upEvent.pointerId !== undefined
            && upEvent.pointerId !== drag.pointerId) return;
          if (drag.moved === true && drag.targetKey !== null) {
            const blocks = Array.isArray(drag.blocks) ? drag.blocks : [];
            const target = blocks.find((block) => block.key === drag.targetKey);
            if (target !== undefined && Number.isFinite(drag.lastPointerY)) {
              const nextOrder = insertionOrder(blocks, drag.blockKey, drag.targetKey, drag.lastPointerY);
              const currentOrder = blocks.map((block) => block.key);
              if (nextOrder !== null && !sameOrder(nextOrder, currentOrder)) drag.pendingOrder = nextOrder;
            }
          }
          finishActive(false);
        };
        const onCancel = () => finishActive(true);
        drag.cleanup = () => {
          if (typeof win.removeEventListener !== 'function') return;
          win.removeEventListener('pointermove', onMove);
          win.removeEventListener('pointerup', onUp);
          win.removeEventListener('pointercancel', onCancel);
        };
        win.addEventListener('pointermove', onMove);
        win.addEventListener('pointerup', onUp);
        win.addEventListener('pointercancel', onCancel);
      };

      /*
       * 拖动结束后的 click 必须在捕获阶段吞掉：React 的 onClick 在卡片上，
       * 若让它走到 React 根容器就会打开浮动窗口。只吞「同一张卡片、刚刚拖完」的那一下。
       */
      const onClickCapture = (event) => {
        if (clickSuppress.key === '' || Date.now() > clickSuppress.until) {
          clickSuppress = { key: '', until: 0 };
          return;
        }
        const target = event !== null && event !== undefined ? event.target : null;
        if (target === null || target === undefined || typeof target.closest !== 'function') return;
        const card = target.closest(CARD_SELECTOR);
        if (card === null || card === undefined) return;
        /*
         * 只吞「点卡片本体」的那一下；卡片里的按钮（改名 / 移出 / 删除 / 出线端口）
         * 是明确的操作，即使刚好在松手后的 250ms 内也要照常响应。
         */
        if (target.closest('button, a, input, textarea, select') !== null) return;
        if (card.dataset === undefined || card.dataset === null || card.dataset.session !== clickSuppress.key) return;
        clickSuppress = { key: '', until: 0 };
        if (typeof event.preventDefault === 'function') event.preventDefault();
        if (typeof event.stopPropagation === 'function') event.stopPropagation();
        if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
      };

      doc.addEventListener('pointerdown', onPointerDown);
      doc.addEventListener('click', onClickCapture, true);
      return () => {
        doc.removeEventListener('pointerdown', onPointerDown);
        doc.removeEventListener('click', onClickCapture, true);
        if (active !== null) {
          const drag = active;
          active = null;
          if (typeof drag.cleanup === 'function') drag.cleanup();
          if (drag.moved === true) {
            const nodes = Array.isArray(drag.dragNodes) ? drag.dragNodes : [drag.cardNode];
            for (const node of nodes) {
              if (node !== null && node !== undefined && typeof node.removeAttribute === 'function') {
                node.removeAttribute('data-reordering');
              }
              if (node !== null && node !== undefined && node.style !== undefined && node.style !== null) {
                node.style.transform = '';
              }
            }
            for (const node of Array.isArray(drag.edgeNodes) ? drag.edgeNodes : []) {
              if (typeof node.removeAttribute === 'function') node.removeAttribute('data-reordering');
              clearTranslate(node);
            }
            if (drag.canvas !== null && drag.canvas !== undefined && drag.canvas.dataset !== undefined
              && drag.canvas.dataset !== null) {
              delete drag.canvas.dataset.reordering;
            }
            if (drag.frame !== null && drag.frame !== undefined && typeof drag.frame.remove === 'function') {
              drag.frame.remove();
            }
          }
        }
      };
    }

    return { collectBlocksFromDom, findDropTarget, insertionOrder, installGraphReorder };
  },
});
