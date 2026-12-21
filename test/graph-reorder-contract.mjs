/**
 * 任务分派画布「拖动卡片调整上下顺序」的离线契约测试。
 *
 * 覆盖：
 *   - 块识别（树按根归并、待连线按工作区归并）；
 *   - 目标块选择与「松手时插到目标前/后」的顺序计算；
 *   - 文档级事件委托安装/卸载、拖动阈值；
 *   - 被拖动整块虚化、目标块整体边框（一个覆盖整块的外框）；
 *   - 拖动期间不改顺序，松手才提交；取消不提交；
 *   - 松手后的 click 捕获吞掉；点击按钮/端口不会误触拖动。
 *
 * 跑法：`node test/graph-reorder-contract.mjs`
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ReactStub, loadBundle } from './harness.mjs';
import { check, report } from './board.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const mod = await loadBundle(join(here, '..', 'client.js'), { react: ReactStub });
const mods = await mod.test.chunks;
const reorder = mods.graphReorder;

// ───────────────────────── 一、纯函数 ─────────────────────────

{
  const blocks = [
    { key: 'a', top: 0, bottom: 90, left: 0, right: 200, nodes: [] },
    { key: 'c', top: 100, bottom: 140, left: 0, right: 200, nodes: [] },
  ];
  check('findDropTarget：指针落在目标块范围内就选它',
    reorder.findDropTarget(blocks, 'a', 130)?.key === 'c');
  check('findDropTarget：指针不在任何块内时选最近的另一块',
    reorder.findDropTarget(blocks, 'a', 10)?.key === 'c'
    && reorder.findDropTarget(blocks, 'a', 200)?.key === 'c');
  check('findDropTarget：没有其他块时返回 null',
    reorder.findDropTarget([blocks[0]], 'a', 50) === null);
  check('insertionOrder：落在目标下半部分 → 插到目标后面',
    JSON.stringify(reorder.insertionOrder(blocks, 'a', 'c', 130)) === JSON.stringify(['c', 'a']),
    JSON.stringify(reorder.insertionOrder(blocks, 'a', 'c', 130)));
  check('insertionOrder：落在目标上半部分 → 插到目标前面',
    JSON.stringify(reorder.insertionOrder(blocks, 'a', 'c', 105)) === JSON.stringify(['a', 'c']),
    JSON.stringify(reorder.insertionOrder(blocks, 'a', 'c', 105)));
  check('insertionOrder：无效参数返回 null',
    reorder.insertionOrder(blocks, 'x', 'c', 130) === null
    && reorder.insertionOrder(blocks, 'a', 'x', 130) === null);
}

// ───────────────────────── 二、假 DOM 与事件 ─────────────────────────

/** 简单事件总线：按 type + 捕获/冒泡分别登记监听。 */
function makeBus() {
  const listeners = new Map();
  const keyOf = (type, capture) => type + (capture === true ? ':capture' : '');
  return {
    addEventListener(type, handler, capture) {
      const key = keyOf(type, capture);
      const list = listeners.get(key);
      if (list === undefined) listeners.set(key, [handler]);
      else list.push(handler);
    },
    removeEventListener(type, handler, capture) {
      const key = keyOf(type, capture);
      const list = listeners.get(key);
      if (list === undefined) return;
      const next = list.filter((item) => item !== handler);
      if (next.length === 0) listeners.delete(key);
      else listeners.set(key, next);
    },
    fire(type, event, capture) {
      const list = listeners.get(keyOf(type, capture)) ?? [];
      for (const handler of [...list]) handler(event);
    },
    count(type, capture) {
      return (listeners.get(keyOf(type, capture)) ?? []).length;
    },
  };
}

/** 假文档：事件总线 + createElement（只用于目标边框层）。 */
function makeDoc() {
  const bus = makeBus();
  return Object.assign(bus, {
    created: [],
    createElement(tag) {
      const node = {
        tagName: String(tag).toUpperCase(),
        className: '',
        style: {},
        parentNode: null,
        remove() {
          if (node.parentNode === null) return;
          const list = node.parentNode.children;
          const index = list.indexOf(node);
          if (index >= 0) list.splice(index, 1);
          node.parentNode = null;
        },
      };
      this.created.push(node);
      return node;
    },
  });
}

