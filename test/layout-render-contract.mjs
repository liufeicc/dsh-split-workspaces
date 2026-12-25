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

// --- 渲染出的棋盘 -------------------------------------------------------------------

const board = await renderBoard(mod);

const tree = board.render().tree;
const splits = findAll(tree, byData('data-split'));
check('两个窗格渲染成一条左右分隔', splits.length === 1 && splits[0].props['data-dir'] === 'row');
/*
 * 分屏的孩子**就是窗格本身**，中间不再套一层占位 div。
 *
 * 这不是排版口味：React 只在**兄弟节点之间**按 key 匹配。两个窗格是兄弟，交换布局树里
 * 两个叶子的 key 才会让它整体搬动这两棵子树，而不是卸载重建 —— 重建会让会话引用松手，
 * 两边的对话都重开一遍。「拖动标题栏交换位置」就是靠这一条保住会话的。
 */
check('分屏的孩子就是窗格本身（React 才能按 key 整体搬动它们）', splits[0].children[0].type.name === 'PaneFrame' && splits[0].children[2].type.name === 'PaneFrame',
  splits[0].children.map((child) => (child === null ? 'null' : (typeof child.type === 'function' ? child.type.name : String(child.type)))).join(','));
check('分隔条两侧各占一半宽度，比例写在窗格自己的 flexGrow 上', splits[0].children[0].props.grow === 0.5 && splits[0].children[2].props.grow === 0.5,
  String(splits[0].children[0].props.grow) + ' / ' + String(splits[0].children[2].props.grow));
check('比例真的落到了窗格的 style 上', framesOf(tree).every((frame) => mount(frame.type, frame.props).tree.props.style.flexGrow === 0.5));
const splitterEl = splits[0].children[1];
check('分隔条是一个分隔符组件', splitterEl.type.name === 'Splitter' && splitterEl.props.dir === 'row');
const paneDoms = framesOf(tree).map((frame) => mount(frame.type, frame.props).tree);
check('每个窗格标题栏都有一个分屏菜单，四个方向齐全', paneDoms.length === 2 && paneDoms.every((dom) => {
  const menu = splitMenuOf(dom);
  return menu !== undefined && menu.labels.join(',') === '向左分屏,向右分屏,向上分屏,向下分屏';
}));
check('分屏菜单的触发器是纯图标按钮（省标题栏横向空间）', paneDoms.every((dom) => {
  const menu = splitMenuOf(dom);
  return menu !== undefined && menu.popover.props.icon !== undefined && menu.popover.props.label === undefined;
}));

/*
 * 标题栏的每个孩子都必须有固定 key。
 *
 * React 对没有 key 的兄弟节点按位置匹配：一旦「可选孩子」（模式选择器、焦点标记）
 * 出现或消失，位置就会错开，React 会把用户刚按下鼠标的按钮复用成别的控件，
 * 于是 click 落到错误的处理函数上 —— 真实出现过的症状是「点『向下分屏』变成向右分屏」。
 */
check('窗格标题栏的每个孩子都带固定 key', paneDoms.every((dom) => {
  const head = paneHeadOf(dom);
  if (head === undefined) return false;
  const children = (head.children ?? []).flat().filter(Boolean);
  const keys = children.map((child) => child.props.key);
  return keys.every((key) => typeof key === 'string' && key !== '') && new Set(keys).size === keys.length;
}));
check('对话本体与错误行也带 key，出错时不会挪动对话位置', (() => {
  const pane = framesOf(tree)[0];
  const section = mount(pane.type, pane.props).tree;
  const keys = (section.children ?? []).flat().filter(Boolean).map((child) => child.props.key);
  return keys.includes('head') && keys.includes('body') && new Set(keys).size === keys.length;
})());

// 焦点变化不能改变标题栏的「孩子结构」：否则按下鼠标的按钮会被复用成别的控件。
const headShape = (dom) => (paneHeadOf(dom).children ?? []).flat().filter(Boolean)
  .map((child) => (typeof child.type === 'function' ? child.type.name : String(child.type)) + '#' + String(child.props.key));
