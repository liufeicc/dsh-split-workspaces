/**
 * 画布右下「实时面板」的契约测试。
 *
 * 覆盖：
 *   1. Host 侧：卡片状态的阶段判定、冷会话、输入/回答/工具的抽取、目标模板清洗；
 *   2. 客户端侧：活跃过滤、跟随「最后变化」的选择、阶段文案。
 */

import { join } from 'node:path';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { check, report } from './dispatch-harness.mjs';
import { ReactStub, loadBundle } from './harness.mjs';
import { readCardStates, readSessionContent } from '../host.states.js';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * 造一个只带 surface 的假会话。
 *
 * @param events - 事件数组（按 surface 顺序）。
 * @returns `{ surface, eventAt }`。
 */
function fakeSession(events) {
  const bySeq = new Map(events.map((event) => [event.seq, event]));
  return {
    surface: { nodes: events.map((event) => event.seq) },
    eventAt: (seq) => bySeq.get(seq),
  };
}

/**
 * 造一个假的宿主上下文。
 *
 * @param registry - `{ [id]: agent }`。
 * @param goals - 可选的 goals 服务 `{ get(agent) }`。
 * @returns `{ get }`。
 */
function fakeCtx(registry, goals) {
  return {
    get: (name) => {
      if (name === 'agents') return { get: (id) => registry[id] };
      if (name === 'goals') return goals;
      return undefined;
    },
  };
}

// ── 1. Host：卡片状态 ───────────────────────────────────────────────────────

{
  const running = {
    id: 'run',
    status: 'running',
    session: fakeSession([{ seq: 1, type: 'turn/start', time: 1000 }]),
  };
  const idle = {
    id: 'idle',
    status: 'idle',
    session: fakeSession([{ seq: 1, type: 'turn/end', time: 2000 }]),
  };
  const blocked = {
    id: 'blocked',
    status: 'idle',
    session: fakeSession([{ seq: 1, type: 'turn/end', time: 3000 }]),
  };
  const goals = {
    get: (agent) => (agent.id === 'blocked' ? { phase: 'blocked', blockedReason: { code: 'ROUNDS' } } : undefined),
  };
  const ctx = fakeCtx({ run: running, idle, blocked }, goals);
  const result = readCardStates(ctx, { sessionIds: ['run', 'idle', 'blocked', 'cold'] });
  check('运行中的会话判成 running', result.cards.run.phase === 'running', JSON.stringify(result.cards.run));
  check('空闲会话判成 idle', result.cards.idle.phase === 'idle', JSON.stringify(result.cards.idle));
  check('目标受阻时阶段是 blocked', result.cards.blocked.phase === 'blocked', JSON.stringify(result.cards.blocked));
  check('冷会话判成 cold', result.cards.cold.phase === 'cold', JSON.stringify(result.cards.cold));
  check('状态带 surface 版本号与最后事件时间',
    result.cards.run.revision === 1 && result.cards.run.updatedAt === 1000,
    JSON.stringify(result.cards.run));
}

// ── 2. Host：输入 / 回答 / 工具 ─────────────────────────────────────────────