/** 造一个假画布与卡片节点；卡片矩形由 entries 决定（视口坐标）。 */
function makeCanvas(entries) {
  const rects = new Map(entries.map((entry) => [entry.key, entry]));
  const cards = [];
  const canvas = {
    children: [],
    dataset: {},
    edgeNodes: [],
    querySelectorAll(selector) {
      if (selector === '.dshSplitWs_graphCard') return cards;
      if (selector === '[data-edge-from]') return canvas.edgeNodes;
      return [];
    },
    closest(selector) {
      return selector === '.dshSplitWs_graphCanvas' ? canvas : null;
    },
    appendChild(node) {
      node.parentNode = canvas;
      canvas.children.push(node);
      return node;
    },
    removeChild(node) {
      const index = canvas.children.indexOf(node);
      if (index >= 0) canvas.children.splice(index, 1);
      if (node.parentNode === canvas) node.parentNode = null;
      return node;
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, right: 1000, bottom: 1000, width: 1000, height: 1000 };
    },
  };
  const add = (key, { staged = false, workspace = '', top, bottom }) => {
    const card = {
      dataset: { session: key, staged: staged ? 'true' : 'false', workspace },
      attrs: new Map(),
      style: {},
      setAttribute(name, value) { card.attrs.set(name, String(value)); },
      removeAttribute(name) { card.attrs.delete(name); },
      getBoundingClientRect() {
        const rect = rects.get(key);
        return {
          top: rect.top,
          bottom: rect.bottom,
          left: 0,
          right: 200,
          width: 200,
          height: rect.bottom - rect.top,
        };
      },
      closest(selector) {
        if (selector === '.dshSplitWs_graphCard') return card;
        if (selector === '.dshSplitWs_graphCanvas') return canvas;
        return null;
      },
    };
    cards.push(card);
    return card;
  };
  return { canvas, add };
}

/** 假 store：只实现拖动安装器用到的接口，并记录写入。 */
function makeStore(edges) {
  const snapshot = { edges, staged: new Set(), treeOrder: [], workspaceOrder: [] };
  const calls = { tree: [], workspace: [] };
  return {
    calls,
    getSnapshot: () => snapshot,
    setTreeOrder(order) {
      calls.tree.push(order.slice());
      snapshot.treeOrder = order.slice();
      return true;
    },
    setWorkspaceOrder(order) {
      calls.workspace.push(order.slice());
      snapshot.workspaceOrder = order.slice();
      return true;
    },
  };
}

function pointerEvent(target, x, y) {
  return {
    target,
    button: 0,
    isPrimary: true,
    pointerId: 1,
    clientX: x,
    clientY: y,
    preventDefault() {},
  };
}

function makeClickEvent(target) {
  const state = { prevented: 0, stopped: 0, immediate: 0 };
  return {
    target,
    preventDefault() { state.prevented += 1; },
    stopPropagation() { state.stopped += 1; },
    stopImmediatePropagation() { state.immediate += 1; },
    state,
  };
}

/** 目标边框层的辅助查询。 */
function framesOf(canvas) {
  return canvas.children.filter((node) => node.className === 'dshSplitWs_graphDropFrame');
}

/** 造一个假连线节点（SVG `<g>` 或 HTML 说明标签）。 */
function makeEdgeNode(from, to, svg = true) {
  const attrs = new Map([['data-edge-from', from], ['data-edge-to', to]]);
  const node = {
    namespaceURI: svg ? 'http://www.w3.org/2000/svg' : 'http://www.w3.org/1999/xhtml',
    tagName: svg ? 'g' : 'DIV',
    attrs,
    style: {},
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null;
    },
    setAttribute(name, value) {
      attrs.set(name, String(value));
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
  };
  return node;
}

// ───────────────────────── 三、拖动安装器（树） ─────────────────────────

