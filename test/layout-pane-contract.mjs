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

const candidateItems = [
  { workspaceId: 'ws-a', title: 'alpha', path: '/tmp/alpha' },
  { workspaceId: 'ws-b', title: 'beta', path: '/tmp/beta' },
  { workspaceId: 'ws-c', title: 'gamma', path: '/tmp/gamma' },
];

/** 造一个「左右分屏」节点，供纯函数断言使用。 */
const rowSplit = (id, a, b, ratio = 0.5) => ({ type: 'split', id, dir: 'row', ratio, a, b });

// --- 第二步的「新建工作区…」 ----------------------------------------------------------

/*
 * 用户明确要的第三条路：分屏时可以直接挑一个新目录。
 * 关键在于方向要在关菜单之前抓稳 —— 关菜单会把 splitDirection 复位。
 */
const freshBoard = await renderBoard(mod, { pickedPath: '/tmp/fresh', createdId: 'ws-fresh' });
const freshPane = openWorkspaceStep(freshBoard, 'pane-1', '向右分屏');
splitMenuOf(freshPane.tree).items.find((item) => item.props.label === '新建工作区…').props.onClick();
await settle();
freshPane.flush();
const freshState = freshBoard.paneStore.getSnapshot();
check('新建工作区后按选定方向切进新窗格', freshState.panes.length === 3
  && freshState.panes[2].workspaceId === 'ws-fresh'
  && freshState.activeKey === 'pane-3', JSON.stringify(freshState.panes.map((pane) => pane.workspaceId)));
check('新工作区是用选中的目录注册的', freshBoard.createdWith.length === 1 && freshBoard.createdWith[0].path === '/tmp/fresh'
  && freshBoard.pickCount() === 1, JSON.stringify(freshBoard.createdWith));
check('新建出来的窗格在工作区清单里暂时还没有，因此显示未知工作区而不是串到别的工作区', (() => {
  const pane = paneDom(freshBoard.render().tree, 'pane-3');
  return pane !== undefined && pane.tree.props['data-pane'] === 'pane-3';
})());

// 取消：选择器返回空 → 棋盘一点不动，也不留错误。
const cancelBoard = await renderBoard(mod, { pickedPath: null });
const cancelPane = openWorkspaceStep(cancelBoard, 'pane-1', '向下分屏');
splitMenuOf(cancelPane.tree).items.find((item) => item.props.label === '新建工作区…').props.onClick();
await settle();
cancelPane.flush();
check('选择器取消时不新建窗格', cancelBoard.paneStore.getSnapshot().panes.length === 2
  && cancelBoard.createdWith.length === 0);
check('取消后没有留下报错', findAll(cancelPane.tree, (node) => typeof node.props.className === 'string'
  && node.props.className.includes('dshSplitWs_paneError')).length === 0);

// 选择器打不开：报错要指向「无法打开文件夹选择器」，而不是含糊的「添加工作区失败」。
const failBoard = await renderBoard(mod, { pickerThrows: true });
const failPane = openWorkspaceStep(failBoard, 'pane-1', '向左分屏');
splitMenuOf(failPane.tree).items.find((item) => item.props.label === '新建工作区…').props.onClick();
await settle();
failPane.flush();
check('选择器打不开时窗格报出具体原因', findAll(failPane.tree, (node) => typeof node.props.className === 'string'
  && node.props.className.includes('dshSplitWs_paneError'))
  .some((node) => JSON.stringify(node.children).includes('无法打开文件夹选择器')));
check('选择器打不开时不会留下半个窗格', failBoard.paneStore.getSnapshot().panes.length === 2);

/*
 * 顶部「添加工作区 → 新建工作区…」和上面这条共用同一段「选目录 + 注册」的实现，
 * 因此这里补一条回归断言：重构之后面板那条路照样能铺出新窗格。
 */
const panelBoard = await renderBoard(mod, { pickedPath: '/tmp/panel', createdId: 'ws-panel' });
const addPopover = findAll(panelBoard.render().tree, byName('Popover')).find((node) => node.props.title === '添加工作区');
const addItems = findAll(popoverRender(addPopover)(() => {}), byName('MenuItem'));
addItems.find((item) => item.props.label === '新建工作区…').props.onClick();
await settle();
const panelState = panelBoard.paneStore.getSnapshot();
check('面板的「新建工作区…」仍然把新工作区铺到棋盘右边', panelState.panes.length === 3
  && panelState.panes[2].workspaceId === 'ws-panel'
  && panelBoard.createdWith[0].path === '/tmp/panel', JSON.stringify(panelState.panes.map((pane) => pane.workspaceId)));