const unfocusedShape = headShape(paneDoms[1]);
const focusBoard = await renderBoard(mod);
paneDom(focusBoard.render().tree, 'pane-1').tree.props.onPointerDownCapture();
check('把焦点切到另一个窗格后，标题栏结构（类型 + key）完全一致', (() => {
  const focused = paneDom(focusBoard.render().tree, 'pane-2');
  return headShape(focused.tree).join('|') === unfocusedShape.join('|');
})(), unfocusedShape.join('|'));

/*
 * 用户明确要求顶部标题栏只留标题与「添加工作区」：说明小字、「均分」「全部关闭」
 * 三个入口都删掉。均分仍然可以双击分隔条做到（见 drag-contract.mjs），
 * 关掉所有窗格仍然可以逐格关，因此这里只守住「这三个入口不再渲染」。
 */
check('顶部标题栏只剩标题与「添加工作区」：说明小字、均分、全部关闭都已移除', (() => {
  const hintGone = findAll(tree, (node) => node.props.className === 'dshSplitWs_hint').length === 0;
  const balanceGone = findAll(tree, (node) => node.props.title === '把所有分隔条移回中间位置').length === 0;
  const closeAllGone = findAll(tree, (node) => (node.children ?? []).includes('全部关闭')).length === 0;
  const addKept = findAll(tree, byName('Popover')).some((node) => node.props.title === '添加工作区');
  return hintGone && balanceGone && closeAllGone && addKept;
})());

/*
 * 分隔条的拖动（改比例）、键盘微调、双击均分，以及窗格标题栏的拖动交换，都属于「拖动」域，
 * 断言在 `drag-contract.mjs`。这里只留结构性的这一条：它必须声明成一个分隔符、且真的可聚焦。
 */
const dividerEl = mount(splitterEl.type, splitterEl.props);
check('分隔条声明成分隔符且可聚焦', dividerEl.tree.props.role === 'separator' && dividerEl.tree.props.tabIndex === 0
  && dividerEl.tree.props['aria-orientation'] === 'vertical');

