/**
 * 目标墙渲染契约测试：阶段目标的显示排序。
 *
 * 覆盖：
 *   1. 排序按钮位于总目标卡片和阶段树之间，初始为倒序；
 *   2. 排序只改变显示顺序，阶段序号标签仍跟数据的原始位置走；
 *   3. 点击按钮后切换成正序，再点回倒序；
 *   4. 中英文词典包含排序文案。
 *
 *   node test/goalwall-render-contract.mjs
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ReactStub, loadBundle, mount, settle, findAll, byClass, byName } from './harness.mjs';
import { check, report } from './board.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const mod = await loadBundle(join(here, '..', 'client.js'), { react: ReactStub });
const mods = await mod.test.chunks;
const GoalWall = mods.graphGoalWall.createGoalWall(mods.graphGoalWallParts);
const { css, cx, CSS } = mods.styles;

/** 拼接一个 React 替身节点的纯文本。 */
function textOf(node) {
  if (node === null || node === undefined) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node !== 'object') return '';
  return (node.children ?? []).map(textOf).join('');
}

const tree = {
  rev: 3,
  total: { text: '总目标' },
  phases: [
    { id: 'p1', text: '阶段一', status: 'doing', tasks: [] },
    { id: 'p2', text: '阶段二', status: 'todo', tasks: [] },
    { id: 'p3', text: '阶段三', status: 'done', tasks: [] },
  ],
};

const actions = {
  loadGoalWall: async () => ({ ok: true, tree }),
};

ReactStub.effectsEnabled = true;
const instance = mount(GoalWall, {
  actions,
  t: (key) => mods.dicts.zh[key] ?? key,
  css,
  cx,
  workspaceId: 'ws-a',
  workspaceOptions: [],
  workspaceSessions: new Map(),
});
await settle();
instance.flush();

const phaseLabels = () => findAll(instance.tree, byClass(css.goalPhaseLabel)).map(textOf);
const sortButton = () => findAll(instance.tree, byClass(css.goalSort))[0];

/** 排序控件在组件树根节点的直接子节点里，必须夹在总目标和阶段树之间。 */
{
  const top = instance.tree.children.filter((child) => child !== null && child !== undefined);
  const classes = top.map((child) => child.props?.className ?? '');
  const totalAt = classes.findIndex((name) => name === css.goalTotal);
  const sortAt = classes.findIndex((name) => name === css.goalSortBar);
  const treeAt = classes.findIndex((name) => name === css.goalTree);
  check('排序按钮位于总目标卡片和阶段树之间',
    totalAt >= 0 && sortAt > totalAt && treeAt > sortAt,
    JSON.stringify({ totalAt, sortAt, treeAt }));
}

{
  const button = sortButton();
  const icon = button === undefined ? undefined : findAll(button, (node) => node.type === 'svg')[0];
  const paths = button === undefined ? [] : findAll(button, (node) => node.type === 'path');
  check('排序按钮初始为倒序',
    button !== undefined && button.props['data-order'] === 'desc',
    button === undefined ? 'missing' : button.props['data-order']);
  check('排序按钮只显示图标，不显示文字',
    button !== undefined && textOf(button) === '' && icon !== undefined,
    button === undefined ? 'missing' : textOf(button));
  check('排序图标是文档加向下的尖头箭头',
    paths.length === 2
    && paths[0]?.props.d.startsWith('M2.5 2.5h8L14 6.5')
    && paths[1]?.props.d.includes('M17.2 4.5v8.2'),
    JSON.stringify(paths.map((node) => node.props.d)));
  check('排序按钮的标题与无障碍文案说明当前顺序',
    button !== undefined && button.props.title === mods.dicts.zh['graph.goals.sortHint.desc']
    && button.props['aria-label'] === mods.dicts.zh['graph.goals.sortHint.desc'],
    button === undefined ? 'missing' : String(button.props.title));
  check('倒序时阶段按原始序号从大到小显示',
    phaseLabels().join('|') === '阶段目标3|阶段目标2|阶段目标1',
    phaseLabels().join('|'));
  check('倒序时阶段标签仍保留原序号（未被重新编号）',
    phaseLabels()[0] === '阶段目标3',
    phaseLabels().join('|'));
}