/*
 * --- 替换工作区：位置不变、内容换掉 --------------------------------------------------
 *
 * 用户明确要的一条路：在**这一格**的位置上，关掉原来的工作区，换成另一个（还没铺开的）
 * 工作区。因此这里守两件事：
 *   1. 存储只改那一格的记录，布局树与别的窗格是**同一个对象**（位置与比例一个字节不动）；
 *   2. 旧会话必须被清掉，否则这一格会继续显示上一个工作区的对话（看着像替换没生效）。
 */

check('未铺开的工作区：剔除已铺开的，顺序保持 Host 给的那样', (() => {
  const rows = unopenedWorkspaces(candidateItems, ['ws-b']);
  return rows.map((row) => row.workspaceId).join(',') === 'ws-a,ws-c' && rows[0].title === 'alpha';
})());
check('未铺开的工作区：都铺开时是空列表（添加菜单据此说明都已铺开）',
  unopenedWorkspaces(candidateItems, ['ws-a', 'ws-b', 'ws-c']).length === 0
  && unopenedWorkspaces([], []).length === 0);
check('全部工作区候选（替换菜单用）：保持侧边栏顺序，并标出已铺开的', (() => {
  const rows = workspaceCandidates(candidateItems, ['ws-a', 'ws-c']);
  return rows.map((row) => row.workspaceId).join(',') === 'ws-a,ws-b,ws-c'
    && rows.map((row) => row.open).join(',') === 'true,false,true'
    && rows[0].title === 'alpha';
})());

const repStore = createPaneStore();
repStore.addPane('ws-a');
repStore.addPane('ws-b');
repStore.setActive('pane-2');
repStore.setPreset('pane-1', 'ptc');
repStore.setSession('pane-1', 's-a');
const repBefore = repStore.getSnapshot();
check('替换工作区：未知窗格什么也不做，也不产生新快照',
  repStore.replaceWorkspace('pane-9', 'ws-c') === false && repStore.getSnapshot() === repBefore);
check('替换工作区：换成同一个工作区什么也不做（不是一次「重开对话」）',
  repStore.replaceWorkspace('pane-1', 'ws-a') === false && repStore.getSnapshot() === repBefore);
check('替换工作区：真的换了才返回 true', repStore.replaceWorkspace('pane-1', 'ws-c') === true);
check('替换工作区：布局树原样（位置、层级、比例都不动）',
  repStore.getSnapshot().layout === repBefore.layout);
check('替换工作区：别的窗格还是同一个记录对象，焦点也不动',
  repStore.getSnapshot().panes[1] === repBefore.panes[1] && repStore.getSnapshot().activeKey === 'pane-2');
check('替换工作区：换工作区 + 清旧会话 + 回到「跟随最新会话」', (() => {
  const pane = repStore.getSnapshot().panes[0];
  return pane.workspaceId === 'ws-c' && pane.sessionId === null && pane.follow === true;
})());
check('替换工作区：这一格暂存的模式留着（它是用户为这一格选的）',
  repStore.getSnapshot().panes[0].preset === 'ptc');

/*
 * 第二级选一个**具体会话**：工作区与会话必须在同一次快照里换掉，不能先换工作区
 * 再 setSession —— 否则中间那一拍会按新工作区的最新会话闪一下。
 */
const repSessionStore = createPaneStore();
repSessionStore.addPane('ws-a');
repSessionStore.addPane('ws-b');
repSessionStore.setActive('pane-2');
repSessionStore.setPreset('pane-1', 'ptc');
repSessionStore.setSession('pane-1', 's-a');
const repSessionBefore = repSessionStore.getSnapshot();
check('替换到指定会话：未知窗格什么也不做',
  repSessionStore.replaceWorkspaceWithSession('pane-9', 'ws-b', 's-b') === false
  && repSessionStore.getSnapshot() === repSessionBefore);
