/**
 * 待审核提醒的契约测试。
 *
 * 覆盖三件事：
 *   1. 文案：列出目标、交付时间、摘要和 reviews 用法；
 *   2. 注入：有 agent 时写一条 `pane-dispatch` 消息，5 秒内同一批不重复；
 *   3. 时机：`dispatch_task` 交付后注入；agent 重建（重启恢复）时注入。
 *
 * 跑法：`node test/review-notify-contract.mjs`
 */

import {
  assistantEvent,
  boot,
  check,
  fakeGoals,
  freshHome,
  host,
  report,
  settle,
} from './dispatch-harness.mjs';

const OWNER = 's-a';
const notices = (list) => list.map((message) => message.content?.[0]?.text ?? '').join('\n');

// ───────────────────────── 一、纯文案 ─────────────────────────

{
  const text = host.reviewReminderText([
    {
      targetId: 's-b',
      target: '技术专家',
      status: 'complete',
      excerpt: '已完成 A 阶段，测试通过。',
      at: Date.parse('2026-11-28T12:00:00+08:00'),
    },
  ]);
  check('提醒里列出目标名', text.includes('技术专家'), text);
  check('提醒里带交付时间', text.includes('2026') || text.includes('完成于'), text);
  check('提醒里带结论摘要', text.includes('已完成 A 阶段'), text);
  check('提醒里给出 reviews 用法',
    text.includes('reviews:') && text.includes('accepted') && text.includes('rejected'), text);
  check('提醒里强调未审核不能派新任务', text.includes('未审核前'), text);
}

// ───────────────────────── 二、注入与节流 ─────────────────────────

{
  freshHome();
  const service = new host.PaneDispatchService({});
  service.markReviewNeeded('owner-notify', { id: 's-b', label: '技术专家' }, {
    status: 'complete',
    reply: '完成。',
  });
  const injected = [];
  const agent = { inject: (message) => injected.push(message) };
  const ctx = {
    get: (key) => (key === 'agents'
      ? { get: (id) => (id === 'owner-notify' ? agent : undefined) }
      : undefined),
  };
  check('有 agent 时注入成功', host.notifyReviewsPending(ctx, service, 'owner-notify') === true);
  check('注入的是一条审核提醒', injected.length === 1 && notices(injected).includes('审核提醒'));
  check('5 秒内重复调用不会重复注入', host.notifyReviewsPending(ctx, service, 'owner-notify') === false);
  check('没有 agent 时安全返回 false', host.notifyReviewsPending(
    { get: () => ({ get: () => undefined }) },
    service,
    'owner-notify',
  ) === false);
}

// ───────────────────────── 三、交付后注入 ─────────────────────────

{
  freshHome();
  const goals = fakeGoals();
  const agents = new Map();
  const harness = boot({ goals, agents });
  const service = harness.ctx.get('paneDispatch');
  const injected = [];
  agents.set(OWNER, {
    id: OWNER,
    status: 'running',
    ctx: { tools: harness.ctx.tools },
    inject: (message) => injected.push(message),
  });
  service.set({ owner: OWNER, ownerLabel: '发起方', targets: [{ id: 's-b', label: 'B 会话' }] });
  const tool = harness.registered.find((definition) => definition.name === host.TOOL_NAME);
  const running = tool.execute(
    { task: '做一件事' },
    { agent: { id: OWNER }, signal: new AbortController().signal },
  );
  await settle();
  harness.emit('s-b', assistantEvent(1, '做完了'));
  goals.done('complete');
  harness.emit('s-b', assistantEvent(2, '完成：改了 3 个文件'));
  const value = await running;

  check('dispatch_task 交付后注入审核提醒',
    value.results[0].deliverable === true && injected.length === 1,
    JSON.stringify({ value: value.status, injected: injected.length }));
  check('注入的内容指向本次交付的目标',
    injected.length === 1 && notices(injected).includes('B 会话'),
    notices(injected));
}

// ───────────────────────── 四、agent 重建（重启恢复）后注入 ─────────────────────────

{
  freshHome();
  const goals = fakeGoals();
  const agents = new Map();
  const harness = boot({ goals, agents });
  const service = harness.ctx.get('paneDispatch');
  const injected = [];
  const agent = {
    id: 's-restart',
    status: 'idle',
    ctx: { tools: harness.ctx.tools },
    inject: (message) => injected.push(message),
  };
  agents.set('s-restart', agent);
  service.markReviewNeeded('s-restart', { id: 's-b', label: 'B 会话' }, {
    status: 'complete',
    reply: '重启前已经交付。',
  });
  service.set({
    owner: 's-restart',
    ownerLabel: 'A 会话',
    targets: [{ id: 's-b', label: 'B 会话' }],
  });
  harness.fire('agent/created', { agent });
  await settle();

  check('agent 重建后注入待审核清单',
    injected.length === 1 && notices(injected).includes('B 会话'),
    String(injected.length));
  check('重启恢复注入的也是审核提醒', notices(injected).includes('审核提醒'), notices(injected));
}

report();