{
  const events = [
    {
      seq: 1,
      type: 'user/message',
      time: 100,
      data: { content: [{ type: 'text', text: '先把 P0 崩溃复现' }], source: { kind: 'user' } },
    },
    {
      seq: 2,
      type: 'user/message',
      time: 110,
      data: { content: [{ type: 'text', text: 'Current runtime context...' }], source: { kind: 'runtime-context' } },
    },
    {
      seq: 3,
      type: 'assistant/message',
      time: 200,
      data: { message: { content: [{ type: 'text', text: '根因在 gf_mapdata.py:120，已修复。' }] } },
    },
    {
      seq: 4,
      type: 'tool/call',
      time: 300,
      data: { id: 'call-1', name: 'bash', arguments: '{"command":"npm test"}' },
    },
  ];
  const session = fakeSession(events);
  const ctx = fakeCtx({ s1: { id: 's1', status: 'running', session } });
  const { content } = readSessionContent(ctx, { sessionId: 's1' });

  check('输入取最后一条人来/会话来的消息，跳过运行时上下文',
    content.input.text === '先把 P0 崩溃复现' && content.input.kind === 'user',
    JSON.stringify(content.input));
  check('回答取最后一条 assistant 文本', content.answer.text === '根因在 gf_mapdata.py:120，已修复。');
  check('未配对的工具调用被识别为当前动作',
    content.tool.name === 'bash' && content.tool.args.includes('npm test'),
    JSON.stringify(content.tool));

  /* 工具已经有结果时，不再算「正在跑」。 */
  const settled = fakeSession([
    events[3],
    { seq: 5, type: 'tool/result', time: 400, data: { message: { toolCallId: 'call-1' } } },
  ]);
  const settledContent = readSessionContent(fakeCtx({ s2: { id: 's2', status: 'idle', session: settled } }), { sessionId: 's2' }).content;
  check('工具已经有结果时不算正在跑', settledContent.tool === null, JSON.stringify(settledContent.tool));

  /* 目标轮次模板：只留 Objective 引号里的任务正文。 */
  const goalSession = fakeSession([{
    seq: 9,
    type: 'user/message',
    time: 500,
    data: {
      content: [{ type: 'text', text: '<goal_round> Objective: "[任务分派] 修掉崩溃，别改接口" </goal_round>' }],
      source: { kind: 'goal' },
    },
  }]);
  const goalContent = readSessionContent(fakeCtx({ s3: { id: 's3', status: 'running', session: goalSession } }), { sessionId: 's3' }).content;
  check('目标轮次只保留任务正文',
    goalContent.input.text === '修掉崩溃，别改接口',
    JSON.stringify(goalContent.input.text));

  /* 新输入之后、这一轮还没产出回答：旧回答必须清空。 */
  const newInput = fakeSession([
    { seq: 1, type: 'assistant/message', time: 100, data: { message: { content: [{ type: 'text', text: '上一轮的旧回答' }] } } },
    { seq: 2, type: 'user/message', time: 200, data: { content: [{ type: 'text', text: '新问题' }], source: { kind: 'user' } } },
  ]);
  const fresh = readSessionContent(fakeCtx({ s4: { id: 's4', status: 'running', session: newInput } }), { sessionId: 's4' }).content;
  check('新输入之后旧回答会被清空', fresh.input.text === '新问题' && fresh.answer === null,
    JSON.stringify(fresh.answer));

  /* 这一轮已经答了：回答晚于输入，正常显示。 */
  const answered = fakeSession([
    { seq: 1, type: 'user/message', time: 100, data: { content: [{ type: 'text', text: '新问题' }], source: { kind: 'user' } } },
    { seq: 2, type: 'assistant/message', time: 200, data: { message: { content: [{ type: 'text', text: '这一轮的回答' }] } } },
  ]);
  const shown = readSessionContent(fakeCtx({ s5: { id: 's5', status: 'idle', session: answered } }), { sessionId: 's5' }).content;
  check('本轮回答正常显示', shown.answer.text === '这一轮的回答');

  check('冷会话没有内容', readSessionContent(fakeCtx({}), { sessionId: 'nope' }).content === null);
}

// ── 2.5 画布 actions 必须带实时面板的两个方法 ───────────────────────────────

