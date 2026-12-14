/**
 * 多工作区平铺 —— 会议的执行引擎。
 *
 * ## 一场会议在做什么
 *
 * ```
 *   准备：每个参会会话 fork 出一份临时副本（完整继承它的历史）
 *   第 N 轮：
 *     对每个参会者依次
 *       投递「会议主题 + 之前所有发言」到它的副本
 *       等它回复（默认 300 秒，超时就记「未发言」继续下一个）
 *       把回复记进会议
 *   收尾：删掉所有临时副本
 * ```
 *
 * ## 为什么用 fork 而不是直接投递
 *
 * 用户的要求是「开会前的记忆要带进来，开会的记忆不要写回去」。直接向原会话
 * 投递会把这轮对话永久写进它的历史；fork 出来的副本继承了完整历史，发言只
 * 落在副本上，会议结束删掉副本，原会话一个字节都没变。
 *
 * ## 副本必须删干净
 *
 * 副本是纯临时产物，留在会话列表里会让用户困惑。收尾阶段无论会议是正常结束、
 * 被取消还是中途失败，都会尝试删除副本；删不掉时把失败原因写进会议的 `note`，
 * 让用户至少能自己找出来清掉。
 *
 * @module @local/dsh-split-workspaces/host.meeting.run
 */

import { randomUUID } from 'node:crypto';
import { waitForTurn } from './host.wait.js';
import {
  MEETING_MAX_TURNS,
  MEETING_SPEAK_MAX_CHARS,
  saveMeeting,
} from './host.meeting.js';

/** 单个参会者一次发言最多等多久。 */
export const MEETING_SPEAK_TIMEOUT_MS = 300_000;

/**
 * 拼一段给参会者看的上下文。
 *
 * 关键在最后那段约束：告诉它这是**会议发言**，不是本职工作 —— 否则某个会话
 * 可能真去改代码或派活，把一场讨论变成一串副作用。
 *
 * @param meeting - 会议记录。
 * @param speakerLabel - 当前发言者的名字。
 * @returns 投递给副本的完整文本。
 */
function composeSpeechPrompt(meeting, speakerLabel) {
  const lines = [];
  lines.push('【会议主题】');
  lines.push(meeting.topic);
  lines.push('');

  if (meeting.turns.length > 0) {
    lines.push('【已发言】');
    for (const turn of meeting.turns) {
      if (turn.status !== 'ok') {
        lines.push('—— ' + turn.label + '：（未发言）');
        continue;
      }
      /* 用户本人的插话要单独标出来：模型要知道「这是会议主持人的指示」。 */
      const who = turn.kind === 'user' ? turn.label + '（主持人）' : turn.label;
      lines.push('—— ' + who + '：');
      lines.push(turn.text);
      lines.push('');
    }
  } else {
    lines.push('（你是第一位发言者）');
    lines.push('');
  }

  lines.push('【你的任务】');
  const last = meeting.turns[meeting.turns.length - 1];
  if (last !== undefined && last.kind === 'user') {
    lines.push('主持人刚刚补充了意见，请针对它回应，再继续你的发言。');
  } else {
    lines.push('就本次会议主题发言，可以回应前面的观点，也可以提出新角度。');
  }
  lines.push('要求：');
  lines.push('1. 只输出发言内容，不要调用任何工具、不要改文件、不要派发任务；');
  lines.push('2. 直接进入观点，不要复述会议主题；');
  lines.push('3. 控制在 300 字以内。');
  lines.push('');
  lines.push('（你现在的名字是「' + speakerLabel + '」，这是多会话会议中的一轮发言。）');
  return lines.join('\n');
}

/**
 * 拼汇总提示词：让主持人把整场讨论收成结论。
 *
 * @param meeting - 会议记录。
 * @returns 提示词。
 */
function composeSummaryPrompt(meeting) {
  const lines = [];
  lines.push('【会议主题】');
  lines.push(meeting.topic);
  lines.push('');
  lines.push('【全部发言】');
  for (const turn of meeting.turns) {
    if (turn.status !== 'ok') continue;
    lines.push('—— ' + turn.label + '：');
    lines.push(turn.text);
    lines.push('');
  }
  lines.push('【你的任务】');
  lines.push('请把上面的讨论汇总成一份结论，包含：');
  lines.push('1. 达成的共识；');
  lines.push('2. 主要分歧；');
  lines.push('3. 建议的下一步行动（如果有）。');
  lines.push('只输出结论正文，不要调用任何工具。');
  return lines.join('\n');
}

