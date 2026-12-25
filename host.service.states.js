/**
 * 任务分派卡片实时状态：目标阶段 + 待审核计数。
 *
 * 从 host.service.js 拆出，避免主服务继续膨胀；`service` 提供 ctx、reviews、
 * bindings 等状态。一次调用内先建索引再做 O(1) 查询，避免每 1.5 秒轮询时
 * 对每个卡片重复扫描全部审核/绑定表。
 *
 * @module @local/dsh-split-workspaces/host-service-states
 */
import { classifyGoal } from './host.goal-state.js';

/**
 * @param service - PaneDispatchService 实例。
 * @param request - `{ sessionIds: string[] }`。
 * @returns `{ states: { [sessionId]: { goal, terminal, reviewOwned, reviewWaiting } } }`。
 */
export function readStates(service, request) {
    const raw = Array.isArray(request?.sessionIds) ? request.sessionIds : [];
    const ids = [];
    const seen = new Set();
    for (const id of raw) {
      if (typeof id !== 'string' || id === '' || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
      // 画布上的卡片数量有限；设个上限，避免一次远端调用被塞进整张会话表。
      if (ids.length >= 200) break;
    }
    const goals = service.ctx.get('goals');
    const agents = service.ctx.get('agents');
    /*
     * 先在这一次调用里建好索引，主循环只做 O(1) 查询：
     *   - 审核记录按发起方/目标各统计一次（不再对每个 id 扫全表）；
     *   - 绑定表建 target → owners 反向索引（不再每个 id 扫全部 owner）；
     *   - agent / goal / classifyGoal 按会话 id 惰性缓存（目标被多次引用时只查一次）。
     * 卡片状态 1.5 秒轮询一次，卡片多时这里的下降很明显。
     */
    const reviewOwnedCounts = new Map();
    const reviewWaitingCounts = new Map();
    for (const key of service.reviews.keys()) {
      const separator = key.indexOf('\u0000');
      if (separator < 0) continue;
      const ownerId = key.slice(0, separator);
      const targetId = key.slice(separator + 1);
      reviewOwnedCounts.set(ownerId, (reviewOwnedCounts.get(ownerId) ?? 0) + 1);
      reviewWaitingCounts.set(targetId, (reviewWaitingCounts.get(targetId) ?? 0) + 1);
    }
    const ownersByTarget = new Map();
    for (const [ownerId, targets] of service.bindings) {
      for (const target of targets) {
        const owners = ownersByTarget.get(target.id);
        if (owners === undefined) ownersByTarget.set(target.id, [ownerId]);
        else owners.push(ownerId);
      }
    }
    const agentOf = (id) => {
      try {
        return agents !== undefined && agents !== null && typeof agents.get === 'function'
          ? agents.get(id)
          : undefined;
      } catch {
        return undefined;
      }
    };
    const goalCache = new Map();
    const goalInfoOf = (id) => {
      const hit = goalCache.get(id);
      if (hit !== undefined) return hit;
      const agent = agentOf(id);
      let view;
      if (goals !== undefined && goals !== null && typeof goals.get === 'function') {
        try {
          view = goals.get(agent);
        } catch {
          view = undefined;
        }
      }
      const info = { goal: classifyGoal(view, agent) };
      goalCache.set(id, info);
      return info;
    };
    const states = {};
    for (const id of ids) {
      const goal = goalInfoOf(id).goal;
      let reviewOwned = reviewOwnedCounts.get(id) ?? 0;
      let reviewWaiting = reviewWaitingCounts.get(id) ?? 0;
      /*
       * 只读补账：审核记录只在「派单交付」或「派新任务前的审核闸」落盘，
       * 目标自己跑完（goal complete）时并不会主动写账。这里按同一套真相
       * （complete goal）补计数，但不写账 —— 写账仍然只发生在审核动作里。
       * 否则卡片上永远看不到「待审核」，直到下次派单。
       */
      if (goal.status === 'complete' && reviewWaiting === 0) {
        const owners = ownersByTarget.get(id);
        if (owners !== undefined && owners.some((ownerId) => ownerId !== id)) reviewWaiting += 1;
      }
      if (reviewOwned === 0) {
        const owned = service.bindings.get(id) ?? [];
        for (const target of owned) {
          if (service.reviews.has(id + '\u0000' + target.id)) continue;
          if (goalInfoOf(target.id).goal.status === 'complete') reviewOwned += 1;
        }
      }
      states[id] = {
        goal: goal.status,
        terminal: goal.terminal,
        reviewOwned,
        reviewWaiting,
      };
    }
    return { states };
}
