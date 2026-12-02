/**
 * 活动流的「状态轮询」：让不是经由本插件派单、或跨 Host 重启仍在跑的目标，
 * 也能出现在右侧活动流里。
 *
 * ## 为什么不能只靠派单时的记录
 *
 * 派单路径（`dispatch_task`）能记「谁派给谁」和结算事件，但它有两个盲区：
 *
 *   1. 用户在目标会话里自己开的回合（没经过任务分派）；
 *   2. Host 重启：`pending` 是内存里的，重启后旧的监视器没了，目标跑完也不会
 *      再触发结算，于是「完成」永远不会进活动流。
 *
 * 这两种情况下，用户看到的都是「智能体在跑，但活动流空着」。
 *
 * ## 做法
 *
 * 每 4 秒看一遍**绑定表里所有目标**的 goal 状态（只读活 agent，不唤醒冷会话）：
 *
 *   - 第一次看到 `running` → 记一条 `active`（「正在运行」）——
 *     这样重启后正在跑的目标立刻能看到，而不是等它结束才有第一条；
 *   - 之后状态**发生变化**才记：`complete` / `blocked` / `paused`；
 *   - 第一次看到终态不记账：那可能是很久以前就完成的目标，补进来只会把面板刷屏。
 *
 * 只读 `ctx.get('agents')` 注册表，取不到（冷会话）就跳过，不触发任何唤醒。
 *
 * @module @local/dsh-split-workspaces/host.activity.watch
 */

import { classifyGoal } from './host.goal-state.js';

/** 轮询间隔（毫秒）。目标是分钟级的事，4 秒足够。 */
export const ACTIVITY_POLL_MS = 4000;

/**
 * 把 classifyGoal 的状态映射成活动流类型。
 *
 * @param status - `running` / `complete` / `blocked` / `paused` / ...
 * @returns 活动类型；不需要记的返回空串。
 */
function kindOf(status) {
  if (status === 'running') return 'active';
  if (status === 'complete') return 'complete';
  if (status === 'blocked') return 'blocked';
  if (status === 'paused') return 'paused';
  return '';
}

/**
 * 安装活动流轮询器。
 *
 * @param ctx - 宿主上下文。
 * @param service - 绑定表服务。
 * @param options - `{ everyMs?: number }`，测试用来加速。
 * @returns 卸载函数。
 */
export function installActivityPoller(ctx, service, options = {}) {
  const everyMs = Number.isFinite(options.everyMs) && options.everyMs > 0 ? options.everyMs : ACTIVITY_POLL_MS;
  /** sessionId → 上一次看到的状态。第一次看到的终态不入账，见文件头。 */
  const last = new Map();
  /** sessionId → 上一次记「正在运行」的时间；一分钟内不重复记。 */
  const lastActiveAt = new Map();
  let stopped = false;

  const tick = () => {
    if (stopped) return;
    const registry = typeof ctx.get === 'function' ? ctx.get('agents') : undefined;
    const goals = typeof ctx.get === 'function' ? ctx.get('goals') : undefined;
    if (registry === undefined || registry === null || typeof registry.get !== 'function') return;
    if (goals === undefined || goals === null || typeof goals.get !== 'function') return;

    /* 目标 → 发起方：同一个目标可能被多个发起方连过，取第一个即可。 */
    const owners = new Map();
    for (const [ownerId, bindings] of service.bindings) {
      for (const binding of bindings) {
        if (!owners.has(binding.id)) owners.set(binding.id, ownerId);
      }
    }

    for (const [targetId, ownerId] of owners) {
      let agent;
      try {
        agent = registry.get(targetId);
      } catch {
        continue;
      }
      if (agent === undefined || agent === null) {
        /* 冷会话：没有回合在跑，把旧状态清掉，下次被唤醒时重新观察 */
        last.delete(targetId);
        continue;
      }
      let view;
      try {
        view = goals.get(agent);
      } catch {
        view = undefined;
      }
      /*
       * 没有 goal 也可能在跑：`consult_task` 就是往目标会话里投一条消息，
       * 不会给它建目标。这时按 agent 自己的状态判断，否则「咨询」在活动流里
       * 永远看不见。
       */
      const { status, reason } = view === undefined || view === null
        ? { status: agent.status === 'running' ? 'running' : 'idle', reason: '' }
        : classifyGoal(view, agent);
      const kind = kindOf(status);

      const previous = last.get(targetId);
      if (previous === status) continue;
      last.set(targetId, status);
      /* `idle` 之类只更新记忆、不记账：它表示「这一轮结束了」，不是有意义的里程碑。 */
      if (kind === '') continue;

      /*
       * 第一次看到：只记「正在运行」。终态可能是很久以前的事，补记会把面板刷成
       * 一屏历史；`active` 则正是用户此刻想确认的那件事。
       */
      if (previous === undefined && kind !== 'active') continue;
      /*
       * 「正在运行」在一分钟内有记录就跳过：用户自己在目标会话里来回对话时，
       * 每一轮都会 running → idle → running，不该刷出一串重复条目。
       */
      if (kind === 'active') {
        const at = lastActiveAt.get(targetId) ?? 0;
        if (Date.now() - at < 60_000) continue;
        lastActiveAt.set(targetId, Date.now());
      }
      try {
        service.recordActivity(kind, ownerId, targetId, kind === 'blocked' ? reason : '');
      } catch {
        /* 记账失败不该影响轮询 */
      }
    }
  };

  const timer = setInterval(tick, everyMs);
  /*
   * `unref()`：这个定时器不该决定进程能不能退出。离线测试与 `dsh` 的一次性命令
   * 都会挂上插件；没有它，Node 会因为「还有一个 4 秒的定时器」永远不退出。
   */
  timer.unref?.();
  /*
   * 首轮延后一个间隔：插件加载时绑定表可能还没读回来。
   * 返回值是卸载函数；`tick` 挂在上面，测试可以不依赖定时器手动推进一步。
   */
  const uninstall = () => {
    stopped = true;
    clearInterval(timer);
  };
  uninstall.tick = tick;
  return uninstall;
}
