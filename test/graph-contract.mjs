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
check('命名空间暴露绑定、视觉、卡片状态、目标记录、工作说明、便签、活动、实时面板与布局十九个方法',
  descriptors.map((item) => item.method).sort().join(',') === 'addNote,addTarget,list,listNotes,listTargets,pullVisual,readActivity,readCardStates,readLayout,readSessionContent,readStates,readWorkNotes,removeNote,removeTarget,removeWorkNote,set,setWorkNote,updateNote,writeLayout',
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
const sync = mods.dispatch.createDispatchSync(() => syncService);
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
  });
  await flaky.load();
  broken = true;
  const failedOnce = await flaky.sync(new Map([['s-a', { label: 'A', targets: [{ id: 's-b', label: 'B' }] }]]));
  check('取服务抛异常时如实报告失败', failedOnce.ok === false && typeof failedOnce.error === 'string');
  broken = false;
  const recovered = await flaky.sync(new Map([['s-a', { label: 'A', targets: [{ id: 's-b', label: 'B' }] }]]));
  check('一次异常不会毒化队列，后续同步照常进行', recovered.ok === true && healthy.calls.length === 1);
}

const failService = fakeService({ fail: true });
const failing = mods.dispatch.createDispatchSync(() => failService);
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
  const waiting = mods.dispatch.createDispatchSync(() => (mounted ? late : undefined));
  const loaded = await waiting.load();
  check('命名空间晚一点挂上也能读到（刷新后恢复箭头的前提）', loaded instanceof Map);
  check('等到了就正常置为 ready', waiting.getSnapshot().status === 'ready');
}

{
  // 等不到时不许假装就绪 —— 假装就绪会让「推空表把存好的树清掉」变成可能。
  const never = mods.dispatch.createDispatchSync(() => undefined);
  const loaded = await never.load();
  check('始终等不到时返回 undefined，不谎报成功', loaded === undefined);
  check('始终等不到时状态是 unavailable，且没有置成 ready',
    never.getSnapshot().status === 'unavailable');
  const deferred = await never.sync(new Map([['s-a', { label: 'A', targets: [{ id: 's-b', label: 'B' }] }]]));
  check('未就绪时同步只记期望、不发送', deferred.deferred === true);
}

const noService = mods.dispatch.createDispatchSync(() => undefined);
await noService.load();
check('Host 半边没加载时记为 unavailable，而不是 error（静默降级）', noService.getSnapshot().status === 'unavailable');

// ────────────────────────────── 三、渲染 ──────────────────────────────

const board = await renderBoard(mod, {});
const injected = board.stub.registered.find((definition) => definition.name === 'main').inject();

/** 从当前棋盘渲染树里找设计画布元素。 */
function graphBoardOf(tree) {
  const node = findAll(tree, byName('GraphBoard'))[0];
  return node === undefined ? undefined : mount(node.type, node.props);
}

const tree = board.render().tree;
const modeButtons = findAll(tree, (node) => node.props?.['aria-pressed'] !== undefined && typeof node.props.className === 'string' && node.props.className.includes('dshSplitWs_mode'));
check('顶部有两个模式按钮', modeButtons.length === 2, String(modeButtons.length));
check('默认高亮的是平铺', modeButtons[0].props['aria-pressed'] === true && modeButtons[1].props['aria-pressed'] === false);

/*
 * 「刷新 / 重启之后箭头还在」—— 这条路径以前完全没被测试覆盖过：
 * 它发生在**挂载时的 useEffect** 里，而测试替身的 useEffect 是空实现。
 *
 * 现在替身会真的执行副作用，并且 `$mount` 会把远端命名空间登记进服务表，
 * 于是这条链可以端到端跑：挂载 → load() → 读 Host 绑定表 → 反推成边。
 */
{
  const stored = {
    ok: true,
    value: {
      targets: [
        { owner: 's-a', ownerLabel: 'a', items: [{ id: 's-b', label: 'b', note: '专做逆向' }] },
      ],
    },
  };
  const host = await renderBoard(mod, {});
  host.stub.remoteHandlers.paneDispatch = {
    list: async () => stored,
    set: async () => ({ ok: true }),
  };
  ReactStub.effectsEnabled = true;
  try {
    const mounted = host.render();
    // 挂载时的 load() 是异步的：让出几轮微任务与定时器。
    await new Promise((resolve) => setTimeout(resolve, 120));
    mounted.flush();
    const restored = host.stub.registered.find((definition) => definition.name === 'main').inject().graphStore;
    check('挂载时会把 Host 上存着的箭头恢复出来',
      restored.getSnapshot().edges.length === 1
      && restored.getSnapshot().edges[0].from === 's-a'
      && restored.getSnapshot().edges[0].to === 's-b',
      JSON.stringify(restored.getSnapshot().edges));
    check('恢复出来的箭头也带着说明',
      restored.getSnapshot().edges[0].note === '专做逆向',
      JSON.stringify(restored.getSnapshot().edges[0]));
  } finally {
    ReactStub.effectsEnabled = false;
  }
}

