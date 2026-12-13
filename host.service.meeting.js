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
  MEETING_TOPIC_MAX_CHARS,
  createMeeting,
  listMeetings as listMeetingRows,
  loadMeeting,
  saveMeeting,
} from './host.meeting.js';
import { cancelMeeting as cancelMeetingRun, isSessionRunning, runRound, runSummary } from './host.meeting.run.js';

/** 正在跑发言循环的会议 id，防止同一场会议被并发推进。 */
const running = new Set();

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
  saveMeeting(meeting);

  running.add(meeting.id);
  void runRound(service.ctx, meeting, new AbortController().signal)
    .catch((reason) => {
      meeting.status = 'failed';
      meeting.note = (reason instanceof Error ? reason.message : String(reason)).slice(0, 500);
      saveMeeting(meeting);
    })
    .finally(() => running.delete(meeting.id));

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
  if (running.has(meetingId)) return { ok: false, reason: '这场会议正在发言中，等这一轮结束' };
  const meeting = loadMeeting(meetingId);
  if (meeting === undefined) return { ok: false, reason: '会议不存在' };
  if (meeting.status !== 'paused') return { ok: false, reason: '会议不在暂停状态，没法插话' };

  /* 用户发言记成一条 turn，kind='user'，下一轮的 prompt 会把它标成主持人意见。 */
  meeting.turns.push({
    round: meeting.round + 1,
    kind: 'user',
    sessionId: '',
    label: '你',
    text: text.slice(0, MEETING_SPEAK_MAX_CHARS),
    status: 'ok',
    at: Date.now(),
  });
  meeting.status = 'running';
  saveMeeting(meeting);

  running.add(meetingId);
  void runRound(service.ctx, meeting, new AbortController().signal)
    .catch((reason) => {
      meeting.status = 'failed';
      meeting.note = (reason instanceof Error ? reason.message : String(reason)).slice(0, 500);
      saveMeeting(meeting);
    })
    .finally(() => running.delete(meetingId));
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

  if (meeting.autoContinue && meeting.status === 'paused' && !running.has(meetingId)) {
    meeting.status = 'running';
    saveMeeting(meeting);
    running.add(meetingId);
    void runRound(service.ctx, meeting, new AbortController().signal)
      .catch((reason) => {
        meeting.status = 'failed';
        meeting.note = (reason instanceof Error ? reason.message : String(reason)).slice(0, 500);
        saveMeeting(meeting);
      })
      .finally(() => running.delete(meetingId));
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
  if (running.has(meetingId)) return { ok: false, reason: '这场会议正在发言中，等这一轮结束' };
  const meeting = loadMeeting(meetingId);
  if (meeting === undefined) return { ok: false, reason: '会议不存在' };
  if (meeting.status !== 'paused') return { ok: false, reason: '这场会议已经结束了' };

  running.add(meetingId);
  void runRound(service.ctx, meeting, new AbortController().signal)
    .catch((reason) => {
      meeting.status = 'failed';
      meeting.note = (reason instanceof Error ? reason.message : String(reason)).slice(0, 500);
      saveMeeting(meeting);
    })
    .finally(() => running.delete(meetingId));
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
  if (running.has(meetingId)) return { ok: false, reason: '这场会议正在发言中，等这一轮结束' };
  const meeting = loadMeeting(meetingId);
  if (meeting === undefined) return { ok: false, reason: '会议不存在' };
  if (meeting.status === 'done' || meeting.status === 'cancelled') {
    return { ok: false, reason: '这场会议已经结束了' };
  }
  if (meeting.turns.length === 0) return { ok: false, reason: '还没有任何发言，无法生成结论' };

  running.add(meetingId);
  void runSummary(service.ctx, meeting, meeting.participants[0]?.sessionId ?? '')
    .catch((reason) => {
      meeting.status = 'failed';
      meeting.note = (reason instanceof Error ? reason.message : String(reason)).slice(0, 500);
      saveMeeting(meeting);
    })
    .finally(() => running.delete(meetingId));
  return { ok: true, meeting };
}

/**
 * 取消会议：删掉临时副本并置为 cancelled。
 *
 * @param service - PaneDispatchService。
 * @param request - `{ meetingId }`。
 * @returns `{ ok: true, meeting }` 或 `{ ok: false, reason }`。
 */
export function cancelMeeting(service, request) {
  const meetingId = typeof request?.meetingId === 'string' ? request.meetingId : '';
  if (meetingId === '') return { ok: false, reason: 'meetingId 不能为空' };
  const meeting = loadMeeting(meetingId);
  if (meeting === undefined) return { ok: false, reason: '会议不存在' };
  if (meeting.status === 'cancelled') return { ok: false, reason: '这场会议已经取消了' };

  running.delete(meetingId);
  void cancelMeetingRun(service.ctx, meeting).catch(() => {});
  return { ok: true, meeting };
}

/**
 * 删除一场会议记录。
 *
 * @param service - PaneDispatchService。
 * @param request - `{ meetingId }`。
 * @returns `{ ok: true }` 或 `{ ok: false, reason }`。
 */
export function forgetMeeting(service, request) {
  const meetingId = typeof request?.meetingId === 'string' ? request.meetingId : '';
  if (meetingId === '') return { ok: false, reason: 'meetingId 不能为空' };
  if (running.has(meetingId)) return { ok: false, reason: '这场会议正在发言中' };
  const meeting = loadMeeting(meetingId);
  if (meeting !== undefined && meeting.status !== 'done' && meeting.status !== 'cancelled' && meeting.status !== 'failed') {
    return { ok: false, reason: '这场会议还没结束，先取消再删除' };
  }
  return { ok: true };
}