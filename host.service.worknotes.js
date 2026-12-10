/**
 * 多工作区平铺 —— 卡片工作说明的内存账。
 *
 * 说明不属于某条箭头：同一个会话被多个 A 派单时，工作说明是会话自己的长期工作
 * 方式，所有 A 共享。落盘在 `storages/pane_work_notes.json`。
 *
 * 方法接收 `service`，由 `PaneDispatchService` 保留同名门面方法。
 *
 * @module @local/dsh-split-workspaces/host-service-worknotes
 */

import { WORK_NOTE_MAX_CHARS, saveWorkNotes } from './host.worknotes.js';

/** 取某个会话的工作说明记录。 */
export function workNoteOf(service, sessionId) {
  return typeof sessionId === 'string' && sessionId !== ''
    ? service.workNotes.get(sessionId)
    : undefined;
}

/** 注入后记录新的消息 / 提醒 id；没变化时不重复落盘。 */
export function recordWorkNoteMessage(service, sessionId, patch) {
  const record = workNoteOf(service, sessionId);
  if (record === undefined || patch === undefined || patch === null || typeof patch !== 'object') return;
  let changed = false;
  for (const key of ['messageId', 'reminderId']) {
    const value = patch[key];
    if (typeof value !== 'string') continue;
    if (record[key] === value) continue;
    record[key] = value;
    changed = true;
  }
  if (changed) saveWorkNotes(service.workNotes);
}

/** 读一批会话的工作说明。 */
export function readWorkNotes(service, request) {
  const requested = Array.isArray(request?.sessionIds)
    ? new Set(request.sessionIds.filter((id) => typeof id === 'string' && id !== ''))
    : null;
  const notes = {};
  for (const [sessionId, record] of service.workNotes) {
    if (requested !== null && !requested.has(sessionId)) continue;
    notes[sessionId] = record.text;
  }
  return { ok: true, notes };
}

/** 保存一张卡片的工作说明；保留旧 messageId 供下次注入替换。 */
export function setWorkNote(service, request) {
  const sessionId = typeof request?.sessionId === 'string' ? request.sessionId.trim() : '';
  if (sessionId === '') throw new Error('paneDispatch.setWorkNote 需要 sessionId');
  const raw = typeof request.text === 'string' ? request.text.trim() : '';
  const text = raw.slice(0, WORK_NOTE_MAX_CHARS);
  const existing = service.workNotes.get(sessionId);
  service.workNotes.set(sessionId, {
    text,
    messageId: existing === undefined ? '' : existing.messageId,
    reminderId: existing === undefined || typeof existing.reminderId !== 'string'
      ? ''
      : existing.reminderId,
    updatedAt: Date.now(),
  });
  saveWorkNotes(service.workNotes);
  return { ok: true, text };
}

/** 清空一张卡片的工作说明；记录保留到下次注入写占位。 */
export function removeWorkNote(service, request) {
  const sessionId = typeof request?.sessionId === 'string' ? request.sessionId.trim() : '';
  if (sessionId === '') throw new Error('paneDispatch.removeWorkNote 需要 sessionId');
  const existing = service.workNotes.get(sessionId);
  if (existing !== undefined) {
    service.workNotes.set(sessionId, {
      text: '',
      messageId: existing.messageId,
      updatedAt: Date.now(),
    });
    saveWorkNotes(service.workNotes);
  }
  return { ok: true };
}
