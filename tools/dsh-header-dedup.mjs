/**
 * DSH 会话日志「request/header 指针去重」补丁工具。
 *
 * ## 解决的问题
 *
 * DSH 把每次模型请求的完整 header（主要是 241 个工具的定义，约 343 KB）写进
 * `request/header` 事件。实测一个 58,082 条事件的会话里，1,809 条 header 只对应
 * **9 种**不同内容，重复率 99.5%（606.9 MB → 3 MB）。打开会话时这些内容会被
 * 逐条 `JSON.parse` 并常驻内存，导致打开慢、内存高。
 *
 * ## 补丁做了什么
 *
 * 在 `dsh-session-persistence-jsonl` 的扫描器里，对 `request/header` 行：
 *
 *   1. 用字节级括号匹配定位 `"header":{...}` 的区间（字符串感知，不解析 JSON）；
 *   2. 对这段原始字节算 SHA-256；
 *   3. 命中池 → 不解析这 343 KB，只解析剩余外壳，并把 `data.header` 指向池对象；
 *   4. 未命中 → 正常解析并登记。
 *
 * 结果：相同 header 在内存里只有一份，且重复部分完全跳过 JSON 解析。
 * **不修改磁盘上的会话文件格式**，只影响读取后的内存表示。
 *
 * ## 用法
 *
 * ```bash
 * node tools/dsh-header-dedup.mjs --check    # 看是否已打补丁
 * node tools/dsh-header-dedup.mjs --apply    # 打补丁（自动备份）
 * node tools/dsh-header-dedup.mjs --revert   # 从最近备份还原
 * ```
 *
 * 打完补丁需要重启 DSH 才生效。DSH 升级会覆盖安装目录，升级后重新执行 `--apply`。
 *
 * @module dsh-split-workspaces/tools/dsh-header-dedup
 */

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** 补丁标记：用于判断是否已经打过。 */
const MARKER = '[split-workspaces header-dedup]';

/** 供测试读取的标记。 */
const markerForTest = MARKER;

/** 目标包相对路径。 */
const RELATIVE = join(
  'node_modules', '@deepseek-ai', 'dsh-session-persistence-jsonl', 'lib', 'index.js',
);

/**
 * 找到全局安装的 DSH 包目录。
 *
 * 优先用 `DSH_PACKAGE_DIR`，否则用 `npm root -g` 推导；两者都没有就报错，
 * 不做猜测。
 *
 * @returns DSH 包目录的绝对路径。
 */
function resolveDshPackage() {
  const fromEnv = process.env.DSH_PACKAGE_DIR;
  if (typeof fromEnv === 'string' && fromEnv !== '') return fromEnv;
  let root;
  try {
    root = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim();
  } catch {
    throw new Error('找不到 npm 全局目录；请设置 DSH_PACKAGE_DIR 指向 @deepseek-ai/dsh 目录');
  }
  return join(root, '@deepseek-ai', 'dsh');
}

/** 目标文件绝对路径。 */
function targetFile(dshDir) {
  return join(dshDir, RELATIVE);
}

/**
 * 生成补丁后的文件内容。
 *
 * @param source - 原始文件内容。
 * @returns 打过补丁的内容。
 */
