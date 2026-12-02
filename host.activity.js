/**
 * 画布右侧「活动流」：最近发生了什么（派单 / 完成 / 受阻 / 待审核 / 纠正 / 停止）。
 *
 * ## 为什么放 Host
 *
 * 这些事有的发生在后台（目标在别的会话里完成、后台监视结算），浏览器不在场就看不到；
 * 只有 Host 知道「谁派给谁、结果如何」。客户端只是把 Host 记下的流水取过来显示。
 *
 * ## 形态
 *
 * 一条事件：`{ seq, kind, source, target, at, detail? }`。
 *   - `kind`：`dispatch` / `consult` / `active` / `complete` / `blocked` / `paused` /
 *     `interrupted` / `review` / `corrected` / `stopped` / `unknown`；
 *   - `source`：发起方会话 id（没有时为 `''`）；
 *   - `target`：目标会话 id；
 *   - `detail`：可选的一句补充（受阻原因等）。
 *
 * 内存保留 200 条供轮询，落盘只留最近 50 条 —— 重启后右侧还能看到一段历史，
 * 又不至于让文件无限长。
 *
 * @module @local/dsh-split-workspaces/host-activity
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** 落盘保留条数。 */
export const ACTIVITY_KEEP = 50;

/** 内存保留条数（客户端按 since 增量取，留多一点避免刷新丢事件）。 */
export const ACTIVITY_MEMORY_KEEP = 200;

/** 允许的事件类型；写错时按 unknown 处理。 */
const KINDS = new Set([
  'dispatch',
  'consult',
  'active',
  'complete',
  'blocked',
  'paused',
  'interrupted',
  'review',
  'corrected',
  'stopped',
  'unknown',
]);

/** DSH 主目录。 */
function dshHome() {
  const home = process.env.DSH_HOME;
  return home === undefined || home === '' ? join(homedir(), '.dsh') : home;
}

/** 活动流的落盘位置。 */
function storePath() {
  return join(dshHome(), 'storages', 'pane_activity.json');
}

/**
 * 读回最近的活动。
 *
 * 读不懂就当作空：活动流是「顺手看一眼」的信息，坏了不该阻断插件加载。
 *
 * @returns `{ seq, events }`；`seq` 是最后一条的序号，客户端从这里继续取增量。
 */
export function loadActivity() {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(storePath(), 'utf8'));
  } catch {
    return { seq: 0, events: [] };
  }
  if (parsed === null || typeof parsed !== 'object' || parsed.version !== 1) return { seq: 0, events: [] };
  const events = [];
  for (const row of Array.isArray(parsed.events) ? parsed.events : []) {
    if (row === null || typeof row !== 'object') continue;
    if (!Number.isFinite(row.seq) || typeof row.target !== 'string') continue;
    events.push({
      seq: row.seq,
      kind: KINDS.has(row.kind) ? row.kind : 'unknown',
      source: typeof row.source === 'string' ? row.source : '',
      target: row.target,
      at: Number.isFinite(row.at) ? row.at : Date.now(),
      ...typeof row.detail === 'string' && row.detail !== '' ? { detail: row.detail } : {},
    });
  }
  events.sort((left, right) => left.seq - right.seq);
  const seq = events.length === 0 ? 0 : events[events.length - 1].seq;
  return { seq, events };
}

/**
 * 把最近 50 条写回磁盘（临时文件 + rename）。
 *
 * @param events - 内存里的活动数组（按 seq 升序）。
 * @returns 是否写成功。
 */
export function saveActivity(events) {
  const file = storePath();
  try {
    mkdirSync(dirname(file), { recursive: true });
    const keep = events.slice(-ACTIVITY_KEEP);
    const temp = file + '.tmp-' + process.pid;
    writeFileSync(temp, JSON.stringify({ version: 1, events: keep }, null, 2), 'utf8');
    renameSync(temp, file);
    return true;
  } catch {
    return false;
  }
}

/**
 * 追加一条活动，并维护 seq / 内存上限。
 *
 * @param state - `{ seq, events }`，会被就地修改。
 * @param kind - 事件类型。
 * @param source - 发起方会话 id（没有时传空串）。
 * @param target - 目标会话 id。
 * @param detail - 可选补充说明。
 * @returns 新事件。
 */
export function appendActivity(state, kind, source, target, detail) {
  state.seq += 1;
  const event = {
    seq: state.seq,
    kind: KINDS.has(kind) ? kind : 'unknown',
    source: typeof source === 'string' ? source : '',
    target: typeof target === 'string' ? target : '',
    at: Date.now(),
    ...typeof detail === 'string' && detail !== '' ? { detail } : {},
  };
  state.events.push(event);
  if (state.events.length > ACTIVITY_MEMORY_KEEP) {
    state.events.splice(0, state.events.length - ACTIVITY_MEMORY_KEEP);
  }
  return event;
}
