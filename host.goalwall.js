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
 *         { id, text, status, createdAt, updatedAt,
 *           owners: [{ id, label }],                               // 阶段负责人：可多个
 *           acceptance: { text, ownerId, ownerLabel, updatedAt },  // 验收负责人：每个阶段最多一个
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

/**
 * 阶段目标与执行目标共用的五种状态：
 *   - `todo`    未开始
 *   - `doing`   执行中
 *   - `done`    已完成
 *   - `settled` 已裁决（评审/验收通过，定案）
 *   - `closed`  已关闭（不做了 / 作废，与「未完成」区分）
 *
 * 常量名保留 `TASK_STATUSES`，因为工具层、旧测试和已有插件都按这个名字引用；
 * 新代码把它理解为两类目标共用的状态集合即可。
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
 * 把任意输入收成一个合法状态（阶段目标与执行目标共用）。
 *
 * @param value - 用户/客户端传来的状态。
 * @returns 五种状态之一，未知值退回「未开始」。
 */
function normalizeStatus(value) {
  return TASK_STATUSES.includes(value) ? value : 'todo';
}

/**
 * 空验收的默认值。
 *
 * 一个阶段目标始终带一个 acceptance 对象：没有验收时文本为空，
 * 这样界面和工具都不必到处判空。
 *
 * @returns 新的空验收对象。
 */
export function emptyAcceptance() {
  return { text: '', ownerId: '', ownerLabel: '', updatedAt: 0 };
}

/**
 * 规范化一个阶段的负责人列表。
 *
 * 新格式是 `owners: [{ id, label }]`，阶段可以指定多个负责人；旧数据和旧客户端
 * 只有 `ownerId` / `ownerLabel`（单个）。兼容规则：
 *   - `ownerId` 是字符串时按旧格式解释（含空串显式清空），忽略 `owners`；
 *   - 否则读取 `owners` 数组（按 id 去重，空 id 丢弃，label 截 120 字）。
 *
 * @param row - 磁盘或客户端给的阶段对象。
 * @returns 负责人数组（可能为空）。
 */
function normalizeOwners(row) {
  const source = row !== null && typeof row === 'object' ? row : {};
  const list = [];
  const seen = new Set();
  const add = (id, label) => {
    const cleanId = typeof id === 'string' ? id.trim() : '';
    if (cleanId === '' || seen.has(cleanId)) return;
    seen.add(cleanId);
    list.push({ id: cleanId, label: typeof label === 'string' ? label.slice(0, 120) : '' });
  };
  if (typeof source.ownerId === 'string') {
    add(source.ownerId, source.ownerLabel);
    return list;
  }
  if (Array.isArray(source.owners)) {
    for (const item of source.owners) {
      if (item === null || typeof item !== 'object') continue;
      add(item.id, item.label);
    }
  }
  return list;
}

/**
 * 规范化一个阶段目标的验收。
 *
 * 验收 = 一段「怎么验收这个阶段」的描述 + 一个负责人。文本为空表示尚未填写，
 * 负责人可以先指定；这里只清洗字段，不因为文本为空就丢掉整个验收对象。
 *
 * @param row - 磁盘或客户端给的验收对象。
 * @param now - 缺时间戳时用它补（空验收保持 0，避免无意义的「刚更新」）。
 * @returns 合法的验收对象。
 */
function normalizeAcceptance(row, now) {
  const source = row !== null && typeof row === 'object' ? row : {};
  const text = normalizeText(source.text);
  return {
    text,
    ownerId: typeof source.ownerId === 'string' ? source.ownerId.trim() : '',
    ownerLabel: typeof source.ownerLabel === 'string' ? source.ownerLabel.slice(0, 120) : '',
    updatedAt: Number.isFinite(source.updatedAt) ? source.updatedAt : (text === '' ? 0 : now),
  };
}

/**
 * 写入 / 修改一个阶段的验收正文（不修改入参阶段对象以外的数据）。
 *
 * 只替换验收描述：验收负责人（ownerId / ownerLabel）原样保留；`text` 传空串
 * 表示清空验收内容，不会删除阶段。工具层与界面层共用同一套规范化口径，
 * 避免两边各自 trim/清洗后行为不一致。
 *
 * @param phase - 阶段目标（就地修改）。
 * @param text - 新的验收描述（可为空串表示清空）。
 * @param now - 更新时间；省略时用当前时间。
 * @returns 更新后的验收对象；phase 不合法时返回 undefined。
 */
export function setAcceptance(phase, text, now) {
  if (phase === null || typeof phase !== 'object') return undefined;
  const previous = phase.acceptance !== null && typeof phase.acceptance === 'object' ? phase.acceptance : {};
  const stamp = Number.isFinite(now) ? now : Date.now();
  phase.acceptance = normalizeAcceptance({ ...previous, text, updatedAt: stamp }, stamp);
  return phase.acceptance;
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
    /*
     * 阶段状态：界面只读显示，由拥有权限的会话通过 goal_wall 工具写入。
     * 旧数据没有这个字段时按「未开始」处理，保证升级后读取不报错。
     */
    status: normalizeStatus(row.status),
    tasks,
    /*
     * 负责人：这个阶段由哪些会话来拆解和执行，可以指定多个。
     *
     * 空数组表示「还没指定」，此时任何会话都能往里加执行目标；一旦指定，
     * 只有这些负责人会话的 agent 能加 —— 避免多个 agent 往同一个阶段里乱塞条目。
     */
    owners: normalizeOwners(row),
    /* 验收是后加字段：旧数据没有时补一个空验收，保证升级后读取不报错。 */
    acceptance: normalizeAcceptance(row.acceptance, now),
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
  /*
   * `rev` 是「这棵树被写过几次」的版本号，用于并发写入的乐观校验。
   *
   * 整树覆盖写没有版本的话，两个写入方（面板里的用户、通过 goal_wall 干活的
   * 模型）会互相抹掉对方的改动，而且谁都不会收到错误。
   */
  return { total, phases, rev: Number.isFinite(source.rev) && source.rev > 0 ? Math.trunc(source.rev) : 0 };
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
  let ok = true;
  for (const [workspaceId, row] of Object.entries(source)) {
    if (typeof workspaceId !== 'string' || workspaceId === '') continue;
    const tree = normalizeGoalTree(row);
    /* 空树不落盘：写空就等于删除该工作区的文件。 */
    if (tree.total.text === '' && tree.phases.length === 0) continue;
    if (writeJsonAtomic(treePath(workspaceId), { version: 1, tree }) !== true) ok = false;
  }
  /*
   * **刻意不做「清理目录里多余文件」**。
   *
   * 早先这里会遍历目录、把所有不在 `keep` 里的 `.json` 删掉，本意是清理
   * 「删光目标后留下的空文件」，但代价太大：
   *
   *   - `loadGoalWall` 会跳过解析失败的文件（version 不对等），它们不在
   *     `service.goalWall` 里，于是下一次任何工作区保存时就被**永久删除** ——
   *     一个本来还能手工抢救的损坏文件，被一次无关的编辑抹掉了。
   *   - 目录里若有人放了别的 json（备份、导出），同样会被误删。
   *
   * 空文件由 `writeGoalWall` 显式调用 `removeGoalWall` 清理，精确到那一个
   * 工作区，不靠猜。
   */
  return ok;
}

/**
 * 只写**一个**工作区的目标墙。
 *
 * `saveGoalWall` 是「写全部」，它的布尔值混合了多个工作区的结果：B 写失败
 * 会让 A 的调用方以为 A 也没写成，于是回滚内存、磁盘却已经更新 —— 内存与
 * 磁盘不一致，重启后改动「复活」，重试又写成两条。
 *
 * @param workspaceId - 工作区 id。
 * @param tree - 目标树；空树表示删除该文件。
 * @returns 是否成功。
 */
export function saveGoalWallOne(workspaceId, tree) {
  if (typeof workspaceId !== 'string' || workspaceId === '') return false;
  const normalized = normalizeGoalTree(tree);
  if (normalized.total.text === '' && normalized.phases.length === 0) {
    return removeFile(treePath(workspaceId));
  }
  return writeJsonAtomic(treePath(workspaceId), { version: 1, tree: normalized });
}

/**
 * 删掉某个工作区的目标墙文件。
 *
 * 只在「这棵树立刻要变成空树」时由调用方显式调用 —— 不猜、不扫目录。
 *
 * @param workspaceId - 工作区 id。
 * @returns 是否真的删掉了。
 */
export function removeGoalWall(workspaceId) {
  if (typeof workspaceId !== 'string' || workspaceId === '') return false;
  return removeFile(treePath(workspaceId));
}

/**
 * 新建一个阶段目标。
 *
 * @param phases - 当前阶段数组（会被就地修改）。
 * @param text - 阶段正文。
 * @param acceptanceText - 可选：验收描述（怎么验收这个阶段）。为空或省略表示暂未填写。
 * @returns 新阶段；超过上限或正文为空时返回 undefined。
 */
export function addPhase(phases, text, acceptanceText) {
  if (!Array.isArray(phases) || phases.length >= MAX_PHASES) return undefined;
  const body = normalizeText(text);
  if (body === '') return undefined;
  const now = Date.now();
  const acceptance = emptyAcceptance();
  const acceptanceBody = normalizeText(acceptanceText);
  if (acceptanceBody !== '') {
    acceptance.text = acceptanceBody;
    acceptance.updatedAt = now;
  }
  const phase = {
    id: randomUUID(),
    text: body,
    status: 'todo',
    owners: [],
    acceptance,
    tasks: [],
    createdAt: now,
    updatedAt: now,
  };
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