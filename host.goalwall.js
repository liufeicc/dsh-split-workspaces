/**
 * 画布右侧「目标墙」：每个工作区一棵三级目标树。
 *
 * ## 为什么落在 Host
 *
 * 目标是「这个工作区要做到什么」的事实记录，不是某个浏览器的视图偏好。
 * 与绑定表、便签、布局一样存 Host：换浏览器、重启 DSH 都还在。
 *
 * ## 数据形状
 *
 * ```
 * {
 *   version: 1,
 *   workspaces: {
 *     [workspaceId]: {
 *       total: { text, updatedAt },              // 总目标：每个工作区只有一个
 *       phases: [                                 // 阶段目标：≤ MAX_PHASES 个
 *         { id, text, createdAt, updatedAt,
 *           tasks: [{ id, text, status, createdAt, updatedAt }] }  // 执行目标：数量多
 *       ]
 *     }
 *   }
 * }
 * ```
 *
 * 数量约束来自实际使用：总目标恒为一个、阶段目标不会超过 30 个、执行目标很多。
 * 因此阶段目标设硬上限（超出直接拒绝），执行目标按阶段设一个宽松上限，避免
 * 一次误粘贴把文件撑爆。
 *
 * @module @local/dsh-split-workspaces/host-goals
 */

import { randomUUID } from 'node:crypto';
import { renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { listFiles, readJson, removeFile, writeJsonAtomic } from './host.persist.js';

/** 单个工作区最多多少个阶段目标。 */
export const MAX_PHASES = 30;

/** 单个阶段目标最多多少个执行目标。 */
export const MAX_TASKS_PER_PHASE = 500;

/**
 * 正文长度**提示**阈值。
 *
 * 这里刻意不是硬上限：目标是给人看的计划，写多少由用户决定 —— 早期版本用
 * `slice(0, 500)` 截断，用户存一段长文本再打开发现只剩一半，属于数据损坏。
 * 现在只在界面和工具回执里提示「有点长」，落盘原样保留。
 */
export const GOAL_TEXT_SOFT_LIMIT = 500;

/** 执行目标的三种状态。 */
/**
 * 执行目标的五种状态：
 *   - `todo`    未开始
 *   - `doing`   执行中
 *   - `done`    已完成
 *   - `settled` 已裁决（评审/验收通过，定案）
 *   - `closed`  已关闭（不做了 / 作废，与「未完成」区分）
 */
export const TASK_STATUSES = Object.freeze(['todo', 'doing', 'done', 'settled', 'closed']);

/** 空目标树的默认值（深拷贝用工厂，避免共享同一个对象）。 */
export function emptyGoalTree() {
  return {
    total: { text: '', updatedAt: 0 },
    phases: [],
  };
}

/** DSH 主目录。 */
function dshHome() {
  const home = process.env.DSH_HOME;
  return home === undefined || home === '' ? join(homedir(), '.dsh') : home;
}

/** 目标墙的落盘位置。 */
function storeDir() {
  return join(dshHome(), 'storages', 'pane_goalwall');
}

/** 旧版单文件位置，只用于一次性迁移。 */
function legacyPath() {
  return join(dshHome(), 'storages', 'pane_goalwall.json');
}

/**
 * 某个工作区的目标墙文件路径。
 *
 * 文件名由工作区 id 清洗得到：id 通常是 uuid，但这里仍过滤掉 `/`、`..` 这类
 * 会越出目录的字符 —— 这是唯一拼接目标墙路径的地方。
 *
 * @param workspaceId - 工作区 id。
 * @returns 文件绝对路径。
 */
function treePath(workspaceId) {
  const safe = String(workspaceId).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120);
  return join(storeDir(), safe + '.json');
}

/**
 * 取文件名（不含目录）。
 *
 * @param path - 文件绝对路径。
 * @returns 文件名。
 */
function baseName(path) {
  const index = path.lastIndexOf('/');
  return index < 0 ? path : path.slice(index + 1);
}

/**
 * 把任意输入收成一段合法正文。
 *
 * 去首尾空白、截断到上限；不是字符串时按空串处理。
 *
 * @param value - 用户输入。
 * @returns 规范化后的正文。
 */