{
  /*
   * 踩过一次：方法只加进了客户端的 graphActions，而画布用的 `actions` 是 view 里
   * 另外建的那份对象，于是运行时报 "actions.readCardStates is not a function"，
   * 面板一直显示「需要重启」。
   */
  const { readFileSync } = await import('node:fs');
  const viewSource = readFileSync(join(here, '..', 'client.view.js'), 'utf8');
  check('画布 actions 里有 readCardStates',
    /readCardStates:\s*graphActions\.readCardStates/.test(viewSource));
  check('画布 actions 里有 readSessionContent',
    /readSessionContent:\s*graphActions\.readSessionContent/.test(viewSource));

  /*
   * 踩过：画布卡片的会话 id 在 `key` 上，实时面板却按 `id` 取，于是
   * readCardStates 收到一串 undefined，输入/回答永远空着。
   */
  /*
   * 翻页动效的锚点：切换会话时要有"上一页"的接力（turn 状态 + 460ms 清理），
   * 并且 body 的 key 必须跟着会话变，入场动画才会重放。
   */
  const liveSource = readFileSync(join(here, '..', 'client.graph.live.js'), 'utf8');
  check('切换会话时有旧页快照', liveSource.includes('setTurn({ dir, ...pageRef.current })'));
  check('body 的 key 跟着会话变', liveSource.includes("key: 'body-' + selected"));
  /* 一次翻页没结束又来新更新时要排队，不能打断当前动画 */
  /* 合上/打开：封面层 + 记忆开关 */
  /* 回答区要自动贴底：关键结论通常在最后 */
  check('回答区自动滚到底部',
    liveSource.includes('ref: answerRef') && liveSource.includes('element.scrollTop = element.scrollHeight'));
  /*
   * 踩过：effect 的依赖数组在渲染期求值，插在 answerText 定义之前会 TDZ
   * （Cannot access 'answerText' before initialization），整个面板白掉。
   */
  check('自动滚动的 effect 在 answerText 定义之后',
    liveSource.indexOf('const answerText') < liveSource.indexOf('element.scrollTop = element.scrollHeight'));

  check('有合上/打开按钮和封面层',
    liveSource.includes("className: 'dshSplitWs_liveFold'") && liveSource.includes("className: 'dshSplitWs_liveCover'"));
  check('合上状态会被记住', liveSource.includes("'dsh.splitWorkspaces.liveClosed'"));
  check('合上时暂停轮询', liveSource.includes('if (!supported || closed) return undefined;'));

  check('翻页带队列', liveSource.includes('queueRef.current.push(changed)')
    && liveSource.includes('const next = queueRef.current.shift()'));
  check('飞页方向随机（上下左右四选一）',
    liveSource.includes("'data-dir': turn.dir") && liveSource.includes("'down-right', 'down-left', 'up-right', 'up-left'"));
  check('飞页靠动画结束收尾', liveSource.includes('onAnimationEnd') && liveSource.includes('dshSplitWs_fly'));
  check('实时面板按 key 取会话 id（不是 id）',
    !/card\.id\b/.test(liveSource) && /card\.key/.test(liveSource));

  const entrySource = readFileSync(join(here, '..', 'client.js'), 'utf8');
  /* 刷新后默认进入任务分派；插件没启用时这段不会执行，自然是原界面 */
  check('默认进入任务分派（有重试、并切到分派标签）',
    entrySource.includes("ctx.get('layout')")
    && entrySource.includes('selectPanel(PANEL_ID)')
    && entrySource.includes('const attempts = [60, 200, 500, 1000]')
    && entrySource.includes('setMode(mods.graphModel.MODE_GRAPH)'));
  /*
   * graphActions 已从入口拆到 client.ops.js（入口只负责装配）。断言改为读
   * ops 块，仍然钉住「实时面板依赖的两个动作确实在动作层里定义」。
   */
  const opsSource = readFileSync(join(here, '..', 'client.ops.js'), 'utf8');
  check('graphActions 里确实定义了这两个方法',
    /readCardStates:\s*\(sessionIds\)\s*=>/.test(opsSource)
    && /readSessionContent:\s*\(sessionId\)\s*=>/.test(opsSource));
}

// ── 3. 客户端纯函数 ─────────────────────────────────────────────────────────

