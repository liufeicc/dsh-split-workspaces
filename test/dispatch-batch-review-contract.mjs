/**
 * 「任务分派」的批处理契约测试：一次派给多个目标、`wait: all | any | none`、
 * 后台监视、以及回合收尾前的自动提醒。
 *
 * 跑法：`node test/dispatch-batch-contract.mjs`
 */
import {
  assistantEvent, boot, check, fakeMultiGoals, host, reboot, report, settle, turnEndEvent, twoTargets,
} from './dispatch-harness.mjs';

// ────────────────────── 派完一批后报「还有谁空闲」 ──────────────────────

/*
 * 真机问题：三个 worker 都空着，主会话只派了一个就收工。
 * 工具描述刻意不写忙闲（写了每轮都变，提示词缓存全废），所以空闲名单必须跟着
 * **这一批的结果**回来 —— 这是 A 唯一能在同一回合看到「还能继续派」的时机。
 */
const threeTargets = () => [
  { id: 's-b', label: '乙会话' },
  { id: 's-c', label: '丙会话' },
  { id: 's-d', label: '丁会话' },
];

{
  const goals = fakeMultiGoals();
  const { tool, ctx } = boot({ goals });
  ctx.get('paneDispatch').set({ owner: 's-a', ownerLabel: '甲', targets: threeTargets() });

  const value = await tool.execute(
    { task: '只派给乙', targets: ['乙会话'], wait: 'none' },
    { agent: { id: 's-a' }, signal: new AbortController().signal },
  );
  check('派完就走的结果里列出其余空闲目标',
    value.note.includes('还有 2 个可派目标此刻空闲')
    && value.note.includes('2) 丙会话') && value.note.includes('3) 丁会话'), value.note);
  check('空闲提示要求优先继续派，而不是自己做',
    value.note.includes('优先继续派给它们') && value.note.includes('不要自己顺手做完'), value.note);
}

{
  // 正在跑回合的目标不是空闲目标。
  const agents = new Map([['s-c', { status: 'running' }]]);
  const goals = fakeMultiGoals();
  const { tool, ctx } = boot({ agents, goals });
  ctx.get('paneDispatch').set({ owner: 's-a', ownerLabel: '甲', targets: threeTargets() });

  const value = await tool.execute(
    { task: '只派给乙', targets: ['乙会话'], wait: 'none' },
    { agent: { id: 's-a' }, signal: new AbortController().signal },
  );
  check('正在跑的目标不算空闲',
    value.note.includes('还有 1 个可派目标此刻空闲') && value.note.includes('3) 丁会话')
    && !value.note.includes('丙会话'), value.note);
}

{
  // 有结论没取的目标要先收结果，再派会被拒，不能算「空闲」。
  const goals = fakeMultiGoals();
  const { tool, ctx } = boot({ goals });
  const service = ctx.get('paneDispatch');
  service.set({ owner: 's-a', ownerLabel: '甲', targets: threeTargets() });
  service.pending.set('s-a\u0000s-c', {
    replaced: null,
    settled: { status: 'complete', reply: '上一单的结论还没取' },
    controller: null,
    progress: '',
  });

  const value = await tool.execute(
    { task: '只派给乙', targets: ['乙会话'], wait: 'none' },
    { agent: { id: 's-a' }, signal: new AbortController().signal },
  );
  check('有结论没取的目标不算空闲',
    value.note.includes('还有 1 个可派目标此刻空闲') && value.note.includes('3) 丁会话')
    && !value.note.includes('丙会话'), value.note);
}

{
  // 全部目标都派上了，就不该再提示「还有谁空闲」。
  const goals = fakeMultiGoals();
  const { tool, ctx } = boot({ goals });
  ctx.get('paneDispatch').set({ owner: 's-a', ownerLabel: '甲', targets: threeTargets() });

  const value = await tool.execute(
    { task: '三个一起干', targets: ['乙会话', '丙会话', '丁会话'], wait: 'none' },
    { agent: { id: 's-a' }, signal: new AbortController().signal },
  );
  check('没有剩余空闲目标时不加提示', !value.note.includes('可派目标此刻空闲'), value.note);
}