/**
 * 取得会话服务的几个入口。
 *
 * @param ctx - 插件上下文。
 * @returns `{ sessions, agents, deleter }`，缺哪个哪个是 undefined。
 */
function servicesOf(ctx) {
  const get = (key) => (typeof ctx?.get === 'function' ? ctx.get(key) : undefined);
  const sessions = get('sessionController');
  return {
    sessions: sessions !== undefined && sessions !== null && typeof sessions.prompt === 'function' ? sessions : undefined,
    agents: get('agents'),
    deleter: get('sessionDelete'),
  };
}

/**
 * 取一个会话的显示名。
 *
 * @param ctx - 插件上下文。
 * @param sessionId - 会话 id。
 * @returns 名字；拿不到时用 id 前 12 位。
 */
function labelOf(ctx, sessionId) {
  const sessions = servicesOf(ctx).sessions;
  const list = sessions !== undefined && typeof sessions.list === 'function' ? sessions.list() : undefined;
  if (Array.isArray(list)) {
    const hit = list.find((item) => item?.id === sessionId);
    if (hit !== undefined && typeof hit.title === 'string' && hit.title !== '') return hit.title;
  }
  return sessionId.slice(0, 12);
}

/**
 * 判断一个会话当前是否在跑回合。
 *
 * @param ctx - 插件上下文。
 * @param sessionId - 会话 id。
 * @returns 是否正在执行。
 */
export function isSessionRunning(ctx, sessionId) {
  const agents = servicesOf(ctx).agents;
  if (agents === undefined || agents === null || typeof agents.get !== 'function') return false;
  let live;
  try {
    live = agents.get(sessionId);
  } catch {
    return false;
  }
  return live !== undefined && live !== null && live.status === 'running';
}

/**
 * fork 出一个临时副本。
 *
 * @param ctx - 插件上下文。
 * @param sessionId - 原会话 id。
 * @returns 副本 id；失败时 undefined（原因写进返回的 error）。
 */
async function forkCopy(ctx, sessionId) {
  const { sessions } = servicesOf(ctx);
  if (sessions === undefined || typeof sessions.fork !== 'function') {
    return { forkId: undefined, error: '这个部署没有会话 fork 能力，无法在不污染原会话的前提下开会。' };
  }
  try {
    const result = await sessions.fork({ sessionId });
    const forkId = result?.sessionId ?? result?.value?.sessionId;
    if (typeof forkId !== 'string' || forkId === '') {
      return { forkId: undefined, error: 'fork 没有返回新会话 id' };
    }
    return { forkId, error: '' };
  } catch (reason) {
    return { forkId: undefined, error: reason instanceof Error ? reason.message : String(reason) };
  }
}

/**
 * 删掉一个临时副本。
 *
 * @param ctx - 插件上下文。
 * @param forkId - 副本 id。
 * @returns 空串表示删成功，否则是失败原因。
 */
async function dropCopy(ctx, forkId) {
  const { deleter } = servicesOf(ctx);
  if (deleter === undefined || deleter === null || typeof deleter.delete !== 'function') {
    return '没有会话删除服务，副本 ' + forkId + ' 需要手动删除';
  }
  try {
    /* stopActivity：副本里若还有回合一结束就该停，别让它继续写。 */
    const result = await deleter.delete({ sessionId: forkId, stopActivity: true });
    if (result?.deleted === true) return '';
    return '副本 ' + forkId + ' 删除被拒：' + String(result?.reason ?? '未知原因');
  } catch (reason) {
    return '副本 ' + forkId + ' 删除失败：' + (reason instanceof Error ? reason.message : String(reason));
  }
}

/**
 * 向副本投递一段话并等它说完，取回正文。
 *
 * @param ctx - 插件上下文。
 * @param forkId - 副本 id。
 * @param prompt - 投递内容。
 * @param timeoutMs - 等多久。
 * @returns `{ text, status, error }`。
 */