{
  sortButton().props.onClick();
  instance.flush();
  const button = sortButton();
  const icon = button === undefined ? undefined : findAll(button, (node) => node.type === 'svg')[0];
  const paths = button === undefined ? [] : findAll(button, (node) => node.type === 'path');
  check('点击后切换成正序',
    button !== undefined && button.props['data-order'] === 'asc',
    button === undefined ? 'missing' : button.props['data-order']);
  check('正序时图标仍然不显示文字，文档旁的尖头箭头向上',
    button !== undefined && textOf(button) === ''
    && icon !== undefined
    && paths.length === 2
    && paths[0]?.props.d.startsWith('M2.5 2.5h8L14 6.5')
    && paths[1]?.props.d.includes('M17.2 15.5v-8.2'),
    button === undefined ? 'missing' : JSON.stringify(paths.map((node) => node.props.d)));
  check('正序时阶段按原始序号从小到大显示',
    phaseLabels().join('|') === '阶段目标1|阶段目标2|阶段目标3',
    phaseLabels().join('|'));

  sortButton().props.onClick();
  instance.flush();
  check('再点一次切回倒序',
    sortButton()?.props['data-order'] === 'desc'
    && phaseLabels().join('|') === '阶段目标3|阶段目标2|阶段目标1',
    phaseLabels().join('|'));
}

{
  const keys = [
    'graph.goals.sortHint.desc',
    'graph.goals.sortHint.asc',
  ];
  check('中英文词典都包含排序提示文案',
    keys.every((key) => typeof mods.dicts.zh[key] === 'string' && typeof mods.dicts.en[key] === 'string'),
    keys.filter((key) => typeof mods.dicts.zh[key] !== 'string' || typeof mods.dicts.en[key] !== 'string').join(','));
}

check('排序按钮有完整交互样式',
  CSS.includes('.dshSplitWs_goalSort{') && CSS.includes('.dshSplitWs_goalSort:hover'));