{
  // 阻塞批次收尾时也要提示：主会话拿到结论那一刻，正是决定「继续派还是收工」的时机。
  const goals = fakeMultiGoals();
  const { tool, ctx, emit } = boot({ goals });
  ctx.get('paneDispatch').set({ owner: 's-a', ownerLabel: '甲', targets: threeTargets() });

  const running = tool.execute(
    { task: '只派给乙', targets: ['乙会话'] },
    { agent: { id: 's-a' }, signal: new AbortController().signal },
  );
  await settle();
  goals.done('s-b', 'complete');
  emit('s-b', assistantEvent(1, '乙做完了'));
  const value = await running;
  check('阻塞批次有结论后也列出空闲目标',
    value.note.includes('还有 2 个可派目标此刻空闲') && value.note.includes('丙会话')
    && value.note.includes('丁会话'), value.note);
}

// ────────────────────── 交付后必须先审核，才能再派 ──────────────────────

/*
 * 用户要求：委派出去的任务要审核过，才能给同一个目标派新任务。
 * 拦截按目标进行 —— 乙的单没审，只挡乙；丙、丁照常接活。
 */
{
  const goals = fakeMultiGoals();
  const { tool, ctx, emit } = boot({ goals });
  const service = ctx.get('paneDispatch');
  service.set({ owner: 's-a', ownerLabel: '甲', targets: twoTargets() });

  const first = tool.execute(
    { task: '第一单', targets: ['乙会话'] },
    { agent: { id: 's-a' }, signal: new AbortController().signal },
  );
  await settle();
  goals.done('s-b', 'complete');
  emit('s-b', assistantEvent(1, '第一单完成，证据在 a.md'));
  const value = await first;
  check('交付后乙进入待审核', service.reviewOf('s-a', 's-b') !== undefined);
  check('交付结果本身是 deliverable', value.results[0].deliverable === true, JSON.stringify(value));

  let message = null;
  try {
    await tool.execute(
      { task: '第二单', targets: ['乙会话'] },
      { agent: { id: 's-a' }, signal: new AbortController().signal },
    );
  } catch (error) {
    message = error.message;
  }
  check('未审核就再派给同一个目标会被拒绝',
    typeof message === 'string' && message.includes('还没审核') && message.includes('reviews'), message);
  check('拒绝时附上上一单结论的开头', typeof message === 'string' && message.includes('证据在 a.md'), message);

  const other = await tool.execute(
    { task: '给丙的活', targets: ['丙会话'], wait: 'none' },
    { agent: { id: 's-a' }, signal: new AbortController().signal },
  );
  check('未审核不挡其他目标', other.status === 'dispatched', JSON.stringify(other));

  const reviewed = await tool.execute(
    { reviews: [{ target: '乙会话', verdict: 'accepted', note: 'a.md 证据齐全' }] },
    { agent: { id: 's-a' }, signal: new AbortController().signal },
  );
  check('审核通过返回 reviewed',
    reviewed.status === 'reviewed' && reviewed.results[0].status === 'accepted', JSON.stringify(reviewed));
  check('审核通过后待审核状态清掉', service.reviewOf('s-a', 's-b') === undefined);
  check('审核通过会清掉目标上的 complete goal',
    goals.get({ session: { id: 's-b' } }) === undefined && goals.calls.clear.includes('s-b'));

  const second = await tool.execute(
    { task: '第二单', targets: ['乙会话'], wait: 'none' },
    { agent: { id: 's-a' }, signal: new AbortController().signal },
  );
  check('审核通过后可以再派', second.status === 'dispatched', JSON.stringify(second));
}

