/**
 * 画布右侧「便签墙」：所有工作区共享的一组便签。
 *
 * ## 为什么落在 Host
 *
 * 便签是用户写的项目规则/提醒（「先跟顾问对齐再改代码」这类），属于这个部署的
 * 事实，不是某个浏览器的偏好。和绑定表、布局一样存 Host，换浏览器、重启 DSH
 * 都还在。
 *
 * ## 数据形状
 *
 * `{ version: 1, notes: [{ id, text, color, createdAt, updatedAt }] }`
 *
 * 颜色只存一个枚举值，具体色值由客户端决定 —— Host 不需要知道 CSS。
 *
 * @module @local/dsh-split-workspaces/host-notes
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** 便签正文上限（与客户端输入框一致）。 */
export const NOTE_MAX_CHARS = 500;

/** 允许的颜色键；未知值退回黄色。 */
export const NOTE_COLORS = Object.freeze(['yellow', 'pink', 'blue', 'green']);

/** 单条便签的默认颜色。 */
const DEFAULT_COLOR = 'yellow';

/** DSH 主目录。 */
function dshHome() {
  const home = process.env.DSH_HOME;
  return home === undefined || home === '' ? join(homedir(), '.dsh') : home;
}

/** 便签墙的落盘位置。 */
function storePath() {
  return join(dshHome(), 'storages', 'pane_notes.json');
}

/**
 * 把任意输入收成一个合法颜色键。
 *
 * @param value - 用户/客户端传来的颜色。
 * @returns 枚举内的颜色键，或默认色。
 */
function normalizeColor(value) {
  return typeof value === 'string' && NOTE_COLORS.includes(value) ? value : DEFAULT_COLOR;
}

/**
 * 从磁盘读回便签。
 *
 * 读不懂（文件缺失、JSON 坏了、版本对不上）一律当作空墙：丢的是几张便签，
 * 不该让插件加载失败。
 *
 * @returns 便签数组（已校验形状）。
 */
export function loadNotes() {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(storePath(), 'utf8'));
  } catch {
    return [];
  }
  if (parsed === null || typeof parsed !== 'object' || parsed.version !== 1) return [];
  const notes = [];
  const seen = new Set();
  for (const row of Array.isArray(parsed.notes) ? parsed.notes : []) {
    if (row === null || typeof row !== 'object') continue;
    const id = typeof row.id === 'string' && row.id !== '' ? row.id : '';
    if (id === '' || seen.has(id)) continue;
    const text = typeof row.text === 'string' ? row.text.slice(0, NOTE_MAX_CHARS) : '';
    if (text.trim() === '') continue;
    seen.add(id);
    notes.push({
      id,
      text,
      color: normalizeColor(row.color),
      createdAt: Number.isFinite(row.createdAt) ? row.createdAt : Date.now(),
      updatedAt: Number.isFinite(row.updatedAt) ? row.updatedAt : Date.now(),
    });
  }
  return notes;
}

/**
 * 把便签写回磁盘（临时文件 + rename 原子替换）。
 *
 * @param notes - 便签数组。
 * @returns 是否写成功；失败不抛，界面上的改动仍然在内存里。
 */
export function saveNotes(notes) {
  const file = storePath();
  try {
    mkdirSync(dirname(file), { recursive: true });
    const temp = file + '.tmp-' + process.pid;
    writeFileSync(temp, JSON.stringify({ version: 1, notes }, null, 2), 'utf8');
    renameSync(temp, file);
    return true;
  } catch {
    return false;
  }
}

/**
 * 新建一张便签。
 *
 * @param notes - 当前便签数组（会被就地修改）。
 * @param request - `{ text, color? }`。
 * @returns 新便签。
 * @throws 正文为空时。
 */
export function addNote(notes, request) {
  const text = typeof request?.text === 'string' ? request.text.trim() : '';
  if (text === '') throw new Error('paneDispatch.addNote 需要非空 text');
  const now = Date.now();
  const note = {
    id: randomUUID(),
    text: text.slice(0, NOTE_MAX_CHARS),
    color: normalizeColor(request?.color),
    createdAt: now,
    updatedAt: now,
  };
  notes.push(note);
  return note;
}

/**
 * 修改一张便签的正文/颜色。
 *
 * @param notes - 当前便签数组。
 * @param request - `{ id, text?, color? }`。
 * @returns 修改后的便签。
 * @throws 找不到时。
 */
export function updateNote(notes, request) {
  const id = typeof request?.id === 'string' ? request.id : '';
  const note = notes.find((item) => item.id === id);
  if (note === undefined) throw new Error('paneDispatch.updateNote 找不到便签 ' + id);
  if (typeof request.text === 'string') {
    const text = request.text.trim();
    if (text === '') throw new Error('paneDispatch.updateNote 的 text 不能为空');
    note.text = text.slice(0, NOTE_MAX_CHARS);
  }
  if (request.color !== undefined) note.color = normalizeColor(request.color);
  note.updatedAt = Date.now();
  return note;
}

/**
 * 删除一张便签。
 *
 * @param notes - 当前便签数组（会被就地修改）。
 * @param request - `{ id }`。
 * @returns 被删掉的便签；不存在时 undefined。
 */
export function removeNote(notes, request) {
  const id = typeof request?.id === 'string' ? request.id : '';
  const index = notes.findIndex((item) => item.id === id);
  if (index < 0) return undefined;
  const [removed] = notes.splice(index, 1);
  return removed;
}
