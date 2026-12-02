/**
 * 画布右下「实时面板」的数据来源：每个活跃会话此刻在做什么，以及它最近收到的输入、
 * 最近产出的回答。
 *
 * ## 为什么要分成两个方法
 *
 * 卡片条上只需要**轻量状态**（谁在跑、什么阶段、最后活动时间）——每 1.5 秒轮询一次，
 * 12 个会话也只是几十个字段。而「输入/回答」是**大文本**（一段回答可能几千字），
 * 只有当前选中的那一个会话才需要，所以单独用 `readSessionContent` 按需取。
 *
 * 混在一起会让轮询携带几十 KB 文本，每 1.5 秒一次，纯属浪费。
 *
 * ## 数据从哪读
 *
 * 只读**活会话**的 surface 尾部事件（`session.eventAt`），不读日志文件、不唤醒冷会话：
 *   - 输入：最后一条 `user/message`，且来源是人或另一个会话（不是运行时上下文、
 *     工作说明、时间戳这类注入）；
 *   - 回答：最后一条 `assistant/message` 的文本；
 *   - 当前动作：最后一条还没有配对 `tool/result` 的 `tool/call`。
 *
 * 会话是冷的（没有活 agent）时返回 `idle`/`cold`，客户端据此不显示它。
 *
 * @module @local/dsh-split-workspaces/host.states
 */

import { classifyGoal } from './host.goal-state.js';

/** 最多往回扫多少个 surface 节点。一个回合内的消息远少于这个数。 */
const SCAN_LIMIT = 240;

/** 单段文本上限：输入和回答都截到这里，避免一次传输过大。 */
export const CONTENT_MAX_CHARS = 20000;

/**
 * 这些来源的 `user/message` 才算「收到了消息」。
 *
 * `user`：人在窗格里打的；
 * `user-rpc`：控制器投递（另一个会话派单/咨询走这条）；
 * `agent`：代理之间直接注入；
 * `goal`：目标轮次（`<goal_round>` 包裹的任务正文）。
 */
const INPUT_KINDS = new Set(['user', 'user-rpc', 'agent', 'goal']);

/**
 * 取一条 `user/message` 的正文文本。
 *
 * @param event - surface 事件。
 * @returns 纯文本；没有文本块时返回空串。
 */
function userText(event) {
  const content = event?.data?.content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const block of content) {
    if (block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text);
    }
  }
  return parts.join('\n').trim();
}

/**
 * 取一条 `assistant/message` 的正文文本。
 *
 * @param event - surface 事件。
 * @returns 纯文本。
 */
function assistantText(event) {
  const content = event?.data?.message?.content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const block of content) {
    if (block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text);
    }
  }
  return parts.join('\n').trim();
}

/**
 * 把「派单/目标轮次」的模板正文收成任务本身。
 *
 * 目标轮次的消息长这样：
 *
 *   `<goal_round> Objective: "[任务分派] ..." ...`
 *
 * 直接显示整段会让输入区全是模板。这里尽量只取 Objective 引号里的内容，
 * 取不到就退回第一段。
 *
 * @param text - 原始正文。
 * @returns 收干净的正文。
 */
function tidyGoalText(text) {
  const match = /Objective:\s*"([\s\S]*?)"/.exec(text);
  const body = match === null ? text : match[1];
  return body
    .replace(/^\[任务分派\]\s*/u, '')
    .replace(/<[^>]+>/gu, '')
    .trim();
}

/**
 * 会话的最近输入、最近回答，以及还没结束的工具调用。
 *
 * @param session - 活会话。
 * @returns `{ input, answer, tool, revision }`；没有对应内容时为 `null`。
 */