{
  const live = await loadBundle(join(here, '..', 'client.graph.live.js'), { react: ReactStub });
  /* 画布卡片的会话 id 字段叫 `key`（不是 `id`），这里按真实形状造数据。 */
  const cards = [
    { key: 'a', label: 'A' },
    { key: 'b', label: 'B' },
    { key: 'c', label: 'C' },
  ];
  const states = {
    a: { phase: 'running', revision: 5, updatedAt: 1000 },
    b: { phase: 'idle', revision: 2, updatedAt: 900 - 3600_000 },
    c: { phase: 'blocked', revision: 7, updatedAt: 1100 },
  };
  const order = live.stripCards(cards, states).map((card) => card.key);
  check('画布上的会话全部显示，且保持画布顺序', order.join(',') === 'a,b,c', order.join(','));

  const cold = live.stripCards(cards, { a: { phase: 'idle', updatedAt: 1000 } }).map((card) => card.key);
  check('没有状态的会话也显示', cold.join(',') === 'a,b,c', cold.join(','));

  /*
   * Markdown：把渲染结果压成可断言的字符串形状。
   * ReactStub 的 createElement 返回普通对象，直接遍历即可。
   */
  const flatten = (node) => {
    if (node === null || node === undefined || node === false) return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(flatten).join('');
    /* ReactStub 的元素形状是 `{ type, props, children }`，children 是独立数组。 */
    if (typeof node === 'object' && Array.isArray(node.children)) return flatten(node.children);
    return '';
  };
  const tags = (tree) => tree.map((node) => node.type);

  const md = live.renderMarkdown;
  check('标题 / 段落 / 列表 / 代码块 / 表格都能识别',
    tags(md('# 标题\n\n正文\n\n- 甲\n- 乙\n\n```js\nconst a = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |'))
      .join(',') === 'h1,p,ul,pre,table',
    tags(md('# 标题\n\n正文\n\n- 甲\n- 乙\n\n```js\nconst a = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |')).join(','));
  check('行内粗体渲染成 strong', flatten(md('这是**重点**内容')) === '这是重点内容'
    && JSON.stringify(md('这是**重点**内容')[0].children).includes('strong'));
  check('代码块原样保留', flatten(md('```\nconst a = 1;\n```')) === 'const a = 1;');
  check('链接渲染成 a 且带 target',
    (() => {
      const serialized = JSON.stringify(md('[站点](https://example.com)'));
      return serialized.includes('"type":"a"') && serialized.includes('https://example.com');
    })());

  /*
   * 目标轮次模板里的换行被存成了字面量 `\n`，渲染前要还原成真换行，
   * 否则整段挤成一行、还带着反斜杠。
   */
  check('字面量 \\n 还原成真换行',
    live.unescapeNewlines('第一行\\n第二行').split('\n').length === 2);
  check('普通文本不受影响', live.unescapeNewlines('没有转义的换行') === '没有转义的换行');

  check('相对时间文案', live.agoText(1500, 2000) === '刚刚'
    && live.agoText(2000 - 5 * 60_000, 2000) === '5 分钟前'
    && live.agoText(2000 - 2 * 3600_000, 2000) === '2 小时前');

  const previous = { a: { revision: 5, updatedAt: 1000 }, c: { revision: 6, updatedAt: 1100 } };
  check('跟随最后变化的会话（按 updatedAt 选更晚的）',
    live.latestChange(previous, states, cards) === 'c',
    live.latestChange(previous, states, cards));

  const bothChanged = { a: { revision: 6, updatedAt: 1200 }, c: { revision: 7, updatedAt: 1100 } };
  check('两个都变化时选时间更晚的', live.latestChange(previous, bothChanged, cards) === 'a');

  check('没有变化时不跟随', live.latestChange(states, states, cards) === '');

  const t = (key) => ({ 'graph.live.running': '运行中', 'graph.live.blocked': '受阻', 'graph.live.paused': '暂停', 'graph.live.idle': '空闲' })[key] ?? key;
  check('阶段文案', live.phaseText('running', t) === '运行中' && live.phaseText('blocked', t) === '受阻');
}

report();
