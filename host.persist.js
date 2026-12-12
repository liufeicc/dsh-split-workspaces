/**
 * 多工作区平铺 —— Host 侧 JSON 存储的公共读写。
 *
 * 绑定表、审核账、布局、便签、活动流、派单目标这六份存储都需要两件事：
 *   1. 文件缺失 / JSON 损坏 / 根不是对象时退回默认值，不能阻断插件加载；
 *   2. 用「同目录临时文件 + rename」做原子替换，进程中途被杀时保留上一份完整文件。
 *
 * 这段逻辑以前在每个文件里各写一遍，任何一处忘了清理临时文件或吞错方式不一致，
 * 都会留下难查的磁盘残留。集中到这里，行为只有一份。
 *
 * @module @local/dsh-split-workspaces/host-persist
 */
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * 读一个 JSON 对象文件。
 *
 * 文件缺失、不是合法 JSON、根不是普通对象时返回 fallback —— 存储损坏不该
 * 阻断插件加载。
 *
 * @param path - 文件绝对路径。
 * @param fallback - 读不到时返回的值。
 * @returns 解析出的对象或 fallback。
 */
export function readJson(path, fallback = null) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return fallback;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback;
  return parsed;
}

/**
 * 原子写 JSON：先把内容写进同目录临时文件，再 rename 覆盖目标。
 *
 * rename 在同一文件系统内是原子的，所以进程在写的中途被杀掉时，磁盘上保留的是
 * 上一份完整文件，而不是半截 JSON。数据量只有几百字节，不值得引入防抖。
 *
 * @param path - 目标文件绝对路径。
 * @param value - 要序列化的值。
 * @returns 是否写成功；失败不抛，由调用方转成界面提示。
 */
export function writeJsonAtomic(path, value) {
  return writeTextAtomic(path, JSON.stringify(value, null, 2));
}

/**
 * 原子写文本。
 *
 * 布局文件存的是紧凑 JSON（客户端还会先做一次体积检查），单独走这条，
 * 避免把已经序列化好的文本再 stringify 一遍。
 *
 * @param path - 目标文件绝对路径。
 * @param text - 完整文本。
 * @returns 是否写成功；失败不抛。
 */
export function writeTextAtomic(path, text) {
  try {
    mkdirSync(dirname(path), { recursive: true });
    const temp = path + '.tmp-' + process.pid;
    writeFileSync(temp, text, 'utf8');
    renameSync(temp, path);
    return true;
  } catch {
    return false;
  }
}

/**
 * 列出目录里的文件名；目录不存在时给空数组。
 *
 * @param dir - 目录绝对路径。
 * @returns 文件名数组（不含路径）。
 */
export function listFiles(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/**
 * 删除一个文件；不存在时静默成功。
 *
 * @param path - 文件绝对路径。
 * @returns 是否真的删掉了。
 */
export function removeFile(path) {
  try {
    rmSync(path, { force: true });
    return true;
  } catch {
    return false;
  }
}
