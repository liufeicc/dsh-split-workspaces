/**
 * 多工作区平铺 —— 会议的服务门面。
 *
 * 对外暴露六个方法，都是「发起 / 推进 / 收尾 / 查询」这类动作；真正的发言
 * 循环在 `host.meeting.run.js` 里跑。
 *
 * ## 为什么是「一轮一推进」
 *
 * 用户选择的是「跑完一轮暂停，由用户决定是否继续」。所以：
 *   - `startMeeting` 只跑第一轮，跑完置 `paused`；
 *   - `continueMeeting` 再跑一轮；
 *   - `finishMeeting` 汇总并结束。
 *
 * 这样用户每轮结束都能看看发言，决定要不要继续，而不是一口气跑完。
 *
 * ## 并发保护
 *
 * 同一场会议不允许同时跑两轮（用户可能手快连点）。用 `running` 集合拦住，
 * 再点就返回「正在发言中」。
 *
 * @module @local/dsh-split-workspaces/host.service.meeting
 */

import {
  MEETING_MAX_PARTICIPANTS,
  MEETING_SPEAK_MAX_CHARS,
  MEETING_TOPIC_MAX_CHARS,
  createMeeting,
  listMeetings as listMeetingRows,
  loadMeeting,
  removeMeeting,
  saveMeeting,
} from './host.meeting.js';
import { cancelMeeting as cancelMeetingRun, isSessionRunning, runRound, runSummary } from './host.meeting.run.js';

/**
 * 正在跑的会议：`meetingId → { controller, done }`。
 *
 * `controller` 让取消能真正中断正在等待的回合；`done` 是循环结束的 Promise，
 * 取消时要等它落地再改状态 —— 否则循环的收尾写入会把 `cancelled` 覆盖回
 * `paused`（早先就是这样，停止按钮等于没用）。
 */
const active = new Map();

/**
 * 启动一场会议的发言循环。
 *
 * @param service - PaneDispatchService。
 * @param meeting - 会议记录（会被就地修改）。
 * @param runner - 跑哪一段：`round` 或 `summary`。
 * @returns 结束时的 Promise。
 */
function launch(service, meeting, runner) {
  const controller = new AbortController();
  const done = (runner === 'summary'
    ? runSummary(service.ctx, meeting, meeting.participants[0]?.sessionId ?? '', controller.signal)
    : runRound(service.ctx, meeting, controller.signal))
    .catch((reason) => {
      /* 被取消时不要覆盖终态，也不要标 failed。 */
      if (controller.signal.aborted) return meeting;
      meeting.status = 'failed';
      meeting.note = (reason instanceof Error ? reason.message : String(reason)).slice(0, 500);
      saveMeeting(meeting);
      return meeting;
    })
    .finally(() => {
      active.delete(meeting.id);
    });
  active.set(meeting.id, { controller, done });
  return done;
}

/**
 * 把会议标记为「正在跑」并落盘。
 *
 * 客户端轮询只对 running/summarizing 生效，不写这一笔的话界面看起来像停了。
 *
 * @param meeting - 会议记录。
 * @param status - 目标状态。
 */
function markRunning(meeting, status) {
  meeting.status = status;
  saveMeeting(meeting);
}

/**
 * 启动时回收「上次没跑完」的会议。
 *
 * Host 在发言或汇总途中被杀掉时，磁盘上的会议还停在 `running`/`summarizing`，
 * 而它 fork 出来的临时副本也还在会话列表里 —— 没人会再去删它们。这里在插件
 * 加载时扫一遍，把副本删掉、状态改成 `paused` 并留一条说明，用户可以接着跑
 * 或者直接取消。
 *
 * 做成幂等：重复调用只会处理真正卡住的那些。
 *
 * @param service - PaneDispatchService。
 * @returns `{ recovered, removed }`：恢复了几场、删掉了几个副本。
 */
export async function recoverMeetings(service) {
  let recovered = 0;
  let removed = 0;
  const rows = listMeetingRows(undefined, 200);
  for (const row of rows) {
    if (row.status !== 'running' && row.status !== 'summarizing') continue;
    /* 内存里还在跑的（热重载场景）不要动。 */
    if (active.has(row.id)) continue;
    const meeting = loadMeeting(row.id);
    if (meeting === undefined) continue;

    for (const participant of meeting.participants) {
      if (typeof participant.forkId !== 'string' || participant.forkId === '') continue;
      const error = await dropOrphan(service.ctx, participant.forkId);
      if (error === '') removed += 1;
      else participant.forkId = '';
    }
    meeting.status = 'paused';
    meeting.note = ('上次运行被中断（Host 重启），' + String(removed) + ' 个临时副本已清理；可以继续或取消').slice(0, 500);
    saveMeeting(meeting);
    recovered += 1;
  }
  return { recovered, removed };
}

