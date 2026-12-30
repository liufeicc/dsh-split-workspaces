/**
 * 「目标完成 / 受阻时主动通知空闲 A」的契约测试。
 *
 * 覆盖：
 *   1. 文案：完成、受阻、多目标混合时都说清楚发生了什么、下一步做什么；
 *   2. 过滤：只通知 complete / blocked，且只认本插件派出的任务；
 *   3. 空闲：A 空闲时用 followup 开新回合通知，同一结果只通知一次；
 *   4. 忙闲：A 正在工作时不打断，等 agent/status 转 idle 再通知；
 *   5. 已领取：A 在回合内已经取走结果，空闲后不再补通知；
 *   6. 阻塞切片：wait: all 分段返回 running 后 A 结束回合，目标随后完成仍能通知；
 *   7. 冷会话：A 不在注册表里时先 resolveAgent 再通知；
 *   8. 多结果：A 忙时攒下的多条结果合并成一条通知。
 *
 * 跑法：`node test/terminal-notify-contract.mjs`
 */

import {
  assistantEvent,
  boot,
  check,
  fakeMultiGoals,
  freshHome,
  host,
  report,
  settle,
} from './dispatch-harness.mjs';

const OWNER = 's-a';
const TARGET = 's-b';
const keyOf = (owner, target) => owner + '\u0000' + target;
const textOf = (message) => message?.content?.[0]?.text ?? '';

/** 造一个会记录 followup / inject 的发起方 agent。 */
function ownerAgent(harness, status = 'idle') {
  const agent = {
    id: OWNER,
    status,
    ctx: { tools: harness.ctx.tools },
    followups: [],
    injections: [],
    followup(message) {
      this.followups.push(message);
    },
    inject(message) {
      this.injections.push(message);
    },
  };
  return agent;
}

/** 在当前 workspace 里登记一条单目标绑定。 */
function bindOne(service) {
  service.set({
    owner: OWNER,
    ownerLabel: '甲会话',
    targets: [{ id: TARGET, label: '乙会话' }],
  });
}

// ───────────────────────── 一、纯文案 ─────────────────────────

{
  const complete = host.terminalNoticeText([{
    status: 'complete',
    label: '乙会话',
    excerpt: '结论：改完 3 个文件，测试全绿。',
  }]);
  check('完成通知里点名目标', complete.includes('乙会话'), complete);
  check('完成通知里带结论开头', complete.includes('改完 3 个文件'), complete);
  check('完成通知要求用 dispatch_task 取结果',
    complete.includes('dispatch_task') && complete.includes('省略 task 与 targets'), complete);
  check('完成通知提醒还要审核', complete.includes('审核'), complete);
  check('完成通知要求先独立审核、不要受结论影响',
    complete.includes('完成的结论还要先独立审核，不要受结论影响。')
    && complete.includes('未审核前不能再给该目标派新任务。'), complete);

  const blocked = host.terminalNoticeText([{
    status: 'blocked',
    label: '丙会话',
    excerpt: '连续三轮卡在权限上',
  }]);
  check('受阻通知里点名目标并说明未交付',
    blocked.includes('丙会话') && blocked.includes('受阻') && blocked.includes('没有交付'), blocked);
  check('受阻通知里带受阻原因', blocked.includes('连续三轮卡在权限上'), blocked);
  check('受阻通知说明不需要审核', blocked.includes('不需要审核'), blocked);

  const mixed = host.terminalNoticeText([
    { status: 'complete', label: '乙会话', excerpt: '完成了' },
    { status: 'blocked', label: '丙会话', excerpt: '缺权限' },
  ]);
  check('多目标混合通知用统一标题', mixed.includes('完成/受阻通知'), mixed);
  check('多目标混合通知分别列出每个目标',
    mixed.includes('1) 「乙会话」完成') && mixed.includes('2) 「丙会话」受阻'), mixed);
}

// ───────────────────────── 二、只收集完成 / 受阻 ─────────────────────────

