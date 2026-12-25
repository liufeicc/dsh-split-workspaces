/**
 * 「设计模式：委派图」的渲染契约测试。
 *
 * 覆盖：顶部模式切换、卡片与箭头、删除回调、绑定同步真的发出请求、浮窗、
 * 改名/工作说明弹层。纯模型与远端命名空间在 `graph-contract.mjs`。
 *
 * 跑法：`node test/graph-render-contract.mjs`
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ReactStub, loadBundle, createStubContext, mount, settle, findAll, byName } from './harness.mjs';
import { check, report, renderBoard } from './board.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const mod = await loadBundle(join(here, '..', 'client.js'), { react: ReactStub });

// ────────────────────────────── 三、渲染 ──────────────────────────────

const board = await renderBoard(mod, {});
const injected = board.stub.registered.find((definition) => definition.name === 'main').inject();

/** 从当前棋盘渲染树里找设计画布元素。 */
function graphBoardOf(tree) {
  const node = findAll(tree, byName('GraphBoard'))[0];
  return node === undefined ? undefined : mount(node.type, node.props);
}

const tree = board.render().tree;

/*
 * 右侧栏（便签墙 + 活动流）必须被识别。
 *
 * 这条断言是为一个真实事故补的：`GraphRail` 加上 `React.memo()` 之后，组件类型
 * 从函数变成带 `$$typeof` 的对象，而 `renderRailFrame` 当时只判断
 * `typeof rail === 'function'`，于是一路返回 null —— 整条右侧栏在真机上消失。
 *
 * 这里**手工构造** memo 形态的对象，不依赖测试替身：替身的 memo 返回原函数，
 * 永远复现不了这个问题。
 */
{
  const mods = await mod.test.chunks;
  const memoComponent = {
    $$typeof: Symbol.for('react.memo'),
    type: function RailProbe() { return null; },
  };
  const deps = {
    railResizing: false,
    railCollapsed: false,
    railWidth: 620,
    beginRailResize: () => {},
    actions: {},
    t: (key) => key,
    cards: [],
    live: function LiveProbe() { return null; },
    setRailCollapsed: () => {},
    css: mods.styles.css,
    cx: mods.styles.cx,
  };
  const frame = mods.graphRailState.renderRailFrame({ ...deps, rail: memoComponent });
  check('memo 包过的右侧栏组件仍被识别（组件类型可以是对象）', frame !== null && frame !== undefined, String(frame));
  const emptyFrame = mods.graphRailState.renderRailFrame({ ...deps, rail: undefined });
  check('没有右侧栏组件时不渲染空外壳', emptyFrame === null, String(emptyFrame));
}

const modeButtons = findAll(tree, (node) => node.props?.['aria-pressed'] !== undefined && typeof node.props.className === 'string' && node.props.className.includes('dshSplitWs_mode'));
const modeButtonOf = (key) => modeButtons.find((node) => node.props.key === key);
const graphButton = modeButtonOf('graph');
const tilesButton = modeButtonOf('tiles');
check('顶部有两个模式按钮', modeButtons.length === 2, String(modeButtons.length));
check('「项目模式」排在「平铺模式」前面',
  modeButtons[0]?.props.key === 'graph' && modeButtons[1]?.props.key === 'tiles',
  modeButtons.map((node) => node.props.key).join(','));
check('两个模式按钮的文案是「项目模式」「平铺模式」',
  Array.isArray(graphButton?.children) && graphButton.children.includes('项目模式')
  && Array.isArray(tilesButton?.children) && tilesButton.children.includes('平铺模式'),
  JSON.stringify([graphButton?.children, tilesButton?.children]));
check('默认高亮的是平铺',
  tilesButton?.props['aria-pressed'] === true && graphButton?.props['aria-pressed'] === false);

