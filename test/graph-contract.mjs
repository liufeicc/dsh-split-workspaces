/**
 * 「设计模式：委派图」的离线契约测试。
 *
 * 覆盖三层：
 *   1. **纯模型** —— 树的四条校验、分层布局、图 → 绑定的换算（全部可以在 Node 里直接喂）；
 *   2. **远端命名空间** —— `paneDispatch` 真的挂上去了、方法就那两个、codec 是 strict；
 *   3. **渲染** —— 顶部模式切换、卡片、箭头、删除回调，以及绑定同步真的发出了请求。
 *
 * 拖动本身（`pointermove` / `pointerup`）是浏览器行为，离线测试模拟不了；所以它依赖的
 * **判定**被抽成了 `resolveDrop` 这个纯函数，这里逐条喂 —— 视图那边只负责换算坐标。
 *
 * 跑法：`node test/graph-contract.mjs`
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ReactStub, loadBundle, createStubContext, mount, settle, findAll, byName } from './harness.mjs';
import { check, report, renderBoard } from './board.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const mod = await loadBundle(join(here, '..', 'client.js'), { react: ReactStub });
const mods = await mod.test.chunks;
const graph = mods.graphModel;

// ────────────────────────────── 一、纯模型 ──────────────────────────────

/** 造一条边，省得每次写全。 */
const edge = (from, to) => ({ from, to });

check('空图接受任何一条边', graph.validateEdge([], 'a', 'b').ok === true);
check('不许自己派给自己', (() => {
  const verdict = graph.validateEdge([], 'a', 'a');
  return verdict.ok === false && verdict.code === 'self';
})());
check('同一条边不许加两遍', (() => {
  const verdict = graph.validateEdge([edge('a', 'b')], 'a', 'b');
  return verdict.ok === false && verdict.code === 'duplicate';
})());
check('一个会话只能有一个上级（树，不是 DAG）', (() => {
  const verdict = graph.validateEdge([edge('a', 'c')], 'b', 'c');
  return verdict.ok === false && verdict.code === 'has-parent';
})());
check('同一个上级可以有两个孩子（A→B、A→C 都成立）',
  graph.validateEdge([edge('a', 'b')], 'a', 'c').ok === true);
/*
 * 反过来连 A→B 之后再加 B→A：既是环、也会让 A 多一个上级。**报环**而不是报
 * 「已有上级」—— 两条都成立时，环是更具体、更能解释「为什么不能这么连」的那条。
 */
check('直接反向成环被拒绝，且报的是环', (() => {
  const verdict = graph.validateEdge([edge('a', 'b')], 'b', 'a');
  return verdict.ok === false && verdict.code === 'cycle';
})());
check('绕一圈的环也被拒绝（A→B→C，再来 C→A）', (() => {
  const verdict = graph.validateEdge([edge('a', 'b'), edge('b', 'c')], 'c', 'a');
  return verdict.ok === false && verdict.code === 'cycle';
})());
check('多下级的链上成环同样被拒绝（A→B、A→C，再来 B→C 是「第二个上级」）', (() => {
  const verdict = graph.validateEdge([edge('a', 'b'), edge('a', 'c')], 'b', 'c');
  return verdict.ok === false && verdict.code === 'has-parent';
})());
check('hasPath 能沿多跳找到目标', graph.hasPath([edge('a', 'b'), edge('b', 'c')], 'a', 'c') === true);
check('hasPath 走不通时返回 false', graph.hasPath([edge('a', 'b')], 'b', 'a') === false);
check('hasPath 对空图不会误判', graph.hasPath([], 'a', 'b') === false);

// ── 分层布局 ──
const layout = graph.layoutGraph([edge('a', 'b'), edge('a', 'c')], ['a', 'b', 'c'], { cardW: 100, cardH: 50, gapX: 40, gapY: 10, pad: 5 });
const at = (key) => layout.items.find((item) => item.key === key);
check('三层各自落在一列上：根在左、孩子整体往右', at('b').depth === 1 && at('c').depth === 1 && at('a').depth === 0);
check('同层的孩子不会重叠', at('b').y !== at('c').y);
check('每条边都从左指向右（不会有箭头往回画）', at('b').x > at('a').x && at('c').x > at('a').x);
check('布局宽度按层数算，不是按节点数', layout.width === 5 * 2 + 100 * 2 + 40);
check('没有任何节点时布局不会产生负尺寸', (() => {
  const empty = graph.layoutGraph([], [], {});
  return empty.items.length === 0 && empty.width >= 0 && empty.height >= 0;
})());
check('链式结构按最长路径分层（浅节点不会跑到它下级右边）', (() => {
  const chain = graph.layoutGraph([edge('a', 'b'), edge('b', 'c')], ['a', 'b', 'c'], {});
  const depth = (key) => chain.items.find((item) => item.key === key).depth;
  return depth('a') < depth('b') && depth('b') < depth('c');
})());

