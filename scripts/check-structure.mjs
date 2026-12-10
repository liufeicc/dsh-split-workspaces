#!/usr/bin/env node
/**
 * 结构守卫：检查那些「靠人记性维护、漏了很难发现」的结构约束。
 *
 * 这个脚本守的不是业务行为（那是契约测试的事），而是**源码组织**：
 *
 *   1. `CHUNK_FILES` 与磁盘上的客户端代码块一一对应。
 *      漏列一个块 → 浏览器侧 `require.async` 404，整个面板可能白屏；
 *      多列一个不存在的文件 → 同样在加载阶段失败。
 *   2. `package.json` 的 `files` 包含全部源码。
 *      2026-10-26 踩过一次：新增 `client.skill.js` 却漏了清单，客户端半边整个
 *      加载失败，而离线测试全绿（测试直接从磁盘 import，不看 `files`）。
 *   3. 构建标记 `CLIENT_BUILD` 只在入口定义一次。
 *      两处手写就会出现「页面显示旧版本、实际代码是新版本」的漂移。
 *   4. 单文件行数不超过 800。
 *      超过的文件分两类：
 *        - `PENDING_SPLIT`：本轮重构计划内、还没拆完的文件，只提示不失败；
 *        - 其它：新增的超限文件，直接失败。
 *      这样守卫从加上那一天起就能拦住「又写了一个 900 行的文件」，而不必等
 *      全部历史债务清完才启用。
 *
 * 用法：node scripts/check-structure.mjs
 * 退出码：0 = 通过（可能有待拆提示）；1 = 有硬性不一致。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

/** 单文件行数上限；与项目规范一致。 */
const MAX_LINES = 800;

/**
 * 计划内、尚未拆完的文件。
 *
 * 第三轮拆分结束后应清空（`client.styles.js` 除外：它是纯 CSS 数据，没有逻辑，
 * 按职责拆成多个数组片段后仍是同一份样式表，行数不应作为它的约束）。
 */
const PENDING_SPLIT = new Set([]);

/** 纯数据文件：行数不设上限。 */
const DATA_ONLY = new Set(['client.styles.js']);

const failures = [];
const notes = [];

/** 读一行行数；末尾没有换行也算最后一行。 */
function lineCount(path) {
  const text = readFileSync(path, 'utf8');
  if (text === '') return 0;
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

// ── 1. CHUNK_FILES 与磁盘一一对应 ─────────────────────────────

const clientJs = readdirSync(root)
  .filter((name) => name.startsWith('client.') && name.endsWith('.js') && name !== 'client.js')
  .sort();
const entryText = readFileSync(join(root, 'client.js'), 'utf8');
const chunkMatch = entryText.match(/const CHUNK_FILES = \[([\s\S]*?)\n    \];/);
if (chunkMatch === null) {
  failures.push('client.js 里找不到 CHUNK_FILES 数组。');
} else {
  const declared = [...chunkMatch[1].matchAll(/'\.\/(client\.[^']+\.js)'/g)].map((match) => match[1]);
  const declaredSet = new Set(declared);
  const diskSet = new Set(clientJs);
  for (const name of declared) {
    if (diskSet.has(name) === false) failures.push('CHUNK_FILES 列了不存在的文件：' + name);
  }
  for (const name of clientJs) {
    if (declaredSet.has(name) === false) failures.push('磁盘上的代码块没写进 CHUNK_FILES：' + name);
  }
  if (new Set(declared).size !== declared.length) failures.push('CHUNK_FILES 里有重复项。');
  notes.push('代码块清单：' + declared.length + ' 个');
}

// ── 2. package.json files 覆盖全部源码 ────────────────────────

const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const declaredFiles = new Set(manifest.files ?? []);
const sourceFiles = readdirSync(root)
  .filter((name) => name === 'index.js' || name.startsWith('host.') || name.startsWith('client.'))
  .filter((name) => name.endsWith('.js'))
  .sort();
for (const name of sourceFiles) {
  if (declaredFiles.has(name) === false) failures.push('package.json files 漏了源码文件：' + name);
}
notes.push('package.json 源码清单：' + sourceFiles.length + ' 个');

// ── 3. 构建标记唯一 ──────────────────────────────────────────

const buildDefinitions = [];
for (const name of sourceFiles) {
  const text = readFileSync(join(root, name), 'utf8');
  const matches = [...text.matchAll(/const CLIENT_BUILD\s*=/g)];
  for (const match of matches) buildDefinitions.push({ file: name, index: match.index });
}
if (buildDefinitions.length === 0) {
  failures.push('找不到 CLIENT_BUILD 定义；客户端构建标记应当只有一份。');
} else if (buildDefinitions.length > 1) {
  failures.push('CLIENT_BUILD 定义了 ' + buildDefinitions.length + ' 次：'
    + buildDefinitions.map((item) => item.file).join(', '));
} else if (buildDefinitions[0].file !== 'client.js') {
  failures.push('CLIENT_BUILD 应当定义在入口 client.js，实际在 ' + buildDefinitions[0].file);
} else {
  const value = entryText.match(/const CLIENT_BUILD = '([^']+)'/);
  notes.push('构建标记：' + (value === null ? '未知' : value[1]));
}

// ── 4. 单文件行数 ───────────────────────────────────────────

/** 收集根目录源码、测试与脚本。 */
function collectFiles() {
  const found = [];
  for (const name of sourceFiles) found.push(name);
  for (const directory of ['test', 'scripts', 'tools']) {
    let names;
    try {
      names = readdirSync(join(root, directory));
    } catch {
      continue;
    }
    for (const name of names) {
      if (name.endsWith('.mjs') || name.endsWith('.js')) {
        found.push(directory + '/' + name);
      }
    }
  }
  return found;
}

const overLimit = [];
const pending = [];
for (const name of collectFiles()) {
  const path = join(root, name);
  if (statSync(path).isFile() === false) continue;
  const lines = lineCount(path);
  if (lines <= MAX_LINES) continue;
  if (DATA_ONLY.has(name)) continue;
  if (PENDING_SPLIT.has(name)) {
    pending.push(name + ' (' + lines + ')');
    continue;
  }
  overLimit.push(name + ' (' + lines + ')');
}
if (overLimit.length > 0) {
  failures.push('新增超限文件（>' + MAX_LINES + ' 行）：' + overLimit.join(', '));
}
if (pending.length > 0) {
  notes.push('待拆文件 ' + pending.length + ' 个：');
}

// ── 输出 ───────────────────────────────────────────────────

console.log('结构检查');
for (const note of notes) console.log('  · ' + note);
for (const name of pending) console.log('  [待拆] ' + name);

if (failures.length > 0) {
  console.log('');
  for (const failure of failures) console.log('  [失败] ' + failure);
  console.log('');
  console.log('结构检查未通过（' + failures.length + ' 项）。');
  process.exit(1);
}

console.log('');
console.log('结构检查通过。');
