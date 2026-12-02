/**
 * 画布右侧栏（便签墙 + 活动流）的契约测试。
 *
 * 覆盖三层：
 *   1. 便签的增删改查与落盘（Host）；
 *   2. 活动流的记录、增量读取与「只留最近 50 条」的落盘；
 *   3. 客户端两个纯函数：时间格式化与活动文案（不需要真的渲染）。
 */

import { join } from 'node:path';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { check, freshHome, report } from './dispatch-harness.mjs';
import { ReactStub, loadBundle } from './harness.mjs';
import { PaneDispatchService } from '../host.service.js';
import { installActivityPoller } from '../host.activity.watch.js';

const here = dirname(fileURLToPath(import.meta.url));

freshHome();

// ── 1. 便签 ─────────────────────────────────────────────────────────────────

{
  const service = new PaneDispatchService({});
  check('初始便签墙为空', service.listNotes().notes.length === 0);

  const created = service.addNote({ text: '  先跟顾问对齐再改代码  ', color: 'pink' });
  check('新建便签：去空白、记颜色、有 id',
    created.ok === true
    && created.note.text === '先跟顾问对齐再改代码'
    && created.note.color === 'pink'
    && typeof created.note.id === 'string',
    JSON.stringify(created));

  const listed = service.listNotes().notes;
  check('读回便签', listed.length === 1 && listed[0].id === created.note.id);

  service.updateNote({ id: created.note.id, text: '改过的正文', color: 'blue' });
  const updated = service.listNotes().notes[0];
  check('修改正文与颜色', updated.text === '改过的正文' && updated.color === 'blue', JSON.stringify(updated));

  const reloaded = new PaneDispatchService({});
  check('便签会落盘并在重启后读回',
    reloaded.listNotes().notes.length === 1
    && reloaded.listNotes().notes[0].text === '改过的正文',
    JSON.stringify(reloaded.listNotes().notes));

  service.removeNote({ id: created.note.id });
  check('删除便签', service.listNotes().notes.length === 0);
  check('重启后仍然是空墙', new PaneDispatchService({}).listNotes().notes.length === 0);

  let rejected = false;
  try {
    service.addNote({ text: '   ' });
  } catch {
    rejected = true;
  }
  check('空正文的便签会被拒绝', rejected === true);

  const longText = 'x'.repeat(600);
  const clipped = service.addNote({ text: longText });
  check('正文超过 500 字会被截断', clipped.note.text.length === 500, String(clipped.note.text.length));
}

// ── 2. 活动流 ───────────────────────────────────────────────────────────────

{
  const service = new PaneDispatchService({});
  const first = service.readActivity({ since: 0 });
  check('初始活动流为空', first.events.length === 0 && first.latest === 0);

  service.noteDispatch('session-a', ['session-b', 'session-c']);
  const dispatched = service.readActivity({ since: 0 });
  check('派单会记成两条活动（每个目标一条）',
    dispatched.events.length === 2
    && dispatched.events.every((event) => event.kind === 'dispatch' && event.source === 'session-a'),
    JSON.stringify(dispatched));

  const incremental = service.readActivity({ since: dispatched.events[0].seq });
  check('按 since 增量取只返回新事件',
    incremental.events.length === 1 && incremental.events[0].target === 'session-c',
    JSON.stringify(incremental));

  service.markReviewNeeded('session-a', { id: 'session-b', label: 'B' }, { status: 'complete', reply: '做完了' });
  const reviewed = service.readActivity({ since: dispatched.latest });
  check('交付记审核时也会记一条 review',
    reviewed.events.length === 1 && reviewed.events[0].kind === 'review',
    JSON.stringify(reviewed));

  service.recordActivity('blocked', 'session-a', 'session-c', '轮数用完了');
  const blocked = service.readActivity({ since: reviewed.latest });
  check('受阻活动带原因',
    blocked.events.length === 1
    && blocked.events[0].kind === 'blocked'
    && blocked.events[0].detail === '轮数用完了',
    JSON.stringify(blocked));

  const reloaded = new PaneDispatchService({});
  const persisted = reloaded.readActivity({ since: 0 });
  check('活动流会落盘并在重启后读回', persisted.events.length === 4, JSON.stringify(persisted.events.map((e) => e.kind)));

  /* 落盘只保留最近 50 条：多发一些，重启后应当只剩 50。 */
  for (let index = 0; index < 60; index += 1) {
    reloaded.recordActivity('complete', 'session-a', 'session-' + String(index));
  }
  const trimmed = new PaneDispatchService({}).readActivity({ since: 0 });
  check('落盘只保留最近 50 条', trimmed.events.length === 50, String(trimmed.events.length));
  check('保留的是最新的那批',
    trimmed.events[trimmed.events.length - 1].target === 'session-59',
    JSON.stringify(trimmed.events.slice(-1)));
}

// ── 2.5 状态轮询：不是经由派单、或跨重启仍在跑的目标也要能出现 ─────────────

