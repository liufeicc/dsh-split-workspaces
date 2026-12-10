/**
 * 多工作区平铺 —— 目标访问的两个纯换算。
 *
 * 这两件事原先在 `host.redirect.js` 与 `host.control.js` 里各写了一遍，逐字相同。
 * 它们描述的是同一个事实：**目标视图（GoalView）→ 目标服务需要的 CAS 引用**。
 * 一旦目标服务的字段变化，两份副本只改一处就会让纠正在停、停止在跑。
 *
 * 放在独立模块里的另一个理由：这两个函数不依赖任何 Host 上下文，只做取值与兜底，
 * 因此可以被任何需要「读目标 / 拿引用」的模块复用，而不把 redirect/control 的
 * 业务语义带过去。
 *
 * @module @local/dsh-split-workspaces/host-goal-access
 */

/**
 * 读一次目标状态；读不到就当作「不知道」。
 *
 * 目标服务在两种情况会抛：目标不存在，或 agent 引用已经失效（会话被重载后，
 * 闭包里那个旧 agent 不再被注册表认可）。两种都对调用方等价：现在拿不到状态，
 * 不应该让整个工具调用炸掉，由调用方按「未知」处理。
 *
 * @param support - `goalSupport()` 的返回值，至少带 `goals.get`。
 * @param agent - 目标会话的活 agent。
 * @returns `GoalView`；读不到时是 `undefined`。
 */
export function readGoal(support, agent) {
  try {
    return support.goals.get(agent);
  } catch {
    return undefined;
  }
}

/**
 * 把目标视图压成 CAS 需要的 `{ id, revision }`。
 *
 * 目标服务的 `resume` / `disarm` / `pause` 都要求带 revision 做乐观并发控制；
 * 只传 id 会被拒绝。这里只做字段挑选，不校验 view 是否完整 —— 调用方在
 * `readGoal` 之后已经确认过它存在。
 *
 * @param view - `goals.get()` 的返回值。
 * @returns `{ id, revision }`。
 */
export function goalRefOf(view) {
  return { id: view.id, revision: view.revision };
}
