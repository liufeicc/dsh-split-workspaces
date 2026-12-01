/**
 * goal 已终态时恢复最后一条 assistant 文本的契约测试。
 *
 * 真实故障：A 等满 5 分钟切片后，B 才完成；A 再续等时 `waitForGoal()` 进入就
 * 看到 goal 已 complete，`lastText` 还是空串，于是返回 `reply: ''`。这里验证
 * 进入终态时会从目标会话的历史补回最后一条 assistant 回复。
 */

import { check, report } from './dispatch-harness.mjs';
import { lastAssistantText, waitForGoal } from '../host.wait.js';

const assistant = (seq, text) => ({
  type: 'assistant/message',
  seq,
  data: { message: { role: 'assistant', content: [{ type: 'text', text }] } },
});

const events = {
  0: { type: 'system/message', seq: 0 },
  1: assistant(1, '上一次的过程稿'),
  2: assistant(2, '最终结论：三个文件都改完了。'),
};
const session = {
  id: 's-b',
  surface: { nodes: [0, 1, 2] },
  eventAt(seq) {
    return events[seq];
  },
};

check('从 surface 反向取最后一条 assistant 文本',
  lastAssistantText(session) === '最终结论：三个文件都改完了。',
  lastAssistantText(session));

const fallback = {
  id: 's-c',
  deriveMessages() {
    return [
      { role: 'assistant', content: [{ type: 'text', text: '旧结论' }] },
      { role: 'user', content: [{ type: 'text', text: '问题' }] },
      { role: 'assistant', content: [{ type: 'text', text: '最新结论' }] },
    ];
  },
};
check('没有 surface 时退回 deriveMessages',
  lastAssistantText(fallback) === '最新结论',
  lastAssistantText(fallback));
check('没有历史时返回空串', lastAssistantText({}) === '');
check('session 为空时安全返回空串', lastAssistantText(undefined) === '');

const agent = { id: 's-b', session };
const goals = {
  get() {
    return { phase: 'complete', objective: '[任务分派] 做一件事', roundsStarted: 1 };
  },
};
const ctx = {
  get(key) {
    if (key === 'goals') return goals;
    if (key === 'agents') return { get: () => agent };
    return undefined;
  },
  on() {
    return () => {};
  },
};

const outcome = await waitForGoal(ctx, agent, new AbortController().signal, { sliceMs: 10 });
check('goal 已 complete 时进入等待会恢复 reply',
  outcome.status === 'complete' && outcome.reply === '最终结论：三个文件都改完了。',
  JSON.stringify(outcome));

report();