// ── 多棵树：整块堆叠，不能穿插 ──
const forest = graph.layoutGraph(
  [edge('a', 'b'), edge('c', 'd')],
  ['a', 'b', 'c', 'd'],
  { cardW: 100, cardH: 50, gapX: 40, gapY: 10, pad: 5, treeGap: 30 },
);
const forestAt = (key) => forest.items.find((item) => item.key === key);
check('第二棵树整体排在第一棵树下面（整块堆叠）',
  forestAt('c').y === forestAt('a').y + 50 + 30 && forestAt('d').y === forestAt('c').y,
  JSON.stringify({ a: forestAt('a').y, c: forestAt('c').y, d: forestAt('d').y }));
check('第二棵树的根在第一棵树最底边之下，不会和它的子节点穿插',
  forestAt('c').y >= forestAt('b').y + 50 + 30,
  JSON.stringify({ b: forestAt('b').y, c: forestAt('c').y }));
check('两棵树各自保持根在左、子往右',
  forestAt('b').x > forestAt('a').x && forestAt('d').x === forestAt('b').x);
check('画布高度包住两棵树', forest.height === 5 * 2 + 50 + 30 + 50, String(forest.height));
const forestWide = graph.layoutGraph(
  [edge('a', 'b'), edge('a', 'c'), edge('d', 'e')],
  ['a', 'b', 'c', 'd', 'e'],
  { cardW: 100, cardH: 50, gapX: 40, gapY: 10, pad: 5, treeGap: 30 },
);
const wideAt = (key) => forestWide.items.find((item) => item.key === key);
check('块高度按这棵树最高的列算，第二棵树从它的底边之后开始',
  wideAt('d').y === 5 + (50 + 50 + 10) + 30,
  JSON.stringify({ d: wideAt('d').y }));

// ── 候选按工作区分组（左列花名册） ──
const rosterCards = [
  { key: 's-z', label: 'zeta', workspaceKey: 'ws-2', workspaceTitle: 'Beta' },
  { key: 's-a', label: 'alpha', workspaceKey: 'ws-1', workspaceTitle: 'alpha' },
  { key: 's-m', label: 'mid', workspaceKey: 'ws-1', workspaceTitle: 'alpha' },
  { key: 's-o', label: 'orphan', workspaceKey: '', workspaceTitle: '' },
  { key: 's-b', label: 'beta', workspaceKey: 'ws-3', workspaceTitle: 'Beta 2' },
];
const roster = graph.groupSessionsByWorkspace(rosterCards, { unknownLabel: '未归属' });
check('候选按工作区分组，同一工作区只出现一个组', roster.length === 4, String(roster.length));
check('组按工作区名排序（大小写不敏感）',
  roster.map((group) => group.label).join(',') === 'alpha,Beta,Beta 2,未归属',
  roster.map((group) => group.label).join(','));
check('组内按会话名排序', roster[0].items.join(',') === 's-a,s-m', roster[0].items.join(','));
check('未归属工作区的会话固定排在最后', roster[roster.length - 1].key === '', roster[roster.length - 1].key);

/*
 * 空工作区也要成组：任务分派左侧每个工作区行右侧都有「创建会话 / 创建员工」，
 * 如果空工作区整组消失，用户就没有地方建第一张卡片。
 */
const rosterWithEmpty = graph.groupSessionsByWorkspace(rosterCards, {
  unknownLabel: '未归属',
  workspaces: [
    { workspaceId: 'ws-2', title: 'Beta' },
    { workspaceId: 'ws-4', title: 'Empty place' },
    { workspaceId: 'ws-1', title: 'alpha' },
  ],
});
const emptyGroup = rosterWithEmpty.find((group) => group.key === 'ws-4');
check('没有会话的工作区也补成一组（items 为空）',
  emptyGroup !== undefined && emptyGroup.items.length === 0 && emptyGroup.label === 'Empty place',
  JSON.stringify(emptyGroup));
check('补空组不会重复追加已有工作区', rosterWithEmpty.length === 5, String(rosterWithEmpty.length));

const stagedLayout = graph.layoutGraphWithStaged(
  [edge('a', 'b')],
  ['a', 'b'],
  ['x', 'y'],
  { cardW: 100, cardH: 50, gapX: 40, gapY: 10, pad: 5 },
);
const stagedItem = (key) => stagedLayout.items.find((item) => item.key === key);
check('待连线卡片在画布左列，树整体右移一列',
  stagedItem('x').x === 5 && stagedItem('a').x === 5 + 100 + 40,
  'x=' + String(stagedItem('x').x) + ' a=' + String(stagedItem('a').x));
check('待连线卡片按拖入顺序垂直排列，互相不重叠',
  stagedItem('x').y === 5 && stagedItem('y').y === 5 + 50 + 10,
  'x.y=' + String(stagedItem('x').y) + ' y.y=' + String(stagedItem('y').y));
check('待连线卡片带 staged 标记，树节点没有',
  stagedItem('x').staged === true && stagedItem('a').staged === undefined);
check('画布高度取两列中较高的一列', stagedLayout.height === 5 + 50 + 10 + 50 + 5,
  String(stagedLayout.height));