{
  const chunks = await mod.test.chunks;
  check('面板标题改为「项目地图」',
    chunks.dicts.zh['panel.title'] === '项目地图' && chunks.dicts.en['panel.title'] === 'Project map',
    JSON.stringify([chunks.dicts.zh['panel.title'], chunks.dicts.en['panel.title']]));
  const styles = readFileSync(join(here, '..', 'client.styles.js'), 'utf8');
  check('标题上方英文改为 PROJECT MAP · NODES',
    styles.includes('content:"PROJECT MAP · NODES"'), '');
  check('会议面板列表标题文案是「项目:」',
    chunks.dicts.zh['meeting.projectLabel'] === '项目:'
    && chunks.dicts.en['meeting.projectLabel'] === 'Project:',
    JSON.stringify([chunks.dicts.zh['meeting.projectLabel'], chunks.dicts.en['meeting.projectLabel']]));
  check('卡片提示：自动汇报 ↔ 不要打扰',
    chunks.dicts.zh['graph.talkHintOn'].startsWith('自动汇报：')
    && chunks.dicts.zh['graph.talkHintOn'].includes('点击切换到不要打扰')
    && chunks.dicts.zh['graph.talkHintOff'].startsWith('不要打扰：')
    && chunks.dicts.zh['graph.talkHintOff'].includes('点击切换到自动汇报'),
    JSON.stringify([chunks.dicts.zh['graph.talkHintOn'], chunks.dicts.zh['graph.talkHintOff']]));
  check('文案：添加项目 / 展开项目列表',
    chunks.dicts.zh['panel.add'] === '添加项目'
    && chunks.dicts.zh['graph.pickerHint'].startsWith('展开项目列表')
    && chunks.dicts.en['panel.add'] === 'Add project',
    JSON.stringify([chunks.dicts.zh['panel.add'], chunks.dicts.zh['graph.pickerHint'], chunks.dicts.en['panel.add']]));
}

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
graphButton.props.onClick();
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
// 待连线集合在 graphStore 里，测试替身的 useSyncExternalStore 不订阅，显式 render 读新快照。
panel.render();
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
 * 不订阅），所以这里用 render() 强制再跑一次组件函数、重新读快照。
 */
panel.render();
const mixedBoard = graphBoardOf(panel.tree);
const mixedCards = findCards(mixedBoard);
const mixedCardOf = (sessionId) => mixedCards.find((card) => card.props['data-session'] === sessionId);
const talkButtons = findAll(mixedBoard.tree, (node) => node.props?.['data-action'] === 'toggle-talk');
check('每张任务分派卡片的小人下方都有说话开关，默认闭嘴',
  talkButtons.length === mixedCards.length && talkButtons.every((button) => button.props['aria-pressed'] === false),
  JSON.stringify({ cards: mixedCards.length, talks: talkButtons.length }));

{
  const previewBoard = mount(mixedBoard.component, {
    ...mixedBoard.props,
    previews: new Map([['s-a', { prompt: '最近的问题', response: '最近的回答', replying: false }]]),
  });
  const cardA = findCards(previewBoard).find((card) => card.props['data-session'] === 's-a');
  const agentA = cardA === undefined
    ? undefined
    : findAll(cardA, (node) => node.props?.className === 'dshSplitWs_graphCardAgent')[0];
  check('小人区域可以接收鼠标悬停', agentA !== undefined && typeof agentA.props.onMouseEnter === 'function');
  agentA.props.onMouseEnter();
  previewBoard.flush();
  const previewNode = findAll(previewBoard.tree, (node) => node.props?.className === 'dshSplitWs_graphPreview')[0];
  const previewText = previewNode === undefined ? '' : JSON.stringify(previewNode);
  check('悬停小人快速显示最近一次问题和回答',
    previewNode !== undefined && previewText.includes('最近的问题') && previewText.includes('最近的回答'),
    previewText);
  agentA.props.onMouseLeave();
  // 留了 320ms 宽限期让鼠标能从小人移到预览框里滚动，超时后自动隐藏。
  await new Promise((resolve) => setTimeout(resolve, 420));
  previewBoard.flush();
  check('鼠标移出小人（且未进入预览框）后预览自动隐藏',
    findAll(previewBoard.tree, (node) => node.props?.className === 'dshSplitWs_graphPreview').length === 0);
}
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
// 移出画布改的是 graphStore 的待连线集合，测试替身不订阅，显式 render 读新快照。
panel.render();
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
backButtons[1].props.onClick();
const tileTree = board.render().tree;
check('切回平铺后画布消失、窗格回来', graphBoardOf(tileTree) === undefined
  && findAll(tileTree, byName('PaneFrame')).length === 2);

