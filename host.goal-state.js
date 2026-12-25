/**
 * 多工作区平铺 —— 目标状态分类。
 *
 * ## 为什么单独一个文件
 *
 * 同一个 goal 会在三个地方被读取：重启认领（`adoptOrphanGoals`）、后台监视
 * （`watchDetached`）、阻塞等待（`waitForGoal`）。这三处以前都只看 `view.phase`，
 * 于是 `active + disarmed` 被当成 `running` —— 而 DSH 重启后，目标轮驱动会把所有
 * goal 的自动推进 disarm，durable phase 仍然是 `active`。结果就是界面显示「已暂停的
 * 目标」，主会话的 `dispatch_task` 却一直说 `running`。
 *
 * 把「phase + activation」的合成规则收成一个纯函数，三处共用，
 * 以后不会再各自漂移。
 *
 * ## 状态词表
 *
 * 与 `dispatch_task` 结果里的 `status` 保持一致：
 *
 *   - `running`：目标还在被推进（active + armed；即使 agent 此刻 idle，例如在等子代理）；
 *   - `complete`：目标完成，属于交付；
 *   - `paused` / `blocked`：目标停住，未交付；
 *   - `cleared`：目标已经被清掉；
 *   - `unknown`：状态读不到。
 *
 * ## 关键边界：看 goal 的 activation，不看 agent 是否在跑
 *
 * `active + disarmed` 表示目标不会再自动推进，就是暂停态。此时 agent 完全可能正在跑
 * 一个**普通回合**（用户消息、完成通知、咨询等），那不是目标在推进 —— 实时卡片不能
 * 因为这个就把「目标已暂停」显示成「目标进行中」。
 *
 * 目标真正在推进时 activation 是 armed（即使 agent 此刻 idle，比如在等子代理）。
 * 缺少 activation 字段的旧版目标服务仍按 running 处理，不猜停止。
 *
 * @module @local/dsh-split-workspaces/host-goal-state
 */

/**
 * 目标仍是 active、但自动推进被 disarm 时，给模型看的原因。
 *
 * 这句话会出现在 `dispatch_task` 的 `reply` 里，所以必须同时说清「发生了什么」和
 * 「下一步能做什么」：用户或 A 可以点目标栏的继续按钮，用 control_task 的 resume
 * 唤醒，或用 dispatch_task 带 task 发纠正重新启动。
 */
export const RESTART_STOPPED_REASON = '目标已经停止自动推进：goal 仍是 active，'
  + '但自动推进已被 disarm（Host 重启、被停止或取消后都会这样）。'
  + '可以点目标栏的「继续执行目标」，用 control_task 的 resume 唤醒，'
  + '或用 dispatch_task 带 task 发纠正重新启动。';

/**
 * 这个 agent 是不是真的有一个回合在跑。
 *
 * 只认 `status === 'running'`：`idle` / `paused` / 其它都说明当前没有执行中的回合。
 * agent 可能是 undefined（会话已释放），按「没在跑」处理。
 *
 * @param agent - 目标会话的活 agent；可能为 undefined。
 * @returns 是否正在跑一个回合。
 */
export function isAgentRunning(agent) {
  return agent !== undefined && agent !== null && agent.status === 'running';
}

/**
 * 把 goal 视图合成为派单状态。
 *
 * 合成顺序（从确定到推测）：
 *   1. 没有 view → `cleared`；
 *   2. `complete` / `paused` / `blocked` 是 durable 终态，直接返回；
 *   3. `active` 且明确 `activation === 'disarmed'` → `paused`（目标不会自动推进）；
 *   4. `active` 其余情况 → `running`（armed，或 activation 缺失的旧版目标服务）；
 *   5. 未知 phase 按终态处理，避免永远等一个不会自己变化的目标。
 *
 * 为什么 `active + disarmed` 不看 agent.status：agent 可能正在跑普通回合
 * （用户消息 / 完成通知 / 咨询），那不是目标在推进；把它算成 running 会让实时卡片
 * 把「目标已暂停」显示成「目标进行中」。
 *
 * 返回的 `terminal` 表示调用方是否应该立即收口；`reason` 是已经翻好的人话，
 * 可以直接拼进结果里。
 *
 * @param view - `goals.get()` 的返回值；可能为 undefined。
 * @param agent - 与这个 view 对应的活 agent（保留形参以兼容调用方；状态只看 view）。
 * @returns `{ status, terminal, reason }`。
 */
export function classifyGoal(view, agent) {
  if (view === undefined || view === null) {
    return { status: 'cleared', terminal: true, reason: '' };
  }
  const phase = typeof view.phase === 'string' ? view.phase : '';
  if (phase === 'complete') {
    return { status: 'complete', terminal: true, reason: '' };
  }
  if (phase === 'paused') {
    return { status: 'paused', terminal: true, reason: '' };
  }
  if (phase === 'blocked') {
    const blocked = view.blockedReason;
    let reason = '';
    if (blocked !== undefined && blocked !== null) {
      if (typeof blocked.message === 'string' && blocked.message !== '') reason = blocked.message;
      else if (typeof blocked.code === 'string') reason = blocked.code;
    }
    return { status: 'blocked', terminal: true, reason };
  }
  if (phase === 'active') {
    /*
     * 明确 disarmed 就是暂停态（不论 agent 是否正在跑普通回合）。
     * 只有 activation 缺失时才落到 running —— 旧版目标服务/测试替身没有这个字段，
     * 读不到就不该猜「停了」；真实 DSH 的 view 一定带 activation。
     */
    if (view.activation === 'disarmed') {
      return { status: 'paused', terminal: true, reason: RESTART_STOPPED_REASON };
    }
    return { status: 'running', terminal: false, reason: '' };
  }
  return {
    status: phase === '' ? 'unknown' : phase,
    terminal: true,
    reason: '',
  };
}

/**
 * 取当前会话的活 agent。
 *
 * 派单时拿到的 agent 引用可能已经因为重启/重载失效，而 goal 服务要求 agent 必须是
 * 注册表里的活实例（`assertLive`）。所以读 goal 之前先按 session id 换一次，
 * 换不到才退回原引用 —— 让 goal 服务自己给出「不是活实例」的错误。
 *
 * @param ctx - 宿主上下文。
 * @param agent - 手里持有的 agent 引用。
 * @returns 注册表里的活 agent，或原引用。
 */
export function liveAgent(ctx, agent) {
  const sessionId = agent?.session?.id ?? agent?.id;
  if (typeof sessionId === 'string' && sessionId !== '') {
    const registry = ctx.get('agents');
    if (registry !== undefined && registry !== null && typeof registry.get === 'function') {
      try {
        const candidate = registry.get(sessionId);
        if (candidate !== undefined && candidate !== null && candidate.session !== undefined) {
          return candidate;
        }
      } catch {
        /* 读注册表失败就退回原引用；真正读 goal 时还会有一次明确的错误 */
      }
    }
  }
  return agent;
}
