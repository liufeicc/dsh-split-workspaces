/**
 * 会议面板的渲染契约测试。
 *
 * 为什么要单独一个文件：`meeting-contract.mjs` 只测 Host 侧的数据模型与校验，
 * 不渲染 React 组件。于是「组件里引用了后面才定义的变量」这种 TDZ 错误
 * 在全部测试通过的情况下也能把界面打黑 —— 2026-12-14 就是这么黑屏的。
 *
 * 这里直接装载 `client.graph.meeting.js` 这个代码块，用替身 React 渲染一次，
 * 断言列表能画出来、状态档位正确、删除按钮在位。
 */

import { readFileSync } from 'node:fs';

import { mount, findAll, settle, ReactStub } from './harness.mjs';
import { check, report } from './dispatch-harness.mjs';

/* 让 effect 真的跑：列表是挂载后异步拉的，不跑 effect 就只有空壳。 */
ReactStub.effectsEnabled = true;

/**
 * 装载一个客户端代码块并取出它的导出。
 *
 * 代码块自己调用 `window.__ModuleLoader__.load(...)` 注册，这里接住那次调用
 * 再手动执行 factory —— 比走完整插件入口更直接，也不需要宿主环境。
 *
 * @param file - 代码块绝对路径。
 * @param requireStub - `require` 的替身。
 * @returns 代码块 factory 的返回值。
 */
async function loadChunk(file, requireStub) {
  let definition = null;
  globalThis.window = { __ModuleLoader__: { load: (next) => { definition = next; } } };
  await import(file + '?t=' + String(Date.now()));
  if (definition === null) throw new Error('代码块没有注册: ' + file);
  return definition.factory(requireStub);
}

const here = new URL('.', import.meta.url).pathname;
const requireStub = (spec) => {
  if (spec === 'react') return ReactStub;
  if (spec === 'react-dom') return { createPortal: (node) => node };
  throw new Error('unexpected require: ' + spec);
};

const mod = await loadChunk(here + '../client.graph.meeting.js', requireStub);
check('会议代码块导出 MeetingPanel', typeof mod.MeetingPanel === 'function', String(typeof mod.MeetingPanel));

/* ── 用一份覆盖全部状态的列表渲染 ────────────────────────────── */
const now = Date.now();
const meetings = [
  { id: 'm-idle', topic: '还没开始的一场', status: 'idle', round: 0, turns: [], createdAt: now - 7 * 86400000 },
  { id: 'm-live', topic: '正在发言的一场', status: 'running', round: 1, turns: [{}, {}], createdAt: now },
  { id: 'm-paused', topic: '暂停等我的', status: 'paused', round: 2, turns: [{}, {}, {}], createdAt: now - 86400000 },
  { id: 'm-done', topic: '已经结束的', status: 'done', round: 5, turns: [{}], createdAt: now },
  { id: 'm-failed', topic: '失败的一场', status: 'failed', round: 3, turns: [{}], createdAt: now },
];

const actions = {
  listMeetings: async () => ({ ok: true, meetings }),
  forgetMeeting: async () => ({ ok: true }),
};

const props = {
  actions,
  workspaceId: 'ws-a',
  workspaceOptions: [{ id: 'ws-a', title: 'A 工作区' }],
  workspaceSessions: new Map(),
  t: (key) => key,
  css: new Proxy({}, { get: (_target, key) => String(key) }),
  cx: (...parts) => parts.filter(Boolean).join(' '),
};

let instance = null;
let crash = null;
try {
  instance = mount(mod.MeetingPanel, props);
  await settle();
  instance.flush();
  await settle();
  instance.flush();
} catch (error) {
  crash = error;
}

check('会议面板能渲染（不崩）', crash === null, crash === null ? '' : crash.constructor.name + ': ' + crash.message);

const tree = instance === null ? null : instance.tree;
const tones = tree === null
  ? []
  : findAll(tree, (node) => node?.props?.['data-tone'] !== undefined).map((node) => node.props['data-tone']);

check('渲染出列表项', tones.length > 0, String(tones.length));
/* 每行两个 data-tone：整行一个、左侧状态点一个，所以取去重集合。 */
const unique = [...new Set(tones)].sort().join(',');
check('四档状态都映射到样式键',
  unique === 'done,failed,idle,live,paused',
  unique);