/*
 * 关窗格**不该**动箭头 —— 节点是会话，窗口开不开与「谁能派给谁」无关。
 * 只有会话本身被删掉时，那条边才失去意义。
 */
graphButton.props.onClick();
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
  createModes.find((node) => node.props.key === 'graph').props.onClick();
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
  blankModes.find((node) => node.props.key === 'graph').props.onClick();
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
  targetPanel.flush();
  // 待连线集合在 graphStore 里，测试替身的 useSyncExternalStore 不订阅，显式 render 读新快照。
  targetPanel.render();
  const targetStagedBoard = graphBoardOf(targetPanel.tree);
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
  stateModes.find((node) => node.props.key === 'graph').props.onClick();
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
  floatModes.find((node) => node.props.key === 'graph').props.onClick();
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

/*
 * 画布空白处左右拖动：文档级事件委托要能识别空白目标、更新 scrollLeft，
 * 并在松手/卸载时清理窗口监听；卡片上的按下必须放行给原交互。
 */
{
  const installGraphPan = mod.test.installGraphPan;
  const docListeners = new Map();
  const winListeners = new Map();
  const doc = {
    addEventListener: (type, handler) => { docListeners.set(type, handler); },
    removeEventListener: (type, handler) => { if (docListeners.get(type) === handler) docListeners.delete(type); },
  };
  const win = {
    addEventListener: (type, handler) => { winListeners.set(type, handler); },
    removeEventListener: (type, handler) => { if (winListeners.get(type) === handler) winListeners.delete(type); },
  };
  const scroll = { scrollLeft: 120, scrollTop: 80, dataset: {} };
  const canvas = {};
  const targetFor = (interactive) => ({
    closest: (selector) => {
      if (selector === '.dshSplitWs_graphCanvas') return canvas;
      if (selector === '.dshSplitWs_graphScroll') return scroll;
      if (selector.includes('dshSplitWs_graphCard')) return interactive === true ? {} : null;
      return null;
    },
  });
  const dispose = installGraphPan(doc, win);
  let prevented = 0;
  docListeners.get('pointerdown')({
    target: targetFor(false),
    button: 0,
    clientX: 100,
    clientY: 100,
    isPrimary: true,
    preventDefault: () => { prevented += 1; },
  });
  winListeners.get('pointermove')({ clientX: 160, clientY: 140 });
  check('空白处拖动会平移画布',
    scroll.scrollLeft === 60 && scroll.scrollTop === 40 && prevented === 1,
    JSON.stringify({ left: scroll.scrollLeft, top: scroll.scrollTop }));
  check('拖动中设置 panning 标记', scroll.dataset.panning === 'true');
  winListeners.get('pointerup')();
  check('松手后清理拖动监听与标记',
    winListeners.size === 0 && scroll.dataset.panning === undefined,
    String(winListeners.size));
  const before = scroll.scrollLeft;
  docListeners.get('pointerdown')({
    target: targetFor(true),
    button: 0,
    clientX: 100,
    clientY: 100,
    isPrimary: true,
    preventDefault: () => {},
  });
  check('卡片上的按下不会启动画布平移',
    winListeners.size === 0 && scroll.scrollLeft === before,
    String(scroll.scrollLeft));
  dispose();
  check('卸载后移除文档委托监听', docListeners.size === 0, String(docListeners.size));
}

report();
