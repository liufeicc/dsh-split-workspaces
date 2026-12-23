/**
 * 多工作区平铺 —— 目标墙（每个工作区一棵三级目标树）。
 *
 * 目标只活在客户端与 `storages/pane_goalwall/<workspaceId>.json`，
 * 不参与派单、不进模型上下文。
 * 方法接收 `service`，由 `PaneDispatchService` 保留同名门面方法。
 *
 * @module @local/dsh-split-workspaces/host-service-goals
 */

import {
  MAX_PHASES,
  MAX_TASKS_PER_PHASE,
  addPhase as addPhaseRow,
  addTask as addTaskRow,
  normalizeGoalTree,
  saveGoalWallOne,
} from './host.goalwall.js';

/**
 * 读全部工作区的目标树。
 *
 * 一次返回全部而不是按工作区查：目标树很小（阶段 ≤30、每阶段执行目标有限），
 * 客户端切换画布时不必再来回请求。
 *
 * @returns `{ ok: true, workspaces }`。
 */
export function readGoalWall(service) {
  const workspaces = {};
  for (const [workspaceId, tree] of service.goalWall) {
    workspaces[workspaceId] = normalizeGoalTree(tree);
  }
  return { ok: true, workspaces };
}

/**
 * 整体覆盖某个工作区的目标树。
 *
 * 客户端编辑完就整棵写回：目标树很小，逐字段打补丁只会让「并发编辑同一棵树」
 * 的合并规则变复杂，收益不值。
 *
 * @param service - PaneDispatchService。
 * @param request - `{ workspaceId, total?, phases? }`。
 * @returns `{ ok: true, tree }` 或 `{ ok: false, reason }`。
 */
export function writeGoalWall(service, request) {
  const workspaceId = typeof request?.workspaceId === 'string' ? request.workspaceId.trim() : '';
  if (workspaceId === '') return { ok: false, reason: 'workspaceId 不能为空' };
  const rawPhases = Array.isArray(request?.phases) ? request.phases : [];
  if (rawPhases.length > MAX_PHASES) {
    return { ok: false, reason: `阶段目标最多 ${MAX_PHASES} 个` };
  }
  /*
   * 必须在 normalize **之前**数：normalize 会把每个阶段的 tasks 截到上限，
   * 之后再检查 `tasks.length > MAX` 永远是 false（曾经的死代码）。
   */
  for (const phase of rawPhases) {
    const count = Array.isArray(phase?.tasks) ? phase.tasks.length : 0;
    if (count > MAX_TASKS_PER_PHASE) {
      return { ok: false, reason: `单个阶段的执行目标最多 ${MAX_TASKS_PER_PHASE} 个` };
    }
  }
  /*
   * 兼容旧客户端：阶段 status 是后加字段，旧客户端整树覆盖写时不带它。
   * 直接 normalize 会把已有阶段状态重置为 todo；这里按阶段 id 继承旧状态，
   * 只有新客户端显式传 status 时才采用新值。新阶段仍由 normalize 补 todo。
   */
  const currentTree = service.goalWall.get(workspaceId);
  const inheritedStatus = new Map(
    (currentTree?.phases ?? [])
      .filter((phase) => typeof phase?.id === 'string' && typeof phase?.status === 'string')
      .map((phase) => [phase.id, phase.status]),
  );
  /*
   * 验收同样是后加字段：旧客户端整树覆盖写时不带 acceptance，直接 normalize
   * 会把已有验收清空。与 status 一样，只有调用方显式带了 acceptance 字段
   * 才采用新值，否则按阶段 id 继承旧验收。
   */
  const inheritedAcceptance = new Map(
    (currentTree?.phases ?? [])
      .filter((phase) => typeof phase?.id === 'string'
        && phase?.acceptance !== null && typeof phase?.acceptance === 'object')
      .map((phase) => [phase.id, phase.acceptance]),
  );
  /*
   * 阶段负责人也改成可多个后，旧客户端整树覆盖写时可能只带旧字段
   * ownerId/ownerLabel（或两个都不带）。这里按阶段 id 继承已有 owners：
   * 新客户端显式带 owners（包括空数组）时采用新值；带旧 ownerId 时由
   * normalizePhase 按单个旧格式解释（覆盖写意图明确）；两个都不带时继承。
   */
  const inheritedOwners = new Map(
    (currentTree?.phases ?? [])
      .filter((phase) => typeof phase?.id === 'string')
      .map((phase) => {
        if (Array.isArray(phase?.owners)) return [phase.id, phase.owners];
        if (typeof phase?.ownerId === 'string' && phase.ownerId !== '') {
          return [phase.id, [{ id: phase.ownerId, label: typeof phase.ownerLabel === 'string' ? phase.ownerLabel : '' }]];
        }
        return [phase.id, []];
      }),
  );
  const phasesWithCompatFields = rawPhases.map((phase) => {
    if (phase === null || typeof phase !== 'object') return phase;
    let next = phase;
    if (next.status === undefined) {
      const previousStatus = typeof next.id === 'string' ? inheritedStatus.get(next.id) : undefined;
      if (previousStatus !== undefined) next = { ...next, status: previousStatus };
    }
    if (next.acceptance === undefined) {
      const previousAcceptance = typeof next.id === 'string' ? inheritedAcceptance.get(next.id) : undefined;
      if (previousAcceptance !== undefined) next = { ...next, acceptance: previousAcceptance };
    }
    if (next.owners === undefined && next.ownerId === undefined && next.ownerLabel === undefined) {
      const previousOwners = typeof next.id === 'string' ? inheritedOwners.get(next.id) : undefined;
      if (previousOwners !== undefined) next = { ...next, owners: previousOwners };
    }
    return next;
  });
  const tree = normalizeGoalTree({ total: request?.total, phases: phasesWithCompatFields });
  /*
   * 乐观并发校验：调用方带 `baseRev` 时必须与当前版本一致。
   *
   * 不带（旧客户端、脚本）就沿用覆盖写 —— 但会递增 rev，让带版本的客户端
   * 知道自己的快照过期了。
   */
  const currentRev = service.goalWall.get(workspaceId)?.rev ?? 0;
  const baseRev = Number.isFinite(request?.baseRev) ? Math.trunc(request.baseRev) : undefined;
  if (baseRev !== undefined && baseRev !== currentRev) {
    return {
      ok: false,
      conflict: true,
      reason: '目标墙已被其他写入方修改（当前版本 ' + String(currentRev) + '，你基于 ' + String(baseRev) + '）',
      tree: normalizeGoalTree(service.goalWall.get(workspaceId)),
    };
  }
  tree.rev = currentRev + 1;
  /*
   * 落盘结果必须影响返回值，否则界面会显示「已保存」而重启后数据消失。
   * 只写一个工作区：全库写的布尔值混合了别人的结果，会让本工作区被误判。
   */
  const previous = service.goalWall.get(workspaceId);
  if (tree.total.text === '' && tree.phases.length === 0) service.goalWall.delete(workspaceId);
  else service.goalWall.set(workspaceId, tree);
  if (!saveGoalWallOne(workspaceId, tree)) {
    /* 回滚内存，保持「失败就像没发生过」。 */
    if (previous === undefined) service.goalWall.delete(workspaceId);
    else service.goalWall.set(workspaceId, previous);
    return { ok: false, reason: '目标墙落盘失败' };
  }
  return { ok: true, tree };
}

