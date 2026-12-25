/**
 * 多工作区平铺 —— 「说话」状态的落盘与读回。
 *
 * 任务分派卡片上的小图标用来标记这个会话是否要在回答完成后自动打开显示窗口；
 * 默认闭嘴。状态按会话 id 记，创建即落盘，不依赖「保存画布」——用户在卡片上
 * 点一下开关就应该跨刷新、跨 Host 重启保留。
 *
 * 读写沿用目标记录那套：文件缺失 / JSON 损坏 / 版本或字段不对都按空集合处理，
 * 写盘走同目录临时文件 + rename 原子替换。
 *
 * @module @local/dsh-split-workspaces/host-talkers
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readJson, writeJsonAtomic } from './host.persist.js';

/** 状态文件版本；形状变了就升它，旧文件按空集合处理。 */
const TALKERS_VERSION = 1;

/** 当前 DSH 主目录。 */
function dshHome() {
  const home = process.env.DSH_HOME;
  return home === undefined || home === '' ? join(homedir(), '.dsh') : home;
}

/** 状态文件位置。 */
function talkersPath() {
  return join(dshHome(), 'storages', 'pane_dispatch_talkers.json');
}

/**
 * 读回全部处于「说话」状态的会话 id。
 *
 * @returns 去重后的会话 id 数组；文件缺失或损坏时为 []。
 */
export function loadTalkers() {
  const parsed = readJson(talkersPath(), null);
  if (parsed === null || typeof parsed !== 'object' || parsed.version !== TALKERS_VERSION) return [];
  const ids = [];
  const seen = new Set();
  for (const raw of Array.isArray(parsed.ids) ? parsed.ids : []) {
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (id === '' || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

/**
 * 覆盖写入「说话」状态。
 *
 * @param ids - 会话 id 数组或任意可迭代值。
 * @returns 是否写成功；失败不抛，由调用方转成界面提示。
 */
export function saveTalkers(ids) {
  const clean = [];
  const seen = new Set();
  for (const raw of Array.isArray(ids) ? ids : []) {
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (id === '' || seen.has(id)) continue;
    seen.add(id);
    clean.push(id);
  }
  return writeJsonAtomic(talkersPath(), { version: TALKERS_VERSION, ids: clean });
}