{
  /*
   * 驳回必须写清缺口；写清了就清掉待审核、放行重派。
   * 另外两条边界：审核与派单不能混在一次调用；没交付过的目标不能审。
   */
  const goals = fakeMultiGoals();
  const { tool, ctx, emit } = boot({ goals });
  const service = ctx.get('paneDispatch');
  service.set({ owner: 's-a', ownerLabel: '甲', targets: twoTargets() });

  const first = tool.execute(
    { task: '第一单', targets: ['乙会话'] },
    { agent: { id: 's-a' }, signal: new AbortController().signal },
  );
  await settle();
  goals.done('s-b', 'complete');
  emit('s-b', assistantEvent(1, '做完了'));
  await first;

  let message = null;
  try {
    await tool.execute(
      { reviews: [{ target: '乙会话', verdict: 'rejected' }] },
      { agent: { id: 's-a' }, signal: new AbortController().signal },
    );
  } catch (error) {
    message = error.message;
  }
  check('驳回不写 note 会被拒绝', typeof message === 'string' && message.includes('驳回必须写清缺什么'), message);
  check('校验失败不会把待审核状态清掉', service.reviewOf('s-a', 's-b') !== undefined);

  const reviewed = await tool.execute(
    { reviews: [{ target: '乙会话', verdict: 'rejected', note: '缺 a.md 的像素对比' }] },
    { agent: { id: 's-a' }, signal: new AbortController().signal },
  );
  check('驳回记得下来', reviewed.status === 'reviewed' && reviewed.results[0].status === 'rejected');
  check('驳回后放行重派', service.reviewOf('s-a', 's-b') === undefined);

  let mixed = null;
  try {
    await tool.execute(
      { task: '新活', reviews: [{ target: '乙会话', verdict: 'accepted' }] },
      { agent: { id: 's-a' }, signal: new AbortController().signal },
    );
  } catch (error) {
    mixed = error.message;
  }
  check('审核与派单不能混在一次调用', typeof mixed === 'string' && mixed.includes('分开调用'), mixed);

  let none = null;
  try {
    await tool.execute(
      { reviews: [{ target: '丙会话', verdict: 'accepted' }] },
      { agent: { id: 's-a' }, signal: new AbortController().signal },
    );
  } catch (error) {
    none = error.message;
  }
  check('没有待审核的交付时审核会被拒绝', typeof none === 'string' && none.includes('没有待审核'), none);
}

{
  /*
   * 只有真正交付（complete）才需要审核；受阻、失败、中断都算「没交付」，
   * 不该拿审核去挡下一单。
   */
  const goals = fakeMultiGoals();
  const { tool, ctx, emit } = boot({ goals });
  ctx.get('paneDispatch').set({ owner: 's-a', ownerLabel: '甲', targets: twoTargets() });

  const running = tool.execute(
    { task: '会受阻的活', targets: ['乙会话'] },
    { agent: { id: 's-a' }, signal: new AbortController().signal },
  );
  await settle();
  goals.done('s-b', 'blocked', '卡在权限');
  emit('s-b', assistantEvent(1, '做不下去了'));
  const value = await running;
  check('受阻结果不算交付', value.results[0].deliverable === false, JSON.stringify(value));

  const next = await tool.execute(
    { task: '换个活', targets: ['乙会话'], wait: 'none' },
    { agent: { id: 's-a' }, signal: new AbortController().signal },
  );
  check('没交付就不需要审核，可直接再派', next.status === 'dispatched', JSON.stringify(next));
}

{
  /*
   * 「派完就走」的结论是在领取那一刻才交到模型手里的 —— 审核状态也必须晚到那一刻，
   * 不能因为后台做完了就提前把目标锁住。
   */
  const goals = fakeMultiGoals();
  const { tool, ctx, emit } = boot({ goals });
  const service = ctx.get('paneDispatch');
  service.set({ owner: 's-a', ownerLabel: '甲', targets: twoTargets() });

  const dispatched = await tool.execute(
    { task: '后台跑', targets: ['乙会话'], wait: 'none' },
    { agent: { id: 's-a' }, signal: new AbortController().signal },
  );
  check('派完就走先不要求审核', service.reviewOf('s-a', 's-b') === undefined, JSON.stringify(dispatched));

  goals.done('s-b', 'complete');
  emit('s-b', assistantEvent(1, '后台这单做完了'));
  await settle();
  const taken = await tool.execute(
    { wait: 'none' },
    { agent: { id: 's-a' }, signal: new AbortController().signal },
  );
  check('领取交付结论后才进入待审核', service.reviewOf('s-a', 's-b') !== undefined, JSON.stringify(taken));

  // 撤掉箭头 = 撤回授权，待审核记录也一起清掉，免得留下审不了、也拦不住的脏状态。
  service.set({ owner: 's-a', ownerLabel: '甲', targets: [] });
  check('撤掉箭头会清掉待审核记录', service.reviewOf('s-a', 's-b') === undefined);
}