// 切到设计模式（真实路径：点按钮 → store 变 → 重渲染）
modeButtons[1].props.onClick();
/*
 * 后续要验证「拖入会话」和「已连线/待连线」两种卡片同屏，必须复用同一个
 * 父组件挂载实例：待连线集合是组件 state，重新 mount 一次就回到空集合。
 */
const panel = board.render();
const graphTree = panel.tree;
const graphDom = graphBoardOf(graphTree);
check('切到设计模式后渲染出画布', graphDom !== undefined);
const graphActions = injected.graphActions;
const findCards = (dom) => findAll(dom.tree, (node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes('dshSplitWs_graphCard'));
const cardsAtStart = findCards(graphDom);
check('画布不再平铺全部会话（初始化时是空的）', cardsAtStart.length === 0, String(cardsAtStart.length));
check('空画布提示从左侧拖入会话', (() => {
  const text = JSON.stringify(graphDom.tree);
  return text.includes('从左侧') || text.includes('拖到这里');
})());

/*
 * 左侧栏可以收起/展开：收起后画布占满，左上角留一个展开按钮。
 */
{
  const pickerNode = findAll(graphDom.tree, byName('GraphPicker'))[0];
  const pickerDom = mount(pickerNode.type, pickerNode.props);
  const collapse = findAll(pickerDom.tree, (node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes('dshSplitWs_graphPickerCollapse'))[0];
  check('左侧会话节点栏有收起按钮', collapse !== undefined);
  collapse.props.onClick();
  graphDom.flush();
  const expanded = findAll(graphDom.tree, (node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes('dshSplitWs_graphPickerExpand'))[0];
  check('收起后左侧栏消失，出现展开按钮',
    findAll(graphDom.tree, byName('GraphPicker')).length === 0 && expanded !== undefined);
  expanded.props.onClick();
  graphDom.flush();
  check('展开后左侧栏回来', findAll(graphDom.tree, byName('GraphPicker')).length === 1);
}

/*
 * 左侧二级选择器：第一级是工作区，默认全部折叠；点开后才列出该工作区的会话。
 * GraphPicker 是独立组件，需要单独挂载才能触发它自己的展开状态。
 */
const pickerNode = findAll(graphDom.tree, byName('GraphPicker'))[0];
const picker = pickerNode === undefined ? undefined : mount(pickerNode.type, pickerNode.props);
check('设计模式左侧渲染出会话选择器', picker !== undefined);
const findPickerItems = (dom) => findAll(dom.tree, (node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes('dshSplitWs_graphPickerItem'));
const groupHeads = findAll(picker.tree, (node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes('dshSplitWs_graphPickerGroupHead'));
check('选择器按工作区分组（每个工作区一组）', groupHeads.length === 3, String(groupHeads.length));
check('选择器默认折叠，先让用户选工作区', findPickerItems(picker).length === 0, String(findPickerItems(picker).length));
groupHeads[0].props.onClick();
picker.flush();
const pickerItems = findPickerItems(picker);
check('点开工作区后列出它的会话（普通会话 + 空白会话）', pickerItems.length === 2
  && pickerItems.some((item) => item.props['data-session'] === 's-a')
  && pickerItems.some((item) => item.props['data-session'] === 's-blank'),
  JSON.stringify(pickerItems.map((item) => item.props['data-session'])));
/*
 * 空白会话现在也会显示成卡片；标题必须按 `blank` 标志写成「未命名会话」，
 * 不能把平台回退的目录名（alpha）当成会话标题。
 */
const blankPickerItem = pickerItems.find((item) => item.props['data-session'] === 's-blank');
check('空白会话显示为「未命名会话」',
  blankPickerItem !== undefined && JSON.stringify(blankPickerItem).includes('未命名会话'),
  blankPickerItem === undefined ? 'no item' : JSON.stringify(blankPickerItem.children));

/*
 * 工作区行右侧的两个创建入口：两个图标都存在，点击把该工作区的 id 交给回调。
 */
{
  const sessionCalls = [];
  const targetCalls = [];
  const actionPicker = mount(pickerNode.type, {
    ...pickerNode.props,
    onCreateSession: (workspaceId) => {
      sessionCalls.push(workspaceId);
      return Promise.resolve({ ok: true, sessionId: 's-new' });
    },
    onCreateTarget: (workspaceId) => {
      targetCalls.push(workspaceId);
      return Promise.resolve({ ok: true, sessionId: 's-target' });
    },
  });
  const actionButtons = findAll(actionPicker.tree, (node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes('dshSplitWs_graphPickerGroupAction'));
  check('每个工作区行右侧都有两个创建图标', actionButtons.length === 6, String(actionButtons.length));
  const groupButtons = actionButtons.filter((node) => node.props['data-group'] === 'ws-a');
  check('ws-a 的两个图标分别是创建会话与创建员工',
    groupButtons.length === 2
    && groupButtons.some((node) => node.props['data-kind'] === 'session')
    && groupButtons.some((node) => node.props['data-kind'] === 'target'),
    JSON.stringify(groupButtons.map((node) => node.props['data-kind'])));
  groupButtons.find((node) => node.props['data-kind'] === 'session').props.onClick({ stopPropagation: () => {} });
  await settle();
  check('创建会话图标把工作区 id 交给回调',
    sessionCalls.length === 1 && sessionCalls[0] === 'ws-a', JSON.stringify(sessionCalls));
  groupButtons.find((node) => node.props['data-kind'] === 'target').props.onClick({ stopPropagation: () => {} });
  await settle();
  check('创建员工图标把工作区 id 交给回调',
    targetCalls.length === 1 && targetCalls[0] === 'ws-a', JSON.stringify(targetCalls));
}

/*
 * 把会话拖到画布：选择器写私有 MIME，画布的 onDrop 读出来交给 stageSession。
 * 这里模拟的是这条真实链路，而不是直接调 setState。
 */
const scrollNode = findAll(graphDom.tree, (node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes('dshSplitWs_graphScroll'))[0];
const transferFor = (id) => ({
  getData: (type) => (type === 'application/x-dsh-split-workspace-session' || type === 'text/plain' ? id : ''),
});
scrollNode.props.onDrop({ preventDefault: () => {}, dataTransfer: transferFor('s-a') });
panel.flush();
const stagedBoard = graphBoardOf(panel.tree);
const stagedCards = findCards(stagedBoard);
check('拖入一个会话后画布出现一张卡片', stagedCards.length === 1 && stagedCards[0].props['data-session'] === 's-a',
  JSON.stringify(stagedCards.map((card) => card.props['data-session'])));
check('刚拖进来的卡片是待连线状态', stagedCards[0].props['data-staged'] === 'true');

// 再拖一个进来，并把 s-a → s-b 连上，检查「树 + 待连线」同屏。
stagedBoard.props.actions.stageSession('s-c');
panel.flush();
graphActions.addEdge('s-a', 's-b');
/*
 * 外部 graphStore 的变化不会让父组件变成 dirty（测试替身的 useSyncExternalStore
 * 不订阅），所以这里用 render() 强制再跑一次组件函数、重新读快照 —— 不能重新
 * mount，否则待连线集合会丢。
 */
panel.render();
const mixedBoard = graphBoardOf(panel.tree);
const mixedCards = findCards(mixedBoard);
const mixedCardOf = (sessionId) => mixedCards.find((card) => card.props['data-session'] === sessionId);
check('已连接的会话移到右侧树列，待连线卡片留在左侧',
  parseFloat(mixedCardOf('s-a').props.style.left) > parseFloat(mixedCardOf('s-c').props.style.left),
  's-a=' + mixedCardOf('s-a').props.style.left + ' s-c=' + mixedCardOf('s-c').props.style.left);
check('待连线卡片带虚线标记，已连接卡片没有',
  mixedCardOf('s-c').props['data-staged'] === 'true' && mixedCardOf('s-a').props['data-staged'] === 'false',
  JSON.stringify({ 's-c': mixedCardOf('s-c').props['data-staged'], 's-a': mixedCardOf('s-a').props['data-staged'] }));
check('画出了箭头，且待连线卡片没有造成第二张重复卡片',
  findAll(mixedBoard.tree, (node) => node.type === 'polygon').length === 1 && mixedCards.length === 3,
  'cards=' + String(mixedCards.length));
const edgePaths = findAll(mixedBoard.tree, (node) => node.type === 'path' && typeof node.props?.className === 'string' && node.props.className.includes('dshSplitWs_graphEdge') && !node.props.className.includes('dshSplitWs_graphEdgeFlow'));
const flowPaths = findAll(mixedBoard.tree, (node) => node.type === 'path' && typeof node.props?.className === 'string' && node.props.className.includes('dshSplitWs_graphEdgeFlow'));
check('每条关系都有基础线与一层流动高光', edgePaths.length === 1 && flowPaths.length === 1,
  'base=' + String(edgePaths.length) + ' flow=' + String(flowPaths.length));
check('基础线与箭头按源会话取同一种霓虹色（不是写死的青色）',
  typeof edgePaths[0].props.stroke === 'string'
  && edgePaths[0].props.stroke.startsWith('#')
  && edgePaths[0].props.stroke.slice(0, 7) === findAll(mixedBoard.tree, (node) => node.type === 'polygon')[0].props.fill,
  String(edgePaths[0].props.stroke));
const pickerGroupsAfterJoin = findAll(mixedBoard.tree, byName('GraphPicker'))[0].props.groups;
const pickerKeysAfterJoin = pickerGroupsAfterJoin.flatMap((group) => group.items).map((item) => item.key);
check('已加入画布的会话从左侧选择器消失',
  !pickerKeysAfterJoin.includes('s-a')
  && !pickerKeysAfterJoin.includes('s-b')
  && !pickerKeysAfterJoin.includes('s-c'),
  JSON.stringify(pickerKeysAfterJoin));

// 待连线卡片右上角的 × 能把它移出画布，并让它重新出现在左侧选择器。
const removeStaged = findAll(mixedBoard.tree, (node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes('dshSplitWs_graphCardRemove'))[0];
removeStaged.props.onClick({ stopPropagation: () => {} });
panel.flush();
const afterUnstage = graphBoardOf(panel.tree);
const pickerAfter = findAll(afterUnstage.tree, byName('GraphPicker'))[0];
const pickerKeysAfter = pickerAfter.props.groups.flatMap((group) => group.items).map((item) => item.key);
check('点 × 把待连线卡片移出画布，并放回左侧选择器',
  findCards(afterUnstage).every((card) => card.props['data-session'] !== 's-c')
  && findCards(afterUnstage).length === 2
  && pickerKeysAfter.includes('s-c'),
  JSON.stringify({
    cards: findCards(afterUnstage).map((card) => card.props['data-session']),
    picker: pickerKeysAfter,
  }));

const editButton = findAll(mixedBoard.tree, (node) => typeof node.props?.className === 'string' && node.props.className.includes('dshSplitWs_graphEdgeEdit'))[0];
check('每条边中点有一个编辑按钮', editButton !== undefined);

/*
 * 点开编辑面板 → 写说明 → 保存。
 *
 * 这里必须**复用同一个挂载实例**：编辑器开没开是组件自己的 state，重新 mount 一次
 * 就是一份全新的 state，面板会「自己关上」—— 第一版测试这么写，于是怎么点都找不到面板。
 */
const canvas = graphBoardOf(board.render().tree);
const editButton2 = findAll(canvas.tree, (node) => typeof node.props?.className === 'string' && node.props.className.includes('dshSplitWs_graphEdgeEdit'))[0];
editButton2.props.onClick({ stopPropagation: () => {} });
canvas.flush();
const textarea = findAll(canvas.tree, (node) => node.type === 'textarea')[0];
check('点中点会打开说明编辑面板', textarea !== undefined);
textarea.props.onChange({ target: { value: '专做逆向分析，需要拆 EXE 时派给它' } });
canvas.flush();
const saveButton = findAll(canvas.tree, (node) => node.type === 'button' && node.children.includes('保存'))[0];
check('面板里有保存按钮', saveButton !== undefined);
saveButton.props.onClick();
check('保存后说明写进了这条边', injected.graphStore.getSnapshot().edges[0].note === '专做逆向分析，需要拆 EXE 时派给它',
  JSON.stringify(injected.graphStore.getSnapshot().edges[0]));
const withNote = graphBoardOf(board.render().tree);
check('画布上能看到这段说明', JSON.stringify(withNote.tree).includes('专做逆向分析'));

// 删除走编辑面板里的按钮
const canvas2 = graphBoardOf(board.render().tree);
const editButton3 = findAll(canvas2.tree, (node) => typeof node.props?.className === 'string' && node.props.className.includes('dshSplitWs_graphEdgeEdit'))[0];
editButton3.props.onClick({ stopPropagation: () => {} });
canvas2.flush();
const removeButton = findAll(canvas2.tree, (node) => node.type === 'button' && node.children.includes('删除这条关系'))[0];
check('编辑面板里能删除这条关系', removeButton !== undefined);
removeButton.props.onClick();
check('删除后边从存储里消失', injected.graphStore.getSnapshot().edges.length === 0);
const afterDelete = graphBoardOf(board.render().tree);
check('删掉之后画布上不再有箭头', afterDelete !== undefined && findAll(afterDelete.tree, (node) => node.type === 'polygon').length === 0);

// 切回平铺：布局必须一个字节都没动
const backButtons = findAll(board.render().tree, (node) => node.props?.['aria-pressed'] !== undefined && typeof node.props.className === 'string' && node.props.className.includes('dshSplitWs_mode'));
backButtons[0].props.onClick();
const tileTree = board.render().tree;
check('切回平铺后画布消失、窗格回来', graphBoardOf(tileTree) === undefined
  && findAll(tileTree, byName('PaneFrame')).length === 2);

/*
 * 关窗格**不该**动箭头 —— 节点是会话，窗口开不开与「谁能派给谁」无关。
 * 只有会话本身被删掉时，那条边才失去意义。
 */
modeButtons[1].props.onClick();
graphActions.addEdge('s-a', 's-b');
injected.paneActions.removePane('pane-2');
check('关掉窗格不会清掉委派箭头', injected.graphStore.getSnapshot().edges.length === 1);
injected.paneActions.forgetSession('s-b');
check('会话被删除时才清掉它牵涉的箭头', injected.graphStore.getSnapshot().edges.length === 0);

/*
 * 工作区行「创建会话」的真实行为：
 *   - ws-a 已经有空白会话 s-blank → 复用，不惊动 Host；
 *   - ws-b 没有空白会话 → 调 connectWorkspace 真正新建。
 * 这条链走的是视图层 createPickerSession，而不只是图标回调是否被调用。
 */
{
  const createBoard = await renderBoard(mod, {});
  const createModes = findAll(createBoard.render().tree, (node) => node.props?.['aria-pressed'] !== undefined && typeof node.props.className === 'string' && node.props.className.includes('dshSplitWs_mode'));
  createModes[1].props.onClick();
  const createDom = graphBoardOf(createBoard.render().tree);
  const createPickerNode = findAll(createDom.tree, byName('GraphPicker'))[0];
  const createPicker = mount(createPickerNode.type, createPickerNode.props);
  const createAction = (groupId, kind) => findAll(createPicker.tree, (node) => node.props?.['data-group'] === groupId && node.props?.['data-kind'] === kind)[0];
  createAction('ws-a', 'session').props.onClick({ stopPropagation: () => {} });
  await settle();
  check('已有空白会话时，创建会话只复用、不向 Host 新建',
    createBoard.connectCount() === 0, String(createBoard.connectCount()));
  createAction('ws-b', 'session').props.onClick({ stopPropagation: () => {} });
  await settle();
  check('没有空白会话时，创建会话才向 Host 新建',
    createBoard.connectCount() === 1 && createBoard.connectCalls()[0] === 'ws-b',
    JSON.stringify({ count: createBoard.connectCount(), calls: createBoard.connectCalls() }));
}

/*
 * 空白会话（新建、还没输入内容）也要能作为任务分派节点：
 * 出现在左侧列表 → 拖入画布 → 连出箭头。
 *
 * 用独立实例，避免和上面的「树 + 待连线」断言互相污染。
 */
{
  const blankBoard = await renderBoard(mod, {});
  const blankInjected = blankBoard.stub.registered.find((definition) => definition.name === 'main').inject();
  const blankModes = findAll(blankBoard.render().tree, (node) => node.props?.['aria-pressed'] !== undefined && typeof node.props.className === 'string' && node.props.className.includes('dshSplitWs_mode'));
  blankModes[1].props.onClick();
  /*
   * 普通空白会话现在会直接显示成「未命名会话」卡片，不需要先开进窗格；
   * 每个工作区只保留最近更新的一条（见 `graphCards` 的 blankWorkspaces 过滤）。
   */
  const pickerKeysNow = () => {
    const dom = graphBoardOf(blankBoard.render().tree);
    const node = findAll(dom.tree, byName('GraphPicker'))[0];
    return node.props.groups.flatMap((group) => group.items).map((item) => item.key);
  };
  const keysBeforeOpen = pickerKeysNow();
  check('属于工作区但没在窗格里打开的空白会话也列出来',
    keysBeforeOpen.includes('s-blank'), JSON.stringify(keysBeforeOpen));
  blankInjected.paneStore.setSession('pane-1', 's-blank');
  const blankPanel = blankBoard.render();
  const blankDom = graphBoardOf(blankPanel.tree);
  const blankPickerNode = findAll(blankDom.tree, byName('GraphPicker'))[0];
  const blankPicker = mount(blankPickerNode.type, blankPickerNode.props);
  const blankGroups = findAll(blankPicker.tree, (node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes('dshSplitWs_graphPickerGroupHead'));
  check('空白会话所在的工作区在左侧仍然是一组', blankGroups.length === 3, String(blankGroups.length));
  const blankPickerKeys = blankPickerNode.props.groups.flatMap((group) => group.items).map((item) => item.key);
  check('不属于任何工作区的空白会话不进入任务分派左侧',
    !blankPickerKeys.includes('s-orphan-blank'), JSON.stringify(blankPickerKeys));
  check('没有归属的空白会话不会造出「未知工作区」分组',
    blankPickerNode.props.groups.every((group) => group.key !== ''),
    JSON.stringify(blankPickerNode.props.groups.map((group) => group.key)));
  /*
   * 空白会话开进窗格后仍然只在列表里出现一次；随后把 s-blank 登记成目标，
   * 验证「未命名员工」卡片、拖入与连线。
   */
  const keysAfterOpen = pickerKeysNow();
  check('空白会话开在窗格里也只出现一次',
    keysAfterOpen.filter((id) => id === 's-blank').length === 1, JSON.stringify(keysAfterOpen));
  await blankInjected.targetStore.addTarget('s-blank', 'ws-a');
  await settle();
  const targetPanel = blankBoard.render();
  const targetKeys = pickerKeysNow();
  check('目标空白会话出现在左侧列表',
    targetKeys.includes('s-blank'), JSON.stringify(targetKeys));
  const targetDom = graphBoardOf(targetPanel.tree);
  const targetPickerNode = findAll(targetDom.tree, byName('GraphPicker'))[0];
  let deletedSession = null;
  const targetPicker = mount(targetPickerNode.type, {
    ...targetPickerNode.props,
    onDeleteSession: (sessionId) => { deletedSession = sessionId; },
  });
  const targetGroups = findAll(targetPicker.tree, (node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes('dshSplitWs_graphPickerGroupHead'));
  targetGroups[0].props.onClick();
  targetPicker.flush();
  const targetItems = findAll(targetPicker.tree, (node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes('dshSplitWs_graphPickerItem'));
  const targetItem = targetItems.find((item) => item.props['data-session'] === 's-blank');
  const normalItem = targetItems.find((item) => item.props['data-session'] === 's-a');
  check('目标空会话显示为「未命名员工」',
    targetItem !== undefined && JSON.stringify(targetItem).includes('未命名员工'),
    targetItem === undefined ? 'no item' : JSON.stringify(targetItem.children));
  const deleteOf = (item) => findAll(item, (node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes('dshSplitWs_graphPickerDelete'))[0];
  const normalDeleteButton = normalItem === undefined ? undefined : deleteOf(normalItem);
  check('普通会话卡片也带删除按钮', normalDeleteButton !== undefined);
  normalDeleteButton.props.onClick({ stopPropagation: () => {} });
  check('普通会话删除按钮把 id 交给删除服务', deletedSession === 's-a', String(deletedSession));
  deletedSession = null;
  const deleteTargetButton = targetItem === undefined ? undefined : deleteOf(targetItem);
  check('目标卡片带删除按钮', deleteTargetButton !== undefined);
  deleteTargetButton.props.onClick({ stopPropagation: () => {} });
  check('目标删除按钮把目标会话 id 交给删除服务', deletedSession === 's-blank', String(deletedSession));
  const targetScroll = findAll(targetDom.tree, (node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes('dshSplitWs_graphScroll'))[0];
  targetScroll.props.onDrop({ preventDefault: () => {}, dataTransfer: transferFor('s-blank') });
  const targetStagedBoard = graphBoardOf(targetPanel.flush());
  const targetCards = findCards(targetStagedBoard);
  check('目标可以被拖进画布成为待连线卡片',
    targetCards.length === 1
    && targetCards[0].props['data-session'] === 's-blank'
    && targetCards[0].props['data-staged'] === 'true',
    JSON.stringify(targetCards.map((card) => card.props['data-session'])));
  const targetCardTitle = findAll(targetStagedBoard.tree, (node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes('dshSplitWs_graphCardTitle'))[0];
  check('画布卡片把空目标显示为「未命名员工」',
    targetCardTitle !== undefined && targetCardTitle.children[0] === '未命名员工',
    targetCardTitle === undefined ? 'no title node' : JSON.stringify(targetCardTitle.children));
  // 再拖入一个普通会话并连一条边：目标既能当接收方，也能当派出方。
  targetStagedBoard.props.actions.stageSession('s-a');
  targetPanel.flush();
  blankInjected.graphActions.addEdge('s-blank', 's-a');
  const targetWired = graphBoardOf(blankBoard.render().tree);
  check('目标会话能连出委派箭头',
    blankInjected.graphStore.getSnapshot().edges.some((edge) => edge.from === 's-blank' && edge.to === 's-a')
    && findAll(targetWired.tree, (node) => node.type === 'polygon').length === 1,
    JSON.stringify(blankInjected.graphStore.getSnapshot().edges));
}

/*
 * 卡片状态徽标：目标进行中 / 待审核。状态与会话在不在图里无关，
 * 只按 Host 读回的会话自身状态显示。
 */
{
  const stateBoard = await renderBoard(mod, {});
  const stateModes = findAll(stateBoard.render().tree, (node) => node.props?.['aria-pressed'] !== undefined && typeof node.props.className === 'string' && node.props.className.includes('dshSplitWs_mode'));
  stateModes[1].props.onClick();
  const statePanel = stateBoard.render();
  const stateDom = graphBoardOf(statePanel.tree);
  const stateScroll = findAll(stateDom.tree, (node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes('dshSplitWs_graphScroll'))[0];
  stateScroll.props.onDrop({ preventDefault: () => {}, dataTransfer: transferFor('s-a') });
  statePanel.flush();
  statePanel.render();
  const stateBoardDom = graphBoardOf(statePanel.tree);
  const withStates = mount(stateBoardDom.component, {
    ...stateBoardDom.props,
    states: { 's-a': { goal: 'running', reviewOwned: 1, reviewWaiting: 0 } },
  });
  const stateText = JSON.stringify(withStates.tree);
  check('卡片显示目标状态与待审核徽标',
    stateText.includes('目标进行中') && stateText.includes('待审核'),
    JSON.stringify(['目标进行中', '待审核'].filter((text) => !stateText.includes(text))));
  const withoutStates = mount(stateBoardDom.component, { ...stateBoardDom.props, states: {} });
  check('没有目标状态时不凭空显示目标徽标',
    !JSON.stringify(withoutStates.tree).includes('目标进行中'));
}

/*
 * 点击卡片 → 浮动窗格：复用 PaneFrame，浮窗 pane 不占棋盘布局。
 */
{
  const floatBoard = await renderBoard(mod, {});
  const floatInjected = floatBoard.stub.registered.find((definition) => definition.name === 'main').inject();
  const floatModes = findAll(floatBoard.render().tree, (node) => node.props?.['aria-pressed'] !== undefined && typeof node.props.className === 'string' && node.props.className.includes('dshSplitWs_mode'));
  floatModes[1].props.onClick();
  const floatPanel = floatBoard.render();
  const floatDom = graphBoardOf(floatPanel.tree);
  const floatScroll = findAll(floatDom.tree, (node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes('dshSplitWs_graphScroll'))[0];
  floatScroll.props.onDrop({ preventDefault: () => {}, dataTransfer: transferFor('s-a') });
  floatPanel.flush();
  floatPanel.render();
  const floatCards = findCards(graphBoardOf(floatPanel.tree));
  const floatCard = floatCards.find((card) => card.props['data-session'] === 's-a');
  check('待连线卡片可以点击打开浮窗', floatCard !== undefined && typeof floatCard.props.onClick === 'function');
  floatCard.props.onClick();
  floatPanel.flush();
  floatPanel.render();
  const floatNodes = findAll(floatPanel.tree, (node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes('dshSplitWs_floatingPane'));
  check('点击卡片后渲染出浮动窗格', floatNodes.length === 1, String(floatNodes.length));
  check('最上层的浮窗带金色焦点边框',
    typeof floatNodes[0].props.className === 'string'
    && floatNodes[0].props.className.split(' ').includes('dshSplitWs_floatingPaneActive'));
  check('浮窗在捕获阶段置顶，标题栏 stopPropagation 也拦不住',
    typeof floatNodes[0].props.onPointerDownCapture === 'function');
  const floatPaneFrame = findAll(floatNodes[0], byName('PaneFrame'))[0];
  check('浮窗内部是完整的 PaneFrame，且标记为 floating',
    floatPaneFrame !== undefined && floatPaneFrame.props.floating === true);
  const floatResizeHandles = findAll(floatNodes[0], (node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes('dshSplitWs_floatResize'));
  check('浮窗四条边与四个角都有缩放热区',
    floatResizeHandles.length === 8
    && ['n', 'e', 's', 'w', 'ne', 'nw', 'se', 'sw'].every((dir) => floatResizeHandles.some((node) => node.props['data-dir'] === dir)),
    JSON.stringify(floatResizeHandles.map((node) => node.props['data-dir'])));
  /*
   * 浮窗标题栏要收敛：不提供替换工作区、分屏、自带关闭按钮；
   * 会话名只作为静态文本显示，不打开切换菜单。
   */
  const floatPaneMount = mount(floatPaneFrame.type, floatPaneFrame.props);
  const floatPopovers = findAll(floatPaneMount.tree, byName('Popover'));
  check('浮窗标题栏隐藏替换工作区与分屏',
    !floatPopovers.some((node) => node.props.key === 'replace' || node.props.key === 'split'),
    JSON.stringify(floatPopovers.map((node) => node.props.key)));
  check('浮窗标题栏没有自带的关闭按钮',
    findAll(floatPaneMount.tree, (node) => node.type === 'button' && node.props.key === 'close').length === 0);
  check('浮窗会话名只显示，不打开切换菜单',
    findAll(floatPaneMount.tree, (node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes('dshSplitWs_sessionLabel')).length === 1
    && !floatPopovers.some((node) => node.props.key === 'session'),
    JSON.stringify(floatPopovers.map((node) => node.props.key)));
  const snapAfterOpen = floatInjected.paneStore.getSnapshot();
  const floatPane = snapAfterOpen.panes.find((pane) => pane.floating === true);
  check('浮窗 pane 登记在 store 里，但没进棋盘布局',
    floatPane !== undefined
    && floatPane.key.startsWith('float-')
    && floatPane.sessionId === 's-a',
    JSON.stringify(snapAfterOpen.panes.map((pane) => pane.key)));
  const floatClose = findAll(floatNodes[0], (node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes('dshSplitWs_floatingClose'))[0];
  check('浮窗带关闭按钮', floatClose !== undefined);
  floatClose.props.onClick({ stopPropagation: () => {} });
  floatPanel.flush();
  check('关闭后浮窗与临时 pane 都消失',
    findAll(floatPanel.tree, (node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes('dshSplitWs_floatingPane')).length === 0
    && floatInjected.paneStore.getSnapshot().panes.every((pane) => pane.floating !== true));
}

report();