check('只有待连线卡片时只剩左列，不留树列空白', (() => {
  const only = graph.layoutGraphWithStaged([], [], ['x'], { cardW: 100, cardH: 50, pad: 5 });
  return only.width === 5 * 2 + 100 && only.items.length === 1 && only.items[0].staged === true;
})());
check('待连线表里混入已连接的会话时不会重复画同一个节点', (() => {
  const dedup = graph.layoutGraphWithStaged([edge('a', 'b')], ['a', 'b'], ['a', 'c'], {});
  return dedup.items.filter((item) => item.key === 'a').length === 1;
})());
check('没有待连线卡片时布局与原来的树布局完全一致', (() => {
  const plain = graph.layoutGraph([edge('a', 'b')], ['a', 'b'], {});
  const withStaged = graph.layoutGraphWithStaged([edge('a', 'b')], ['a', 'b'], [], {});
  return JSON.stringify(plain.items) === JSON.stringify(withStaged.items)
    && plain.width === withStaged.width
    && plain.height === withStaged.height;
})());

// ── 画布卡片排序：不跟 updatedAt 走；待连线按工作区分组 ──
{
  /*
   * 回归背景：任务分派画布的卡片列表原先按会话 updatedAt 倒序，用户在任一
   * 会话里说一句话，那张卡片（以及它所在的树）就跳到顶部。现在改为稳定的
   * 「工作区 → 显示名」顺序；待连线列按工作区分组、组内保持拖入顺序。
   */
  const plan = mods.viewPlan;
  const model = mods.model;
  const items = [
    { workspaceId: 'ws-a', title: 'Alpha', path: '/tmp/alpha', sessionIds: ['s-a', 's-b'] },
    { workspaceId: 'ws-b', title: 'Beta', path: '/tmp/beta', sessionIds: ['s-c', 's-d'] },
  ];
  const summary = (id, label, workspaceId, updatedAt) => ({
    id,
    displayTitle: label,
    title: label,
    blank: false,
    origin: 'user',
    updatedAt,
    cwd: workspaceId === 'ws-a' ? '/tmp/alpha' : '/tmp/beta',
  });
  const build = (updatedAt, edges, stagedIds, orders = {}) => {
    const sessionState = {
      phase: 'ready',
      ids: ['s-b', 's-a', 's-d', 's-c'],
      byId: {
        's-a': summary('s-a', 'A', 'ws-a', updatedAt.a),
        's-b': summary('s-b', 'B', 'ws-a', updatedAt.b),
        's-c': summary('s-c', 'C', 'ws-b', updatedAt.c),
        's-d': summary('s-d', 'D', 'ws-b', updatedAt.d),
      },
    };
    const stagedSessions = new Set(stagedIds);
    const cards = plan.buildGraphCards({
      panes: [],
      panePlan: new Map(),
      items,
      sessionState,
      archivedSessionIds: [],
      targetIds: new Set(),
      targetState: { ids: [], byId: {} },
      stagedSessions,
      t: (key) => key,
      model,
    });
    const layout = plan.buildGraphLayout({
      edges,
      graphCards: cards,
      graphModel: graph,
      stagedSessions,
      treeOrder: orders.treeOrder,
      workspaceOrder: orders.workspaceOrder,
    });
    return { cards, layout };
  };
  const stagedItems = new Set(['s-c', 's-a', 's-d', 's-b']);
  const before = build({ a: 1, b: 2, c: 3, d: 4 }, [], stagedItems);
  const after = build({ a: 999, b: 2, c: 3, d: 4 }, [], stagedItems);
  check('任务分派卡片顺序不跟 updatedAt 走（按工作区 + 显示名稳定排）',
    before.cards.map((card) => card.key).join(',') === 's-a,s-b,s-c,s-d',
    before.cards.map((card) => card.key).join(','));
  const stagedOrder = (result) => result.layout.items
    .filter((item) => item.staged === true)
    .sort((left, right) => left.y - right.y)
    .map((item) => item.key);
  check('待连线卡片按工作区分组（同工作区排在一起），不受最新输入影响',
    JSON.stringify(stagedOrder(before)) === JSON.stringify(['s-a', 's-b', 's-c', 's-d'])
    && JSON.stringify(stagedOrder(after)) === JSON.stringify(['s-a', 's-b', 's-c', 's-d']),
    'before=' + JSON.stringify(stagedOrder(before)) + ' after=' + JSON.stringify(stagedOrder(after)));
  check('最近有用户输入的会话不会把待连线卡片顶到顶部',
    JSON.stringify(before.layout.items) === JSON.stringify(after.layout.items),
    JSON.stringify(after.layout.items));

  const treeEdges = [edge('s-a', 's-b'), edge('s-c', 's-d')];
  const treeBefore = build({ a: 1, b: 2, c: 3, d: 4 }, treeEdges, []);
  const treeAfter = build({ a: 1, b: 2, c: 999, d: 4 }, treeEdges, []);
  const itemOf = (result, key) => result.layout.items.find((item) => item.key === key);
  check('两棵树按工作区/显示名稳定排列，后输入的另一棵树不会跑到顶部',
    itemOf(treeBefore, 's-a').y <= itemOf(treeBefore, 's-c').y
    && itemOf(treeAfter, 's-a').y <= itemOf(treeAfter, 's-c').y
    && itemOf(treeBefore, 's-a').y === itemOf(treeAfter, 's-a').y,
    'before a=' + String(itemOf(treeBefore, 's-a')?.y) + ' c=' + String(itemOf(treeBefore, 's-c')?.y)
      + ' after a=' + String(itemOf(treeAfter, 's-a')?.y) + ' c=' + String(itemOf(treeAfter, 's-c')?.y));
  check('树布局整体不随 updatedAt 变化',
    JSON.stringify(treeBefore.layout.items) === JSON.stringify(treeAfter.layout.items),
    JSON.stringify(treeAfter.layout.items));

  /*
   * 手动拖动顺序：`treeOrder` 决定树块从上到下的顺序，`workspaceOrder` 决定
   * 待连线列里工作区分组的顺序；没列出来的仍按稳定默认顺序排。
   */
  const manualStaged = build({ a: 1, b: 2, c: 3, d: 4 }, [], stagedItems,
    { workspaceOrder: ['ws-b', 'ws-a'] });
  check('拖动后的 workspaceOrder 决定待连线工作区分组顺序',
    JSON.stringify(stagedOrder(manualStaged)) === JSON.stringify(['s-c', 's-d', 's-a', 's-b']),
    JSON.stringify(stagedOrder(manualStaged)));
  const manualTree = build({ a: 1, b: 2, c: 3, d: 4 }, treeEdges, [], { treeOrder: ['s-c', 's-a'] });
  check('拖动后的 treeOrder 决定树块上下顺序',
    itemOf(manualTree, 's-c').y < itemOf(manualTree, 's-a').y,
    'a=' + String(itemOf(manualTree, 's-a')?.y) + ' c=' + String(itemOf(manualTree, 's-c')?.y));
  check('树根助手：沿上级找到根，且对环有兜底',
    graph.treeRootOf([edge('a', 'b'), edge('b', 'c')], 'c') === 'a'
    && graph.treeRootOf([], 'x') === 'x'
    && typeof graph.treeRootOf([edge('a', 'b'), edge('b', 'a')], 'a') === 'string',
    String(graph.treeRootOf([edge('a', 'b'), edge('b', 'c')], 'c')));
}