function readContent(session) {
  const nodes = Array.isArray(session?.surface?.nodes) ? session.surface.nodes : [];
  const start = Math.max(0, nodes.length - SCAN_LIMIT);
  let input = null;
  let answer = null;
  let tool = null;
  /* 还没配对的工具调用：从后往前找，第一次遇到的就是「正在跑」的那个。 */
  const seenResults = new Set();
  for (let index = nodes.length - 1; index >= start; index -= 1) {
    const event = session.eventAt(nodes[index]);
    if (event === undefined || event === null) continue;
    if (event.type === 'tool/result') {
      const id = event.data?.message?.toolCallId ?? event.data?.callId;
      if (typeof id === 'string') seenResults.add(id);
      continue;
    }
    if (event.type === 'tool/call' && tool === null) {
      const id = event.data?.id;
      if (typeof id === 'string' && seenResults.has(id)) continue;
      tool = {
        name: typeof event.data?.name === 'string' ? event.data.name : '',
        args: typeof event.data?.arguments === 'string' ? event.data.arguments.slice(0, 400) : '',
        since: Number.isFinite(event.time) ? event.time : null,
        seq: event.seq,
      };
      continue;
    }
    if (event.type === 'assistant/message' && answer === null) {
      const text = assistantText(event);
      if (text !== '') {
        answer = {
          text: text.slice(0, CONTENT_MAX_CHARS),
          at: Number.isFinite(event.time) ? event.time : null,
          seq: event.seq,
        };
      }
      continue;
    }
    if (event.type === 'user/message' && input === null) {
      const kind = event.data?.source?.kind;
      if (!INPUT_KINDS.has(kind)) continue;
      const raw = userText(event);
      if (raw === '') continue;
      input = {
        kind,
        text: (kind === 'goal' ? tidyGoalText(raw) : raw).slice(0, CONTENT_MAX_CHARS),
        at: Number.isFinite(event.time) ? event.time : null,
        seq: event.seq,
      };
      continue;
    }
    if (input !== null && answer !== null && tool !== null) break;
  }
  /*
   * 回答必须**晚于**最近一条输入：用户刚发完新消息时，上一轮的旧回答不能继续显示，
   * 否则看起来像"新问题已经答了"。等这一轮真正产出 assistant 消息，再把它显示出来。
   * 例外：只有回答、没有输入（比如会话被外部注入）时照常显示。
   */
  const staleAnswer = input !== null && answer !== null && answer.seq < input.seq;
  return {
    input,
    answer: staleAnswer ? null : answer,
    tool,
    revision: nodes.length === 0 ? 0 : nodes[nodes.length - 1],
  };
}

/**
 * 把一个会话压成卡片条需要的那几个字段。
 *
 * @param agent - 活 agent；可能为 undefined（冷会话）。
 * @param view - `goals.get(agent)` 的结果；可能为 undefined。
 * @returns `{ phase, since, revision }`。
 */
function phaseOf(agent, view) {
  if (agent === undefined || agent === null) return { phase: 'cold', goal: '' };
  const { status } = classifyGoal(view, agent);
  if (status === 'blocked') return { phase: 'blocked', goal: 'blocked' };
  if (status === 'paused') return { phase: 'paused', goal: 'paused' };
  if (status === 'complete') return { phase: 'complete', goal: 'complete' };
  if (agent.status === 'running') return { phase: 'running', goal: view === undefined ? '' : 'active' };
  return { phase: 'idle', goal: view === undefined ? '' : String(view.phase ?? '') };
}

/**
 * 批量读取卡片的轻量状态。
 *
 * @param ctx - 宿主上下文。
 * @param request - `{ sessionIds: string[] }`。
 * @returns `{ ok: true, cards }`；`cards[id] = { phase, goal, since, revision }`。
 */
export function readCardStates(ctx, request) {
  const ids = Array.isArray(request?.sessionIds) ? request.sessionIds : [];
  const registry = typeof ctx.get === 'function' ? ctx.get('agents') : undefined;
  const goals = typeof ctx.get === 'function' ? ctx.get('goals') : undefined;
  const cards = {};
  for (const id of ids) {
    if (typeof id !== 'string' || id === '') continue;
    let agent;
    try {
      agent = registry?.get?.(id);
    } catch {
      agent = undefined;
    }
    let view;
    try {
      view = agent === undefined || goals === null || goals === undefined ? undefined : goals.get(agent);
    } catch {
      view = undefined;
    }
    const { phase, goal } = phaseOf(agent, view);
    const nodes = agent?.session === undefined ? [] : agent.session.surface.nodes;
    const last = nodes.length === 0 ? undefined : agent.session.eventAt?.(nodes[nodes.length - 1]);
    cards[id] = {
      phase,
      goal,
      revision: nodes.length,
      /* 最后一条事件的时间：客户端用它判断「这一轮里谁更晚变化」。 */
      updatedAt: Number.isFinite(last?.time) ? last.time : null,
    };
  }
  return { ok: true, cards };
}

/**
 * 读取一个会话的输入/回答正文。
 *
 * @param ctx - 宿主上下文。
 * @param request - `{ sessionId: string }`。
 * @returns `{ ok: true, content }`；会话是冷的时 `content` 为 null。
 */
export function readSessionContent(ctx, request) {
  const id = typeof request?.sessionId === 'string' ? request.sessionId : '';
  const registry = typeof ctx.get === 'function' ? ctx.get('agents') : undefined;
  let agent;
  try {
    agent = registry?.get?.(id);
  } catch {
    agent = undefined;
  }
  if (agent === undefined || agent === null || agent.session === undefined) {
    return { ok: true, content: null };
  }
  return { ok: true, content: readContent(agent.session) };
}