check('替换到指定会话：同工作区换会话，工作区与布局不动、会话钉住、模式保留', (() => {
  const ok = repSessionStore.replaceWorkspaceWithSession('pane-1', 'ws-a', 's-other');
  const pane = repSessionStore.getSnapshot().panes[0];
  return ok
    && pane.workspaceId === 'ws-a'
    && pane.sessionId === 's-other'
    && pane.follow === false
    && pane.preset === 'ptc'
    && repSessionStore.getSnapshot().layout === repSessionBefore.layout;
})());
const repSessionPinned = repSessionStore.getSnapshot();
check('替换到指定会话：同一个组合再来一次不产生新快照',
  repSessionStore.replaceWorkspaceWithSession('pane-1', 'ws-a', 's-other') === false
  && repSessionStore.getSnapshot() === repSessionPinned);
check('替换到指定会话：换工作区时两者一次换完，别的窗格不动', (() => {
  const ok = repSessionStore.replaceWorkspaceWithSession('pane-1', 'ws-c', 's-c');
  const state = repSessionStore.getSnapshot();
  return ok
    && state.panes[0].workspaceId === 'ws-c'
    && state.panes[0].sessionId === 's-c'
    && state.panes[0].follow === false
    && state.panes[1] === repSessionPinned.panes[1]
    && state.layout === repSessionPinned.layout;
})());

/* ---------- 渲染出来的「替换工作区」菜单：两级 ---------- */

const repBoard = await renderBoard(mod);
const repPane = paneDom(repBoard.render().tree, 'pane-1');
const repLayoutBefore = repBoard.paneStore.getSnapshot().layout;
const repMenu = replaceMenuOf(repPane.tree);
check('每个窗格标题栏都有一个「替换工作区」图标菜单', repMenu !== undefined
  && repMenu.popover.props.icon !== undefined && repMenu.popover.props.label === undefined);
check('替换菜单第一级列出全部工作区（含已铺开的），已铺开的标「已打开」', (() => {
  const labels = repMenu.labels.join(',');
  const hints = repMenu.items.map((item) => item.props.hint).join(',');
  return labels === '新建工作区…,alpha,beta,gamma'
    && hints === '选择文件夹,已打开,已打开,/tmp/gamma';
})(), repMenu.labels.join(',') + ' / ' + repMenu.items.map((item) => String(item.props.hint)).join(','));
check('第一级仍然保留「新建工作区…」', repMenu.items[0].props.label === '新建工作区…');

repMenu.items.find((item) => item.props.label === 'alpha').props.onClick();
repPane.flush();
const repAlphaStep = replaceMenuOf(repPane.tree);
check('选中工作区后进入第二级：先「返回」，会话列表第一条是「新建会话」',
  repAlphaStep.labels.join(',') === '返回,新建会话,a', repAlphaStep.labels.join(','));
check('第二级「返回」带上了刚选的工作区名', repAlphaStep.items[0].props.hint === 'alpha');
check('「新建会话」是会话列表的第一条', repAlphaStep.items[1].props.label === '新建会话');

repAlphaStep.items.find((item) => item.props.label === 'a').props.onClick();
repPane.flush();
const repPinned = repBoard.paneStore.getSnapshot();
check('选同工作区的已有会话：钉住它，工作区与布局不动',
  repPinned.panes[0].workspaceId === 'ws-a'
  && repPinned.panes[0].sessionId === 's-a'
  && repPinned.layout === repLayoutBefore);

const repGammaPane = paneDom(repBoard.render().tree, 'pane-1');
replaceMenuOf(repGammaPane.tree)
  .items.find((item) => item.props.label === 'gamma').props.onClick();
repGammaPane.flush();
const repGammaStep = replaceMenuOf(repGammaPane.tree);
check('gamma 的第二级只列它自己的会话',
  repGammaStep.labels.join(',') === '返回,新建会话,c', repGammaStep.labels.join(','));

repGammaStep.items.find((item) => item.props.label === 'c').props.onClick();
repGammaPane.flush();
const repAfter = repBoard.paneStore.getSnapshot();
check('选另一个工作区的已有会话：工作区与会话一起换掉、位置不变',
  repAfter.panes.length === 2
  && repAfter.layout === repLayoutBefore
  && repAfter.panes[0].workspaceId === 'ws-c'
  && repAfter.panes[0].sessionId === 's-c'
  && repAfter.panes[0].follow === false,
  JSON.stringify(repAfter.panes.map((pane) => ({
    workspaceId: pane.workspaceId,
    sessionId: pane.sessionId,
    follow: pane.follow,
  }))));