// ── 落点判定 ──
check('松手落在卡片上就算命中', (() => {
  const resolved = graph.resolveDrop([], layout, 'a', { x: at('b').x + 2, y: at('b').y + 2 });
  return resolved.over === 'b' && resolved.verdict.ok === true;
})());
check('松手落在空白处什么都不做', graph.resolveDrop([], layout, 'a', { x: -100, y: -100 }).over === null);
check('松手落回自己身上不算一条边', graph.resolveDrop([], layout, 'a', { x: at('a').x + 1, y: at('a').y + 1 }).over === null);

// ── 拖拽边缘自动滚动 ──
{
  const rect = { left: 100, top: 50, right: 500, bottom: 450 };
  const mid = graph.edgeScrollVelocity(rect, { x: 300, y: 250 });
  check('指针在画布中间时不自动滚动', mid.dx === 0 && mid.dy === 0, JSON.stringify(mid));
  const top = graph.edgeScrollVelocity(rect, { x: 300, y: 55 });
  check('靠近上边缘时向上滚', top.dy < 0 && top.dx === 0, JSON.stringify(top));
  const bottom = graph.edgeScrollVelocity(rect, { x: 300, y: 445 });
  check('靠近下边缘时向下滚', bottom.dy > 0 && bottom.dx === 0, JSON.stringify(bottom));
  const left = graph.edgeScrollVelocity(rect, { x: 105, y: 250 });
  const right = graph.edgeScrollVelocity(rect, { x: 495, y: 250 });
  check('左右边缘各自向对应方向滚', left.dx < 0 && right.dx > 0, JSON.stringify({ left, right }));
  const corner = graph.edgeScrollVelocity(rect, { x: 102, y: 52 });
  check('角落同时滚两个轴', corner.dx < 0 && corner.dy < 0, JSON.stringify(corner));
  const clamped = graph.edgeScrollVelocity(rect, { x: 300, y: -1000 });
  check('指针拖到视口外时速度封顶', clamped.dy === -14, JSON.stringify(clamped));
  const near = graph.edgeScrollVelocity(rect, { x: 300, y: rect.top + 1 }, { edge: 64, max: 14 }).dy;
  const far = graph.edgeScrollVelocity(rect, { x: 300, y: rect.top + 63 }, { edge: 64, max: 14 }).dy;
  check('越靠近边缘滚得越快', Math.abs(near) > Math.abs(far), String(near) + ' vs ' + String(far));
  check('视口尺寸为 0 时不会产生 NaN/Infinity', (() => {
    const value = graph.edgeScrollVelocity({ left: 0, top: 0, right: 0, bottom: 0 }, { x: 0, y: 0 });
    return Number.isFinite(value.dx) && Number.isFinite(value.dy);
  })());
}