{
  freshHome();
  const service = new host.PaneDispatchService({});
  service.set({
    owner: OWNER,
    ownerLabel: '甲会话',
    targets: [
      { id: 's-b', label: '乙会话' },
      { id: 's-c', label: '丙会话' },
      { id: 's-d', label: '丁会话' },
    ],
  });
  service.pending.set(keyOf(OWNER, 's-b'), {
    settled: { status: 'complete', reply: '完成结论', progress: '' },
  });
  service.pending.set(keyOf(OWNER, 's-c'), {
    settled: { status: 'blocked', reply: '', progress: '过程稿', reason: '轮数用完' },
  });
  service.pending.set(keyOf(OWNER, 's-d'), {
    settled: { status: 'paused', reply: '', progress: '', reason: '' },
  });
  // 不在绑定表里的（已撤箭头）不该通知。
  service.pending.set(keyOf(OWNER, 's-gone'), {
    settled: { status: 'complete', reply: '不该出现', progress: '' },
  });
  // 已经通知过的也不该再收。
  service.pending.set(keyOf(OWNER, 's-yet'), {
    settled: { status: 'complete', reply: '已经通知过', progress: '' },
    notified: true,
  });
  service.bindings.get(OWNER).push(Object.freeze({ id: 's-yet', label: '戊会话', note: '' }));

  const items = host.collectTerminalNotices(service, OWNER);
  check('只收集 complete 与 blocked', items.length === 2
    && items.every((item) => item.status === 'complete' || item.status === 'blocked'),
  JSON.stringify(items.map((item) => item.status)));
  check('paused 不通知', items.every((item) => item.targetId !== 's-d'));
  check('已撤箭头的目标不通知', items.every((item) => item.targetId !== 's-gone'));
  check('已通知过的不重复收集', items.every((item) => item.targetId !== 's-yet'));
  const blockedItem = items.find((item) => item.targetId === 's-c');
  check('受阻条目带原因', blockedItem?.excerpt === '轮数用完', JSON.stringify(blockedItem));
}

// ───────────────────────── 三、A 空闲：完成即通知 ─────────────────────────

{
  freshHome();
  const goals = fakeMultiGoals();
  const agents = new Map();
  const harness = boot({ goals, agents });
  const service = harness.ctx.get('paneDispatch');
  service.asyncRecheckMs = 20;
  const agent = ownerAgent(harness, 'idle');
  agents.set(OWNER, agent);
  bindOne(service);

  await harness.tool.execute(
    { task: '做一件事', targets: ['乙会话'], wait: 'none' },
    { agent: { id: OWNER }, signal: new AbortController().signal },
  );
  await settle();
  check('目标还在跑时不通知', agent.followups.length === 0);

  goals.done(TARGET, 'complete');
  harness.emit(TARGET, assistantEvent(1, '结论：改完 3 个文件，测试全绿'));
  await settle();

  check('A 空闲时目标完成后主动通知', agent.followups.length === 1,
    String(agent.followups.length));
  const text = textOf(agent.followups[0]);
  check('通知里说明已完成并点名目标',
    text.includes('完成通知') && text.includes('乙会话'), text);
  check('通知里带结论摘要', text.includes('改完 3 个文件'), text);
  check('通知自带独立来源，不伪装成用户输入',
    agent.followups[0]?.source?.kind === 'pane-dispatch', JSON.stringify(agent.followups[0]?.source));

  const entry = service.pending.get(keyOf(OWNER, TARGET));
  check('通知后标记 notified，避免重复唤醒', entry?.notified === true);
  await host.notifyTerminalIfIdle(harness.ctx, service, OWNER);
  await settle();
  check('同一个结果只通知一次', agent.followups.length === 1, String(agent.followups.length));
}

// ───────────────────────── 四、受阻也通知，但不建审核账 ─────────────────────────