/**
 * 删一个孤儿副本（没有会议记录能约束它了，尽力而为）。
 *
 * @param ctx - 插件上下文。
 * @param forkId - 副本会话 id。
 * @returns 空串表示删成功。
 */
async function dropOrphan(ctx, forkId) {
  const deleter = typeof ctx?.get === 'function' ? ctx.get('sessionDelete') : undefined;
  if (deleter === undefined || deleter === null || typeof deleter.delete !== 'function') return '没有会话删除服务';
  try {
    const result = await deleter.delete({ sessionId: forkId, stopActivity: true });
    return result?.deleted === true ? '' : String(result?.reason ?? '删除被拒');
  } catch (reason) {
    return reason instanceof Error ? reason.message : String(reason);
  }
}

/**
 * 列会议历史。
 *
 * @param service - PaneDispatchService。
 * @param request - `{ workspaceId?, limit? }`。
 * @returns `{ ok: true, meetings }`。
 */
export function listMeetings(service, request) {
  const workspaceId = typeof request?.workspaceId === 'string' ? request.workspaceId : '';
  const limit = Number.isInteger(request?.limit) && request.limit > 0 ? Math.min(request.limit, 50) : 20;
  return { ok: true, meetings: listMeetingRows(workspaceId, limit) };
}

/**
 * 读一场会议的完整记录。
 *
 * @param service - PaneDispatchService。
 * @param request - `{ meetingId }`。
 * @returns `{ ok: true, meeting }` 或 `{ ok: false, reason }`。
 */
export function readMeeting(service, request) {
  const meetingId = typeof request?.meetingId === 'string' ? request.meetingId : '';
  if (meetingId === '') return { ok: false, reason: 'meetingId 不能为空' };
  const meeting = loadMeeting(meetingId);
  if (meeting === undefined) return { ok: false, reason: '会议不存在' };
  return { ok: true, meeting };
}

/**
 * 检查一批会话能不能参会（服务门面用）。
 *
 * @param ctx - 插件上下文。
 * @param sessionIds - 候选会话 id。
 * @returns `{ usable, blocked }`：可参会 / 因执行中被挡下的。
 */
export function checkParticipants(ctx, sessionIds) {
  const usable = [];
  const blocked = [];
  for (const sessionId of sessionIds) {
    if (isSessionRunning(ctx, sessionId)) blocked.push(sessionId);
    else usable.push(sessionId);
  }
  return { usable, blocked };
}

/**
 * 服务门面：检查参会资格。
 *
 * @param service - PaneDispatchService。
 * @param request - `{ sessionIds }`。
 * @returns `{ ok: true, usable, blocked }`。
 */
export function checkMeetingParticipants(service, request) {
  return { ok: true, ...checkParticipants(service.ctx, Array.isArray(request?.sessionIds) ? request.sessionIds : []) };
}

/**
 * 开始一场会议：创建记录并跑第一轮。
 *
 * 立即返回会议 id，发言在后台继续 —— 一轮可能要好几分钟，不能让调用方干等。
 *
 * @param service - PaneDispatchService。
 * @param request - `{ workspaceId, topic, participants: [{ sessionId, label }] }`。
 * @returns `{ ok: true, meeting }` 或 `{ ok: false, reason }`。
 */