{
  /*
   * 用户在目标条上点「审核完成」：GoalBar 走 goals.clear，goal 直接消失。
   * 插件的待审核记录不能继续拦着 —— 下次派单以 goal 已清为准放行。
   */
  const goals = fakeMultiGoals();
  const { tool, ctx, emit } = boot({ goals });
  const service = ctx.get('paneDispatch');
  service.set({ owner: 's-a', ownerLabel: '甲', targets: twoTargets() });

  const running = tool.execute(
    { task: '第一单', targets: ['乙会话'] },
    { agent: { id: 's-a' }, signal: new AbortController().signal },
  );
  await settle();
  goals.done('s-b', 'complete');
  emit('s-b', assistantEvent(1, '做完了'));
  await running;
  check('人工审核前乙处于待审核', service.reviewOf('s-a', 's-b') !== undefined);

  const bob = { session: { id: 's-b' } };
  const view = goals.get(bob);
  goals.clear(bob, { id: view.id, revision: view.revision });
  check('人工点审核完成后 goal 被清掉', goals.get(bob) === undefined);

  const next = await tool.execute(
    { task: '第二单', targets: ['乙会话'], wait: 'none' },
    { agent: { id: 's-a' }, signal: new AbortController().signal },
  );
  check('人工审核后派单闸放行', next.status === 'dispatched', JSON.stringify(next));
  check('放行时清掉旧的待审核记录', service.reviewOf('s-a', 's-b') === undefined);
}

// ────────────────────── 待审核状态跨 Host 重启 ──────────────────────

{
  /*
   * 待审核记录必须落盘。理由：结论留在目标会话的历史里，主会话重启后仍然可以回去
   * 复核 —— 不是「上下文没了所以没法审」，而是「账没了」。重启后继续拦，审完才放行。
   */
  const goals = fakeMultiGoals();
  const first = boot({ goals });
  const service = first.ctx.get('paneDispatch');
  service.set({ owner: 's-a', ownerLabel: '甲', targets: twoTargets() });

  const running = first.tool.execute(
    { task: '重启前的一单', targets: ['乙会话'] },
    { agent: { id: 's-a' }, signal: new AbortController().signal },
  );
  await settle();
  goals.done('s-b', 'complete');
  first.emit('s-b', assistantEvent(1, '结论在乙会话的历史里'));
  await running;
  check('重启前乙处于待审核', service.reviewOf('s-a', 's-b') !== undefined);

  // 同一个 DSH_HOME、同一个目标服务：模拟 Host 进程重启。
  const second = reboot({ goals });
  const restored = second.ctx.get('paneDispatch');
  check('重启后待审核状态从磁盘恢复', restored.reviewOf('s-a', 's-b') !== undefined,
    JSON.stringify([...restored.reviews.keys()]));

  let message = null;
  try {
    await second.tool.execute(
      { task: '重启后的新单', targets: ['乙会话'] },
      { agent: { id: 's-a' }, signal: new AbortController().signal },
    );
  } catch (error) {
    message = error.message;
  }
  check('重启后未审核仍然拦截', typeof message === 'string' && message.includes('还没审核'), message);
  check('拦截提示指向目标会话历史', typeof message === 'string' && message.includes('历史'), message);

  const reviewed = await second.tool.execute(
    { reviews: [{ target: '乙会话', verdict: 'accepted', note: '回看乙会话历史，证据齐全' }] },
    { agent: { id: 's-a' }, signal: new AbortController().signal },
  );
  check('重启后可以审核',
    reviewed.status === 'reviewed' && reviewed.results[0].status === 'accepted', JSON.stringify(reviewed));

  // 审核结果也要落盘：再重启一次，不该又冒出同一条待审核。
  const third = reboot({ goals });
  check('审核后重启不再要求重复审核', third.ctx.get('paneDispatch').reviewOf('s-a', 's-b') === undefined);
}