{
  freshHome();
  const goals = fakeMultiGoals();
  const agents = new Map();
  const harness = boot({ goals, agents });
  const service = harness.ctx.get('paneDispatch');
  service.asyncRecheckMs = 20;
  const agent = ownerAgent(harness, 'idle');
  agents.set(OWNER, agent);
  bindOne(service);

  await harness.tool.execute(
    { task: '做一件事', targets: ['乙会话'], wait: 'none' },
    { agent: { id: OWNER }, signal: new AbortController().signal },
  );
  goals.done(TARGET, 'blocked', '连续三轮卡在权限上');
  harness.emit(TARGET, assistantEvent(1, '卡在权限上了'));
  await settle();

  check('A 空闲时目标受阻后主动通知', agent.followups.length === 1,
    String(agent.followups.length));
  const text = textOf(agent.followups[0]);
  check('通知里说明受阻并给出原因',
    text.includes('受阻通知') && text.includes('连续三轮卡在权限上'), text);
  check('受阻不建待审核记录', service.reviewOf(OWNER, TARGET) === undefined);
}

// ───────────────────────── 五、A 正在工作：不打断，空闲后再通知 ─────────────────────────

{
  freshHome();
  const goals = fakeMultiGoals();
  const agents = new Map();
  const harness = boot({ goals, agents });
  const service = harness.ctx.get('paneDispatch');
  service.asyncRecheckMs = 20;
  const agent = ownerAgent(harness, 'running');
  agents.set(OWNER, agent);
  bindOne(service);

  await harness.tool.execute(
    { task: '做一件事', targets: ['乙会话'], wait: 'none' },
    { agent: { id: OWNER }, signal: new AbortController().signal },
  );
  goals.done(TARGET, 'complete');
  harness.emit(TARGET, assistantEvent(1, '做完了'));
  await settle();

  check('A 正在工作时结果到了也不打断', agent.followups.length === 0,
    String(agent.followups.length));
  check('结果仍在 pending 里等 A 取',
    service.pending.get(keyOf(OWNER, TARGET))?.settled?.status === 'complete');

  agent.status = 'idle';
  harness.fire('agent/status', { agent, status: 'idle' });
  await settle();

  check('A 转空闲后补发通知', agent.followups.length === 1, String(agent.followups.length));
  check('补发通知里仍点名目标', textOf(agent.followups[0]).includes('乙会话'));
  check('补发一次后也标记 notified',
    service.pending.get(keyOf(OWNER, TARGET))?.notified === true);

  agent.status = 'idle';
  harness.fire('agent/status', { agent, status: 'idle' });
  await settle();
  check('A 不理会并再次空闲也不会反复唤醒', agent.followups.length === 1,
    String(agent.followups.length));
}

// ───────────────────────── 六、A 已取走结果再空闲：不再补通知 ─────────────────────────

{
  freshHome();
  const goals = fakeMultiGoals();
  const agents = new Map();
  const harness = boot({ goals, agents });
  const service = harness.ctx.get('paneDispatch');
  service.asyncRecheckMs = 20;
  const agent = ownerAgent(harness, 'running');
  agents.set(OWNER, agent);
  bindOne(service);

  await harness.tool.execute(
    { task: '做一件事', targets: ['乙会话'], wait: 'none' },
    { agent: { id: OWNER }, signal: new AbortController().signal },
  );
  goals.done(TARGET, 'complete');
  harness.emit(TARGET, assistantEvent(1, '做完了'));
  await settle();
  check('忙时结果到了先不通知', agent.followups.length === 0);

  const peek = await harness.tool.execute(
    { wait: 'none' },
    { agent: { id: OWNER }, signal: new AbortController().signal },
  );
  check('A 自己在回合内取走了结果',
    peek.results[0]?.reply === '做完了' && service.pending.size === 0,
    JSON.stringify(peek.results));

  agent.status = 'idle';
  harness.fire('agent/status', { agent, status: 'idle' });
  await settle();
  check('结果已被取走时，空闲后不再补通知', agent.followups.length === 0,
    String(agent.followups.length));
}

// ───────────────────────── 七、wait: all 分段返回后 A 空闲，目标随后完成 ─────────────────────────