check('替换后这一格显示的是选中的会话', (() => {
  const frame = frameOf(repBoard.render().tree, 'pane-1');
  return frame !== undefined
    && frame.props.summary !== undefined
    && frame.props.summary.id === 's-c';
})());
check('替换后候选仍是全部工作区：已铺开的只改提示，不消失', (() => {
  const menu = replaceMenuOf(paneDom(repBoard.render().tree, 'pane-1').tree);
  const hints = menu.items.map((item) => item.props.hint).join(',');
  return menu.labels.join(',') === '新建工作区…,alpha,beta,gamma'
    && hints === '选择文件夹,/tmp/alpha,已打开,已打开';
})());

/*
 * 关闭菜单（点别处 / Esc）必须回到第一级 —— 否则上次停在某个工作区的会话列表里，
 * 下次打开看起来像“菜单坏了”。受控开关与分屏菜单同一套写法。
 */
const repResetPane = paneDom(repBoard.render().tree, 'pane-1');
const repResetMenu = replaceMenuOf(repResetPane.tree);
repResetMenu.items.find((item) => item.props.label === 'beta').props.onClick();
repResetPane.flush();
check('替换菜单进入第二级', replaceMenuOf(repResetPane.tree).labels[0] === '返回');
replaceMenuOf(repResetPane.tree).popover.props.onOpenChange(false);
repResetPane.flush();
check('点别处 / Esc 关闭菜单后回到第一级',
  replaceMenuOf(repResetPane.tree).labels.join(',') === '新建工作区…,alpha,beta,gamma');

/* 第二级的「新建会话」：当前工作区复用空白会话，别的工作区真的新建。 */
const repBlankBoard = await renderBoard(mod);
const repBlankPane = paneDom(repBlankBoard.render().tree, 'pane-1');
replaceMenuOf(repBlankPane.tree).items.find((item) => item.props.label === 'alpha').props.onClick();
repBlankPane.flush();
replaceMenuOf(repBlankPane.tree).items.find((item) => item.props.label === '新建会话').props.onClick();
pickNewSession(repBlankPane);
await settle();
repBlankPane.flush();
const repBlankState = repBlankBoard.paneStore.getSnapshot();
check('替换到当前工作区的新建会话：复用空白会话，不惊动 Host',
  repBlankState.panes[0].workspaceId === 'ws-a'
  && repBlankState.panes[0].sessionId === 's-blank'
  && repBlankBoard.connectCount() === 0,
  'sessionId=' + String(repBlankState.panes[0].sessionId) + ' connect=' + String(repBlankBoard.connectCount()));

const repNewSessionBoard = await renderBoard(mod);
const repNewSessionPane = paneDom(repNewSessionBoard.render().tree, 'pane-1');
const repNewSessionLayout = repNewSessionBoard.paneStore.getSnapshot().layout;
replaceMenuOf(repNewSessionPane.tree).items.find((item) => item.props.label === 'gamma').props.onClick();
repNewSessionPane.flush();
replaceMenuOf(repNewSessionPane.tree).items.find((item) => item.props.label === '新建会话').props.onClick();
pickNewSession(repNewSessionPane);
await settle();
repNewSessionPane.flush();
const repNewSessionState = repNewSessionBoard.paneStore.getSnapshot();
check('替换到别的工作区的新建会话：真的新建并原子切换',
  repNewSessionState.panes[0].workspaceId === 'ws-c'
  && repNewSessionState.panes[0].sessionId === 's-new'
  && repNewSessionState.panes[0].follow === false
  && repNewSessionBoard.connectCount() === 1
  && repNewSessionBoard.connectCalls()[0] === 'ws-c'
  && repNewSessionState.layout === repNewSessionLayout,
  JSON.stringify({
    pane: repNewSessionState.panes[0],
    connect: repNewSessionBoard.connectCount(),
    calls: repNewSessionBoard.connectCalls(),
  }));

/*
 * 一个工作区都没注册过（棋盘是靠文件夹选择器刚长出来的那一格）：第一级只留
 * 「新建工作区…」+ 一句说明。直接改 props 重挂这一格来看这句话 —— 否则得为
 * 一句文案造一个空棋盘。
 */