function normalizeText(value) {
  if (typeof value !== 'string') return '';
  /* 只去首尾空白，不截断：内容长度由用户决定。 */
  return value.trim();
}

/**
 * 把任意输入收成一个合法状态。
 *
 * @param value - 用户/客户端传来的状态。
 * @returns 三种状态之一，未知值退回「未开始」。
 */
function normalizeStatus(value) {
  return TASK_STATUSES.includes(value) ? value : 'todo';
}

/**
 * 规范化一个执行目标。
 *
 * @param row - 磁盘或客户端给的对象。
 * @param now - 缺时间戳时用它补。
 * @returns 合法的执行目标，或 undefined（正文为空）。
 */
function normalizeTask(row, now) {
  if (row === null || typeof row !== 'object') return undefined;
  const text = normalizeText(row.text);
  if (text === '') return undefined;
  const id = typeof row.id === 'string' && row.id !== '' ? row.id : randomUUID();
  return {
    id,
    text,
    status: normalizeStatus(row.status),
    createdAt: Number.isFinite(row.createdAt) ? row.createdAt : now,
    updatedAt: Number.isFinite(row.updatedAt) ? row.updatedAt : now,
  };
}

/**
 * 规范化一个阶段目标。
 *
 * @param row - 磁盘或客户端给的对象。
 * @param now - 缺时间戳时用它补。
 * @returns 合法的阶段目标，或 undefined（正文为空）。
 */
function normalizePhase(row, now) {
  if (row === null || typeof row !== 'object') return undefined;
  const text = normalizeText(row.text);
  if (text === '') return undefined;
  const id = typeof row.id === 'string' && row.id !== '' ? row.id : randomUUID();
  const tasks = [];
  const seenTaskIds = new Set();
  for (const item of Array.isArray(row.tasks) ? row.tasks : []) {
    const task = normalizeTask(item, now);
    if (task === undefined || seenTaskIds.has(task.id)) continue;
    seenTaskIds.add(task.id);
    tasks.push(task);
    if (tasks.length >= MAX_TASKS_PER_PHASE) break;
  }
  return {
    id,
    text,
    tasks,
    /*
     * 负责人：这个阶段由哪个会话来拆解和执行。
     *
     * 空串表示「还没指定」，此时任何会话都能往里加执行目标；一旦指定，
     * 只有该会话的 agent 能加 —— 避免多个 agent 往同一个阶段里乱塞条目。
     */
    ownerId: typeof row.ownerId === 'string' ? row.ownerId.trim() : '',
    ownerLabel: typeof row.ownerLabel === 'string' ? row.ownerLabel.slice(0, 120) : '',
    createdAt: Number.isFinite(row.createdAt) ? row.createdAt : now,
    updatedAt: Number.isFinite(row.updatedAt) ? row.updatedAt : now,
  };
}

/**
 * 规范化一棵目标树。
 *
 * 阶段目标超过上限时**截断**而不是报错：目标是记录，读到一份超量数据时
 * 让插件继续可用，比因为一份脏数据整个面板打不开更合理。
 *
 * @param row - 磁盘或客户端给的对象。
 * @returns 合法的目标树（总目标 + 阶段数组）。
 */
export function normalizeGoalTree(row) {
  const now = Date.now();
  const source = row !== null && typeof row === 'object' ? row : {};
  const totalText = normalizeText(source.total?.text);
  const total = {
    text: totalText,
    updatedAt: Number.isFinite(source.total?.updatedAt) ? source.total.updatedAt : (totalText === '' ? 0 : now),
  };
  const phases = [];
  const seenPhaseIds = new Set();
  for (const item of Array.isArray(source.phases) ? source.phases : []) {
    const phase = normalizePhase(item, now);
    if (phase === undefined || seenPhaseIds.has(phase.id)) continue;
    seenPhaseIds.add(phase.id);
    phases.push(phase);
    if (phases.length >= MAX_PHASES) break;
  }
  return { total, phases };
}

/**
 * 读回全部工作区的目标树。
 *
 * 文件缺失 / JSON 损坏 / 版本对不上都当作空表：目标是记录，读不出来只应
 * 让面板显示为空，不该阻断插件加载。
 *
 * @returns `{ [workspaceId]: { total, phases } }`。
 */
