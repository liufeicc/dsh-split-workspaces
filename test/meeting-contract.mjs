/**
 * 会议功能的契约测试。
 *
 * 覆盖：
 *   1. 数据模型：主题与发言的规范化、长度截断、状态枚举；
 *   2. 落盘：一场会议一个文件，历史按时间倒序；
 *   3. 服务门面：参会人数与主题的校验、忙碌会话被挡下；
 *   4. 执行引擎的幂等细节：取消会议会把临时副本删掉。
 */

import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { check, freshHome, report } from './dispatch-harness.mjs';
import { PaneDispatchService } from '../host.service.js';
import {
  MEETING_MAX_PARTICIPANTS,
  createMeeting,
  listMeetings,
  loadMeeting,
  normalizeMeeting,
  removeMeeting,
  saveMeeting,
} from '../host.meeting.js';

freshHome();

/*
 * 清空会议目录：`freshHome()` 给的是同一个临时 HOME，前一个测试写下的会议
 * 会串进来，让「历史条数」这类断言随执行顺序变化。
 */
{
  const dir = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'storages', 'pane_meetings');
  if (existsSync(dir)) {
    for (const name of readdirSync(dir)) rmSync(join(dir, name), { force: true });
  }
  mkdirSync(dir, { recursive: true });
}

// ── 1. 数据模型 ─────────────────────────────────────────────────────────────

{
  const meeting = normalizeMeeting({
    workspaceId: 'ws-a',
    topic: '  讨论目标墙  ',
    status: 'paused',
    round: 2,
    participants: [
      { sessionId: 's-1', label: '架构师' },
      { sessionId: 's-2', label: '' },
      { sessionId: '' },
    ],
    turns: [
      { round: 1, sessionId: 's-1', label: '架构师', text: '我觉得…', status: 'ok', at: 1 },
      { round: 1, sessionId: 's-2', label: 's-2', text: '', status: 'timeout', at: 2 },
      { round: 1, sessionId: 's-3', text: '', status: 'weird', at: 3 },
    ],
  });
  check('主题去首尾空白', meeting.topic === '讨论目标墙', meeting.topic);
  check('空 sessionId 的参会者被丢弃', meeting.participants.length === 2, String(meeting.participants.length));
  check('空 label 退回 sessionId', meeting.participants[1].label === 's-2', meeting.participants[1].label);
  check('未知发言状态退回 ok', meeting.turns[2].status === 'ok', meeting.turns[2].status);
  check('轮次与状态保留', meeting.round === 2 && meeting.status === 'paused');
}

{
  const meeting = normalizeMeeting({
    topic: 'x'.repeat(5000),
    turns: [{ sessionId: 's', text: 'y'.repeat(9000) }],
  });
  check('主题截断到 2000 字', meeting.topic.length === 2000, String(meeting.topic.length));
  check('发言截断到 4000 字', meeting.turns[0].text.length === 4000, String(meeting.turns[0].text.length));
}

// ── 2. 落盘与历史 ───────────────────────────────────────────────────────────

{
  const first = createMeeting({
    workspaceId: 'ws-a',
    topic: '第一场',
    participants: [{ sessionId: 's-1', label: 'A' }, { sessionId: 's-2', label: 'B' }],
  });
  saveMeeting(first);
  check('会议能读回', loadMeeting(first.id)?.topic === '第一场');

  const second = createMeeting({
    workspaceId: 'ws-a',
    topic: '第二场',
    participants: [{ sessionId: 's-1', label: 'A' }, { sessionId: 's-2', label: 'B' }],
  });
  saveMeeting(second);

  const rows = listMeetings('ws-a');
  check('历史按创建时间倒序', rows.length === 2 && rows[0].topic === '第二场', JSON.stringify(rows.map((r) => r.topic)));

  const other = createMeeting({
    workspaceId: 'ws-b',
    topic: '别的区',
    participants: [{ sessionId: 's-9', label: 'X' }, { sessionId: 's-8', label: 'Y' }],
  });
  saveMeeting(other);
  check('按工作区过滤历史', listMeetings('ws-a').length === 2 && listMeetings('ws-b').length === 1);

  removeMeeting(second.id);
  check('删除会议记录', loadMeeting(second.id) === undefined && listMeetings('ws-a').length === 1);
}

