/**
 * 「工作说明」契约测试。
 *
 * 覆盖：保存/读回、2000 字截断、首次注入、修改后替换、清空后占位、无说明时不动。
 * 注入用真实的 DSH Session 验证：新会话先等系统头落地，再写入 work-note 消息。
 */

import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { check, freshHome, report } from './dispatch-harness.mjs';
import { PaneDispatchService } from '../host.service.js';
import { randomUUID } from 'node:crypto';

import { applyWorkNote, formatWorkNote, installWorkNoteInjection } from '../host.worknotes.js';

const require = createRequire(join(homedir(), '.dsh', 'profiles', 'web', 'package.json'));
const { Session } = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-session')).href);

freshHome();
const service = new PaneDispatchService({});
check('初始没有工作说明', service.workNoteOf('s-b') === undefined);

const saved = service.setWorkNote({ sessionId: 's-b', text: '  遇到多方案时先收集信息。  ' });
check('保存时去掉首尾空白', saved.ok === true && saved.text === '遇到多方案时先收集信息。', JSON.stringify(saved));
check('读回工作说明', service.readWorkNotes({ sessionIds: ['s-b'] }).notes['s-b'] === '遇到多方案时先收集信息。');

const tooLong = service.setWorkNote({ sessionId: 's-b', text: 'x'.repeat(2100) });
check('超过 2000 字会截断', tooLong.text.length === 2000, String(tooLong.text.length));

// 重新构造服务，验证落盘读回。
const reloaded = new PaneDispatchService({});
check('工作说明会落盘并在重启后读回',
  reloaded.workNoteOf('s-b')?.text === 'x'.repeat(2000),
  JSON.stringify(reloaded.workNoteOf('s-b')?.text?.length));

const session = Session.create('s-b', []);
const first = applyWorkNote(session, service.workNoteOf('s-b'));
check('首次注入会生成注入消息', first !== null && typeof first.messageId === 'string');
if (first !== null) service.recordWorkNoteMessage('s-b', first);
const firstMessages = session.deriveMessages();
check('模型消息里能看到工作说明前缀',
  firstMessages.some((message) => message.role === 'user'
    && JSON.stringify(message.content).includes('[工作说明 · 长期规则]')),
  JSON.stringify(firstMessages.map((message) => message.role)));
/*
 * 通道必须是 agent-instructions 同款：user/message + source.kind 自定义 +
 * form: 'instructions'。developer/message 走的是工具增删通道，实测模型看不到。
 */
check('注入消息带 work-note source 且 form 为 instructions',
  firstMessages.some((message) => message.source?.kind === 'work-note'
    && message.source?.form === 'instructions'),
  JSON.stringify(firstMessages.map((message) => message.source)));

service.setWorkNote({ sessionId: 's-b', text: '新的规则' });
const replaced = applyWorkNote(session, service.workNoteOf('s-b'));
if (replaced !== null) service.recordWorkNoteMessage('s-b', replaced);
const replacedMessages = session.deriveMessages();
check('修改后只保留最新一条工作说明',
  replaced !== null
    && replacedMessages.filter((message) => message.source?.kind === 'work-note').length === 1
    && JSON.stringify(replacedMessages).includes('新的规则')
    && !JSON.stringify(replacedMessages).includes('x'.repeat(20)),
  JSON.stringify(replacedMessages.map((message) => message.role)));

service.removeWorkNote({ sessionId: 's-b' });
const cleared = applyWorkNote(session, service.workNoteOf('s-b'));
if (cleared !== null) service.recordWorkNoteMessage('s-b', cleared);
const clearedMessages = session.deriveMessages();
check('清空后写入占位消息，旧规则不再出现',
  cleared !== null
    && JSON.stringify(clearedMessages).includes('工作说明已清空')
    && !JSON.stringify(clearedMessages).includes('新的规则'),
  JSON.stringify(clearedMessages));

/*
 * 位置刷新：说明文本没变、但节点离尾部太远时，不再搬移全量文本，
 * 只在尾部维护一行短提醒；全量说明原地不动。
 */
{
  const far = Session.create('s-far', []);
  service.setWorkNote({ sessionId: 's-far', text: '位置刷新规则' });
  const firstNote = applyWorkNote(far, service.workNoteOf('s-far'));
  if (firstNote !== null) service.recordWorkNoteMessage('s-far', firstNote);
  // 造 30 条普通消息，把说明挤到远处。
  for (let index = 0; index < 30; index += 1) {
    far.append('user/message', {
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text: '填充 ' + String(index) }],
      source: { kind: 'user' },
    }, { surfaceOp: 'append' });
  }
  const beforeNodes = far.surface.nodes;
  const farIndex = beforeNodes.indexOf(firstNote.seq);
  check('说明节点被挤到离尾部很远的位置',
    beforeNodes.length - farIndex > 20,
    'index=' + String(farIndex) + ' total=' + String(beforeNodes.length));
  const moved = applyWorkNote(far, service.workNoteOf('s-far'));
  if (moved !== null) service.recordWorkNoteMessage('s-far', moved);
  const afterNodes = far.surface.nodes;
  const lastEvent = afterNodes.length === 0 ? undefined : far.eventAt(afterNodes[afterNodes.length - 1]);
  check('说明没变时只在尾部追加一行短提醒',
    moved !== null
    && typeof moved.reminderId === 'string'
    && typeof moved.reminderSeq === 'number'
    && afterNodes[afterNodes.length - 1] === moved.reminderSeq
    && lastEvent?.data?.id === moved.reminderId
    && JSON.stringify(lastEvent?.data?.content).includes('继续遵守'),
    JSON.stringify(afterNodes.slice(-2)));
  check('全量说明仍然原地保留，没有被搬走',
    afterNodes.includes(firstNote.seq)
    && far.deriveMessages().filter((message) => message.source?.kind === 'work-note'
      && JSON.stringify(message.content ?? '').includes('位置刷新规则')).length === 1);
  const again = applyWorkNote(far, service.workNoteOf('s-far'));
  check('短提醒已经在尾部时不再重复追加', again === null);

  // 说明变更：全量替换，旧短提醒被清掉
  service.setWorkNote({ sessionId: 's-far', text: '位置刷新规则（改）' });
  const changed = applyWorkNote(far, service.workNoteOf('s-far'));
  if (changed !== null) service.recordWorkNoteMessage('s-far', changed);
  const changedMessages = far.deriveMessages();
  check('说明变更时替换全量文本',
    changed !== null
    && changedMessages.filter((message) => message.source?.kind === 'work-note'
      && JSON.stringify(message.content ?? '').includes('位置刷新规则（改）')).length === 1);
  check('旧的短提醒被清掉', changed?.reminderId === '');
}

