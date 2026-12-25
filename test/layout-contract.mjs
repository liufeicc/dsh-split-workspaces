/**
 * 离线契约测试：多工作区平铺的「上下左右平铺 + 焦点高亮 + 分屏菜单」。
 *
 * 与 `preset-contract.mjs` 一样以浏览器加载器的方式装载 `client.js`，然后用
 * React 替身驱动真实的渲染结果，因此断言的是人真正看到/摸到的东西：
 *
 *   1. 布局树纯函数的语义（替换、折叠、均分、比例钳制）与分屏候选工作区的排序；
 *   2. 面板存储（paneStore）的行为：添加、四个方向分屏、关闭折叠、焦点转移；
 *   3. 渲染出的棋盘：分隔条在哪、占位比例是多少、分屏菜单的两步（先方向、再选工作区）、
 *      点击窗格后焦点样式是否跟着走，以及焦点标题栏的渐变对比度。
 *
 * 两种拖动（分隔条改尺寸、标题栏交换位置）在 `drag-contract.mjs`；窗格几何与
 * `Alt+方向键` 在 `focus-contract.mjs`；三个文件共用的测试台在 `board.mjs`。
 *
 *   node test/layout-contract.mjs
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ReactStub, byData, byName, findAll, loadBundle, mount, settle } from './harness.mjs';
// 断言记录、棋盘挂载、颜色对比度与元素查找的小工具；另外三个契约测试用的是同一份。
import { check, report, renderBoard, paneDom, framesOf, frameOf, splitMenuOf, replaceMenuOf, sessionMenuOf, openWorkspaceStep, popoverRender, paneHeadOf, contrastRatio, mixWithBlack, pickNewSession } from './board.mjs';

const here = dirname(fileURLToPath(import.meta.url));

const mod = await loadBundle(join(here, '..', 'client.js'), { react: ReactStub });
check('入口把各个代码块都列了出来', mod.test.CHUNK_FILES.join(',') === './client.shared.js,./client.styles.js,./client.dicts.js,./client.model.js,./client.model.tints.js,./client.model.choices.js,./client.model.sessions.js,./client.layout.js,./client.presets.js,./client.mcp.js,./client.skill.js,./client.dispatch.js,./client.dispatch.remote.js,./client.targets.js,./client.overlays.js,./client.workspace-api.js,./client.ops.js,./client.graph.model.js,./client.graph.store.js,./client.graph.icons.js,./client.graph.card.js,./client.graph.hover.js,./client.graph.picker.js,./client.graph.dialogs.js,./client.graph.rail.state.js,./client.graph.geometry.js,./client.graph.reorder.js,./client.graph.view.js,./client.graph.rail.js,./client.graph.goalwall.js,./client.graph.goalwall.parts.js,./client.graph.meeting.js,./client.menu.js,./client.pane.js,./client.pane.header.js,./client.pane.menus.js,./client.pane.focus.js,./client.views.js,./client.fx.js,./client.view.plan.js,./client.view.keys.js,./client.view.boot.js,./client.view.dispatch.js,./client.view.floating.js,./client.view.save.js,./client.view.header.js,./client.view.board.js,./client.view.js', mod.test.CHUNK_FILES.join(','));

/*
 * 清单与磁盘必须一一对应。
 *
 * 2026-10-26 踩过一次：新增 `client.skill.js` 却漏了 `package.json` 的 `files`，浏览器侧
 * 整个客户端半边加载失败 —— 症状是**侧边栏的平铺入口直接消失**（`apply` 都没跑到注册那一步），
 * 而所有离线测试照样全绿（测试直接从磁盘 import 代码块，不看 `files`）。
 * 这条断言把「入口列了什么」与「清单声明了什么」钉在一起，下次漏了就红。
 */