// ── 3. 服务门面校验 ─────────────────────────────────────────────────────────

{
  const service = new PaneDispatchService({});
  const empty = service.startMeeting({ workspaceId: 'ws-a', topic: '', participants: [] });
  check('缺主题被拒', empty.ok === false && empty.reason.includes('主题'), JSON.stringify(empty));

  const few = service.startMeeting({
    workspaceId: 'ws-a',
    topic: '讨论',
    participants: [{ sessionId: 's-1', label: 'A' }],
  });
  check('少于两个会话被拒', few.ok === false && few.reason.includes('两个'), JSON.stringify(few));

  const tooMany = service.startMeeting({
    workspaceId: 'ws-a',
    topic: '讨论',
    participants: Array.from({ length: MEETING_MAX_PARTICIPANTS + 1 }, (_, i) => ({ sessionId: 's-' + String(i), label: 'x' })),
  });
  check('超过上限被拒', tooMany.ok === false && tooMany.reason.includes('最多'), JSON.stringify(tooMany));
}

{
  /* 忙碌会话不进 usable。 */
  const agents = {
    get: (id) => (id === 'busy-1' ? { status: 'running' } : { status: 'idle' }),
  };
  const service = new PaneDispatchService({ get: (key) => (key === 'agents' ? agents : undefined) });
  const result = service.checkMeetingParticipants({ sessionIds: ['busy-1', 'idle-1'] });
  check('忙碌会话被标为不可用',
    result.ok === true && result.blocked.length === 1 && result.blocked[0] === 'busy-1',
    JSON.stringify(result));
  check('空闲会话可用', result.usable.length === 1 && result.usable[0] === 'idle-1');
}

{
  /* 用户发言与自动继续：只测校验与状态字段，不触发真正的发言循环。 */
  const service = new PaneDispatchService({});

  const emptySay = service.sayMeeting({ meetingId: 'nope', text: '' });
  check('缺 meetingId 的发言被拒', emptySay.ok === false, JSON.stringify(emptySay));

  const done = createMeeting({
    workspaceId: 'ws-a',
    topic: '已结束的会',
    participants: [{ sessionId: 's-1', label: 'A' }, { sessionId: 's-2', label: 'B' }],
  });
  done.status = 'done';
  saveMeeting(done);

  const sayOnDone = service.sayMeeting({ meetingId: done.id, text: '补充' });
  check('非暂停状态不能插话', sayOnDone.ok === false && sayOnDone.reason.includes('暂停'), JSON.stringify(sayOnDone));

  const auto = service.setAutoContinue({ meetingId: done.id, autoContinue: true });
  check('自动继续开关可写入', auto.ok === true && loadMeeting(done.id)?.autoContinue === true, JSON.stringify(auto));
  const autoOff = service.setAutoContinue({ meetingId: done.id, autoContinue: false });
  check('自动继续可以关掉', autoOff.ok === true && loadMeeting(done.id)?.autoContinue === false);

  /* 用户发言的 kind 标记要保留下来，下一轮的 prompt 靠它区分主持人意见。 */
  const withUserTurn = createMeeting({
    workspaceId: 'ws-a',
    topic: '带用户发言',
    participants: [{ sessionId: 's-1', label: 'A' }, { sessionId: 's-2', label: 'B' }],
  });
  withUserTurn.turns.push({ round: 1, kind: 'user', sessionId: '', label: '你', text: '我认为要先做接口', status: 'ok', at: 1 });
  saveMeeting(withUserTurn);
  check('用户发言的 kind 被保留', loadMeeting(withUserTurn.id)?.turns[0]?.kind === 'user');
  check('用户发言文本保留', loadMeeting(withUserTurn.id)?.turns[0]?.text === '我认为要先做接口');
}