export function startMeeting(service, request) {
  const workspaceId = typeof request?.workspaceId === 'string' ? request.workspaceId.trim() : '';
  const topic = typeof request?.topic === 'string' ? request.topic.trim() : '';
  const participants = Array.isArray(request?.participants) ? request.participants : [];

  if (workspaceId === '') return { ok: false, reason: 'workspaceId 不能为空' };
  if (topic === '') return { ok: false, reason: '请先写会议主题' };
  if (topic.length > MEETING_TOPIC_MAX_CHARS) {
    return { ok: false, reason: '会议主题最多 ' + String(MEETING_TOPIC_MAX_CHARS) + ' 字' };
  }
  if (participants.length < 2) return { ok: false, reason: '至少要选两个会话才能开会' };
  if (participants.length > MEETING_MAX_PARTICIPANTS) {
    return { ok: false, reason: '一场会议最多 ' + String(MEETING_MAX_PARTICIPANTS) + ' 个会话' };
  }

  const clean = [];
  for (const item of participants) {
    const sessionId = typeof item?.sessionId === 'string' ? item.sessionId.trim() : '';
    if (sessionId === '') continue;
    clean.push({
      sessionId,
      label: typeof item?.label === 'string' && item.label !== '' ? item.label.slice(0, 120) : sessionId.slice(0, 12),
      forkId: '',
    });
  }
  if (clean.length < 2) return { ok: false, reason: '至少要选两个有效会话' };

  const meeting = createMeeting({
    workspaceId,
    topic,
    participants: clean,
    autoContinue: request?.autoContinue === true,
    maxRounds: request?.maxRounds,
  });
  /*
   * 用户开场发言：会议应当由用户先说，参与者再围绕它讨论。
   *
   * 给了 `opening` 就记一条 `kind:'user'` 的发言再开第一轮；没给就停在
   * `idle`，等用户在详情页点「开始」或直接发言（那条路径也走这里）。
   */
  const opening = typeof request?.opening === 'string' ? request.opening.trim() : '';
  if (opening !== '') {
    meeting.turns.push({
      round: 0,
      sessionId: '',
      label: typeof request?.openingLabel === 'string' && request.openingLabel !== ''
        ? request.openingLabel.slice(0, 120)
        : '我',
      text: opening.slice(0, MEETING_SPEAK_MAX_CHARS),
      status: 'ok',
      kind: 'user',
      at: Date.now(),
    });
  }
  saveMeeting(meeting);

  /* 没有开场发言就先不跑：前端会提示用户先说话。 */
  if (opening === '') return { ok: true, meeting };

  markRunning(meeting, 'running');
  void launch(service, meeting, 'round');
  return { ok: true, meeting };
}

/**
 * 用户在会议中插一句话，然后自动开始下一轮。
 *
 * 这是「暂停时用户发言」的主路径：用户说完就等于给了下一轮的指令，
 * 不需要再单独点「继续」。
 *
 * @param service - PaneDispatchService。
 * @param request - `{ meetingId, text }`。
 * @returns `{ ok: true, meeting }` 或 `{ ok: false, reason }`。
 */
export function sayMeeting(service, request) {
  const meetingId = typeof request?.meetingId === 'string' ? request.meetingId : '';
  const text = typeof request?.text === 'string' ? request.text.trim() : '';
  if (meetingId === '') return { ok: false, reason: 'meetingId 不能为空' };
  if (text === '') return { ok: false, reason: '说点什么再继续' };
  if (active.has(meetingId)) return { ok: false, reason: '这场会议正在发言中，等这一轮结束' };
  const meeting = loadMeeting(meetingId);
  if (meeting === undefined) return { ok: false, reason: '会议不存在' };
  /* idle 也允许：新建的会议还没开场，用户那句话就是开场发言。 */
  if (meeting.status !== 'paused' && meeting.status !== 'idle') {
    return { ok: false, reason: '会议不在暂停状态，没法插话' };
  }

  /* 用户发言记成一条 turn，kind='user'，下一轮的 prompt 会把它标成主持人意见。 */
  meeting.turns.push({
    /* 未开始（idle）时这句话就是开场，属于第 1 轮。 */
    round: meeting.status === 'idle' ? 1 : meeting.round + 1,
    kind: 'user',
    sessionId: '',
    label: '你',
    text: text.slice(0, MEETING_SPEAK_MAX_CHARS),
    status: 'ok',
    at: Date.now(),
  });
  markRunning(meeting, 'running');
  void launch(service, meeting, 'round');
  return { ok: true, meeting };
}

/**
 * 打开 / 关闭「自动继续」。
 *
 * 打开时如果会议正停在暂停态，顺手把下一轮跑起来 —— 用户的意思就是「别再问我了」。
 *
 * @param service - PaneDispatchService。
 * @param request - `{ meetingId, autoContinue }`。
 * @returns `{ ok: true, meeting }` 或 `{ ok: false, reason }`。
 */
export function setAutoContinue(service, request) {
  const meetingId = typeof request?.meetingId === 'string' ? request.meetingId : '';
  if (meetingId === '') return { ok: false, reason: 'meetingId 不能为空' };
  const meeting = loadMeeting(meetingId);
  if (meeting === undefined) return { ok: false, reason: '会议不存在' };
  meeting.autoContinue = request?.autoContinue === true;
  saveMeeting(meeting);

  if (meeting.autoContinue && meeting.status === 'paused' && !active.has(meetingId)) {
    markRunning(meeting, 'running');
    void launch(service, meeting, 'round');
  }
  return { ok: true, meeting };
}

/**
 * 继续下一轮。
 *
 * @param service - PaneDispatchService。
 * @param request - `{ meetingId }`。
 * @returns `{ ok: true, meeting }` 或 `{ ok: false, reason }`。
 */