{
  freshHome();
  const goals = fakeMultiGoals();
  const agents = new Map();
  const harness = boot({ goals, agents });
  const service = harness.ctx.get('paneDispatch');
  service.sliceMs = 30;
  service.asyncRecheckMs = 20;
  const agent = ownerAgent(harness, 'running');
  agents.set(OWNER, agent);
  bindOne(service);

  /*
   * waitForGoal 的切片定时器是 unref() 的（不能因为它吊住真实进程）。离线测试里
   * 除了这个定时器没有任何活跃句柄，顶层 await 会被 Node 判成 unsettled 直接退出，
   * 所以这里自己留一个会被清掉的 keep-alive 定时器。
   */
  const keepAlive = setInterval(() => {}, 50);
  let value;
  try {
    value = await harness.tool.execute(
      { task: '做一件事', targets: ['乙会话'] },
      { agent: { id: OWNER }, signal: new AbortController().signal },
    );
  } finally {
    clearInterval(keepAlive);
  }
  check('wait: all 切片到点先返回 running', value.status === 'running', JSON.stringify(value));

  agent.status = 'idle';
  harness.fire('agent/status', { agent, status: 'idle' });
  await settle();
  check('目标还没结束时 A 空闲也不会误通知', agent.followups.length === 0);

  goals.done(TARGET, 'complete');
  harness.emit(TARGET, assistantEvent(1, '后来做完了'));
  await settle();
  check('阻塞切片结束后目标才完成，A 空闲时仍会收到通知',
    agent.followups.length === 1 && textOf(agent.followups[0]).includes('完成通知'),
    String(agent.followups.length));
}

// ───────────────────────── 八、A 忙时攒下多条：空闲后合并成一条 ─────────────────────────

{
  freshHome();
  const goals = fakeMultiGoals();
  const agents = new Map();
  const harness = boot({ goals, agents });
  const service = harness.ctx.get('paneDispatch');
  service.asyncRecheckMs = 20;
  const agent = ownerAgent(harness, 'running');
  agents.set(OWNER, agent);
  service.set({
    owner: OWNER,
    ownerLabel: '甲会话',
    targets: [
      { id: 's-b', label: '乙会话' },
      { id: 's-c', label: '丙会话' },
    ],
  });

  await harness.tool.execute(
    { task: '分头办事', targets: ['乙会话', '丙会话'], wait: 'none' },
    { agent: { id: OWNER }, signal: new AbortController().signal },
  );
  goals.done('s-b', 'complete');
  harness.emit('s-b', assistantEvent(1, '乙做完了'));
  goals.done('s-c', 'blocked', '丙缺权限');
  harness.emit('s-c', assistantEvent(2, '丙卡住了'));
  await settle();
  check('A 忙时两条结果都不打断', agent.followups.length === 0);

  agent.status = 'idle';
  harness.fire('agent/status', { agent, status: 'idle' });
  await settle();
  check('空闲后多条结果合并成一条通知', agent.followups.length === 1,
    String(agent.followups.length));
  const text = textOf(agent.followups[0]);
  check('合并通知同时列出完成和受阻的目标',
    text.includes('乙会话') && text.includes('丙会话')
    && text.includes('完成') && text.includes('受阻'),
    text);
}

// ───────────────────────── 九、A 是冷会话：先唤醒再通知 ─────────────────────────

{
  freshHome();
  const service = new host.PaneDispatchService({});
  bindOne(service);
  service.pending.set(keyOf(OWNER, TARGET), {
    settled: { status: 'blocked', reply: '', progress: '', reason: '需要用户授权' },
  });
  const followups = [];
  let resolvedWith = '';
  const ctx = {
    get(key) {
      if (key === 'agents') return { get: () => undefined };
      if (key === 'sessionController') {
        return {
          async resolveAgent(sessionId) {
            resolvedWith = sessionId;
            return {
              agent: {
                id: sessionId,
                status: 'idle',
                followup: (message) => followups.push(message),
              },
            };
          },
        };
      }
      return undefined;
    },
  };
  const count = await host.notifyTerminalIfIdle(ctx, service, OWNER);
  check('A 是冷会话时也会唤醒并通知',
    count === 1 && resolvedWith === OWNER && followups.length === 1,
    JSON.stringify({ count, resolvedWith, followups: followups.length }));
  check('冷会话通知里带受阻原因', textOf(followups[0]).includes('需要用户授权'));
}