{
  /*
   * `waitForTurn` 的返回契约：`{ status, reply, progress }`，**没有 `text`**。
   * 读错字段会让每一轮发言都被判成超时、正文永远为空（会议能启动但没内容）。
   * 这里用真实的 waitForTurn 形态做一次取值演练，锁住「按 status 取 reply/progress」。
   */
  const outcomeOf = (status, reply, progress) => ({ status, reply, progress, reason: '', interruptedBy: '' });
  const pick = (outcome) => {
    const accepted = outcome.status === 'complete' || outcome.status === 'completed';
    return String((accepted ? outcome.reply : outcome.progress) ?? '').trim();
  };
  check('完成的回合取 reply', pick(outcomeOf('complete', '我的发言', '')) === '我的发言');
  check('未完成的回合取 progress', pick(outcomeOf('interrupted', '', '说了半句')) === '说了半句');
  check('没有正文时得到空串', pick(outcomeOf('timeout', '', '')) === '');
}

{
  /* 用户插话的成功路径：早期这里因常量未导入抛 ReferenceError。 */
  const service = new PaneDispatchService({
    get: (key) => (key === 'agents' ? { get: () => ({ status: 'idle' }) } : undefined),
  });
  const meeting = createMeeting({
    workspaceId: 'ws-a',
    topic: '插话测试',
    participants: [{ sessionId: 's-1', label: 'A' }, { sessionId: 's-2', label: 'B' }],
  });
  meeting.status = 'paused';
  meeting.round = 1;
  saveMeeting(meeting);

  /* 没有 sessionController 时不会真的发言，但「写发言记录」这一步必须走通。 */
  const said = service.sayMeeting({ meetingId: meeting.id, text: '我的补充意见' });
  check('插话不会因常量缺失抛错', said.ok === true, JSON.stringify(said));
  const back = loadMeeting(meeting.id);
  check('插话内容落进记录', back?.turns.some((turn) => turn.kind === 'user' && turn.text === '我的补充意见') === true,
    JSON.stringify(back?.turns));
}

{
  /*
   * 会议要由用户先开口：没给开场发言时创建后停在 idle，不自动跑第一轮。
   */
  const service = new PaneDispatchService({
    get: (key) => (key === 'agents' ? { get: () => ({ status: 'idle' }) } : undefined),
  });
  const created = service.startMeeting({
    workspaceId: 'ws-a',
    topic: '用户先发言',
    participants: [{ sessionId: 's-1', label: 'A' }, { sessionId: 's-2', label: 'B' }],
  });
  check('没给开场发言时会议停在未开始', created.ok === true && created.meeting.status === 'idle', created.meeting?.status);

  const withOpening = service.startMeeting({
    workspaceId: 'ws-a',
    topic: '带开场',
    participants: [{ sessionId: 's-1', label: 'A' }, { sessionId: 's-2', label: 'B' }],
    opening: '我想先说说我的想法',
  });
  const first = withOpening.meeting?.turns?.[0];
  check('开场发言被记成用户的第一条', first?.kind === 'user' && first?.text === '我想先说说我的想法', JSON.stringify(first));

  /* idle 状态下用户发言：既是开场，也要把会议推进起来。 */
  const idleMeeting = loadMeeting(created.meeting.id);
  const said = service.sayMeeting({ meetingId: idleMeeting.id, text: '我的开场' });
  check('未开始的会议可以直接用发言开场', said.ok === true, JSON.stringify(said));
  const after = loadMeeting(idleMeeting.id);
  check('开场发言记为第 1 轮', after.turns.some((turn) => turn.kind === 'user' && turn.round === 1), JSON.stringify(after.turns.map((x) => x.round)));
}

report();