async function speakOnce(ctx, forkId, prompt, timeoutMs, outerSignal) {
  const { sessions } = servicesOf(ctx);
  const requestId = randomUUID();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  /* 外部取消（用户点了停止）也要能立刻中断这一轮等待。 */
  if (outerSignal !== undefined && outerSignal !== null) {
    if (outerSignal.aborted) controller.abort();
    else outerSignal.addEventListener('abort', () => controller.abort(), { once: true });
  }
  /* 定时器不该决定进程能不能退出。 */
  timer.unref?.();
  try {
    /*
     * **先装监听，再投递。**
     *
     * waitForTurn 靠 `session/event` 里的 `user/message` + `turn/end` 认领回合。
     * 如果先 await prompt 再订阅，回复快的时候那两个事件早就过去了，
     * 永远认领不到，只能干等到超时 —— 表现为「随机 300 秒超时」。
     * host.wait.js 的 deliverAndWait 也是这个顺序。
     */
    const waiting = waitForTurn(ctx, forkId, requestId, controller.signal, { timeoutMs });
    let sent;
    try {
      /*
       * 第二个参数必须是 AbortSignal：`SessionController.prompt(request, signal)`
       * 第一行就是 `signal.throwIfAborted()`，漏传会直接炸
       * （「Cannot read properties of undefined (reading 'throwIfAborted')」）。
       */
      sent = await sessions.prompt(
        {
          requestId,
          sessionId: forkId,
          mode: 'queue',
          content: [{ type: 'text', text: prompt }],
        },
        controller.signal,
      );
    } catch (reason) {
      /* 投递失败就取消等待，别让它挂到超时。 */
      controller.abort();
      await waiting.catch(() => undefined);
      throw reason;
    }
    /*
     * 投递成功的判据是 `{ accepted: true }` —— 不是 `{ ok: true }`。
     * 这是 `SessionController.prompt` 的返回契约（见 host.wait.js 的同类判断）。
     */
    if (sent === undefined || sent === null || sent.accepted !== true) {
      controller.abort();
      await waiting.catch(() => undefined);
      return { text: '', status: 'error', error: '投递失败：目标会话没有接受这次发言' };
    }
    const outcome = await waiting;
    /*
     * `waitForTurn` 返回的是 `{ status, reply, progress, reason, interruptedBy }`,
     * **没有 `text` 字段**。读 `.text` 会让每一轮都被判成超时、正文永远为空
     * （会议能启动但永远没有发言，就是这个原因）。
     *
     * 完成的回合一正文在 `reply`，没完成时进行中的文字在 `progress`。
     */
    const status = typeof outcome?.status === 'string' ? outcome.status : '';
    const accepted = status === 'complete' || status === 'completed';
    const body = String((accepted ? outcome?.reply : outcome?.progress) ?? '').trim();
    if (body !== '') {
      return { text: body.slice(0, MEETING_SPEAK_MAX_CHARS), status: 'ok', error: '' };
    }
    if (status === 'timeout') {
      return { text: '', status: 'timeout', error: '等待超时，没有拿到发言' };
    }
    return { text: '', status: 'error', error: '回合已结束但没有内容（' + (status || '未知状态') + '）' };
  } catch (reason) {
    const message = reason instanceof Error ? reason.message : String(reason);
    const aborted = controller.signal.aborted;
    return { text: '', status: aborted ? 'timeout' : 'error', error: message };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 跑一轮发言。
 *
 * 每轮的 fork 在轮开始时建立、轮结束时删掉 —— 这样多轮之间副本不会累积，
 * 同时每一轮都能读到「上一轮的发言」（通过 prompt 里拼的上下文，不依赖副本记忆）。
 *
 * @param ctx - 插件上下文。
 * @param meeting - 会议记录（会被就地修改并落盘）。
 * @param signal - 取消信号。
 * @returns 更新后的会议。
 */
export async function runRound(ctx, meeting, signal) {
  const round = meeting.round + 1;
  const failures = [];

  for (const participant of meeting.participants) {
    if (signal.aborted) break;
    if (meeting.turns.length >= MEETING_MAX_TURNS) break;

    const label = participant.label || participant.sessionId.slice(0, 12);

    /* 开会前再查一次忙碌：勾选到现在可能刚好开始跑活。 */
    if (isSessionRunning(ctx, participant.sessionId)) {
      meeting.turns.push({
        round,
        sessionId: participant.sessionId,
        label,
        text: '',
        status: 'skipped',
        at: Date.now(),
      });
      continue;
    }

    /*
     * 记下「现在轮到谁」。前端在 running 时读这个字段显示「正在思考」——
     * 否则会议跑起来只有一排旧发言，看不出当前是谁在动脑子。
     */
    meeting.speaking = participant.sessionId;
    saveMeeting(meeting);

    const forked = await forkCopy(ctx, participant.sessionId);
    if (forked.forkId === undefined) {
      meeting.turns.push({
        round,
        sessionId: participant.sessionId,
        label,
        text: '',
        status: 'error',
        at: Date.now(),
      });
      failures.push(label + '：' + forked.error);
      continue;
    }

    participant.forkId = forked.forkId;
    saveMeeting(meeting);

    try {
      const prompt = composeSpeechPrompt(meeting, label);
      const spoken = await speakOnce(ctx, forked.forkId, prompt, MEETING_SPEAK_TIMEOUT_MS, signal);
      meeting.turns.push({
        round,
        sessionId: participant.sessionId,
        label,
        text: spoken.text,
        status: spoken.status,
        at: Date.now(),
      });
      if (spoken.error !== '') failures.push(label + '：' + spoken.error);
      saveMeeting(meeting);
    } finally {
      /* 每轮说完就删副本：不让临时会话堆在列表里。 */
      const dropError = await dropCopy(ctx, forked.forkId);
      participant.forkId = '';
      if (dropError !== '') failures.push(dropError);
      saveMeeting(meeting);
    }
  }

  meeting.speaking = '';
  /*
   * 被取消时**什么都不写**：取消流程会在循环落地后写 cancelled，
   * 这里再写 paused 就会把它覆盖掉（停止按钮失效的根因之一）。
   */
  if (signal.aborted) return meeting;
  meeting.round = round;
  meeting.status = 'paused';
  if (failures.length > 0) meeting.note = failures.join('；').slice(0, 500);
  saveMeeting(meeting);

  /*
   * 自动继续：用户打开了开关就不断开，直接跑下一轮。
   * 到 `maxRounds` 自动停 —— 否则没人管的话会一直烧模型调用。
   */
  if (meeting.autoContinue === true && meeting.round < meeting.maxRounds && !signal.aborted) {
    meeting.status = 'running';
    saveMeeting(meeting);
    return runRound(ctx, meeting, signal);
  }
  if (meeting.autoContinue === true && meeting.round >= meeting.maxRounds) {
    meeting.note = ('已自动跑满 ' + String(meeting.maxRounds) + ' 轮，停在这里等你决定').slice(0, 500);
    saveMeeting(meeting);
  }
  return meeting;
}

/**
 * 让主持人汇总整场讨论。
 *
 * 同样用 fork：汇总也是一次「发言」，不该写进原会话。
 *
 * @param ctx - 插件上下文。
 * @param meeting - 会议记录。
 * @param hostSessionId - 主持人的会话 id（通常是第一位参会者）。
 * @returns 更新后的会议。
 */
export async function runSummary(ctx, meeting, hostSessionId, signal) {
  const participant = meeting.participants.find((item) => item.sessionId === hostSessionId)
    ?? meeting.participants[0];
  if (participant === undefined) {
    meeting.status = 'failed';
    meeting.note = '没有参会者，无法生成结论';
    saveMeeting(meeting);
    return meeting;
  }

  meeting.status = 'summarizing';
  saveMeeting(meeting);

  const forked = await forkCopy(ctx, participant.sessionId);
  if (forked.forkId === undefined) {
    meeting.status = 'failed';
    meeting.note = '汇总失败：' + forked.error;
    saveMeeting(meeting);
    return meeting;
  }

  try {
    const prompt = composeSummaryPrompt(meeting);
    const spoken = await speakOnce(ctx, forked.forkId, prompt, MEETING_SPEAK_TIMEOUT_MS, signal);
    if (spoken.status === 'ok') {
      meeting.summary = {
        sessionId: participant.sessionId,
        label: participant.label || participant.sessionId.slice(0, 12),
        text: spoken.text,
      };
    } else {
      meeting.note = ('汇总没有拿到内容：' + spoken.error).slice(0, 500);
    }
  } finally {
    const dropError = await dropCopy(ctx, forked.forkId);
    if (dropError !== '') meeting.note = (meeting.note === '' ? '' : meeting.note + '；') + dropError;
  }

  /* 被取消时保持 cancelled，不要覆盖成 done。 */
  if (signal !== undefined && signal !== null && signal.aborted) return meeting;
  meeting.status = 'done';
  meeting.finishedAt = Date.now();
  saveMeeting(meeting);
  return meeting;
}

/**
 * 取消会议：删掉仍然存在的副本，把状态置为 cancelled。
 *
 * @param ctx - 插件上下文。
 * @param meeting - 会议记录。
 * @returns 更新后的会议。
 */
export async function cancelMeeting(ctx, meeting) {
  const failures = [];
  for (const participant of meeting.participants) {
    if (typeof participant.forkId !== 'string' || participant.forkId === '') continue;
    const error = await dropCopy(ctx, participant.forkId);
    participant.forkId = '';
    if (error !== '') failures.push(error);
  }
  meeting.status = 'cancelled';
  meeting.finishedAt = Date.now();
  if (failures.length > 0) meeting.note = failures.join('；').slice(0, 500);
  saveMeeting(meeting);
  return meeting;
}