{
  /* 验收：显示在阶段负责人下面，点正文打开与目标相同的大编辑弹框，负责人可下拉选择。 */
  const savedRequests = [];
  const acceptanceTree = {
    rev: 5,
    total: { text: '总目标' },
    phases: [
      {
        id: 'p1',
        text: '阶段一',
        status: 'doing',
        owners: [{ id: 's-1', label: '阶段负责人' }],
        acceptance: { text: '验收标准第一行\n第二行', ownerId: 's-2', ownerLabel: '验收负责人甲', updatedAt: 1 },
        tasks: [],
      },
      {
        id: 'p2',
        text: '阶段二',
        status: 'todo',
        owners: [],
        acceptance: { text: '', ownerId: '', ownerLabel: '', updatedAt: 0 },
        tasks: [],
      },
    ],
  };
  const acceptanceActions = {
    loadGoalWall: async () => ({ ok: true, tree: acceptanceTree }),
    saveGoalWall: async (workspaceId, next) => {
      savedRequests.push({ workspaceId, tree: next });
      return { ok: true, tree: next };
    },
  };
  ReactStub.effectsEnabled = true;
  const acceptanceInstance = mount(GoalWall, {
    actions: acceptanceActions,
    t: (key) => mods.dicts.zh[key] ?? key,
    css,
    cx,
    workspaceId: 'ws-a',
    workspaceOptions: [],
    workspaceSessions: new Map([['ws-a', [
      { id: 's-1', title: '阶段负责人' },
      { id: 's-2', title: '验收负责人甲' },
      { id: 's-3', title: '验收负责人乙' },
    ]]]),
  });
  await settle();
  acceptanceInstance.flush();

  /*
   * GoalAcceptance 是独立的函数组件（拆在 parts 块里）：离线替身不会自动调用
   * 函数组件，这里按 props 手动展开，验证它渲染出来的内容。
   */
  const acceptanceBlocks = () => findAll(acceptanceInstance.tree, byName('GoalAcceptance'))
    .map((node) => node.type(node.props));
  /* 阶段一那张验收块：按验收负责人文案定位（下拉展开时选项里也带这个名字）。 */
  const p1AcceptBlock = () => acceptanceBlocks()
    .find((node) => /验收负责人[甲乙]/.test(textOf(node)));
  const acceptTexts = () => acceptanceBlocks()
    .flatMap((node) => findAll(node, byClass(css.goalAcceptText)))
    .map(textOf);
  const cardOf = (text) => findAll(acceptanceInstance.tree, byClass(css.goalPhaseCard))
    .find((node) => textOf(node).includes(text));

  check('每个阶段都显示验收块',
    acceptanceBlocks().length === 2,
    String(acceptanceBlocks().length));
  check('验收块位于阶段负责人行下面',
    (() => {
      const card = cardOf('阶段一');
      if (card === undefined) return false;
      const ownerAt = card.children.findIndex((child) => typeof child?.type === 'function'
        && child.type.name === 'GoalPhaseOwners');
      const acceptAt = card.children.findIndex((child) => typeof child?.type === 'function'
        && child.type.name === 'GoalAcceptance');
      return ownerAt >= 0 && acceptAt > ownerAt;
    })(), 'missing');
  check('验收正文在卡片里显示首行摘要',
    acceptTexts().includes('验收标准第一行') && !acceptTexts().some((text) => text.includes('第二行')),
    acceptTexts().join('|'));
  check('未填写验收时显示占位文案',
    acceptTexts().includes(mods.dicts.zh['graph.goals.acceptancePlaceholder']),
    acceptTexts().join('|'));
  check('验收负责人显示在卡片内',
    acceptanceBlocks()
      .flatMap((node) => findAll(node, byClass(css.goalOwnerName)))
      .map(textOf)
      .includes('验收负责人甲'),
    acceptanceBlocks()
      .flatMap((node) => findAll(node, byClass(css.goalOwnerName)))
      .map(textOf)
      .join('|'));

  /* 点击验收正文 → 打开大编辑弹框，属性与目标编辑器一致但允许保存空值。 */
  const acceptButton = acceptanceBlocks()
    .flatMap((node) => findAll(node, byClass(css.goalAcceptText)))
    .find((node) => textOf(node) === '验收标准第一行');
  acceptButton.props.onClick();
  acceptanceInstance.flush();
  const editor = findAll(acceptanceInstance.tree, byName('GoalEditor'))[0];
  check('点验收正文打开编辑弹框',
    editor !== undefined
    && editor.props.title === mods.dicts.zh['graph.goals.editAcceptance']
    && editor.props.value === '验收标准第一行\n第二行'
    && editor.props.allowEmpty === true,
    JSON.stringify(editor === undefined ? null : editor.props));

  /* 保存验收正文：走整树写入，验收负责人保留。 */
  editor.props.onSave('新的验收标准');
  await settle();
  acceptanceInstance.flush();
  const savedText = savedRequests[savedRequests.length - 1];
  const savedP1 = savedText?.tree.phases.find((phase) => phase.id === 'p1');
  check('保存验收正文后整树写入并保留验收负责人',
    savedText?.workspaceId === 'ws-a'
    && savedP1?.acceptance?.text === '新的验收标准'
    && savedP1?.acceptance?.ownerId === 's-2'
    && savedP1?.acceptance?.ownerLabel === '验收负责人甲',
    JSON.stringify(savedP1));
  check('保存后卡片显示新验收正文',
    acceptTexts().includes('新的验收标准') && acceptTexts().includes(mods.dicts.zh['graph.goals.acceptancePlaceholder']),
    acceptTexts().join('|'));

  /* 验收允许清空：清空只表示暂未填写，不删除阶段。 */
  acceptanceBlocks()
    .flatMap((node) => findAll(node, byClass(css.goalAcceptText)))
    .find((node) => textOf(node) === '新的验收标准').props.onClick();
  acceptanceInstance.flush();
  findAll(acceptanceInstance.tree, byName('GoalEditor'))[0].props.onSave('');
  await settle();
  acceptanceInstance.flush();
  const clearedP1 = savedRequests[savedRequests.length - 1]?.tree.phases.find((phase) => phase.id === 'p1');
  check('验收正文可以清空且不删除阶段',
    clearedP1 !== undefined
    && clearedP1.acceptance.text === ''
    && clearedP1.acceptance.ownerId === 's-2'
    && clearedP1.text === '阶段一',
    JSON.stringify(clearedP1));

  /* 验收负责人：点三点按钮展开下拉，选中后写入。 */
  const gear = findAll(p1AcceptBlock(), byClass(css.goalOwnerEdit))[0];
  check('验收块带负责人编辑按钮', gear !== undefined, 'missing');
  gear.props.onClick();
  acceptanceInstance.flush();
  const select = findAll(p1AcceptBlock(), (node) => node.type === 'select')[0];
  check('点按钮展开验收负责人下拉',
    select !== undefined
    && select.props.value === 's-2'
    && textOf(select).includes('未指定')
    && textOf(select).includes('验收负责人乙'),
    JSON.stringify(select === undefined ? null : select.props));
  select.props.onChange({ target: { value: 's-3' } });
  await settle();
  acceptanceInstance.flush();
  const ownerChanged = savedRequests[savedRequests.length - 1]?.tree.phases.find((phase) => phase.id === 'p1');
  check('验收负责人下拉写入会话 id 与标题',
    ownerChanged?.acceptance?.ownerId === 's-3' && ownerChanged?.acceptance?.ownerLabel === '验收负责人乙',
    JSON.stringify(ownerChanged?.acceptance));
  check('改完负责人后卡片显示新名字',
    p1AcceptBlock() !== undefined
    && findAll(p1AcceptBlock(), byClass(css.goalOwnerName)).map(textOf).includes('验收负责人乙'),
    findAll(acceptanceInstance.tree, byClass(css.goalOwnerName)).map(textOf).join('|'));

  acceptanceInstance.unmount();
  ReactStub.effectsEnabled = false;
}