// ── 图 → 绑定 ──
const describe = (map) => (key) => map[key] ?? null;
const bindings = graph.bindingsFromEdges(
  [edge('s-a', 's-b'), edge('s-a', 's-c'), edge('s-b', 's-c')],
  describe({ 's-a': { label: 'A 会话' }, 's-b': { label: 'B 会话' }, 's-c': { label: 'C 会话' } }),
);
check('一个上级的两个目标合并到同一条绑定里', bindings.get('s-a').targets.length === 2);
check('绑定里的目标就是会话 id（边两端本来就是会话）', bindings.get('s-a').targets.every((item) => item.id.startsWith('s-')));
check('下级也能自己派出去（B→C 成立）', bindings.get('s-b').targets.some((item) => item.id === 's-c'));
check('某一端已不在会话册里时那条边不产生绑定', graph.bindingsFromEdges(
  [edge('s-a', 's-gone')],
  describe({ 's-a': { label: 'A' } }),
).size === 0);
check('指向自己的边不产生绑定', graph.bindingsFromEdges(
  [edge('s-a', 's-a')],
  describe({ 's-a': { label: 'A' } }),
).size === 0);
check('同一个目标只记一次', (() => {
  const map = graph.bindingsFromEdges(
    [edge('s-a', 's-b'), edge('s-a', 's-b')],
    describe({ 's-a': { label: 'A' }, 's-b': { label: 'B' } }),
  );
  return map.get('s-a').targets.length === 1;
})());
check('绑定表带上派出方自己的显示名（Host 报错要点名它）',
  bindings.get('s-a').label === 'A 会话', bindings.get('s-a').label);
check('能从绑定表反推出边（刷新后恢复箭头靠它）', (() => {
  const map = new Map([
    ['s-a', { label: 'A', targets: [{ id: 's-b', label: 'B' }, { id: 's-c', label: 'C' }] }],
    ['s-b', { label: 'B', targets: [{ id: 's-c', label: 'C' }] }],
  ]);
  const edges = graph.edgesFromBindings(map);
  return edges.length === 3
    && edges.some((edge) => edge.from === 's-a' && edge.to === 's-b')
    && edges.some((edge) => edge.from === 's-b' && edge.to === 's-c');
})());
check('空绑定表反推出空图', graph.edgesFromBindings(new Map()).length === 0);

check('边的说明会随绑定一起送给 Host', (() => {
  const map = graph.bindingsFromEdges(
    [{ from: 's-a', to: 's-b', note: '专做逆向' }],
    describe({ 's-a': { label: 'A' }, 's-b': { label: 'B' } }),
  );
  return map.get('s-a').targets[0].note === '专做逆向';
})());
check('反向还原时说明也一起回来', (() => {
  const edges = graph.edgesFromBindings(new Map([['s-a', { label: 'A', targets: [{ id: 's-b', label: 'B', note: '专做逆向' }] }]]));
  return edges.length === 1 && edges[0].note === '专做逆向';
})());

// ── 两个 store ──
const graphStore = graph.createGraphStore();
graphStore.addEdge('a', 'b');
graphStore.addEdge('a', 'b');
check('重复加边不会产生第二条', graphStore.getSnapshot().edges.length === 1);
graphStore.addEdge('a', 'c');
check('edgesFrom 只返回这个窗格自己派出去的', graphStore.edgesFrom('a').length === 2 && graphStore.edgesFrom('b').length === 0);
graphStore.setNote('a', 'c', '只做测试');
check('setNote 能写进说明', graphStore.getSnapshot().edges.find((edge) => edge.to === 'c').note === '只做测试');
graphStore.setNote('a', 'c', '   ');
check('setNote 传空白等于清掉说明', graphStore.getSnapshot().edges.find((edge) => edge.to === 'c').note === undefined);
graphStore.setNote('a', 'c', '专做逆向分析');
graphStore.removeSession('b');
check('会话被删除时清掉它牵涉的边（不留悬空边）',
  graphStore.getSnapshot().edges.length === 1 && graphStore.getSnapshot().edges[0].to === 'c');
graphStore.setEdges([edge('x', 'y'), edge('x', 'x'), { from: 1, to: 2 }, edge('x', 'y')]);
check('整批替换会丢掉非法项与重复项', (() => {
  const edges = graphStore.getSnapshot().edges;
  return edges.length === 1 && edges[0].from === 'x' && edges[0].to === 'y';
})());

/*
 * 待连线集合（staged）住在 graphStore 里：主面板切走再切回时组件会卸载重挂，
 * 放在组件 state 里会丢。这里覆盖它的增删、清洗、以及与边/删除会话的互不影响。
 */
check('图 store 快照默认带空的待连线集合',
  graphStore.getSnapshot().staged instanceof Set && graphStore.getSnapshot().staged.size === 0);
check('stageSession 把一个会话放进待连线集合',
  graphStore.stageSession('t-1') === true && graphStore.getSnapshot().staged.has('t-1'));