{
  // 撤箭头会清掉待审核并落盘；重启后不能把已经撤回授权的那条记录复活。
  const goals = fakeMultiGoals();
  const first = boot({ goals });
  const service = first.ctx.get('paneDispatch');
  service.set({ owner: 's-a', ownerLabel: '甲', targets: twoTargets() });

  const running = first.tool.execute(
    { task: '撤箭头前的一单', targets: ['乙会话'] },
    { agent: { id: 's-a' }, signal: new AbortController().signal },
  );
  await settle();
  goals.done('s-b', 'complete');
  first.emit('s-b', assistantEvent(1, '做完了'));
  await running;
  service.set({ owner: 's-a', ownerLabel: '甲', targets: [] });

  const second = reboot({ goals });
  check('撤箭头后重启不会复活待审核',
    second.ctx.get('paneDispatch').reviewOf('s-a', 's-b') === undefined);
}

{
  /*
   * 重启前结论还没被取走：goal 还是 complete，但审核记录没建。
   * adoptOrphanGoals 认领时补一条待审核记录，保证目标条上的「待审核」和派单闸一致。
   */
  const goals = fakeMultiGoals();
  const first = boot({ goals });
  const service = first.ctx.get('paneDispatch');
  service.set({ owner: 's-a', ownerLabel: '甲', targets: twoTargets() });

  const dispatched = await first.tool.execute(
    { task: '跑完但先不取', targets: ['乙会话'], wait: 'none' },
    { agent: { id: 's-a' }, signal: new AbortController().signal },
  );
  check('这一单先派出去了', dispatched.status === 'dispatched', JSON.stringify(dispatched));
  goals.done('s-b', 'complete');
  first.emit('s-b', assistantEvent(1, '做完了，但主会话还没取'));
  await settle();
  check('目标 complete 后、结果还没取之前就落了审核账',
    service.reviewOf('s-a', 's-b') !== undefined,
    JSON.stringify(service.reviewEntries('s-a')));

  /*
   * 模拟旧实现/进程被杀的那个窗口：目标已经 complete，但审核账在落盘前丢了。
   * 新实现会在 settle 时立即记 review，所以这里主动清掉内存与磁盘，专门测
   * `adoptOrphanGoals` 从 complete goal 补账的兜底路径。
   */
  service.reviews.clear();
  service.persistReviews();

  // 重启：pending 归零，但 goal 还是 complete，审核记录也还没建。
  const second = reboot({ goals });
  const restored = second.ctx.get('paneDispatch');
  check('重启前还没有待审核记录', restored.reviewOf('s-a', 's-b') === undefined);

  // 主会话回来查状态：认领孤儿单，补出待审核记录。
  const collected = await second.tool.execute(
    { wait: 'none' },
    { agent: { id: 's-a' }, signal: new AbortController().signal },
  );
  check('重启认领拿到的是「结论没能恢复」', collected.results[0].deliverable === false, JSON.stringify(collected));
  check('重启认领补出了待审核记录', restored.reviewOf('s-a', 's-b') !== undefined);

  let message = null;
  try {
    await second.tool.execute(
      { task: '重启后的新单', targets: ['乙会话'] },
      { agent: { id: 's-a' }, signal: new AbortController().signal },
    );
  } catch (error) {
    message = error.message;
  }
  check('重启后 complete 的 goal 仍然拦住新派单',
    typeof message === 'string' && message.includes('还没审核'), message);

  // 人工点「审核完成」清掉 goal 后，再派就放行。
  const bob = { session: { id: 's-b' } };
  const view = goals.get(bob);
  goals.clear(bob, { id: view.id, revision: view.revision });
  const next = await second.tool.execute(
    { task: '人工审核后的新单', targets: ['乙会话'], wait: 'none' },
    { agent: { id: 's-a' }, signal: new AbortController().signal },
  );
  check('人工审核后放行', next.status === 'dispatched', JSON.stringify(next));
}

