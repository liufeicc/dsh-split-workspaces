/**
 * 多工作区平铺 —— 目标墙（每个工作区一棵三级目标树）。
 *
 * 目标只活在客户端与 `storages/pane_goalwall.json`，不参与派单、不进模型上下文。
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
  saveGoalWall,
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
  if (Array.isArray(request?.phases) && request.phases.length > MAX_PHASES) {
    return { ok: false, reason: `阶段目标最多 ${MAX_PHASES} 个` };
  }
  const tree = normalizeGoalTree({ total: request?.total, phases: request?.phases });
  for (const phase of tree.phases) {
    if (phase.tasks.length > MAX_TASKS_PER_PHASE) {
      return { ok: false, reason: `单个阶段的执行目标最多 ${MAX_TASKS_PER_PHASE} 个` };
    }
  }
  if (tree.total.text === '' && tree.phases.length === 0) service.goalWall.delete(workspaceId);
  else service.goalWall.set(workspaceId, tree);
  saveGoalWall(Object.fromEntries(service.goalWall));
  return { ok: true, tree };
}

/**
 * 往某个工作区追加一个阶段目标。
 *
 * 只做「追加」这一个动作：客户端点「+ 添加阶段目标」时用，省一次整棵树回传；
 * 其余编辑（改名、删除、改执行目标状态）仍走 {@link writeGoalWall}。
 *
 * @param service - PaneDispatchService。
 * @param request - `{ workspaceId, text }`。
 * @returns `{ ok: true, tree }` 或 `{ ok: false, reason }`。
 */
export function addPhase(service, request) {
  const workspaceId = typeof request?.workspaceId === 'string' ? request.workspaceId.trim() : '';
  if (workspaceId === '') return { ok: false, reason: 'workspaceId 不能为空' };
  const current = service.goalWall.get(workspaceId) ?? normalizeGoalTree(undefined);
  const tree = normalizeGoalTree(current);
  const phase = addPhaseRow(tree.phases, request?.text);
  if (phase === undefined) {
    return { ok: false, reason: tree.phases.length >= MAX_PHASES ? `阶段目标最多 ${MAX_PHASES} 个` : '阶段目标内容不能为空' };
  }
  service.goalWall.set(workspaceId, tree);
  saveGoalWall(Object.fromEntries(service.goalWall));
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
  service.goalWall.set(workspaceId, tree);
  saveGoalWall(Object.fromEntries(service.goalWall));
  return { ok: true, tree };
}