check('没有工作说明时注入是 no-op',
  applyWorkNote(session, service.workNoteOf('s-missing')) === null);

// 验证 index.js 用的 pre-step / session/event 监听器不会把说明写到系统头之前。
service.setWorkNote({ sessionId: 's-inject', text: '注入测试规则' });
const injectedSession = Session.create('s-inject', []);
const preStepListeners = [];
const sessionListeners = [];
const fakeCtx = {
  on(name, handler) {
    if (name === 'agent/pre-step') preStepListeners.push(handler);
    else if (name === 'session/event') sessionListeners.push(handler);
    return () => {};
  },
};
installWorkNoteInjection(fakeCtx, service);
const decision = await preStepListeners[0](
  { agent: { session: injectedSession }, turn: 1, step: 1 },
  async () => ({ kind: 'enter', messages: [] }),
);
check('没有系统头时 pre-step 不写工作说明，避免写坏会话',
  decision.kind === 'enter'
    && injectedSession.surface.nodes.length === 0
    && injectSessionHasNoWorkNote(injectedSession),
  JSON.stringify(injectedSession.surface.nodes));

/*
 * 模拟 agent loop 先写首个系统提示。真实 Cordis 会同步触发 session/event；
 * 这里手动把事件交给监听器，模拟同一个调用顺序。
 */
const systemEvent = injectedSession.append('system/message', {
  turn: 1,
  step: 1,
  message: {
    id: 'sys-head',
    role: 'system',
    content: [],
    source: { kind: 'system-prompt' },
  },
}, { surfaceOp: 'append' });
for (const listener of sessionListeners) listener(injectedSession, systemEvent);
const injectedMessages = injectedSession.deriveMessages();
check('首个系统提示落地后，监听器将工作说明追加在它后面',
  injectedSession.surface.nodes.length === 2
    && injectedSession.surface.nodes[0] === systemEvent.seq
    && injectedSession.surface.nodes[1] > systemEvent.seq
    && injectedMessages.some((message) => message.source?.kind === 'work-note'
      && JSON.stringify(message.content).includes('注入测试规则')),
  JSON.stringify({
    nodes: injectedSession.surface.nodes,
    roles: injectedMessages.map((message) => message.role),
  }));

// 已有系统头的老会话仍按原逻辑在 pre-step 注入（不依赖 session/event）。
service.setWorkNote({ sessionId: 's-pre', text: '已有系统头规则' });
const preSession = Session.create('s-pre', []);
const preHead = preSession.append('system/message', {
  turn: 1,
  step: 1,
  message: {
    id: 'pre-head',
    role: 'system',
    content: [],
    source: { kind: 'system-prompt' },
  },
}, { surfaceOp: 'append' });
await preStepListeners[0](
  { agent: { session: preSession }, turn: 1, step: 1 },
  async () => ({ kind: 'enter', messages: [] }),
);
check('已有系统头时 pre-step 仍会注入工作说明',
  preSession.surface.nodes[0] === preHead.seq
    && preSession.surface.nodes.length === 2
    && preSession.deriveMessages().some((message) => message.source?.kind === 'work-note'
      && JSON.stringify(message.content).includes('已有系统头规则')),
  JSON.stringify(preSession.surface.nodes));

function injectSessionHasNoWorkNote(target) {
  return !target.deriveMessages().some((message) => message.source?.kind === 'work-note');
}

/*
 * 升级兼容：旧版把工作说明写成 developer/message。同一个 messageId 的旧节点
 * 必须能被认出来并替换掉，不能变成两条说明同时留在 surface 里。
 */
{
  const legacy = Session.create('s-legacy', []);
  const legacyId = 'legacy-note-id';
  const legacySeq = legacy.append('developer/message', {
    turn: 1,
    step: 1,
    message: {
      id: legacyId,
      role: 'developer',
      content: [{ type: 'text', text: formatWorkNote('旧版规则') }],
      source: { kind: 'user' },
    },
  }, { surfaceOp: 'append' }).seq;
  const record = { text: '新版规则', messageId: legacyId, updatedAt: Date.now() };
  const applied = applyWorkNote(legacy, record);
  if (applied !== null) service.recordWorkNoteMessage('s-legacy', applied);
  const messages = legacy.deriveMessages();
  const notes = messages.filter((message) => message.source?.kind === 'work-note');
  check('旧 developer 节点会被新的 user 节点替换掉',
    applied !== null
      && notes.length === 1
      && JSON.stringify(notes[0].content).includes('新版规则'),
    JSON.stringify(notes.map((message) => message.source)));
  check('替换后旧 developer 节点不在 surface 里',
    !legacy.surface.nodes.includes(legacySeq),
    JSON.stringify(legacy.surface.nodes));
}

report();