check('未开始的会议画成 idle 档', tones.filter((tone) => tone === 'idle').length >= 2, String(tones.filter((tone) => tone === 'idle').length));
check('进行中的会议画成 live 档', tones.filter((tone) => tone === 'live').length >= 2, String(tones.filter((tone) => tone === 'live').length));

/* ── 删除按钮与创建时间 ──────────────────────────────────────── */
const forgetButtons = tree === null
  ? []
  : findAll(tree, (node) => node?.props?.className === 'meetingRowForget');
check('每个列表项都有删除按钮', forgetButtons.length === meetings.length, String(forgetButtons.length) + '/' + String(meetings.length));
check('删除按钮有可读的标题', forgetButtons.every((node) => typeof node.props.title === 'string' && node.props.title !== ''), '');

/*
 * 按钮本身必须画得出东西来。
 *
 * 这个叉号是 CSS 伪元素画的，DOM 里没有子节点 —— 于是「忘了写 CSS」
 * 和「忘了写 children」在结构上长得一模一样，渲染测试看不出来。
 * 2026-12-14 就踩过一次：按钮有尺寸、有 hover，但屏幕上什么都看不到。
 */
const stylesSource = readFileSync(here + '../client.styles.js', 'utf8');
check('删除按钮画出了叉号（不是空透明块）',
  /\.dshSplitWs_meetingRowForget::before[^{]*\{[^}]*content:""/.test(stylesSource),
  '样式里缺少 ::before 叉号');

/*
 * 创建时间：今天显示 `HH:MM`，更早显示 `MM-DD` 或完整日期。
 * 这里只断言「出现过时间形状的文本」，不锁死具体格式（时区相关）。
 */
const texts = [];
const collect = (node) => {
  if (node === null || node === undefined) return;
  if (typeof node === 'string') { texts.push(node); return; }
  if (Array.isArray(node)) { node.forEach(collect); return; }
  if (typeof node === 'object' && Array.isArray(node.children)) node.children.forEach(collect);
};
collect(tree);
const hasClock = texts.some((text) => /^\d{2}:\d{2}$/.test(text) || /\d{2}:\d{2}$/.test(text));
const hasDate = texts.some((text) => /^\d{2}-\d{2}$/.test(text) || /\d{2}-\d{2}$/.test(text) || /^\d{4}-\d{2}-\d{2}$/.test(text));
check('列表项带创建时间', hasClock || hasDate, texts.filter((text) => /\d{2}:\d{2}|\d{2}-\d{2}/.test(text)).join(' | '));

/* ── 列表按时间倒排 + 工作区下拉在标题下面 ─────────────────── */
{
  /*
   * 真机反馈（2026-12-25）：旧的暂停会议排在了今天刚结束的会议前面，
   * 因为列表按「进行中 → 暂停 → 已结束」分组；用户要求统一按时间倒序。
   */
  const orderActions = {
    listMeetings: async () => ({ ok: true, meetings: [
      { id: 'm-old-paused', topic: '旧的暂停会议', status: 'paused', round: 1, turns: [], createdAt: now - 10 * 86400000 },
      { id: 'm-new-closed', topic: '新的已结束会议', status: 'done', round: 2, turns: [], createdAt: now - 60000 },
      { id: 'm-mid', topic: '中间会议', status: 'running', round: 1, turns: [], createdAt: now - 2 * 86400000 },
    ] }),
  };
  const instance6 = mount(mod.MeetingPanel, {
    ...props,
    workspaceOptions: [
      { id: 'ws-a', label: 'A 工作区' },
      { id: 'ws-b', label: 'B 工作区' },
    ],
    actions: orderActions,
  });
  await settle();
  instance6.flush();
  await settle();
  instance6.flush();
  const topicOf = (node) => (Array.isArray(node?.children) ? node.children.join('') : String(node?.children ?? ''));
  const topics6 = findAll(instance6.tree, (node) => node?.props?.className === 'meetingRowTopic').map(topicOf);
  check('会议列表按时间倒序（旧的暂停排在新结束之后）',
    topics6.join('|') === ['新的已结束会议', '中间会议', '旧的暂停会议'].join('|'),
    topics6.join('|'));

  const head6 = findAll(instance6.tree, (node) => node?.props?.className === 'meetingHead')[0];
  const headChildren = Array.isArray(head6?.children) ? head6.children : [];
  const titleIndex = headChildren.findIndex((node) => node?.props?.className === 'meetingTitle');
  const selectIndex = headChildren.findIndex((node) => node?.type === 'select');
  check('工作区下拉在会议标题之后（同一标题区里）',
    titleIndex >= 0 && selectIndex > titleIndex,
    JSON.stringify({ titleIndex, selectIndex, children: headChildren.length }));
  check('会议标题区纵向排列（下拉在标题下面）',
    /\.dshSplitWs_meetingHead\{[^}]*flex-direction:column/.test(stylesSource)
    && /\.dshSplitWs_meetingHead\{[^}]*flex:none/.test(stylesSource),
    '样式里缺少 flex-direction:column / flex:none');
  check('工作区下拉占满整行',
    /\.dshSplitWs_meetingWsSelect\{[^}]*width:100%/.test(stylesSource), '');
}

/* ── 新建页：不重复放标题与工作区下拉 ───────────────────────── */
{
  const instance2 = mount(mod.MeetingPanel, { ...props, workspaceOptions: [{ id: 'ws-a', title: 'A' }, { id: 'ws-b', title: 'B' }] });
  await settle();
  instance2.flush();
  /* 列表页有「新建会议」，点进去才看得到新建视图。 */
  const newButton = findAll(instance2.tree, (node) => node?.type === 'button'
    && Array.isArray(node.children) && node.children.includes('meeting.newMeeting'))[0];
  newButton.props.onClick();
  await settle();
  instance2.flush();
  const tree2 = instance2.tree;
  const selects = findAll(tree2, (node) => node?.type === 'select');
  check('新建页不再重复工作区下拉（外面已选）', selects.length === 0, String(selects.length));
  const texts2 = [];
  const walk = (node) => {
    if (node === null || node === undefined) return;
    if (typeof node === 'string') { texts2.push(node); return; }
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (typeof node === 'object' && Array.isArray(node.children)) node.children.forEach(walk);
  };
  walk(tree2);
  check('新建页顶部不再是「会议」',
    !texts2.includes('meeting.title'),
    texts2.filter((x) => x.startsWith('meeting.')).slice(0, 6).join(','));
  /* 没填主题时顶部什么都不显示（不再摆占位文案）。 */
  check('没填主题时顶部不显示占位文案',
    !texts2.includes('meeting.createTitle'),
    texts2.filter((x) => x.startsWith('meeting.')).slice(0, 6).join(','));
  check('新建页不再有独立的「会议主题」标签',
    !texts2.includes('meeting.topicLabel'), '');
}

/* ── 未开始：先给开始按钮，点了才出输入框 ────────────────────── */
{
  const idleActions = {
    listMeetings: async () => ({ ok: true, meetings: [
      { id: 'm-idle2', topic: '刚建好的会', status: 'idle', round: 0, turns: [], createdAt: Date.now() },
    ] }),
  };
  const instance3 = mount(mod.MeetingPanel, { ...props, actions: idleActions });
  await settle();
  instance3.flush();
  /* 进详情页 */
  const rowButton = findAll(instance3.tree, (node) => node?.props?.className === 'meetingRowOpen')[0];
  rowButton.props.onClick();
  await settle();
  instance3.flush();
  await settle();
  instance3.flush();

  const beforeTexts = [];
  const walk3 = (node) => {
    if (node === null || node === undefined) return;
    if (typeof node === 'string') { beforeTexts.push(node); return; }
    if (Array.isArray(node)) { node.forEach(walk3); return; }
    if (typeof node === 'object' && Array.isArray(node.children)) node.children.forEach(walk3);
  };
  walk3(instance3.tree);
  /*
   * 未开始的详情页：直接给输入框（说完会议才开跑），
   * 不再有「开始会议」按钮 —— 那个按钮在新建页上。
   */
  const textareas = findAll(instance3.tree, (node) => node?.type === 'textarea');
  check('未开始时就显示发言输入框', textareas.length >= 1, String(textareas.length));
  check('未开始时不再有额外的「开始会议」按钮', !beforeTexts.includes('meeting.beginMeeting'), '');
  check('未开始时没有「返回列表」按钮', !beforeTexts.includes('meeting.back'), '');
}

/* ── 填了主题后，顶部标题变成主题本身 ───────────────────────── */
{
  const instance4 = mount(mod.MeetingPanel, { ...props });
  await settle();
  instance4.flush();
  const openNew = findAll(instance4.tree, (node) => node?.type === 'button'
    && Array.isArray(node.children) && node.children.includes('meeting.newMeeting'))[0];
  openNew.props.onClick();
  await settle();
  instance4.flush();

  const topicBox = findAll(instance4.tree, (node) => node?.type === 'textarea')[0];
  topicBox.props.onChange({ target: { value: '这是一个很长很长很长的会议主题用来验证单行省略' } });
  await settle();
  instance4.flush();

  const walk4 = [];
  const collect4 = (node) => {
    if (node === null || node === undefined) return;
    if (typeof node === 'string') { walk4.push(node); return; }
    if (Array.isArray(node)) { node.forEach(collect4); return; }
    if (typeof node === 'object' && Array.isArray(node.children)) node.children.forEach(collect4);
  };
  collect4(instance4.tree);
  check('填了主题后顶部显示主题本身',
    walk4.includes('这是一个很长很长很长的会议主题用来验证单行省略'),
    walk4.filter((x) => x.includes('很长')).join(','));
  check('此时顶部不再显示「召开会议」占位',
    !walk4.includes('meeting.createTitle'), '');
}

/* ── 详情页：轮次标签与发言人配色 ───────────────────────────── */
{
  const liveActions = {
    listMeetings: async () => ({ ok: true, meetings: [
      {
        id: 'm-turn', topic: '轮次标签与配色', status: 'paused', round: 1, createdAt: Date.now(),
        participants: [{ sessionId: 's-a', label: '甲' }, { sessionId: 's-b', label: '乙' }],
        turns: [
          { round: 1, sessionId: 's-a', label: '甲', text: '甲的发言', status: 'ok' },
          { round: 1, sessionId: 's-b', label: '乙', text: '乙的发言', status: 'ok' },
          { round: 1, sessionId: 's-a', label: '甲', text: '甲又说', status: 'ok' },
        ],
      },
    ] }),
  };
  const instance5 = mount(mod.MeetingPanel, { ...props, actions: liveActions });
  await settle();
  instance5.flush();
  const open = findAll(instance5.tree, (node) => node?.props?.className === 'meetingRowOpen')[0];
  open.props.onClick();
  await settle();
  instance5.flush();
  await settle();
  instance5.flush();

  const texts5 = [];
  const walk5 = (node) => {
    if (node === null || node === undefined) return;
    if (typeof node === 'string') { texts5.push(node); return; }
    if (Array.isArray(node)) { node.forEach(walk5); return; }
    if (typeof node === 'object' && Array.isArray(node.children)) node.children.forEach(walk5);
  };
  walk5(instance5.tree);
  /* 测试里的 `t` 只回键名，所以断言「用了轮次标签」而不是具体中文。 */
  check('发言人前是轮次标签而不是 1.1 这种序号',
    texts5.some((x) => x.includes('meeting.turnTag')),
    texts5.filter((x) => x.includes('turnTag')).join(' | '));
  check('不再出现「1.1」「1.2」式序号',
    !texts5.some((x) => /^\d+\.\d+\s/.test(x)),
    texts5.filter((x) => /^\d+\.\d+/.test(x)).join(' | '));

  const tones5 = findAll(instance5.tree, (node) => node?.props?.['data-speaker'] !== undefined)
    .map((node) => node.props['data-speaker']);
  check('不同发言人拿到不同配色', new Set(tones5).size >= 2, tones5.join(','));
  check('同一个人两次发言配色一致', tones5[0] === tones5[2], tones5.join(','));
}

report();