const stagedAfterAdd = graphStore.getSnapshot();
check('重复 stage 返回 false 且快照不变',
  graphStore.stageSession('t-1') === false && graphStore.getSnapshot() === stagedAfterAdd);
check('stageSession 忽略非法 id',
  graphStore.stageSession('') === false && graphStore.stageSession(null) === false);
check('unstageSession 把会话移出待连线集合',
  graphStore.unstageSession('t-1') === true && graphStore.getSnapshot().staged.has('t-1') === false);
check('unstageSession 对不存在的 id 返回 false', graphStore.unstageSession('nope') === false);
graphStore.setStaged(['t-1', 't-1', '', null, 42, 't-2']);
check('setStaged 清洗坏值并去重', (() => {
  const staged = graphStore.getSnapshot().staged;
  return staged.size === 2 && staged.has('t-1') && staged.has('t-2');
})());
graphStore.addEdge('t-1', 't-2');
check('加边不会清掉待连线集合',
  graphStore.getSnapshot().staged.has('t-1') && graphStore.getSnapshot().staged.has('t-2'));
graphStore.removeSession('t-2');
check('删除会话时待连线集合也一起清掉',
  graphStore.getSnapshot().staged.has('t-2') === false && graphStore.getSnapshot().staged.has('t-1') === true);
graphStore.setEdges([]);
check('整批替换边不会清掉待连线集合', graphStore.getSnapshot().staged.has('t-1'));
graphStore.setTreeOrder(['t-2', 't-1', 't-2', '', null, 't-3']);
check('setTreeOrder 清洗坏值并去重',
  JSON.stringify(graphStore.getSnapshot().treeOrder) === JSON.stringify(['t-2', 't-1', 't-3']),
  JSON.stringify(graphStore.getSnapshot().treeOrder));
check('setTreeOrder 顺序没变时不发布新快照', (() => {
  const before = graphStore.getSnapshot();
  return graphStore.setTreeOrder(['t-2', 't-1', 't-3']) === false && graphStore.getSnapshot() === before;
})());
graphStore.setWorkspaceOrder(['ws-b', '', 'ws-b', 7, 'ws-a']);
check('setWorkspaceOrder 允许空串（未归属工作区）并去重',
  JSON.stringify(graphStore.getSnapshot().workspaceOrder) === JSON.stringify(['ws-b', '', 'ws-a']),
  JSON.stringify(graphStore.getSnapshot().workspaceOrder));
check('setWorkspaceOrder 顺序没变时不发布新快照', (() => {
  const before = graphStore.getSnapshot();
  return graphStore.setWorkspaceOrder(['ws-b', '', 'ws-a']) === false && graphStore.getSnapshot() === before;
})());
graphStore.removeSession('t-1');
check('删除会话时树顺序里的旧根也清掉',
  JSON.stringify(graphStore.getSnapshot().treeOrder) === JSON.stringify(['t-2', 't-3']),
  JSON.stringify(graphStore.getSnapshot().treeOrder));

const modeStore = graph.createViewModeStore();
check('面板默认是平铺模式', modeStore.getSnapshot().mode === graph.MODE_TILES);
modeStore.setMode('nonsense');
check('非法的模式值被忽略，不会把面板弄成空白', modeStore.getSnapshot().mode === graph.MODE_TILES);
modeStore.setMode(graph.MODE_GRAPH);
check('可以切到设计模式', modeStore.getSnapshot().mode === graph.MODE_GRAPH);

// ─────────────────── 二、远端命名空间与绑定同步 ───────────────────

const stubForRemote = createStubContext({ presets: [] });
await mod.apply(stubForRemote.ctx);
await settle();
const mounted = stubForRemote.mounted ?? [];
check('插件把 paneDispatch 命名空间挂到了远端网关上', mounted.length === 1 && mounted[0].package === '@local/dsh-split-workspaces', JSON.stringify(mounted.map((item) => item.package)));
const descriptors = mounted.length === 0 ? [] : mounted[0].descriptors;
check('命名空间暴露绑定、视觉、目标墙、会议、便签、活动、布局、自动加速、说话状态与完整问答三十六个方法',
  descriptors.map((item) => item.method).sort().join(',') === 'addGoalPhase,addGoalTask,addNote,addTarget,cancelMeeting,checkMeetingParticipants,continueMeeting,finishMeeting,forgetMeeting,list,listMeetings,listNotes,listTargets,pullVisual,readAccelerate,readActivity,readGoalWall,readLatestTurn,readLayout,readMeeting,readStates,readTalkers,readWorkNotes,removeNote,removeTarget,removeWorkNote,sayMeeting,set,setAutoContinue,setTalker,setWorkNote,startMeeting,updateNote,writeAccelerate,writeGoalWall,writeLayout',
  descriptors.map((item) => item.method).join(','));
check('每个输入 codec 都是 strict（网关的硬要求）', descriptors.every((item) => item.parameters.every((param) => param.codec.mode === 'strict')));
check('每个 strict codec 都带 create() schema 工厂（注册表的硬要求）',
  descriptors.every((item) => item.parameters.every((param) => typeof param.codec.create === 'function')));