{
  const doc = makeDoc();
  const win = makeBus();
  const store = makeStore([{ from: 'a', to: 'b' }]);
  const { canvas, add } = makeCanvas([
    { key: 'a', top: 0, bottom: 40 },
    { key: 'b', top: 50, bottom: 90 },
    { key: 'c', top: 100, bottom: 140 },
  ]);
  const cardA = add('a', { top: 0, bottom: 40 });
  const cardB = add('b', { top: 50, bottom: 90 });
  const cardC = add('c', { top: 100, bottom: 140 });
  const edgeAB = makeEdgeNode('a', 'b', true);
  const noteAB = makeEdgeNode('a', 'b', false);
  const edgeOutside = makeEdgeNode('c', 'z', true);
  canvas.edgeNodes.push(edgeAB, noteAB, edgeOutside);
  const dispose = reorder.installGraphReorder({ doc, win, store, graphModel: mods.graphModel });

  // 按下卡片 b（属于 a 这棵树）→ 移动越过阈值 → 目标应为 c 块
  doc.fire('pointerdown', pointerEvent(cardB, 100, 60));
  check('按下卡片只挂拖动监听，尚未写顺序、也没有边框层',
    store.calls.tree.length === 0 && win.count('pointermove') === 1 && framesOf(canvas).length === 0);
  win.fire('pointermove', pointerEvent(cardB, 100, 62));
  check('移动未超过阈值不算拖动（不写顺序、不虚化、不画目标边框）',
    store.calls.tree.length === 0 && cardB.attrs.get('data-reordering') === undefined
    && framesOf(canvas).length === 0);
  win.fire('pointermove', pointerEvent(cardB, 100, 130));
  check('拖动中不提前改顺序（松手才提交）', store.calls.tree.length === 0);
  check('被拖动的整棵树虚化（块内所有卡片都标 dragged）',
    cardA.attrs.get('data-reordering') === 'dragged'
    && cardB.attrs.get('data-reordering') === 'dragged'
    && cardC.attrs.get('data-reordering') === undefined,
    String(cardA.attrs.get('data-reordering')) + '/' + String(cardC.attrs.get('data-reordering')));
  check('被拖动的整棵树跟着指针平移（块内卡片位移相同）',
    cardA.style.transform === 'translate(0px, 70px)'
    && cardB.style.transform === 'translate(0px, 70px)'
    && cardC.style.transform === undefined,
    String(cardA.style.transform) + ' / ' + String(cardC.style.transform));
  check('被拖动树的内部连线与说明标签一起虚化并跟随平移（别的树的连线不动）',
    edgeAB.attrs.get('data-reordering') === 'dragged'
    && edgeAB.attrs.get('transform') === 'translate(0 70)'
    && noteAB.attrs.get('data-reordering') === 'dragged'
    && noteAB.style.transform === 'translate(0px, 70px)'
    && edgeOutside.attrs.get('data-reordering') === undefined
    && edgeOutside.attrs.get('transform') === undefined,
    JSON.stringify({
      edgeAB: [...edgeAB.attrs],
      noteAB: [...noteAB.attrs],
      outside: [...edgeOutside.attrs],
    }));
  check('目标块外面是一个整体边框（一个外框包住整块，不是逐卡描边）', (() => {
    const frames = framesOf(canvas);
    const frame = frames[0];
    return frames.length === 1
      && frame.style.display === 'block'
      && frame.style.top === '94px'
      && frame.style.height === '52px'
      && frame.style.left === '-6px'
      && frame.style.width === '212px';
  })(), JSON.stringify(framesOf(canvas).map((frame) => frame.style)));

  win.fire('pointerup', pointerEvent(cardB, 100, 130));
  check('松手在目标块下半部分：整棵树插到目标块后面',
    JSON.stringify(store.calls.tree.at(-1)) === JSON.stringify(['c', 'a'])
    && store.calls.tree.length === 1,
    JSON.stringify(store.calls.tree));
  check('松手后清理窗口监听、虚化、位移与目标边框（连线和说明也恢复）',
    win.count('pointermove') === 0
    && cardA.attrs.get('data-reordering') === undefined
    && cardB.attrs.get('data-reordering') === undefined
    && cardA.style.transform === ''
    && cardB.style.transform === ''
    && edgeAB.attrs.get('data-reordering') === undefined
    && edgeAB.attrs.get('transform') === undefined
    && noteAB.attrs.get('data-reordering') === undefined
    && noteAB.style.transform === ''
    && framesOf(canvas).length === 0
    && canvas.dataset.reordering === undefined);

  const suppressed = makeClickEvent(cardB);
  doc.fire('click', suppressed, true);
  check('松手后同一张卡片的 click 在捕获阶段被吞掉',
    suppressed.state.prevented === 1 && suppressed.state.immediate === 1,
    JSON.stringify(suppressed.state));
  const normal = makeClickEvent(cardA);
  doc.fire('click', normal, true);
  check('下一张卡片的正常 click 不受影响',
    normal.state.prevented === 0 && normal.state.immediate === 0,
    JSON.stringify(normal.state));

  dispose();
  check('卸载后移除文档委托监听',
    doc.count('pointerdown') === 0 && doc.count('click', true) === 0);
}

