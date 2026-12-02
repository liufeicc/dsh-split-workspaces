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

  const entrySource = readFileSync(join(here, '..', 'client.js'), 'utf8');
  check('graphActions 里确实定义了这两个方法',
    /readCardStates:\s*\(sessionIds\)\s*=>/.test(entrySource)
    && /readSessionContent:\s*\(sessionId\)\s*=>/.test(entrySource));
}

// ── 3. 客户端纯函数 ─────────────────────────────────────────────────────────

{
  const live = await loadBundle(join(here, '..', 'client.graph.live.js'), { react: ReactStub });
  const cards = [
    { id: 'a', label: 'A' },
    { id: 'b', label: 'B' },
    { id: 'c', label: 'C' },
  ];
  const states = {
    a: { phase: 'running', revision: 5, updatedAt: 1000 },
    b: { phase: 'idle', revision: 2, updatedAt: 900 - 3600_000 },
    c: { phase: 'blocked', revision: 7, updatedAt: 1100 },
  };
  const now = 2000;
  check('只保留活跃会话', live.activeCards(cards, states, now).map((card) => card.id).join(',') === 'a,c');
  check('全空闲且很久没活动时返回空数组',
    live.activeCards(cards, {
      a: { phase: 'idle', updatedAt: now - 3 * 3600_000 },
      b: { phase: 'idle', updatedAt: now - 3 * 3600_000 },
      c: { phase: 'cold' },
    }, now).length === 0);

  /*
   * 刚跑完的会话要留在卡片条上：只显示「正在跑」的话，用户刚问完一句、它三秒答完，
   * 面板立刻变空。
   */
  const recent = live.activeCards(cards, {
    a: { phase: 'idle', updatedAt: now - 60_000 },
    b: { phase: 'running', updatedAt: now - 1000 },
    c: { phase: 'idle', updatedAt: now - 3 * 3600_000 },
  }, now);
  check('最近 30 分钟内活动过的空闲会话也保留',
    recent.map((card) => card.id).join(',') === 'b,a',
    recent.map((card) => card.id).join(','));
  check('超过窗口的空闲会话被隐藏', !recent.some((card) => card.id === 'c'));

  check('相对时间文案', live.agoText(now - 30_000, now) === '刚刚'
    && live.agoText(now - 5 * 60_000, now) === '5 分钟前'
    && live.agoText(now - 2 * 3600_000, now) === '2 小时前');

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