/**
 * 往某个工作区追加一个阶段目标。
 *
 * 只做「追加」这一个动作：客户端点「+ 添加阶段目标」时用，省一次整棵树回传；
 * 其余编辑（改名、删除、改执行目标状态）仍走 {@link writeGoalWall}。
 *
 * @param service - PaneDispatchService。
 * @param request - `{ workspaceId, text, acceptance? }`；`acceptance` 是可选的验收描述。
 * @returns `{ ok: true, tree }` 或 `{ ok: false, reason }`。
 */
export function addPhase(service, request) {
  const workspaceId = typeof request?.workspaceId === 'string' ? request.workspaceId.trim() : '';
  if (workspaceId === '') return { ok: false, reason: 'workspaceId 不能为空' };
  const current = service.goalWall.get(workspaceId) ?? normalizeGoalTree(undefined);
  const tree = normalizeGoalTree(current);
  const phase = addPhaseRow(tree.phases, request?.text, request?.acceptance);
  if (phase === undefined) {
    return { ok: false, reason: tree.phases.length >= MAX_PHASES ? `阶段目标最多 ${MAX_PHASES} 个` : '阶段目标内容不能为空' };
  }
  /* 增量写同样推进版本：否则客户端还拿着旧 rev，下一次整树写会误判冲突。 */
  tree.rev = (service.goalWall.get(workspaceId)?.rev ?? 0) + 1;
  service.goalWall.set(workspaceId, tree);
  if (!saveGoalWallOne(workspaceId, tree)) {
    /* 回滚：不回滚的话界面重试一次就会多出一条。 */
    if (current === undefined) service.goalWall.delete(workspaceId);
    else service.goalWall.set(workspaceId, normalizeGoalTree(current));
    return { ok: false, reason: '目标墙落盘失败' };
  }
  return { ok: true, tree };
}

/**
 * 往某个阶段追加一个执行目标。
 *
 * @param service - PaneDispatchService。
 * @param request - `{ workspaceId, phaseId, text }`。
 * @returns `{ ok: true, tree }` 或 `{ ok: false, reason }`。
 */
export function addTask(service, request) {
  const workspaceId = typeof request?.workspaceId === 'string' ? request.workspaceId.trim() : '';
  const phaseId = typeof request?.phaseId === 'string' ? request.phaseId : '';
  if (workspaceId === '' || phaseId === '') return { ok: false, reason: 'workspaceId / phaseId 不能为空' };
  const current = service.goalWall.get(workspaceId);
  if (current === undefined) return { ok: false, reason: '这个工作区还没有目标树' };
  const tree = normalizeGoalTree(current);
  const phase = tree.phases.find((item) => item.id === phaseId);
  if (phase === undefined) return { ok: false, reason: '阶段目标不存在' };
  const task = addTaskRow(phase, request?.text);
  if (task === undefined) {
    return { ok: false, reason: phase.tasks.length >= MAX_TASKS_PER_PHASE ? '执行目标太多' : '执行目标内容不能为空' };
  }
  /* 增量写同样推进版本：否则客户端还拿着旧 rev，下一次整树写会误判冲突。 */
  tree.rev = (service.goalWall.get(workspaceId)?.rev ?? 0) + 1;
  service.goalWall.set(workspaceId, tree);
  if (!saveGoalWallOne(workspaceId, tree)) {
    /* 回滚：不回滚的话界面重试一次就会多出一条。 */
    service.goalWall.set(workspaceId, normalizeGoalTree(current));
    return { ok: false, reason: '目标墙落盘失败' };
  }
  return { ok: true, tree };
}