// ───────────────────────── 十、撤掉箭头后不再通知 ─────────────────────────

{
  freshHome();
  const goals = fakeMultiGoals();
  const agents = new Map();
  const harness = boot({ goals, agents });
  const service = harness.ctx.get('paneDispatch');
  service.asyncRecheckMs = 20;
  const agent = ownerAgent(harness, 'idle');
  agents.set(OWNER, agent);
  bindOne(service);

  await harness.tool.execute(
    { task: '做一件事', targets: ['乙会话'], wait: 'none' },
    { agent: { id: OWNER }, signal: new AbortController().signal },
  );
  service.set({ owner: OWNER, ownerLabel: '甲会话', targets: [] });
  goals.done(TARGET, 'complete');
  harness.emit(TARGET, assistantEvent(1, '做完了'));
  await settle();
  check('箭头撤掉后，目标完成也不再通知 A', agent.followups.length === 0,
    String(agent.followups.length));
}

// ───────────────────────── 十一、A 等待期间被停止，B 完成后仍能唤醒 A ─────────────────────────

{
  /*
   * 回归：A 调 dispatch_task 阻塞等待时，用户按停止把 A 这一轮中止。
   * 这条等待会以 cancelled 收口，但 B 是独立会话、仍在继续跑 —— 不能把这次取消
   * 当成派单终点：pending 和后台监视必须保留，B 完成后终态通知器才能照常唤醒 A。
   */
  freshHome();
  const goals = fakeMultiGoals();
  const agents = new Map();
  const harness = boot({ goals, agents });
  const service = harness.ctx.get('paneDispatch');
  service.asyncRecheckMs = 20;
  const agent = ownerAgent(harness, 'running');
  agents.set(OWNER, agent);
  bindOne(service);

  const controller = new AbortController();
  const waiting = harness.tool.execute(
    { task: '做一件事', targets: ['乙会话'] },
    { agent: { id: OWNER }, signal: controller.signal },
  );
  await settle();
  const key = keyOf(OWNER, TARGET);
  check('阻塞等待期间派单已登记', service.pending.has(key));

  controller.abort();
  const cancelled = await waiting;
  check('调用方停止后本次等待以 cancelled 收口',
    cancelled.status === 'cancelled', JSON.stringify(cancelled));
  check('A 被停止后不把派单当已结清：保留 pending、不写 concluded 墓碑',
    service.pending.has(key) && service.concluded.has(key) === false,
    JSON.stringify({ pending: [...service.pending.keys()], concluded: [...service.concluded] }));

  agent.status = 'idle';
  goals.done(TARGET, 'complete');
  harness.emit(TARGET, assistantEvent(1, 'B 的最终结论'));
  await settle();

  check('B 完成后仍会自动唤醒 A', agent.followups.length === 1,
    String(agent.followups.length));
  check('唤醒通知说明完成并要求调用 dispatch_task 取结果',
    textOf(agent.followups[0]).includes('完成通知')
    && textOf(agent.followups[0]).includes('dispatch_task'),
    textOf(agent.followups[0]));

  const collected = await harness.tool.execute(
    {},
    { agent: { id: OWNER }, signal: new AbortController().signal },
  );
  check('A 被唤醒后能取回 B 的结论',
    collected.results?.[0]?.reply === 'B 的最终结论'
    && collected.results?.[0]?.deliverable === true,
    JSON.stringify(collected.results));
  check('领取之后 pending 正常结清', service.pending.has(key) === false);
}

report();