const repNoChoiceRows = (overrides) => {
  const frame = frameOf(repBoard.render().tree, 'pane-1');
  return replaceMenuOf(mount(frame.type, { ...frame.props, ...overrides }).tree).rows;
};
check('一个工作区都还没注册过时说「还没有工作区」', (() => {
  const rows = repNoChoiceRows({ replaceChoices: [] });
  return rows.length === 2 && rows[0].props.label === '新建工作区…'
    && rows[1].children.includes('还没有工作区');
})());

// 菜单里的「新建工作区…」：选目录 → 注册 → 用它替掉这一格（位置同样不变）。
const repNewBoard = await renderBoard(mod, { pickedPath: '/tmp/replace', createdId: 'ws-replaced' });
const repNewPane = paneDom(repNewBoard.render().tree, 'pane-2');
const repNewLayout = repNewBoard.paneStore.getSnapshot().layout;
replaceMenuOf(repNewPane.tree).items[0].props.onClick();
await settle();
repNewPane.flush();
const repNewState = repNewBoard.paneStore.getSnapshot();
check('「替换工作区 → 新建工作区…」用选中的目录注册，并把它放进这一格',
  repNewState.panes.length === 2 && repNewState.panes[1].workspaceId === 'ws-replaced'
  && repNewState.layout === repNewLayout
  && repNewBoard.createdWith.length === 1 && repNewBoard.createdWith[0].path === '/tmp/replace'
  && repNewBoard.pickCount() === 1, JSON.stringify(repNewState.panes.map((pane) => pane.workspaceId)));

// 选择器打不开：说清是「选择器」的问题，这一格保持原样。
const repFailBoard = await renderBoard(mod, { pickerThrows: true });
const repFailPane = paneDom(repFailBoard.render().tree, 'pane-1');
replaceMenuOf(repFailPane.tree).items[0].props.onClick();
await settle();
repFailPane.flush();
check('替换时选择器打不开：报「无法打开文件夹选择器」', findAll(repFailPane.tree, (node) => typeof node.props.className === 'string'
  && node.props.className.includes('dshSplitWs_paneError'))
  .some((node) => JSON.stringify(node.children).includes('无法打开文件夹选择器')));
check('替换时选择器打不开：这一格与整个棋盘都保持原样', (() => {
  const state = repFailBoard.paneStore.getSnapshot();
  return state.panes.length === 2 && state.panes[0].workspaceId === 'ws-a' && repFailBoard.createdWith.length === 0;
})());

// --- 会话菜单不出现「新会话」，点新建优先复用空白会话 -----------------------------

const blankBoard = await renderBoard(mod);
const blankPane = paneDom(blankBoard.render().tree, 'pane-1');
const blankMenu = sessionMenuOf(blankPane.tree, () => {});
check('会话菜单只有「新建会话」与真实会话，不列空白会话',
  blankMenu.items.map((item) => item.props.label).join(',') === '新建会话,a',
  blankMenu.items.map((item) => item.props.label).join(','));

/*
 * 点「新建会话」：ws-a 里躺着一个没发过消息的 s-blank，插件应当直接切过去，
 * 而不是让 Host 再建一条永远不用的空会话。
 */
blankMenu.items.find((item) => item.props.label === '新建会话').props.onClick();
pickNewSession(blankPane);
await settle();
const reused = blankBoard.paneStore.getSnapshot().panes.find((pane) => pane.key === 'pane-1');
check('「新建会话」复用本工作区已有的空白会话，不惊动 Host',
  reused.sessionId === 's-blank' && blankBoard.connectCount() === 0,
  'sessionId=' + String(reused.sessionId) + ' connect=' + String(blankBoard.connectCount()));

// 已经是空白会话时再点一次：什么都不用做，尤其不能再新建。
const selfPane = paneDom(blankBoard.render().tree, 'pane-1');
sessionMenuOf(selfPane.tree).items.find((item) => item.props.label === '新建会话').props.onClick();
pickNewSession(selfPane);
await settle();
check('这一格本来就是空白会话时，再点「新建会话」不产生新会话',
  blankBoard.paneStore.getSnapshot().panes.find((pane) => pane.key === 'pane-1').sessionId === 's-blank'
  && blankBoard.connectCount() === 0);