/** 假的远端命名空间：记下每次 set 的载荷，也可以让它失败。 */
function fakeService({ fail = false } = {}) {
  const calls = [];
  return {
    calls,
    async list() { return { ok: true, value: { targets: [] } }; },
    async set(request) {
      calls.push(request);
      if (fail) return { ok: false, error: { code: 'gateway/internal', message: 'boom' } };
      return { ok: true, value: { ok: true, count: request.targets.length } };
    },
  };
}

const syncService = fakeService();
const sync = mods.dispatch.createDispatchSync(() => syncService, mods.shared.waitForService);
await sync.load();
await sync.sync(new Map([['s-a', [{ id: 's-b', label: 'B' }]]]));
check('绑定表被推给宿主', syncService.calls.length === 1 && syncService.calls[0].owner === 's-a');
check('推的是完整目标集合（不做增量语义）', syncService.calls[0].targets.length === 1);

const before = syncService.calls.length;
await sync.sync(new Map([['s-a', [{ id: 's-b', label: 'B' }]]]));
check('没有变化就一个请求都不发', syncService.calls.length === before);

// 只改说明、不改目标，也必须推上去
await sync.sync(new Map([['s-a', { label: 'A', targets: [{ id: 's-b', label: 'B', note: '专做逆向' }] }]]));
check('只改说明也会推送（否则分工说明永远到不了 Host）',
  syncService.calls.length === before + 1
  && syncService.calls[syncService.calls.length - 1].targets[0].note === '专做逆向',
  JSON.stringify(syncService.calls[syncService.calls.length - 1]));

await sync.sync(new Map());
check('删光目标后会发一次空集合（否则宿主那边删不掉）', (() => {
  const last = syncService.calls[syncService.calls.length - 1];
  return last.owner === 's-a' && last.targets.length === 0;
})());

{
  /*
   * 队列抗异常：`queue = queue.then(fn)` 只要抛过一次，整条链就永久 rejected，
   * 之后画箭头全都不生效且没有任何报错。
   *
   * 注意「取服务抛异常」必须发生在**首次读取之后** —— 读取之前抛会让同步器一直停在
   * 未就绪状态（这是有意的，见上面那条用例），根本走不到队列。
   */
  let broken = false;
  const healthy = fakeService();
  const flaky = mods.dispatch.createDispatchSync(() => {
    if (broken) throw new Error('boom');
    return healthy;
  }, mods.shared.waitForService);
  await flaky.load();
  broken = true;
  const failedOnce = await flaky.sync(new Map([['s-a', { label: 'A', targets: [{ id: 's-b', label: 'B' }] }]]));
  check('取服务抛异常时如实报告失败', failedOnce.ok === false && typeof failedOnce.error === 'string');
  broken = false;
  const recovered = await flaky.sync(new Map([['s-a', { label: 'A', targets: [{ id: 's-b', label: 'B' }] }]]));
  check('一次异常不会毒化队列，后续同步照常进行', recovered.ok === true && healthy.calls.length === 1);
}

const failService = fakeService({ fail: true });
const failing = mods.dispatch.createDispatchSync(() => failService, mods.shared.waitForService);
await failing.load();
const failed = await failing.sync(new Map([['s-a', [{ id: 's-b', label: 'B' }]]]));
check('写入失败会如实报告，而不是假装成功', failed.ok === false && typeof failed.error === 'string');
check('写入失败时界面状态变成 error', failing.getSnapshot().status === 'error');

{
  /*
   * 真机踩过：远端命名空间是异步挂载的，主面板挂载时读得太早会拿到「没挂上」，
   * 于是刷新页面后箭头全没了（Host 磁盘上明明存着）。`load()` 现在会等一会儿。
   */
  let mounted = false;
  setTimeout(() => { mounted = true; }, 120);
  const late = fakeService();
  const waiting = mods.dispatch.createDispatchSync(() => (mounted ? late : undefined), mods.shared.waitForService);
  const loaded = await waiting.load();
  check('命名空间晚一点挂上也能读到（刷新后恢复箭头的前提）', loaded instanceof Map);
  check('等到了就正常置为 ready', waiting.getSnapshot().status === 'ready');
}

{
  // 等不到时不许假装就绪 —— 假装就绪会让「推空表把存好的树清掉」变成可能。
  const never = mods.dispatch.createDispatchSync(() => undefined, mods.shared.waitForService);
  const loaded = await never.load();
  check('始终等不到时返回 undefined，不谎报成功', loaded === undefined);
  check('始终等不到时状态是 unavailable，且没有置成 ready',
    never.getSnapshot().status === 'unavailable');
  const deferred = await never.sync(new Map([['s-a', { label: 'A', targets: [{ id: 's-b', label: 'B' }] }]]));
  check('未就绪时同步只记期望、不发送', deferred.deferred === true);
}