// 焦点只有一处表达：整条标题栏是蓝色渐变 + 白字（窗格本身不加高亮框）。
check('焦点不用窗格外框表示', !/\.dshSplitWs_pane\[data-active=true\]\{/.test(mods.styles.CSS));
const activeHeadRule = /\.dshSplitWs_pane\[data-active=true\] \.dshSplitWs_paneHead\{([^}]*)\}/.exec(mods.styles.CSS);
const activeHead = activeHeadRule === null ? '' : activeHeadRule[1];
// 这条是踩过的坑：--dsw-alias-brand-primary 在深色主题里是近白的中性填充色，
// 拿它当底再写白字会白底白字；所以底色取的是蓝色强调色。
check('标题栏底色用蓝色强调色', activeHead.includes('var(--dshSplitWs-accent)') && activeHead.includes('background:linear-gradient('), activeHead);
check('标题栏底色不再用那支中性填充色', !/background:var\(--dsw-alias-brand-primary\)/.test(activeHead), activeHead);
check('强调色变量本身带静态蓝兜底，不会退回那支中性填充色', (() => {
  const rule = /\.dshSplitWs_root\{([^}]*)\}/.exec(mods.styles.CSS);
  if (rule === null) return false;
  const decl = /--dshSplitWs-accent:([^;]*)/.exec(rule[1]);
  return decl !== null
    && decl[1].includes('--dsw-alias-brand-primary-new-colorprimary-new-color')
    && decl[1].includes('--dsw-static-deepseek-500')
    && !decl[1].includes('--dsw-alias-brand-primary,');
})());
check('平铺面板根节点隔离层叠上下文，浮窗不会盖住确认弹层', (() => {
  const rule = /\.dshSplitWs_root\{([^}]*)\}/.exec(mods.styles.CSS);
  return rule !== null && rule[1].includes('position:relative;z-index:0');
})());
check('渐变两端都把蓝压深（白字才有对比度）', (activeHead.match(/color-mix\(in srgb,var\(--dshSplitWs-accent\) \d+%,var\(--dsw-static-neutral-1000\)\)/g) ?? []).length >= 3, activeHead);
check('标题栏文字是白色 token（用户明确要求白字）', /color:var\(--dsw-static-neutral-00\)/.test(activeHead), activeHead);
check('焦点样式里没有写死的白字/黑字', !/color:#fff/.test(mods.styles.CSS) && !/color:rgba\(255,255,255/.test(mods.styles.CSS) && !/color:#000/.test(mods.styles.CSS));

/*
 * 白字在整条渐变上都得看得清，所以把渐变实际算一遍。
 *
 * 强调色在深浅主题下解析成两支蓝（#5686fe / #4176e6，取自主题包的 token 定义），
 * 渐变每一端都是「强调色 × 百分比 + 黑」，按 WCAG 算与白字的对比度。
 */
const gradientStops = (activeHead.match(/color-mix\(in srgb,var\(--dshSplitWs-accent\) (\d+)%,var\(--dsw-static-neutral-1000\)\)/g) ?? [])
  .map((stop) => Number(/ (\d+)%/.exec(stop)[1]));
check('渐变有三个色标，都能解析出百分比', gradientStops.length === 3 && gradientStops.every((value) => Number.isFinite(value)), JSON.stringify(gradientStops));
for (const [themeName, accent] of [['深色主题', '#5686fe'], ['浅色主题', '#4176e6']]) {
  const worst = Math.min(...gradientStops.map((percent) => contrastRatio(mixWithBlack(accent, percent), '#ffffff')));
  check(themeName + '下白字在渐变最亮处也达到 4.5:1（实际 ' + worst.toFixed(2) + ':1）', worst >= 4.5, accent + ' stops=' + JSON.stringify(gradientStops));
}
// 反例：直接用纯强调色当底，白字对比度是不够的 —— 这正是要压深渐变的原因。
check('对照：不压深的纯强调色配白字达不到 4.5:1', contrastRatio('#5686fe', '#ffffff') < 4.5, contrastRatio('#5686fe', '#ffffff').toFixed(2));
check('标题栏里的文字与图标只继承颜色', /\.dshSplitWs_pane\[data-active=true\] \.dshSplitWs_wsName\{color:inherit\}/.test(mods.styles.CSS)
  && /\.dshSplitWs_pane\[data-active=true\] \.dshSplitWs_trigger\{color:inherit/.test(mods.styles.CSS)
  && /\.dshSplitWs_pane\[data-active=true\] \.dshSplitWs_iconButton\{color:inherit/.test(mods.styles.CSS));
// 标题栏按钮的 hover/展开底色：从「currentColor 调淡」换成「黑色压深」。
// 这不是口味问题：焦点标题栏上 currentColor 就是白，白字配「白 24% 压出来的浅灰蓝底」
// 实测只有 3.5:1，字糊在灰底上（用户的原话：下拉框灰色太难看、看不清字）。
check('标题栏里的 hover 底色是黑色压深', /\.dshSplitWs_pane\[data-active=true\] \.dshSplitWs_iconButton:hover:not\(:disabled\)\{background:color-mix\(in srgb,var\(--dsw-static-neutral-1000\)/.test(mods.styles.CSS)
  && /\.dshSplitWs_pane\[data-active=true\] \.dshSplitWs_trigger:hover:not\(:disabled\)\{background:color-mix\(in srgb,var\(--dsw-static-neutral-1000\)/.test(mods.styles.CSS));
check('展开态是最实的黑底（配白字）', /\.dshSplitWs_pane\[data-active=true\] \.dshSplitWs_triggerOpen\{border-color:transparent;background:var\(--dsw-static-neutral-1000\);/.test(mods.styles.CSS)
  && /\.dshSplitWs_pane\[data-active=true\] \.dshSplitWs_iconButtonOpen\{background:var\(--dsw-static-neutral-1000\);/.test(mods.styles.CSS));
check('标题栏按钮不再拿 currentColor 调淡当底色', !/\.dshSplitWs_pane\[data-active=true\][^{]*\{background:color-mix\(in srgb,currentColor/.test(mods.styles.CSS));
/*
 * 数值断言：底色是「最亮的那一端渐变」压黑来的，所以白字在最亮处也必须达标。
 * `kept` 是压黑之后仍然保留的底色百分比（0 = 纯黑），与上面两条规则里的黑量一一对应。
 */
for (const [themeName, accent] of [['深色主题', '#5686fe'], ['浅色主题', '#4176e6']]) {
  const brightestStop = mixWithBlack(accent, Math.max(...gradientStops));
  for (const [stateName, kept] of [['hover（黑 50%）', 50], ['展开（纯黑）', 0]]) {
    const ratio = contrastRatio(mixWithBlack(brightestStop, kept), '#ffffff');
    check(themeName + '下' + stateName + '白字达到 4.5:1（实际 ' + ratio.toFixed(2) + ':1）', ratio >= 4.5, brightestStop);
  }
}
check('标题栏里不再有单独的焦点胶囊', !/dshSplitWs_focusPill/.test(mods.styles.CSS) && mods.styles.css.focusPill === undefined);

/*
 * 展开后的「下拉框」面板底色。
 *
 * 原先用 --dsw-alias-bg-overlay，它在深色主题里是 #61666b 的中灰 —— 用户的原话是
 * 「标题栏上下拉框灰色太难看、看不清字」：白字压上去只剩 5.1:1，次要文字（「当前」
 * 「当前会话已开始…」）只有 3.3:1。改用「抬升表面」token（深色 #2c2c2e / 浅色 #fff）。
 */
const popoverRule = /\.dshSplitWs_popoverList\{([^}]*)\}/.exec(mods.styles.CSS);
const popoverDecl = popoverRule === null ? '' : popoverRule[1];
check('下拉框面板底色不用那支中灰 overlay', popoverDecl.includes('background:var(--dsw-alias-bg-layer-2)') && !popoverDecl.includes('bg-overlay'), popoverDecl);
check('下拉框里没有别的规则还在用 bg-overlay', !/background:var\(--dsw-alias-bg-overlay\)/.test(mods.styles.CSS));
// 面板自己就是 bg-layer-2，菜单项的 hover 必须换一支，否则深色主题下按下去没有任何反应。
check('菜单项 hover 不再用面板自己的底色', !/\.dshSplitWs_menuItem:hover\{background:var\(--dsw-alias-bg-layer-2\)\}/.test(mods.styles.CSS)
  && /\.dshSplitWs_menuItem:hover\{background:color-mix\(in srgb,currentColor/.test(mods.styles.CSS));
/*
 * 数值断言：写死的是主题包里那几支 token 的实际取值
 * （深色 bg-layer-2 = bluish-850 #2c2c2e、label-primary = bluish-50 #f9fafb、label-secondary = bluish-300 #cfd3d6；
 *  浅色 bg-layer-2 = bluish-00 #fff、label-primary = bluish-1000 #0f1115、label-secondary = bluish-600 #81858c）。
 */
for (const [themeName, surface, primary, secondary] of [
  ['深色主题', '#2c2c2e', '#f9fafb', '#cfd3d6'],
  ['浅色主题', '#ffffff', '#0f1115', '#81858c'],
]) {
  const body = contrastRatio(primary, surface);
  check(themeName + '下下拉框正文达到 4.5:1（实际 ' + body.toFixed(2) + ':1）', body >= 4.5, surface);
  // 深色主题是本次要修的那一支：3.85:1 → 9.25:1。
  if (themeName === '深色主题') {
    check(themeName + '下下拉框次要文字达到 4.5:1（实际 ' + contrastRatio(secondary, surface).toFixed(2) + ':1）', contrastRatio(secondary, surface) >= 4.5, surface);
  } else {
    /*
     * 浅色主题的次要文字用的是平台自己的 --dsw-alias-label-secondary（bluish-600 #81858c），
     * 它在任何浅底上都只有 3.x:1 —— 这是那支 token 自身的取值，不是这次换底色引入的。
     * 这里只守住「不比换底色之前更差」，要真提亮得改 label-secondary，那是平台的事。
     */
    const before = contrastRatio(secondary, '#e9ecf2');
    const after = contrastRatio(secondary, surface);
    check('浅色主题下次要文字没有变差（' + before.toFixed(2) + ':1 → ' + after.toFixed(2) + ':1，平台 token 自身限制）', after >= before, after.toFixed(2));
  }
}
// 对照：原来的中灰底，次要文字根本达不到 4.5:1 —— 这正是要换底色的原因。
check('对照：原来的中灰底下次要文字不达标', contrastRatio('#cfd3d6', '#61666b') < 4.5, contrastRatio('#cfd3d6', '#61666b').toFixed(2));

// 焦点高亮：默认第一个窗格，点击另一个后跟着走。
const firstTree = board.render().tree;
const firstPane = paneDom(firstTree, 'pane-1');
const secondPane = paneDom(firstTree, 'pane-2');
check('默认焦点在第一个窗格上', firstPane.tree.props['data-active'] === 'true' && secondPane.tree.props['data-active'] === 'false');
// 点击高亮挂在按下那一刻（送光标是另一件事，挂在 click 上，见 focus-contract.mjs）。
secondPane.tree.props.onPointerDownCapture();
check('点击窗格就把焦点交给它', board.paneStore.getSnapshot().activeKey === 'pane-2');
const secondTree = board.render().tree;
check('焦点样式跟着新窗格走', paneDom(secondTree, 'pane-2').tree.props['data-active'] === 'true' && paneDom(secondTree, 'pane-1').tree.props['data-active'] === 'false');
check('焦点只落在一个窗格上', [paneDom(secondTree, 'pane-1').tree.props['data-active'], paneDom(secondTree, 'pane-2').tree.props['data-active']].join(',') === 'false,true');


/*
 * 从窗格标题栏的分屏菜单分屏，是**两步**：先选方向，再选往新窗格里放哪个工作区。
 * 直接沿用当前窗格的工作区再开一格是旧的错误行为（用户明确要求改掉）。
 */
const beforeNew = board.paneStore.getSnapshot().panes.length;
const splitPane = paneDom(secondTree, 'pane-2');
const directionStep = splitMenuOf(splitPane.tree);
check('分屏菜单第一步是四个方向', directionStep.labels.join(',') === '向左分屏,向右分屏,向上分屏,向下分屏');
directionStep.items.find((item) => item.props.label === '向下分屏').props.onClick();
splitPane.flush();
check('点了方向不会立刻分屏（要先选工作区）', board.paneStore.getSnapshot().panes.length === beforeNew);
check('触发器图标跟着已选方向走', splitMenuOf(splitPane.tree).popover.props.icon.props.direction === 'down');

const pickStep = splitMenuOf(splitPane.tree);
check('第二步先提示要选工作区，再给「返回」', pickStep.rows[0].props.className === 'dshSplitWs_menuNote'
  && pickStep.rows[0].children.includes('选择要放进新窗格的工作区')
  && pickStep.labels[0] === '返回'
  && pickStep.items[0].props.hint === '向下分屏', pickStep.labels.join(','));
check('第二步在工作区列表前提供「新建工作区…」', pickStep.items[1].props.label === '新建工作区…'
  && pickStep.items[1].props.hint === '选择文件夹', pickStep.items[1].props.label + ' / ' + String(pickStep.items[1].props.hint));
check('第二步列出全部工作区：没铺开的在前，已铺开的在后并标「已打开」', (() => {
  const labels = pickStep.labels.slice(2).join(',');
  const hints = pickStep.items.slice(2).map((item) => item.props.hint).join(',');
  return labels === 'gamma,alpha,beta' && hints === '/tmp/gamma,已打开,已打开';
})(), pickStep.labels.join(',') + ' / ' + pickStep.items.map((item) => String(item.props.hint)).join(','));

pickStep.items.find((item) => item.props.label === 'gamma').props.onClick();
splitPane.flush();
const afterNew = board.paneStore.getSnapshot();
check('向下分屏新增一个窗格', afterNew.panes.length === beforeNew + 1 && afterNew.panes[afterNew.panes.length - 1].key === 'pane-3');
check('新窗格用的是选中的工作区，不是被切窗格的工作区', afterNew.panes[2].workspaceId === 'ws-c' && afterNew.panes[1].workspaceId === 'ws-b');
check('新窗格与原窗格上下排列', findAll(board.render().tree, byData('data-split')).some((node) => node.props['data-dir'] === 'col'));
check('分屏后焦点在新窗格上', afterNew.activeKey === 'pane-3');
check('选完工作区后菜单回到第一步，下次打开不会停在上次的方向上', splitMenuOf(splitPane.tree).labels.join(',') === '向左分屏,向右分屏,向上分屏,向下分屏');

const newPane = paneDom(board.render().tree, 'pane-3');
const provider = findAll(newPane.tree, byName('SessionProvider'))[0];
check('新窗格没有绑定会话，因此不会镜像隔壁的对话', provider !== undefined && provider.props.session === undefined);
check('新窗格提示先选会话而不是直接空白', provider !== undefined
  && findAll(provider.props.empty(), (node) => node.children.includes('为这个窗格选择会话，或新建会话')).length === 1);
check('新窗格自己就带着焦点标记', newPane.tree.props['data-active'] === 'true');

/*
 * 受控关闭的另一条路径：点别处 / 按 Esc 时 Popover 只回调 `onOpenChange`，
 * 分屏菜单同样要回到第一步，否则下次打开会停在上次选的方向上。
 */
const escapeMenu = paneDom(board.render().tree, 'pane-3');
splitMenuOf(escapeMenu.tree).items.find((item) => item.props.label === '向上分屏').props.onClick();
escapeMenu.flush();
check('再点方向仍然只进第二步', splitMenuOf(escapeMenu.tree).labels[0] === '返回');
splitMenuOf(escapeMenu.tree).popover.props.onOpenChange(false);
escapeMenu.flush();
check('点别处 / Esc 关闭菜单后回到第一步', splitMenuOf(escapeMenu.tree).labels.join(',') === '向左分屏,向右分屏,向上分屏,向下分屏');

/*
 * 会话引用必须带上 `splitWorkspaces` 来源。
 *
 * 2026-12-09 的真机回归：`useSessionReference` 抽块后仍引用 `model.SESSION_SOURCE`，
 * 该标识符在新块里不存在，effect 抛 ReferenceError，界面永远停在「正在打开会话…」。
 * 离线测试当时用的是不记录参数的 retain 替身，所以没拦住；这条断言把来源钉住。
 */
/*
 * 默认替身不执行 effect；这里临时打开，挂载一个窗格，让 useSessionReference 真正跑。
 */
ReactStub.effectsEnabled = true;
paneDom(board.render().tree, 'pane-1');
ReactStub.effectsEnabled = false;
const retained = board.retainCalls();
check('窗格拿到会话引用，且来源是 splitWorkspaces',
  retained.length > 0 && retained.every((call) => call.options?.source === 'splitWorkspaces'),
  JSON.stringify(retained.slice(0, 2)));

report();
