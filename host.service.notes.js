/**
 * 多工作区平铺 —— 便签墙（所有工作区共享）。
 *
 * 便签只活在客户端与 `storages/pane_notes.json`，不参与派单、不进模型上下文。
 * 方法接收 `service`，由 `PaneDispatchService` 保留同名门面方法。
 *
 * @module @local/dsh-split-workspaces/host-service-notes
 */

import {
  addNote as addNoteRow,
  removeNote as removeNoteRow,
  saveNotes,
  updateNote as updateNoteRow,
} from './host.notes.js';

/** 读便签墙。 */
export function listNotes(service) {
  return { ok: true, notes: service.notes.map((note) => ({ ...note })) };
}

/** 新建便签。 */
export function createNote(service, request) {
  const note = addNoteRow(service.notes, request);
  saveNotes(service.notes);
  return { ok: true, note: { ...note } };
}

/** 修改便签。 */
export function patchNote(service, request) {
  const note = updateNoteRow(service.notes, request);
  saveNotes(service.notes);
  return { ok: true, note: { ...note } };
}

/** 删除便签。 */
export function deleteNote(service, request) {
  removeNoteRow(service.notes, request);
  saveNotes(service.notes);
  return { ok: true };
}