// ───────────────────────── 四、拖动安装器（待连线工作区分组） ─────────────────────────

{
  const doc = makeDoc();
  const win = makeBus();
  const store = makeStore([]);
  const { canvas, add } = makeCanvas([
    { key: 'x1', top: 0, bottom: 40 },
    { key: 'x2', top: 50, bottom: 90 },
    { key: 'y1', top: 100, bottom: 140 },
  ]);
  const x1 = add('x1', { staged: true, workspace: 'ws-a', top: 0, bottom: 40 });
  const x2 = add('x2', { staged: true, workspace: 'ws-a', top: 50, bottom: 90 });
  const y1 = add('y1', { staged: true, workspace: 'ws-b', top: 100, bottom: 140 });
  const dispose = reorder.installGraphReorder({ doc, win, store, graphModel: mods.graphModel });

  doc.fire('pointerdown', pointerEvent(x2, 100, 60));
  win.fire('pointermove', pointerEvent(x2, 100, 130));
  check('拖动待连线卡片：整个工作区分组虚化并跟着指针平移',
    x1.attrs.get('data-reordering') === 'dragged' && x2.attrs.get('data-reordering') === 'dragged'
    && y1.attrs.get('data-reordering') === undefined
    && x1.style.transform === 'translate(0px, 70px)'
    && x2.style.transform === 'translate(0px, 70px)',
    String(x1.attrs.get('data-reordering')) + ' / ' + String(x1.style.transform));
  check('目标工作区分组外面出现整体边框（不是逐卡描边）', (() => {
    const frames = framesOf(canvas);
    return frames.length === 1 && y1.attrs.get('data-reordering') === undefined
      && frames[0].style.top === '94px';
  })());
  check('拖动期间不写顺序', store.calls.workspace.length === 0 && store.calls.tree.length === 0);

  // 取消拖动：不提交顺序，清掉虚化与目标边框
  win.fire('pointercancel', {});
  check('取消拖动不改变顺序并清掉虚化、位移与边框',
    store.calls.workspace.length === 0
    && x1.attrs.get('data-reordering') === undefined
    && x2.attrs.get('data-reordering') === undefined
    && x1.style.transform === ''
    && x2.style.transform === ''
    && framesOf(canvas).length === 0);

  // 再拖一次并松手：整个工作区分组插到目标组后面
  doc.fire('pointerdown', pointerEvent(x2, 100, 60));
  win.fire('pointermove', pointerEvent(x2, 100, 130));
  win.fire('pointerup', pointerEvent(x2, 100, 130));
  check('松手后整个工作区分组按目标位置写入顺序',
    JSON.stringify(store.calls.workspace.at(-1)) === JSON.stringify(['ws-b', 'ws-a'])
    && store.calls.tree.length === 0,
    JSON.stringify(store.calls));
  check('松手后清掉虚化、位移与目标边框',
    x1.attrs.get('data-reordering') === undefined
    && x2.attrs.get('data-reordering') === undefined
    && x1.style.transform === ''
    && x2.style.transform === ''
    && framesOf(canvas).length === 0);
  dispose();
}

// ───────────────────────── 五、按钮/端口不启动拖动 ─────────────────────────

{
  const doc = makeDoc();
  const win = makeBus();
  const store = makeStore([]);
  const { canvas, add } = makeCanvas([{ key: 'z', top: 0, bottom: 40 }]);
  const card = add('z', { top: 0, bottom: 40 });
  const button = {
    closest(selector) {
      if (selector === '.dshSplitWs_graphCard') return card;
      if (selector === '.dshSplitWs_graphCanvas') return canvas;
      if (selector === 'button, a, input, textarea, select') return button;
      return null;
    },
  };
  const dispose = reorder.installGraphReorder({ doc, win, store, graphModel: mods.graphModel });
  doc.fire('pointerdown', pointerEvent(button, 100, 20));
  check('按在卡片内按钮/端口上不会启动拖动', win.count('pointermove') === 0);
  dispose();
}

report();