export function continueMeeting(service, request) {
  const meetingId = typeof request?.meetingId === 'string' ? request.meetingId : '';
  if (meetingId === '') return { ok: false, reason: 'meetingId 不能为空' };
  if (active.has(meetingId)) return { ok: false, reason: '这场会议正在发言中，等这一轮结束' };
  const meeting = loadMeeting(meetingId);
  if (meeting === undefined) return { ok: false, reason: '会议不存在' };
  /* idle 也允许：不写开场白就直接开第一轮。 */
  if (meeting.status !== 'paused' && meeting.status !== 'idle') {
    return { ok: false, reason: '这场会议已经结束了' };
  }

  /* 必须先置 running：客户端只对 running/summarizing 轮询进度。 */
  markRunning(meeting, 'running');
  void launch(service, meeting, 'round');
  return { ok: true, meeting };
}

/**
 * 结束会议并生成结论。
 *
 * @param service - PaneDispatchService。
 * @param request - `{ meetingId }`。
 * @returns `{ ok: true, meeting }` 或 `{ ok: false, reason }`。
 */
export function finishMeeting(service, request) {
  const meetingId = typeof request?.meetingId === 'string' ? request.meetingId : '';
  if (meetingId === '') return { ok: false, reason: 'meetingId 不能为空' };
  if (active.has(meetingId)) return { ok: false, reason: '这场会议正在发言中，等这一轮结束' };
  const meeting = loadMeeting(meetingId);
  if (meeting === undefined) return { ok: false, reason: '会议不存在' };
  if (meeting.status === 'done' || meeting.status === 'cancelled') {
    return { ok: false, reason: '这场会议已经结束了' };
  }
  if (meeting.turns.length === 0) return { ok: false, reason: '还没有任何发言，无法生成结论' };

  markRunning(meeting, 'summarizing');
  void launch(service, meeting, 'summary');
  return { ok: true, meeting };
}

/**
 * 取消会议：删掉临时副本并置为 cancelled。
 *
 * @param service - PaneDispatchService。
 * @param request - `{ meetingId }`。
 * @returns `{ ok: true, meeting }` 或 `{ ok: false, reason }`。
 */
export async function cancelMeeting(service, request) {
  const meetingId = typeof request?.meetingId === 'string' ? request.meetingId : '';
  if (meetingId === '') return { ok: false, reason: 'meetingId 不能为空' };
  const meeting = loadMeeting(meetingId);
  if (meeting === undefined) return { ok: false, reason: '会议不存在' };
  if (meeting.status === 'cancelled') return { ok: false, reason: '这场会议已经取消了' };

  const entry = active.get(meetingId);
  if (entry !== undefined) {
    /*
     * 先真正中断正在等待的回合，再**等循环落地**。
     *
     * 早先只把锁删掉、异步删副本，结果是：等待中的回合继续跑满 300 秒，
     * 循环收尾时又把状态写回 paused，`cancelled` 被覆盖 —— 停止按钮等于
     * 没用，而且后台还在持续烧模型调用。
     */
    entry.controller.abort();
    await entry.done.catch(() => undefined);
  }

  /* 循环停了才清副本、写终态，这时不会再有别人覆盖它。 */
  const cancelled = await cancelMeetingRun(service.ctx, meeting);
  active.delete(meetingId);
  return { ok: true, meeting: cancelled };
}

/**
 * 删除一场会议记录。
 *
 * @param service - PaneDispatchService。
 * @param request - `{ meetingId }`。
 * @returns `{ ok: true }` 或 `{ ok: false, reason }`。
 */
export async function forgetMeeting(service, request) {
  const meetingId = typeof request?.meetingId === 'string' ? request.meetingId : '';
  if (meetingId === '') return { ok: false, reason: 'meetingId 不能为空' };
  const meeting = loadMeeting(meetingId);
  if (meeting === undefined) return { ok: true };

  /*
   * 未结束的会议先取消再删。
   *
   * 直接删记录会把它 fork 出来的临时副本变成孤儿（没人知道那些会话是谁的），
   * 所以这里复用取消流程：中断循环 → 删副本 → 写终态，然后才删文件。
   */
  if (meeting.status === 'running' || meeting.status === 'summarizing' || meeting.status === 'paused') {
    const cancelled = await cancelMeeting(service, { meetingId });
    if (cancelled.ok !== true) return cancelled;
  }
  /* 真的删文件：早先只做了校验就返回 ok，列表刷新后记录还在。 */
  return removeMeeting(meetingId) ? { ok: true } : { ok: false, reason: '删除失败' };
}