const manifest = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8'));
const declared = new Set(manifest.files);
const missing = mod.test.CHUNK_FILES
  .map((file) => file.replace(/^\.\//, ''))
  .filter((file) => !declared.has(file));
check('每个代码块都写进了 package.json 的 files 清单', missing.length === 0, missing.join(','));

const mods = await mod.test.chunks;
check('每个代码块都按 loader 规则注册并导出自己的东西', typeof mods.styles.CSS === 'string' && typeof mods.styles.css.pane === 'string' && typeof mods.styles.cx === 'function'
  && typeof mods.dicts.zh['panel.title'] === 'string' && typeof mods.dicts.en['panel.title'] === 'string'
  && typeof mods.model.createPaneStore === 'function' && typeof mods.presets.createPresetStore === 'function'
  && typeof mods.layout.serialize === 'function' && typeof mods.layout.restore === 'function'
  && typeof mods.menu.createMenu === 'function' && typeof mods.pane.createPane === 'function'
  && typeof mods.views.createViewTabs === 'function' && typeof mods.views.createPaneBody === 'function'
  && typeof mods.view.createView === 'function');

/*
 * 「代码里用到的键」必须在词典里。
 *
 * 上面那条只比两份词典**彼此**是否一致 —— 两边都缺同一个键时它是绿的。2026-11-01 就
 * 这么漏过一次：`client.graph.view.js` 用了 `pane.dispatchUnavailable`，两份词典都没有，
 * 于是「Host 没加载」这条降级路径上，用户看到的是字面的键名。
 */
check('代码里 t() 用到的键都在词典里', (() => {
  const used = new Set();
  for (const name of ['client.view.js', 'client.views.js', 'client.graph.view.js', 'client.pane.js', 'client.dispatch.js']) {
    const text = readFileSync(join(here, '..', name), 'utf8');
    for (const match of text.matchAll(/\bt\('([a-zA-Z][a-zA-Z.]*)'/g)) used.add(match[1]);
  }
  const known = new Set([...Object.keys(mods.dicts.zh), ...Object.keys(mods.dicts.en)]);
  const missing = [...used].filter((key) => !known.has(key));
  return missing.length === 0 ? true : missing.join(',');
})());

check('中文与英文的词典键一一对应（新增的「替换工作区」那几条两边都齐）', (() => {
  const zh = Object.keys(mods.dicts.zh).sort().join(',');
  const en = Object.keys(mods.dicts.en).sort().join(',');
  return zh === en
    && typeof mods.dicts.en['pane.replaceWorkspace'] === 'string'
    && typeof mods.dicts.en['pane.replaceHint'] === 'string'
    && typeof mods.dicts.en['pane.replacing'] === 'string'
    && typeof mods.dicts.en['pane.replaceFailed'] === 'string'
    && typeof mods.dicts.en['pane.replacePickWorkspace'] === 'string'
    && typeof mods.dicts.en['pane.replacePickSession'] === 'string'
    && typeof mods.dicts.en['pane.replaceBack'] === 'string';
})());

const {
  createPaneStore,
  resolvePaneSessionId,
  leafNode,
  collectLeaves,
  countLeaves,
  hasSplit,
  replaceLeaf,
  removeLeaf,
  balanceTree,
  setSplitRatio,
  clampRatio,
  ratioLimits,
  nextRatio,
  PANE_DIRECTIONS,
  layoutRects,
  neighborPane,
  splitPlacement,
  workspaceCandidates,
  splitCandidates,
  unopenedWorkspaces,
  selectableSessions,
  reusableBlankSession,
} = mods.model;

/** 造一个「左右分屏」节点，供纯函数断言使用。 */
const rowSplit = (id, a, b, ratio = 0.5) => ({ type: 'split', id, dir: 'row', ratio, a, b });

// --- 布局纯函数 ---------------------------------------------------------------------

const pair = rowSplit('s1', leafNode('p1'), leafNode('p2'));
check('叶子按从左到右的顺序收集', collectLeaves(pair).join(',') === 'p1,p2');
check('可以数出子树里有几个窗格', countLeaves(pair) === 2 && countLeaves(leafNode('p1')) === 1);
check('只有真正的分屏才算有分隔条', hasSplit(pair) === true && hasSplit(leafNode('p1')) === false && hasSplit(null) === false);

const nested = replaceLeaf(pair, 'p1', rowSplit('s2', leafNode('p1'), leafNode('p3')));
check('替换叶子把新分屏放进原位', collectLeaves(nested).join(',') === 'p1,p3,p2');
check('未被触碰的分支保持同一个节点（结构共享）', nested.b === pair.b && pair.a.paneKey === 'p1');
check('替换不存在的窗格不改动整棵树', replaceLeaf(pair, 'nope', leafNode('p9')) === pair);

const collapsed = removeLeaf(nested, 'p3');
check('关掉一个窗格后只塌掉它所在的分屏', collapsed.id === 's1' && collectLeaves(collapsed).join(',') === 'p1,p2');
check('塌陷后的子树就是原来那个兄弟节点', collapsed.a === nested.a.a);
check('删除不存在的窗格不改动整棵树', removeLeaf(nested, 'nope') === nested);
check('删掉最后一个窗格得到空树', removeLeaf(leafNode('p1'), 'p1') === null);

const tilted = setSplitRatio({ ...nested, a: { ...nested.a, ratio: 0.2 } }, 's2', 0.7);
check('按 id 修改某条分隔条的比例', tilted.a.ratio === 0.7 && tilted.ratio === 0.5);
check('改别的分隔条不影响本节点之外的结构', tilted.b === nested.b);
check('未知 id 的比例修改返回原树', setSplitRatio(nested, 'nope', 0.7) === nested);

const balanced = balanceTree(tilted);
check('均分把所有分隔条拉回中间', balanced.ratio === 0.5 && balanced.a.ratio === 0.5);
check('已经均分的树不做无谓的重建', balanceTree(balanced) === balanced);

check('比例被钳制在合法区间', clampRatio(0) === 0.06 && clampRatio(2) === 0.94 && clampRatio(0.3) === 0.3);
check('非法比例回落到均分', clampRatio(Number.NaN) === 0.5 && clampRatio(undefined) === 0.5);
check('容器够大时留出最小窗格宽度', ratioLimits(1000).min === 0.16 && ratioLimits(1000).max === 0.84);
check('容器刚好放得下两个最小窗格', ratioLimits(400).min === 0.4 && ratioLimits(400).max === 0.6);
check('容器过小时退回静态区间，不出现反向边界', ratioLimits(200).min === 0.06 && ratioLimits(200).max === 0.94);
check('尺寸未知时也不产生 NaN', ratioLimits(0).min === 0.06 && nextRatio(0.5, 100, 0) === 0.5);
check('拖动位移换算成容器占比', nextRatio(0.5, 100, 1000) === 0.6);
check('拖到边界外被钳制', nextRatio(0.5, -1000, 1000) === 0.16 && nextRatio(0.5, 1000, 1000) === 0.84);

// --- 面板存储 -----------------------------------------------------------------------

const empty = createPaneStore();
check('新面板没有窗格也没有布局', empty.getSnapshot().layout === null && empty.getSnapshot().activeKey === null);

empty.addPane('ws-a');
const firstLeaf = empty.getSnapshot().layout;
check('第一个窗格就是布局树的唯一叶子', firstLeaf.type === 'leaf' && firstLeaf.paneKey === 'pane-1');
check('首个窗格跟随工作区的最新会话', empty.getSnapshot().panes[0].follow === true);

empty.addPane('ws-b');
const twoUp = empty.getSnapshot();
check('第二个窗格在右侧分屏', twoUp.layout.type === 'split' && twoUp.layout.dir === 'row' && twoUp.layout.ratio === 0.5);
check('左右两块各占一半', collectLeaves(twoUp.layout).join(',') === 'pane-1,pane-2');
check('重复添加同一工作区不再开新窗格', empty.addPane('ws-a') === 'pane-1' && empty.getSnapshot().panes.length === 2);
empty.addPane('ws-a', 's-pin');
check('带会话的重复添加把窗格钉在该会话上', empty.getSnapshot().panes[0].sessionId === 's-pin');

const beforeSplit = empty.getSnapshot();
check('给不存在的窗格分屏什么也不做', empty.splitPane('pane-9', 'row') === undefined && empty.getSnapshot() === beforeSplit);
check('向右分屏返回新窗格', empty.splitPane('pane-1', 'row') === 'pane-3');
const threeUp = empty.getSnapshot();
check('分屏后新窗格排在原窗格右边', collectLeaves(threeUp.layout).join(',') === 'pane-1,pane-3,pane-2');
check('新窗格继承同一个工作区但等待选会话', threeUp.panes[2].workspaceId === 'ws-a' && threeUp.panes[2].sessionId === null && threeUp.panes[2].follow === false);
check('分屏后焦点落在新窗格上', threeUp.activeKey === 'pane-3');

empty.splitPane('pane-2', 'col');
const fourUp = empty.getSnapshot();
check('向下分屏生成上下两块', fourUp.layout.b.dir === 'col' && collectLeaves(fourUp.layout).join(',') === 'pane-1,pane-3,pane-2,pane-4');
check('可以指定新窗格的工作区', (() => {
  const store = createPaneStore();
  store.addPane('ws-a');
  store.splitPane('pane-1', 'row', 'ws-z');
  return store.getSnapshot().panes[1].workspaceId === 'ws-z';
})());

// --- 四个分屏方向 ---------------------------------------------------------------

check('分屏方向表覆盖四个方向，并保留只给轴的旧写法', mods.model.SPLIT_DIRECTIONS.join(',') === 'left,right,up,down'
  && splitPlacement('left').dir === 'row' && splitPlacement('left').newFirst === true
  && splitPlacement('right').newFirst === false
  && splitPlacement('up').dir === 'col' && splitPlacement('up').newFirst === true
  && splitPlacement('down').newFirst === false
  && splitPlacement('row').dir === 'row' && splitPlacement('col').dir === 'col'
  && splitPlacement('乱七八糟').dir === 'row' && splitPlacement('乱七八糟').newFirst === false);

check('向左分屏把新窗格放在左边', (() => {
  const store = createPaneStore();
  store.addPane('ws-a');
  store.splitPane('pane-1', 'left');
  const layout = store.getSnapshot().layout;
  return layout.dir === 'row' && collectLeaves(layout).join(',') === 'pane-2,pane-1';
})());

check('向上分屏把新窗格放在上面', (() => {
  const store = createPaneStore();
  store.addPane('ws-a');
  store.splitPane('pane-1', 'up');
  const layout = store.getSnapshot().layout;
  return layout.dir === 'col' && collectLeaves(layout).join(',') === 'pane-2,pane-1';
})());

/*
 * 「新窗格出现在哪一侧」是 left/up 存在的理由。
 *
 * 分割只能在叶子上做：新节点创建时，被切的叶子在前一条分支、新窗格在后一条分支。
 * 因此只用 right/down，新窗格永远出现在被切窗格的右边或下边；想让它出现在左边/上边
 * 是做不到的（叶子可以在原位继续展开成子树，但左右顺序无法互换）。
 */
check('只用向右分屏时，新窗格只能落在后半边', (() => {
  const store = createPaneStore();
  store.addPane('ws-a');
  store.splitPane('pane-1', 'right');
  const layout = store.getSnapshot().layout;
  return layout.a.paneKey === 'pane-1' && layout.b.paneKey === 'pane-2';
})());

check('向左分屏才能让新窗格站到前半边（向右分屏做不到）', (() => {
  const store = createPaneStore();
  store.addPane('ws-a');
  store.splitPane('pane-1', 'left');
  const layout = store.getSnapshot().layout;
  return layout.a.paneKey === 'pane-2' && layout.b.paneKey === 'pane-1';
})());

check('「上排两个并排、下排一个」这种嵌套排列可以拼出来', (() => {
  const store = createPaneStore();
  store.addPane('ws-a');              // pane-1
  store.splitPane('pane-1', 'down');  // [pane-1 / pane-2]
  store.splitPane('pane-1', 'right'); // [[pane-1 | pane-3] / pane-2]
  const layout = store.getSnapshot().layout;
  return layout.dir === 'col'
    && layout.a.dir === 'row'
    && collectLeaves(layout.a).join(',') === 'pane-1,pane-3'
    && collectLeaves(layout.b).join(',') === 'pane-2';
})());

check('四个方向都能用，且新窗格都继承同一个工作区', (() => {
  const store = createPaneStore();
  store.addPane('ws-a');
  for (const direction of mods.model.SPLIT_DIRECTIONS) store.splitPane('pane-1', direction);
  const state = store.getSnapshot();
  return state.panes.length === 5 && state.panes.every((pane) => pane.workspaceId === 'ws-a');
})());

// --- 分屏菜单第二步的候选工作区 -------------------------------------------------------

const candidateItems = [
  { workspaceId: 'ws-a', title: 'alpha', path: '/tmp/alpha' },
  { workspaceId: 'ws-b', title: 'beta', path: '/tmp/beta' },
  { workspaceId: 'ws-c', title: 'gamma', path: '/tmp/gamma' },
];

check('候选工作区：还没铺开的排前面，已铺开的排后面并标记', (() => {
  const rows = splitCandidates(candidateItems, ['ws-a', 'ws-c']);
  return rows.map((row) => row.workspaceId).join(',') === 'ws-b,ws-a,ws-c'
    && rows.map((row) => row.open).join(',') === 'false,true,true'
    && rows[0].title === 'beta' && rows[0].path === '/tmp/beta';
})());

check('候选工作区：组内保持 Host 给的工作区顺序', (() => {
  const rows = splitCandidates(candidateItems, []);
  return rows.map((row) => row.workspaceId).join(',') === 'ws-a,ws-b,ws-c';
})());

check('候选工作区：已铺开的工作区也不剔除（全部铺开后仍然能分屏）', (() => {
  const rows = splitCandidates([{ workspaceId: 'ws-a', title: 'alpha', path: '/tmp/alpha' }], ['ws-a']);
  return rows.length === 1 && rows[0].open === true;
})());

check('候选工作区：没有工作区时是空列表', splitCandidates([], ['ws-a']).length === 0);

const shrink = createPaneStore();
shrink.addPane('ws-a');
shrink.addPane('ws-b');
shrink.setRatio('split-1', 0.2);
check('分隔条比例被写进布局树', shrink.getSnapshot().layout.ratio === 0.2);
check('比例越界时被钳制', (() => {
  shrink.setRatio('split-1', 5);
  return shrink.getSnapshot().layout.ratio === 0.94;
})());
check('未知分隔条 id 不产生新快照', (() => {
  const before = shrink.getSnapshot();
  shrink.setRatio('split-9', 0.3);
  return shrink.getSnapshot() === before;
})());
shrink.balance();
check('均分把分隔条拉回 0.5', shrink.getSnapshot().layout.ratio === 0.5);
check('已均分时再点均分不产生新快照', (() => {
  const before = shrink.getSnapshot();
  shrink.balance();
  return shrink.getSnapshot() === before;
})());

const focus = createPaneStore();
focus.addPane('ws-a');
focus.addPane('ws-b');
focus.setActive('pane-2');
check('焦点可以移动到另一个窗格', focus.getSnapshot().activeKey === 'pane-2');
check('未知窗格拿不到焦点', (() => {
  const before = focus.getSnapshot();
  focus.setActive('pane-9');
  return focus.getSnapshot() === before;
})());

focus.removePane('pane-1');
check('关掉窗格后布局塌陷成单个叶子', focus.getSnapshot().layout.type === 'leaf' && focus.getSnapshot().layout.paneKey === 'pane-2');
focus.removePane('pane-2');
check('关掉最后一个窗格后布局清空', focus.getSnapshot().layout === null && focus.getSnapshot().activeKey === null);

const fallback = createPaneStore();
fallback.addPane('ws-a');
fallback.addPane('ws-b');
fallback.setActive('pane-1');
fallback.removePane('pane-1');
check('焦点窗格被关闭后交给相邻窗格', fallback.getSnapshot().activeKey === 'pane-2');

const closing = createPaneStore();
closing.addPane('ws-a');
closing.addPane('ws-b');
closing.setActive('pane-2');
closing.closeAll();
check('全部关闭后回到空棋盘', closing.getSnapshot().panes.length === 0 && closing.getSnapshot().layout === null && closing.getSnapshot().activeKey === null);

const seeded = createPaneStore();
seeded.ensureInitialized('ws-b', ['ws-a', 'ws-b']);
const seedState = seeded.getSnapshot();
check('首次打开以当前会话的工作区打头', seedState.panes[0].workspaceId === 'ws-b' && seedState.panes[1].workspaceId === 'ws-a');
check('首次打开左右并排且焦点在第一个', seedState.layout.dir === 'row' && seedState.activeKey === 'pane-1');
check('已经初始化过的面板不再重新播种', (() => {
  const before = seeded.getSnapshot();
  seeded.ensureInitialized('ws-a', ['ws-a', 'ws-b']);
  return seeded.getSnapshot() === before;
})());
check('只有一个工作区时布局就是单个窗格', (() => {
  const store = createPaneStore();
  store.ensureInitialized(undefined, ['ws-only']);
  return store.getSnapshot().layout.type === 'leaf';
})());

// --- 浮动窗格：不占棋盘布局，也不写进保存结构 -------------------------------------

check('浮窗登记为 pane，但不改变布局与焦点', (() => {
  const store = createPaneStore();
  store.ensureInitialized('ws-a', ['ws-a']);
  const before = store.getSnapshot();
  const key = store.addFloatingPane('ws-a', 's-a');
  const after = store.getSnapshot();
  return key.startsWith('float-')
    && after.layout === before.layout
    && after.activeKey === before.activeKey
    && after.panes.some((pane) => pane.key === key && pane.floating === true)
    && store.removeFloatingPane(key) === true
    && store.getSnapshot().panes.every((pane) => pane.key !== key);
})());
check('棋盘保存忽略浮窗', (() => {
  const store = createPaneStore();
  store.ensureInitialized('ws-a', ['ws-a']);
  store.addFloatingPane('ws-a', 's-a');
  const workspaceById = new Map([['ws-a', { workspaceId: 'ws-a', path: '/tmp/a' }]]);
  const payload = mods.layout.serialize(store.getSnapshot(), workspaceById, null, { scope: 'tiles' });
  return payload !== null
    && payload.panes.length === 1
    && payload.panes.every((pane) => !String(pane.key).startsWith('float-'));
})());
check('拖动浮窗右边缘只改宽度', (() => {
  const next = mods.model.resizeFloatingBox(
    { x: 100, y: 100, width: 500, height: 400 }, 'e', 40, 0, { width: 1200, height: 800 },
  );
  return next.x === 100 && next.y === 100 && next.width === 540 && next.height === 400;
})());
check('拖动浮窗左边缘时右边界保持不动', (() => {
  const next = mods.model.resizeFloatingBox(
    { x: 100, y: 100, width: 500, height: 400 }, 'w', 60, 0, { width: 1200, height: 800 },
  );
  return next.x === 160 && next.width === 440 && next.x + next.width === 600;
})());
check('拖动浮窗上边缘时下边界保持不动', (() => {
  const next = mods.model.resizeFloatingBox(
    { x: 100, y: 100, width: 500, height: 400 }, 'n', 0, 60, { width: 1200, height: 800 },
  );
  return next.y === 160 && next.height === 340 && next.y + next.height === 500;
})());
check('浮窗向上缩放有下限且不越出面板顶部', (() => {
  const shrink = mods.model.resizeFloatingBox(
    { x: 100, y: 100, width: 500, height: 400 }, 'n', 0, 5000, { width: 1200, height: 800 },
  );
  const grow = mods.model.resizeFloatingBox(
    { x: 100, y: 100, width: 500, height: 400 }, 'n', 0, -5000, { width: 1200, height: 800 },
  );
  return shrink.height === 260 && shrink.y === 240
    && grow.height === 500 - 12 && grow.y === 12;
})());
check('最上层浮窗有金色焦点边框', (() => {
  const css = mods.styles.CSS;
  return /\.dshSplitWs_floatingPaneActive\{border-color:rgba\(214,197,155,\.55\)/.test(css)
    && /\.dshSplitWs_floatingPaneActive \.dshSplitWs_floatingTitle\{color:#e3d8bf/.test(css);
})());

check('浮窗内容层与缩放热区的层叠顺序固定（底部热区不能被输入框盖住）', (() => {
  const css = mods.styles.CSS;
  return /\.dshSplitWs_floatingBody\{position:relative;z-index:0/.test(css)
    && /\.dshSplitWs_floatResize\{position:absolute;z-index:20/.test(css);
})());
check('浮窗缩放有最小尺寸，且不越出面板', (() => {
  const min = mods.model.resizeFloatingBox(
    { x: 100, y: 100, width: 500, height: 400 }, 'se', -1000, -1000, { width: 1200, height: 800 },
  );
  const max = mods.model.resizeFloatingBox(
    { x: 100, y: 100, width: 500, height: 400 }, 'se', 5000, 5000, { width: 1200, height: 800 },
  );
  return min.width === 360 && min.height === 260
    && max.width === 1200 - 12 - 100 && max.height === 800 - 12 - 100;
})());

// --- 会话解析：分屏出来的窗格不镜像隔壁的会话 ---------------------------------------

const rows = [{ id: 's-1' }];
const sessionState = { byId: { 's-1': { id: 's-1', origin: 'user' } } };
check('跟随型窗格显示工作区的最新会话', resolvePaneSessionId({ sessionId: null, follow: true }, rows, sessionState, []) === 's-1');
check('分屏新窗格在选中会话前保持空白', resolvePaneSessionId({ sessionId: null, follow: false }, rows, sessionState, []) === undefined);
check('已钉住的会话始终优先', resolvePaneSessionId({ sessionId: 's-1', follow: false }, [], sessionState, []) === 's-1');

// --- 空白会话：不列进菜单，但「新建会话」优先复用它 --------------------------------

const blankState = {
  byId: {
    's-real': { id: 's-real', displayTitle: 'real', blank: false, origin: 'user', updatedAt: 1 },
    's-empty': { id: 's-empty', displayTitle: '', blank: true, origin: 'user', updatedAt: 9 },
    's-arch': { id: 's-arch', displayTitle: 'arch', blank: false, origin: 'user', updatedAt: 2 },
    's-sub': { id: 's-sub', displayTitle: 'sub', blank: false, origin: 'subagent', updatedAt: 3 },
  },
};
const blankWorkspace = { workspaceId: 'w', sessionIds: ['s-empty', 's-real', 's-arch', 's-sub'] };
check('会话菜单不列空白会话，子代理与归档照旧过滤', (() => {
  const rows = selectableSessions(blankWorkspace, blankState, ['s-arch']);
  return rows.length === 1 && rows[0].id === 's-real';
})());
check('任务分派传 includeBlank 时空白会话也进来（子代理/归档仍过滤）', (() => {
  const rows = selectableSessions(blankWorkspace, blankState, ['s-arch'], { includeBlank: true });
  return rows.length === 2
    && rows.some((row) => row.id === 's-empty')
    && rows.some((row) => row.id === 's-real');
})());
check('「新建会话」优先复用本工作区最近更新的空白会话', reusableBlankSession(blankWorkspace, blankState, [], []) === 's-empty');
check('被别的窗格占用的空白会话不会被抢走', reusableBlankSession(blankWorkspace, blankState, [], ['s-empty']) === undefined);
check('归档的空白会话不复用', reusableBlankSession(blankWorkspace, blankState, ['s-empty'], []) === undefined);
check('只有非空白会话时没有可复用的空会话', reusableBlankSession({ workspaceId: 'w2', sessionIds: ['s-real'] }, blankState, [], []) === undefined);

report();
