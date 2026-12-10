/**
 * 多工作区平铺 —— 派单目标记录（空会话的「未命名目标」身份）。
 *
 * 目标是一个真实会话，只是额外多一条记录：空白会话默认不显示，带记录的空会话
 * 要在所有会话列表里显示成「未命名目标」。记录独立落盘（`pane_dispatch_targets.json`），
 * 创建即存在，不靠「保存画布」。
 *
 * 方法接收 `service`，由 `PaneDispatchService` 保留同名门面方法。
 *
 * @module @local/dsh-split-workspaces/host-service-targets
 */

import { saveTargets } from './host.targets.js';

/** 列出全部目标记录。 */
export function listTargets(service, request) {
  void request;
  return { targets: [...service.targets.values()] };
}

/** 登记一个目标；已存在时只更新工作区，保留创建时间。写盘失败回滚并抛错。 */
export function addTarget(service, request) {
  const id = typeof request?.sessionId === 'string' ? request.sessionId.trim() : '';
  const workspaceId = typeof request?.workspaceId === 'string' ? request.workspaceId.trim() : '';
  if (id === '' || workspaceId === '') {
    throw new Error('paneDispatch.addTarget: sessionId and workspaceId are required');
  }
  const existing = service.targets.get(id);
  const target = {
    id,
    workspaceId,
    createdAt: existing === undefined ? Date.now() : existing.createdAt,
  };
  service.targets.set(id, target);
  if (!saveTargets([...service.targets.values()])) {
    if (existing === undefined) service.targets.delete(id);
    else service.targets.set(id, existing);
    throw new Error('paneDispatch.addTarget: targets could not be saved');
  }
  return { ok: true, target };
}

/** 删除一个目标记录；只删记录不删会话。 */
export function removeTarget(service, request) {
  const id = typeof request?.sessionId === 'string' ? request.sessionId.trim() : '';
  if (id === '') return { ok: true, removed: false };
  const existing = service.targets.get(id);
  if (existing === undefined) return { ok: true, removed: false };
  service.targets.delete(id);
  if (!saveTargets([...service.targets.values()])) {
    service.targets.set(id, existing);
    throw new Error('paneDispatch.removeTarget: targets could not be saved');
  }
  return { ok: true, removed: true };
}