{
  /* 阶段负责人可多选：点齿轮展开复选框列表，勾选/取消都立即整树写入。 */
  const savedRequests = [];
  const ownerTree = {
    rev: 6,
    total: { text: '总目标' },
    phases: [{
      id: 'p1',
      text: '阶段一',
      status: 'doing',
      owners: [{ id: 's-1', label: '负责人甲' }],
      acceptance: { text: '', ownerId: '', ownerLabel: '', updatedAt: 0 },
      tasks: [],
    }],
  };
  const ownerActions = {
    loadGoalWall: async () => ({ ok: true, tree: ownerTree }),
    saveGoalWall: async (workspaceId, next) => {
      savedRequests.push({ workspaceId, tree: next });
      return { ok: true, tree: next };
    },
  };
  ReactStub.effectsEnabled = true;
  const ownerInstance = mount(GoalWall, {
    actions: ownerActions,
    t: (key) => mods.dicts.zh[key] ?? key,
    css,
    cx,
    workspaceId: 'ws-a',
    workspaceOptions: [],
    workspaceSessions: new Map([['ws-a', [
      { id: 's-1', title: '负责人甲' },
      { id: 's-2', title: '负责人乙' },
      { id: 's-3', title: '负责人丙' },
    ]]]),
  });
  await settle();
  ownerInstance.flush();
  const ownerCard = () => findAll(ownerInstance.tree, byClass(css.goalPhaseCard))[0];
  /* GoalPhaseOwners 是独立函数组件，离线替身不会自动调用，这里按 props 展开。 */
  const ownerBlocks = () => findAll(ownerCard(), byName('GoalPhaseOwners'))
    .map((node) => node.type(node.props));
  const ownerRow = () => ownerBlocks()[0];
  const ownerOptions = () => findAll(ownerRow(), byClass(css.goalOwnerOption));
  const optionOf = (name) => ownerOptions().find((node) => textOf(node).includes(name));
  const checkboxOf = (name) => findAll(optionOf(name), (node) => node.type === 'input')[0];

  check('阶段负责人默认显示已有负责人',
    findAll(ownerRow(), byClass(css.goalOwnerName)).map(textOf).includes('负责人甲'),
    findAll(ownerRow(), byClass(css.goalOwnerName)).map(textOf).join('|'));
  findAll(ownerRow(), byClass(css.goalOwnerEdit))[0].props.onClick();
  ownerInstance.flush();
  check('点齿轮展开全部候选会话的复选列表',
    ownerOptions().length === 3 && ownerOptions().every((node) => findAll(node, (child) => child.type === 'input').length === 1),
    String(ownerOptions().length));
  check('已选和未选负责人的复选框状态正确',
    checkboxOf('负责人甲')?.props.checked === true
    && checkboxOf('负责人乙')?.props.checked === false,
    JSON.stringify(ownerOptions().map((node) => [textOf(node), findAll(node, (child) => child.type === 'input')[0]?.props.checked])));
  checkboxOf('负责人乙').props.onChange();
  await settle();
  ownerInstance.flush();
  const savedTwo = savedRequests[savedRequests.length - 1]?.tree.phases.find((phase) => phase.id === 'p1');
  check('勾选第二个负责人后整树写入两个负责人',
    savedTwo?.owners?.length === 2
    && savedTwo.owners[0].id === 's-1' && savedTwo.owners[0].label === '负责人甲'
    && savedTwo.owners[1].id === 's-2' && savedTwo.owners[1].label === '负责人乙',
    JSON.stringify(savedTwo?.owners));
  /* 选择器保持展开便于连续勾选；再点齿轮收起后显示汇总名字。 */
  findAll(ownerRow(), byClass(css.goalOwnerEdit))[0].props.onClick();
  ownerInstance.flush();
  check('收起选择器后卡片把多个负责人用顿号连接显示',
    findAll(ownerRow(), byClass(css.goalOwnerName)).map(textOf).includes('负责人甲、负责人乙'),
    findAll(ownerRow(), byClass(css.goalOwnerName)).map(textOf).join('|'));

  findAll(ownerRow(), byClass(css.goalOwnerEdit))[0].props.onClick();
  ownerInstance.flush();
  checkboxOf('负责人甲').props.onChange();
  await settle();
  ownerInstance.flush();
  const savedOne = savedRequests[savedRequests.length - 1]?.tree.phases.find((phase) => phase.id === 'p1');
  check('取消勾选已选负责人后从数组移除',
    savedOne?.owners?.length === 1 && savedOne.owners[0].id === 's-2',
    JSON.stringify(savedOne?.owners));

  findAll(ownerRow(), byClass(css.goalOwnerEdit))[0].props.onClick();
  ownerInstance.flush();
  check('取消勾选后卡片只显示剩余负责人',
    findAll(ownerRow(), byClass(css.goalOwnerName)).map(textOf).includes('负责人乙'),
    findAll(ownerRow(), byClass(css.goalOwnerName)).map(textOf).join('|'));
  ownerInstance.unmount();
  ReactStub.effectsEnabled = false;
}

