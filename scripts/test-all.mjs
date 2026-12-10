#!/usr/bin/env node
/**
 * 跑全部离线契约测试。
 *
 * 为什么需要这个脚本：README 里列了 20 多个 `node test/xxx.mjs`，靠人一条条复制
 * 既慢又容易漏。漏跑的测试等于没有 —— 尤其是拆文件、改注入签名这类重构，
 * 受影响的往往不是最近改的那个块，而是所有通过入口装载的测试。
 *
 * 跳过 `dispatch-restart-contract.mjs`：它要求一个真实运行的 `dsh` 进程，
 * 不属于「零依赖、秒级」这一组；需要时按 README 单独跑。
 *
 * 用法：
 *   node scripts/test-all.mjs            # 全部离线测试
 *   node scripts/test-all.mjs graph      # 只跑文件名包含 graph 的
 *
 * 退出码：全部通过 0，否则 1。
 */
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const filter = process.argv[2] ?? '';

/** 需要真实 Host 进程的测试，不放进这一组。 */
const SKIP = new Set(['dispatch-restart-contract.mjs']);

const files = readdirSync(join(root, 'test'))
  .filter((name) => name.endsWith('-contract.mjs'))
  .filter((name) => SKIP.has(name) === false)
  .filter((name) => filter === '' || name.includes(filter))
  .sort();

if (files.length === 0) {
  console.error('没有匹配的测试文件。');
  process.exit(1);
}

const failures = [];
const started = Date.now();

for (const name of files) {
  process.stdout.write(name.padEnd(42));
  const result = spawnSync(process.execPath, [join('test', name)], {
    cwd: root,
    encoding: 'utf8',
    timeout: 120000,
  });
  if (result.status === 0) {
    console.log('OK');
    continue;
  }
  console.log('FAIL');
  failures.push({ name, output: (result.stdout ?? '') + (result.stderr ?? '') });
}

const elapsed = ((Date.now() - started) / 1000).toFixed(1);
console.log('');
console.log('通过 ' + (files.length - failures.length) + ' / ' + files.length + '，耗时 ' + elapsed + 's');

if (failures.length > 0) {
  for (const failure of failures) {
    console.log('');
    console.log('===== ' + failure.name + ' =====');
    console.log(failure.output.trimEnd());
  }
  process.exit(1);
}
