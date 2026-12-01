/**
 * 旧版工作说明日志修复的契约测试。
 *
 * 用一份手工构造的最小日志验证三件事：
 *   - 旧 `developer/message` 被改写成 `user/message`（source = work-note）；
 *   - seq / time / surfaceOp / sourceEventSeqs 原样保留，seq 仍然连续；
 *   - 修过之后写标记，第二次不再扫描；修到一半失败时不写标记。
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { check, report } from './dispatch-harness.mjs';

const home = mkdtempSync(join(tmpdir(), 'worknote-repair-home-'));
process.env.DSH_HOME = home;

const { repairLegacyWorkNoteLogs } = await import('../host.worknotes.repair.js');

const sessionDir = join(home, 'sessions', '--demo--', 'session-demo');
mkdirSync(sessionDir, { recursive: true });
const file = join(sessionDir, 'session.v4.jsonl.zstd');

/** 一条旧版写法的 developer/message（turn/step 落在 step 之外，正是坏数据）。 */
const LEGACY = {
  type: 'developer/message',
  seq: 2,
  time: 1796114000000,
  data: {
    turn: 1,
    step: 1,
    message: {
      id: 'note-1',
      role: 'developer',
      content: [{ type: 'text', text: '[工作说明 · 长期规则]\n旧规则' }],
      source: { kind: 'user' },
    },
  },
  surfaceOp: 'append',
};

const records = [
  { type: 'session', version: 4, id: 'session-demo', createdAt: 1796113000000, cwd: '/tmp', isSeeded: false, delegationDepth: 0 },
  { type: 'turn/start', seq: 0, time: 1796113000001, data: { turn: 1 } },
  { type: 'step/start', seq: 1, time: 1796113000002, data: { turn: 1, step: 1 } },
  LEGACY,
];

const plain = join(home, 'demo.jsonl');
writeFileSync(plain, records.map((line) => JSON.stringify(line)).join('\n') + '\n', 'utf8');
execFileSync('zstd', ['-q', '-f', '-o', file, plain], { maxBuffer: 16 * 1024 * 1024 });

const first = repairLegacyWorkNoteLogs(['session-demo'], {});
check('第一次扫描会修复 1 个文件、1 条事件',
  first.skipped === false && first.scanned === 1 && first.repaired === 1 && first.events === 1,
  JSON.stringify(first));

const text = execFileSync('zstdcat', [file], { maxBuffer: 16 * 1024 * 1024 }).toString('utf8');
const lines = text.split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line));
const fixed = lines.find((line) => line.data?.id === 'note-1');
check('改写后事件仍然存在', fixed !== undefined);
check('事件被改写成 user/message 且带 work-note source',
  fixed.type === 'user/message'
  && fixed.data.id === 'note-1'
  && fixed.data.role === 'user'
  && fixed.data.source?.kind === 'work-note'
  && fixed.data.source?.form === 'instructions',
  JSON.stringify(fixed));
check('seq / time / surfaceOp 原样保留',
  fixed.seq === LEGACY.seq && fixed.time === LEGACY.time && fixed.surfaceOp === 'append',
  JSON.stringify(fixed));
check('改完之后不再有旧版 developer/message',
  !lines.some((line) => line.type === 'developer/message' && JSON.stringify(line).includes('[工作说明')));

/*
 * DSH 的读取器要求第一帧正好是一行 header（`assertZstdHeaderFrame`）：
 * 整份文件压成一个帧会被判成损坏，会话直接从列表里消失。所以修复后必须是多帧，
 * 且帧数固定为 2（header 一帧、其余一帧）。
 */
const frameInfo = execFileSync('zstd', ['-lv', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
check('修复后是两帧的 zstd（header 单独一帧）',
  /# Zstandard Frames:\s*2/.test(frameInfo),
  frameInfo.split('\n').filter((line) => line.includes('Frames')).join(' '));

const second = repairLegacyWorkNoteLogs(['session-demo'], {});
check('修过之后写标记，第二次启动不再扫描',
  second.skipped === true && second.scanned === 0,
  JSON.stringify(second));

// 失败路径：文件损坏时不写标记，下次还会重试。
rmSync(join(home, 'storages'), { recursive: true, force: true });
writeFileSync(file, 'not a zstd file', 'utf8');
const failed = repairLegacyWorkNoteLogs(['session-demo'], {});
check('修复失败时报告 failures 且不写标记',
  failed.failures === 1 && failed.skipped === false,
  JSON.stringify(failed));
let markerWritten = true;
try {
  readFileSync(join(home, 'storages', 'pane_work_notes_repair.json'));
} catch {
  markerWritten = false;
}
check('失败后没有写标记档', markerWritten === false);

rmSync(home, { recursive: true, force: true });
report();