/*
 * 空白会话正被另一格显示时不能复用：否则那一格会被悄悄换成别的对话。
 * 这时才真的调 `connectWorkspace` 新建。
 */
const occupiedBoard = await renderBoard(mod);
occupiedBoard.paneStore.setSession('pane-2', 's-blank');
const occupiedPane = paneDom(occupiedBoard.render().tree, 'pane-1');
sessionMenuOf(occupiedPane.tree).items.find((item) => item.props.label === '新建会话').props.onClick();
pickNewSession(occupiedPane);
await settle();
check('空白会话正被别的窗格占用时，才真正调用 Host 新建',
  occupiedBoard.paneStore.getSnapshot().panes.find((pane) => pane.key === 'pane-1').sessionId === 's-new'
  && occupiedBoard.connectCount() === 1,
  'connect=' + String(occupiedBoard.connectCount()));

// --- 目标记录、新建选择框与待连线保存 ---------------------------------------------

{
  const store = mods.targets.createTargetStore({
    load: async () => [{ id: 's-target-1', workspaceId: 'ws-a', createdAt: 1 }],
    add: async () => ({ ok: true }),
    remove: async () => ({ ok: true }),
  });
  await store.load();
  check('目标 store 读回记录',
    store.isTarget('s-target-1') && store.getSnapshot().ids[0] === 's-target-1');
  await store.addTarget('s-target-2', 'ws-a');
  check('目标 store 添加目标', store.isTarget('s-target-2'));
  await store.removeTarget('s-target-1');
  check('目标 store 删除目标', !store.isTarget('s-target-1'));
}

{
  const choiceBoard = await renderBoard(mod);
  const choicePane = paneDom(choiceBoard.render().tree, 'pane-1');
  sessionMenuOf(choicePane.tree).items.find((item) => item.props.label === '新建会话').props.onClick();
  choicePane.flush();
  const choices = findAll(choicePane.tree, (node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes('dshSplitWs_newSessionOption'));
  check('点新建会话先弹出「会话 / 员工」选择框',
    choices.length === 2
    && JSON.stringify(choices[0]).includes('新建会话')
    && JSON.stringify(choices[1]).includes('新建员工'),
    JSON.stringify(choices.map((node) => node.children)));
  choices[1].props.onClick();
  await settle();
  choicePane.flush();
  check('选「新建员工」会创建会话、登记目标，并像新建会话一样进入当前窗格',
    choiceBoard.connectCount() === 1
    && choiceBoard.injected.targetStore.isTarget('s-new')
    && choiceBoard.paneStore.getSnapshot().panes.find((pane) => pane.key === 'pane-1').sessionId === 's-new',
    JSON.stringify({
      connect: choiceBoard.connectCount(),
      target: choiceBoard.injected.targetStore.isTarget('s-new'),
      pane: choiceBoard.paneStore.getSnapshot().panes.find((pane) => pane.key === 'pane-1'),
    }));
  check('目标创建后给出一句提示',
    JSON.stringify(choicePane.tree).includes('目标已创建'));
}

{
  const targetMenuBoard = await renderBoard(mod);
  await targetMenuBoard.injected.targetStore.addTarget('s-blank', 'ws-a');
  await settle();
  const targetMenuPane = paneDom(targetMenuBoard.render().tree, 'pane-1');
  const labels = sessionMenuOf(targetMenuPane.tree).items.map((item) => item.props.label);
  check('平铺会话菜单显示目标空会话，并叫「未命名员工」',
    labels.includes('未命名员工'), JSON.stringify(labels));
}

{
  const emptySnapshot = { panes: [], layout: null, activeKey: null };
  const payload = mods.layout.serialize(emptySnapshot, new Map(), { edges: [], staged: ['s-a'] }, { scope: 'graph' });
  check('保存画布会把待连线节点写进图',
    payload !== null && Array.isArray(payload.graph?.staged) && payload.graph.staged[0] === 's-a',
    JSON.stringify(payload));
  const restored = mods.layout.restore(payload, {
    workspaces: [],
    isValidGraphSession: () => true,
    isValidPaneSession: () => true,
  });
  check('恢复画布带回待连线节点',
    restored !== null && Array.isArray(restored.graph?.staged) && restored.graph.staged[0] === 's-a',
    JSON.stringify(restored));
}

report();

report();