export function loadGoalWall() {
  const workspaces = {};

  /*
   * 先处理旧版单文件：它把所有工作区混在一个 JSON 里。改成按工作区分文件后，
   * 一次性拆分出去，然后把旧文件改名留档（不直接删，出问题还能捞回来）。
   */
  const legacy = readJson(legacyPath(), null);
  if (legacy !== null && legacy.version === 1 && legacy.workspaces !== null && typeof legacy.workspaces === 'object') {
    for (const [workspaceId, row] of Object.entries(legacy.workspaces)) {
      if (typeof workspaceId !== 'string' || workspaceId === '') continue;
      const tree = normalizeGoalTree(row);
      if (tree.total.text === '' && tree.phases.length === 0) continue;
      workspaces[workspaceId] = tree;
      writeJsonAtomic(treePath(workspaceId), { version: 1, tree });
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    try {
      renameSync(legacyPath(), legacyPath() + '.migrated-' + stamp);
    } catch {
      /* 改名失败不影响已经拆分出来的数据 */
    }
  }

  /* 再读目录：一个工作区一个文件。 */
  for (const name of listFiles(storeDir())) {
    if (!name.endsWith('.json')) continue;
    const workspaceId = name.slice(0, -5);
    const parsed = readJson(treePath(workspaceId), null);
    if (parsed === null || parsed.version !== 1) continue;
    const tree = normalizeGoalTree(parsed.tree);
    if (tree.total.text === '' && tree.phases.length === 0) continue;
    workspaces[workspaceId] = tree;
  }
  return workspaces;
}

/**
 * 覆盖写入全部工作区的目标树。
 *
 * @param workspaces - `{ [workspaceId]: { total, phases } }`。
 * @returns 是否写成功；失败不抛，调用方负责提示。
 */
export function saveGoalWall(workspaces) {
  const source = workspaces !== null && typeof workspaces === 'object' ? workspaces : {};
  const keep = new Set();
  let ok = true;
  for (const [workspaceId, row] of Object.entries(source)) {
    if (typeof workspaceId !== 'string' || workspaceId === '') continue;
    const tree = normalizeGoalTree(row);
    /* 空树不落盘：写空就等于删除该工作区的文件。 */
    if (tree.total.text === '' && tree.phases.length === 0) continue;
    keep.add(baseName(treePath(workspaceId)));
    if (writeJsonAtomic(treePath(workspaceId), { version: 1, tree }) !== true) ok = false;
  }
  /*
   * 清掉已经不存在的条目：只写不删的话，删光目标的工作区会留下空文件，
   * 下次加载又冒出来。
   */
  for (const name of listFiles(storeDir())) {
    if (!name.endsWith('.json') || keep.has(name)) continue;
    removeFile(treePath(name.slice(0, -5)));
  }
  return ok;
}

/**
 * 新建一个阶段目标。
 *
 * @param phases - 当前阶段数组（会被就地修改）。
 * @param text - 阶段正文。
 * @returns 新阶段；超过上限或正文为空时返回 undefined。
 */
export function addPhase(phases, text) {
  if (!Array.isArray(phases) || phases.length >= MAX_PHASES) return undefined;
  const body = normalizeText(text);
  if (body === '') return undefined;
  const now = Date.now();
  const phase = { id: randomUUID(), text: body, tasks: [], createdAt: now, updatedAt: now };
  phases.push(phase);
  return phase;
}

/**
 * 新建一个执行目标。
 *
 * @param phase - 目标阶段。
 * @param text - 执行目标正文。
 * @returns 新执行目标；超过上限或正文为空时返回 undefined。
 */
export function addTask(phase, text) {
  if (phase === null || typeof phase !== 'object' || !Array.isArray(phase.tasks)) return undefined;
  if (phase.tasks.length >= MAX_TASKS_PER_PHASE) return undefined;
  const body = normalizeText(text);
  if (body === '') return undefined;
  const now = Date.now();
  const task = { id: randomUUID(), text: body, status: 'todo', createdAt: now, updatedAt: now };
  phase.tasks.push(task);
  phase.updatedAt = now;
  return task;
}