const noService = mods.dispatch.createDispatchSync(() => undefined, mods.shared.waitForService);
await noService.load();
check('Host 半边没加载时记为 unavailable，而不是 error（静默降级）', noService.getSnapshot().status === 'unavailable');

{
  /*
   * 会话被删除后，图里残留的边/待连线要被识别成失效会话：否则 brokenEdgeOwners
   * 会一直跳过发起方，Host 上的旧绑定不更新，派单才报 session not found。
   * 新目标给 10 秒宽限，避免会话表晚到把它误删。
   */
  const now = 200000;
  const stale = mods.viewPlan.findStaleGraphSessions({
    edges: [
      { from: 'alive-a', to: 'alive-b' },
      { from: 'alive-a', to: 'dead-edge' },
    ],
    stagedSessions: new Set(['staged-alive', 'staged-dead', 'fresh-target', 'old-target-missing']),
    treeOrder: ['tree-alive', 'tree-dead'],
    sessionState: {
      byId: {
        'alive-a': {}, 'alive-b': {}, 'staged-alive': {}, 'tree-alive': {},
        'fresh-target': {}, 'old-target-exists': {},
      },
    },
    targetIds: new Set(['fresh-target', 'old-target-missing', 'old-target-exists']),
    targetState: {
      byId: {
        'fresh-target': { createdAt: now - 1000 },
        'old-target-missing': { createdAt: now - 20000 },
        'old-target-exists': { createdAt: now - 20000 },
      },
    },
    now,
  });
  check('失效会话识别：删除的边端点、待连线、树顺序与过期目标',
    stale.includes('dead-edge')
    && stale.includes('staged-dead')
    && stale.includes('tree-dead')
    && stale.includes('old-target-missing')
    && !stale.includes('alive-a')
    && !stale.includes('alive-b')
    && !stale.includes('staged-alive')
    && !stale.includes('tree-alive')
    && !stale.includes('fresh-target')
    && !stale.includes('old-target-exists'),
    JSON.stringify(stale));
}

{
  /*
   * 说话卡片只在会话「运行中 → 空闲」时才触发自动打开；首次挂载本来空闲的不触发。
   */
  const previous = new Map([['s-a', true], ['s-b', true], ['s-c', false]]);
  const sessionState = {
    ids: ['s-a', 's-b', 's-c', 's-d'],
    byId: {
      's-a': { running: false },
      's-b': { running: true },
      's-c': { running: false },
      's-d': { running: false },
    },
  };
  const talkers = new Set(['s-a', 's-b', 's-c', 's-d']);
  const result = mods.viewPlan.talkerCompletions(previous, sessionState, talkers);
  check('说话卡片只在运行结束且处于说话状态时触发',
    JSON.stringify(result.finished) === JSON.stringify(['s-a'])
      && result.next.get('s-a') === false && result.next.get('s-b') === true
      && result.next.get('s-d') === false,
    JSON.stringify({ finished: result.finished, next: [...result.next] }));
  const muted = mods.viewPlan.talkerCompletions(previous, sessionState, new Set());
  check('闭嘴卡片即使回答完成也不触发', muted.finished.length === 0, JSON.stringify(muted.finished));
}

{
  /*
   * 回归：useDispatchWiring 的同步 effect 必须能读到 edgesEdited。
   * Host 原来有绑定、用户主动删到空表时要把空绑定推上去；早期版本漏传 edgesEdited，
   * 这个分支会直接抛 ReferenceError。
   */
  const calls = [];
  let hook;
  function Probe(props) {
    hook = mods.viewDispatch.useDispatchWiring(props);
    return null;
  }
  const edgesEdited = { current: false };
  const base = {
    fx: null,
    paneActions: {
      loadDispatch: () => Promise.resolve(null),
      pullDispatchVisual: async () => ({ ok: false, events: [], latest: 0 }),
    },
    panes: [],
    panePlan: new Map(),
    graphStore: { getSnapshot: () => ({ edges: [] }) },
    graphModel: { edgesFromBindings: () => [], MODE_GRAPH: 'graph' },
    savedGraphOwned: { current: true },
    hostBindingCount: { current: 1 },
    graphActions: { syncBindings: (bindings) => { calls.push(bindings); } },
    bindings: [],
    rosterReady: true,
    graphReady: true,
    edgesCount: 0,
    edgesEdited,
    brokenEdgeOwners: new Set(),
    mode: 'tiles',
    floatingPanes: [],
    setFloatingPanes: () => {},
    graphCards: [],
    setGraphReadyForSave: () => {},
  };
  ReactStub.effectsEnabled = true;
  try {
    const dom = mount(Probe, base);
    await settle();
    check('空表不是用户删出来的：首次同步被闸住', calls.length === 0, JSON.stringify(calls));
    edgesEdited.current = true;
    dom.updateProps({ ...base, bindings: [] });
    await settle();
    check('用户删掉最后一条边：空绑定能推给 Host 且不抛错',
      calls.length === 1 && calls[0].length === 0,
      JSON.stringify(calls));
  } finally {
    ReactStub.effectsEnabled = false;
  }
}

report();
