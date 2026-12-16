/**
 * 手动修复被旧版「工作说明」写坏的会话日志。
 *
 * 修复逻辑本身在 `host.worknotes.repair.js` 里（插件启动时也会自动跑一次）；
 * 这个脚本只是提供「先扫描、再决定是否改写」的人工入口，避免两套实现走偏。
 *
 * 能发现两类问题：
 *   - 旧版 `developer/message` 落在 step 之外；
 *   - 首次工作说明写在首个系统提示之前（补空系统头并重排初始 seq）。
 *
 * 用法：
 *   node scripts/repair-worknote-logs.mjs            # 只扫描并报告
 *   node scripts/repair-worknote-logs.mjs --apply    # 真的改写（原文件留 .bak-worknote-<时间戳>）
 *
 * 注意：改写前请先退出 DSH。插件启动时会自动修复，通常不需要手动跑这个脚本。
 *
 * @module @local/dsh-split-workspaces/scripts/repair-worknote-logs
 */

import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { findWorkNoteHeadIssue, repairLegacyWorkNoteLogs } from '../host.worknotes.repair.js';

/** 旧版正文标记：只认这一类事件。 */
const MARKER = '[工作说明';

/**
 * 扫描一个会话根目录，找出含工作说明日志问题的文件。
 *
 * @param root - `~/.dsh/sessions`。
 * @returns `Array<{ file: string, sessionId: string, legacy: number, head: boolean, total: number }>`。
 */
function scan(root) {
  const hits = [];
  let workspaces;
  try {
    workspaces = readdirSync(root, { withFileTypes: true });
  } catch {
    return hits;
  }
  for (const workspace of workspaces) {
    if (!workspace.isDirectory()) continue;
    const workspaceDir = join(root, workspace.name);
    let sessions;
    try {
      sessions = readdirSync(workspaceDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const session of sessions) {
      if (!session.isDirectory() || !session.name.startsWith('session-')) continue;
      const dir = join(workspaceDir, session.name);
      let files;
      try {
        files = readdirSync(dir);
      } catch {
        continue;
      }
      for (const name of files) {
        if (!/^session\.v\d+\.jsonl\.zstd$/.test(name)) continue;
        const file = join(dir, name);
        let text;
        try {
          text = execFileSync('zstdcat', [file], { maxBuffer: 512 * 1024 * 1024 }).toString('utf8');
        } catch {
          continue;
        }
        const lines = text.split('\n').filter((line) => line.trim() !== '');
        let legacy = 0;
        for (const line of lines) {
          if (!line.includes(MARKER)) continue;
          try {
            const event = JSON.parse(line);
            if (event.type === 'developer/message') legacy += 1;
          } catch {
            /* 坏行留给格式校验去报 */
          }
        }
        /*
         * 头部问题只看第一个 system/message 之前的事件；日志再大也不必解析全部。
         * 解析失败的坏行同样留给加载器报错，不在这里猜。
         */
        let head = false;
        const early = [];
        for (const line of lines) {
          let event;
          try {
            event = JSON.parse(line);
          } catch {
            continue;
          }
          early.push(event);
          if (event.type === 'system/message') break;
        }
        head = findWorkNoteHeadIssue(early) !== null;
        if (legacy > 0 || head) hits.push({ file, sessionId: session.name, legacy, head, total: lines.length });
      }
    }
  }
  return hits;
}

const root = join(process.env.DSH_HOME === undefined || process.env.DSH_HOME === '' ? join(homedir(), '.dsh') : process.env.DSH_HOME, 'sessions');
const hits = scan(root);
if (hits.length === 0) {
  console.log('没有发现工作说明日志问题。');
  process.exit(0);
}
console.log(`发现 ${hits.length} 个会话日志含工作说明问题：`);
for (const hit of hits) {
  console.log(`  ${hit.legacy} 条旧写法 / ${hit.head ? '系统头前有工作说明' : '无系统头问题'} / ${hit.total} 行  ${hit.file}`);
}
if (!process.argv.includes('--apply')) {
  console.log('\n这是只读扫描；加 --apply 才会改写。改写前请先退出 DSH。');
  process.exit(0);
}
const result = repairLegacyWorkNoteLogs([...new Set(hits.map((hit) => hit.sessionId))], console, { force: true });
console.log(`\n已扫描 ${result.scanned} 个文件，修复 ${result.repaired} 个（${result.events} 条事件）。`);
if (result.failures > 0) {
  console.log(`有 ${result.failures} 个文件修复失败，下次启动会重试；请查看上面的告警。`);
  process.exit(1);
}