function patchSource(source) {
  if (source.includes(MARKER)) return source;

  const helper = `/**
* ${MARKER}
* 定位一行 JSON 里 "header":{...} 的字节区间（字符串感知的括号匹配）。
*
* 只对 request/header 生效：其他事件没有这个字段，直接返回 null。
* 返回 [start, end) —— start 指向 '{'，end 指向匹配的 '}' 之后。
*/
function findDedupHeaderSpan(row) {
\tif (row.indexOf('"request/header"') === -1) return null;
\tconst marker = Buffer.from('"header":{');
\tconst at = row.indexOf(marker);
\tif (at === -1) return null;
\tconst start = at + marker.length - 1;
\tlet depth = 0;
\tlet inString = false;
\tlet escaped = false;
\tfor (let index = start; index < row.length; index += 1) {
\t\tconst byte = row[index];
\t\tif (inString) {
\t\t\tif (escaped) { escaped = false; continue; }
\t\t\tif (byte === 92) { escaped = true; continue; }
\t\t\tif (byte === 34) inString = false;
\t\t\tcontinue;
\t\t}
\t\tif (byte === 34) { inString = true; continue; }
\t\tif (byte === 123) { depth += 1; continue; }
\t\tif (byte === 125) {
\t\t\tdepth -= 1;
\t\t\tif (depth === 0) return [start, index + 1];
\t\t}
\t}
\treturn null;
}
`;

  const anchor = 'var SessionLogScanner = class {';
  if (!source.includes(anchor)) throw new Error('找不到 SessionLogScanner，DSH 版本可能已变化');
  let patched = source.replace(anchor, helper + '\n' + anchor);

  const oldParse = `\t\tlet decoded;
\t\ttry {
\t\t\tdecoded = JSON.parse(line.toString("utf8"));
\t\t} catch {`;
  if (!patched.includes(oldParse)) throw new Error('找不到 consumeEventLine 的解析段，DSH 版本可能已变化');

  const newParse = `\t\t/* ${MARKER} 大块载荷指针去重：相同 header 只解析一次 */
\t\tlet decoded;
\t\tconst headerSpan = findDedupHeaderSpan(line);
\t\tconst headerDigest = headerSpan === null
\t\t\t? void 0
\t\t\t: createHash("sha256").update(line.subarray(headerSpan[0], headerSpan[1])).digest("base64");
\t\tif (headerDigest !== void 0 && this.headerPool !== void 0) {
\t\t\tconst pooled = this.headerPool.get(headerDigest);
\t\t\tif (pooled !== void 0) {
\t\t\t\ttry {
\t\t\t\t\tdecoded = JSON.parse(line.subarray(0, headerSpan[0]).toString("utf8") + "null" + line.subarray(headerSpan[1]).toString("utf8"));
\t\t\t\t\tdecoded.data.header = pooled;
\t\t\t\t} catch {
\t\t\t\t\tdecoded = void 0;
\t\t\t\t}
\t\t\t}
\t\t}
\t\tif (decoded === void 0) try {
\t\t\tdecoded = JSON.parse(line.toString("utf8"));
\t\t\tif (headerDigest !== void 0) {
\t\t\t\tif (this.headerPool === void 0) this.headerPool = /* @__PURE__ */ new Map();
\t\t\t\tthis.headerPool.set(headerDigest, decoded.data.header);
\t\t\t}
\t\t} catch {`;

  patched = patched.replace(oldParse, newParse);
  return patched;
}

/**
 * 还原补丁：从最近的备份恢复。
 *
 * @param file - 目标文件。
 * @returns 还原所用备份路径；没有备份时返回 null。
 */
function revertFromBackup(file) {
  const dir = dirname(file);
  const base = 'index.js.bak-';
  const backups = readdirSync(dir)
    .filter((name) => name.startsWith(base))
    .sort()
    .reverse();
  if (backups.length === 0) return null;
  const backup = join(dir, backups[0]);
  copyFileSync(backup, file);
  return backup;
}

/** 命令行入口。 */
function main() {
  const mode = process.argv[2] ?? '--check';
  const dshDir = resolveDshPackage();
  const file = targetFile(dshDir);
  if (!existsSync(file)) throw new Error('找不到目标文件：' + file);
  const source = readFileSync(file, 'utf8');
  const patched = source.includes(MARKER);

  if (mode === '--check') {
    console.log(JSON.stringify({ file, patched }, null, 2));
    return;
  }
  if (mode === '--revert') {
    const backup = revertFromBackup(file);
    console.log(backup === null ? '没有备份可还原' : '已还原自 ' + backup);
    return;
  }
  if (mode !== '--apply') throw new Error('用法：--check | --apply | --revert');
  if (patched) {
    console.log('已经打过补丁，无需重复处理');
    return;
  }
  const backup = file + '.bak-' + new Date().toISOString().replace(/[:.]/gu, '-');
  copyFileSync(file, backup);
  writeFileSync(file, patchSource(source), 'utf8');
  console.log('已打补丁，备份在 ' + backup);
}

const invokedDirectly = process.argv[1] !== undefined
  && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) main();

export { markerForTest, patchSource, resolveDshPackage };