{
  /* 每一段都用全新的 DSH_HOME：活动流是落盘的，不隔离就会读到上一段的 50 条。 */
  freshHome();
  const service = new PaneDispatchService({});
  service.bindings.set('owner-1', [{ id: 'target-1', label: 'WORKER' }]);

  /** 假注册表：`get` 返回活 agent，goal 视图由 `state.view` 决定。 */
  const state = { view: { phase: 'active', activation: 'armed' } };
  const ctx = {
    get: (name) => (name === 'agents'
      ? { get: (id) => (id === 'target-1' ? { id: 'target-1', status: 'running', session: { id: 'target-1' } } : undefined) }
      : name === 'goals' ? { get: () => state.view } : undefined),
  };
  const stop = installActivityPoller(ctx, service, { everyMs: 60000 });
  stop.tick();

  const first = service.readActivity({ since: 0 });
  check('第一次看到正在运行的目标会记一条 active',
    first.events.length === 1 && first.events[0].kind === 'active' && first.events[0].source === 'owner-1',
    JSON.stringify(first.events));

  stop.tick();
  check('状态没变时不会重复记',
    service.readActivity({ since: 0 }).events.length === 1,
    String(service.readActivity({ since: 0 }).events.length));

  state.view = { phase: 'complete' };
  stop.tick();
  const done = service.readActivity({ since: first.latest });
  /* 没有 goal、但 agent 在跑（consult_task 就是这样）：也要记 active。 */
  freshHome();
  const consultSvc = new PaneDispatchService({});
  consultSvc.bindings.set('owner-3', [{ id: 'target-3', label: 'ADVISOR' }]);
  const ctx3 = {
    get: (name) => (name === 'agents'
      ? { get: () => ({ id: 'target-3', status: 'running', session: { id: 'target-3' } }) }
      : name === 'goals' ? { get: () => undefined } : undefined),
  };
  const stop3 = installActivityPoller(ctx3, consultSvc, { everyMs: 60000 });
  stop3.tick();
  const consultEvents = consultSvc.readActivity({ since: 0 });
  check('没有 goal 但在跑的会话也会记 active',
    consultEvents.events.length === 1 && consultEvents.events[0].kind === 'active',
    JSON.stringify(consultEvents.events));
  stop3();

  check('之后变成完成会再记一条 complete',
    done.events.length === 1 && done.events[0].kind === 'complete',
    JSON.stringify(done.events));

  /* 第一次看到就是终态：不补历史，避免重启后被旧目标刷屏。 */
  freshHome();
  const other = new PaneDispatchService({});
  other.bindings.set('owner-2', [{ id: 'target-2', label: 'OLD' }]);
  const ctx2 = {
    get: (name) => (name === 'agents'
      ? { get: () => ({ id: 'target-2', status: 'idle', session: { id: 'target-2' } }) }
      : name === 'goals' ? { get: () => ({ phase: 'complete' }) } : undefined),
  };
  const stop2 = installActivityPoller(ctx2, other, { everyMs: 60000 });
  stop2.tick();
  check('第一次看到终态不补记历史', other.readActivity({ since: 0 }).events.length === 0,
    JSON.stringify(other.readActivity({ since: 0 }).events));

  stop();
  stop2();
}

// ── 3. 客户端纯函数 ─────────────────────────────────────────────────────────

{
  const rail = await loadBundle(join(here, '..', 'client.graph.rail.js'), { react: ReactStub });
  const sample = [
    { id: 'n1', color: 'yellow' },
    { id: 'n2', color: 'pink' },
    { id: 'n3', color: 'yellow' },
  ];
  check('不传颜色时返回全部', rail.filterNotes(sample, '').length === 3);
  check('按颜色筛选只留同色', rail.filterNotes(sample, 'yellow').map((note) => note.id).join(',') === 'n1,n3');
  check('没有匹配时返回空数组', rail.filterNotes(sample, 'green').length === 0);
  check('异常输入返回空数组', rail.filterNotes(undefined, 'yellow').length === 0);

  check('时间格式化成 HH:MM', rail.clockOf(new Date(2026, 11, 2, 9, 5, 0).getTime()) === '09:05');
  check('无效时间显示占位', rail.clockOf(undefined) === '--:--');

  const t = (key, values) => {
    const map = {
      'graph.rail.kindDispatch': '{from} → {to} 派单',
      'graph.rail.kindActive': '{target} 正在运行',
      'graph.rail.kindConsult': '{from} → {to} 咨询',
      'graph.rail.kindComplete': '{target} 完成',
      'graph.rail.kindBlocked': '{target} 受阻：{reason}',
      'graph.rail.kindReview': '{from} → {to} 待审核',
      'graph.rail.kindCorrected': '{from} → {to} 纠正',
      'graph.rail.kindStopped': '{from} → {to} 停止',
      'graph.rail.kindUnknown': '{target} 状态变化',
    };
    const template = map[key] ?? key;
    return template.replace(/\{(\w+)\}/g, (_, name) => String(values?.[name] ?? ''));
  };
  const titleOf = (id) => (id === 'a' ? 'LEADER' : id === 'b' ? 'WORKER' : id);

  check('派单文案带两端标题',
    rail.describeActivity({ kind: 'dispatch', source: 'a', target: 'b' }, titleOf, t).text === 'LEADER → WORKER 派单');
  check('完成文案只有目标',
    rail.describeActivity({ kind: 'complete', source: 'a', target: 'b' }, titleOf, t).text === 'WORKER 完成');
  check('受阻文案带原因',
    rail.describeActivity({ kind: 'blocked', source: 'a', target: 'b', detail: '轮数用完了' }, titleOf, t).text === 'WORKER 受阻：轮数用完了');
  check('运行中只有目标、不带箭头',
    rail.describeActivity({ kind: 'active', source: 'a', target: 'b' }, titleOf, t).text === 'WORKER 正在运行');
  check('咨询带两端标题',
    rail.describeActivity({ kind: 'consult', source: 'a', target: 'b' }, titleOf, t).text === 'LEADER → WORKER 咨询');
  check('每种类型的着色键都不同',
    new Set(['dispatch', 'complete', 'review', 'corrected', 'blocked', 'paused', 'interrupted', 'stopped']
      .map((kind) => rail.describeActivity({ kind, source: 'a', target: 'b' }, titleOf, t).tone)).size === 8);
}

report();