{
  const keys = [
    'graph.goals.acceptanceLabel',
    'graph.goals.acceptancePlaceholder',
    'graph.goals.editAcceptance',
    'graph.goals.acceptanceOwnerLabel',
    'graph.goals.acceptanceOwnerHint',
    'graph.goals.ownerHint',
    'graph.goals.ownerNoSessions',
  ];
  check('中英文词典都包含验收文案',
    keys.every((key) => typeof mods.dicts.zh[key] === 'string' && typeof mods.dicts.en[key] === 'string'),
    keys.filter((key) => typeof mods.dicts.zh[key] !== 'string' || typeof mods.dicts.en[key] !== 'string').join(','));
}

check('验收块有完整交互样式',
  CSS.includes('.dshSplitWs_goalAcceptBlock{')
  && CSS.includes('.dshSplitWs_goalAcceptText{')
  && CSS.includes('.dshSplitWs_goalAcceptOwnerRow{'));
check('多负责人选择器有完整交互样式',
  CSS.includes('.dshSplitWs_goalOwnerOptions{')
  && CSS.includes('.dshSplitWs_goalOwnerOption{')
  && CSS.includes('.dshSplitWs_goalOwnerOptionLabel{'));

instance.unmount();
ReactStub.effectsEnabled = false;
report();