{
  /*
   * 回归：目标已经 complete，但审核账在落盘前丢了（旧实现 / 进程被杀）。
   *
   * 这条同时守两个入口：
   *   - 直接派新单：必须在 createGoal 之前看 goal，拦住并补出审核账；
   *   - 直接 reviews：必须能从 complete goal 补账，而不是报「没有待审核的交付」。
   * 旧实现两个入口都只认 reviews，于是界面显示「待审核」、API 却放行。
   */
  const goals = fakeMultiGoals();
  const first = boot({ goals });
  const service = first.ctx.get('paneDispatch');
  service.asyncRecheckMs = 20;
  service.set({ owner: 's-a', ownerLabel: '甲', targets: twoTargets() });

  await first.tool.execute(
    { task: '两单都跑完', targets: ['乙会话', '丙会话'], wait: 'none' },
    { agent: { id: 's-a' }, signal: new AbortController().signal },
  );
  goals.done('s-b', 'complete');
  goals.done('s-c', 'complete');
  first.emit('s-b', assistantEvent(1, '乙的结论'));
  first.emit('s-c', assistantEvent(2, '丙的结论'));
  await settle();

  // 模拟审核账在落盘前丢失。
  service.reviews.clear();
  service.persistReviews();

  const second = reboot({ goals });
  const restored = second.ctx.get('paneDispatch');
  check('重启后审核账确实是空的（复现前提）',
    restored.reviewOf('s-a', 's-b') === undefined,
    JSON.stringify(restored.reviewEntries('s-a')));

  let blocked = null;
  try {
    await second.tool.execute(
      { task: '乙的新单', targets: ['乙会话'], wait: 'none' },
      { agent: { id: 's-a' }, signal: new AbortController().signal },
    );
  } catch (error) {
    blocked = error.message;
  }
  check('complete goal 但没有审核账时，新派单被拦住',
    typeof blocked === 'string' && blocked.includes('还没审核'), blocked);
  check('拦截时补出了乙的审核账',
    restored.reviewOf('s-a', 's-b') !== undefined);

  const reviewed = await second.tool.execute(
    { reviews: [
      { target: '乙会话', verdict: 'accepted', note: '乙的结论已复核' },
      { target: '丙会话', verdict: 'accepted', note: '丙的结论已复核' },
    ] },
    { agent: { id: 's-a' }, signal: new AbortController().signal },
  );
  check('审核账丢失时 reviews 仍能从 complete goal 补账并成功',
    reviewed.status === 'reviewed' && reviewed.results.length === 2, JSON.stringify(reviewed));
  check('审核后两条待审核记录都清掉',
    restored.reviewOf('s-a', 's-b') === undefined && restored.reviewOf('s-a', 's-c') === undefined);

  const next = await second.tool.execute(
    { task: '审核后的新单', targets: ['乙会话', '丙会话'], wait: 'none' },
    { agent: { id: 's-a' }, signal: new AbortController().signal },
  );
  check('审核后两个目标都能重新派单', next.status === 'dispatched', JSON.stringify(next));
}

{
  /*
   * 没有 pending、但审核账还在时，无 task 查询不能只说「没有可接着等的派单」——
   * 旧实现让模型误以为门禁已清。新文案必须点名待审核目标并指向 reviews。
   */
  const goals = fakeMultiGoals();
  const first = boot({ goals });
  const service = first.ctx.get('paneDispatch');
  service.asyncRecheckMs = 20;
  service.set({ owner: 's-a', ownerLabel: '甲', targets: [{ id: 's-b', label: '乙会话' }] });

  await first.tool.execute(
    { task: '跑完先不取', targets: ['乙会话'], wait: 'none' },
    { agent: { id: 's-a' }, signal: new AbortController().signal },
  );
  goals.done('s-b', 'complete');
  first.emit('s-b', assistantEvent(1, '做完了'));
  await settle();
  // 结果已经取走（pending 清空），只留下审核账。
  service.forget('s-a\u0000s-b');

  const second = reboot({ goals });
  let message = null;
  try {
    await second.tool.execute(
      { wait: 'none' },
      { agent: { id: 's-a' }, signal: new AbortController().signal },
    );
  } catch (error) {
    message = error.message;
  }
  check('没有 pending 但有待审核时，错误里点名目标并指向 reviews',
    typeof message === 'string' && message.includes('还没审核') && message.includes('reviews'),
    message);
}

report();

report();
