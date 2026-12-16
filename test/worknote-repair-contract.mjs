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

/*
 * 首个工作说明写在系统提示之前的日志：补空系统头，并把最初三条事件按
 * step/start → 空系统头 → 工作说明 → 原系统提示 的顺序重排；同时验证
 * 压缩/替换记录里的 seq 引用被同步改写。
 */
const headDir = join(home, 'sessions', '--demo--', 'session-head');
mkdirSync(headDir, { recursive: true });
const headFile = join(headDir, 'session.v4.jsonl.zstd');
const HEAD_HEADER = {
  type: 'session', version: 4, id: 'session-head',
  createdAt: 1796113000000, cwd: '/tmp', isSeeded: false, delegationDepth: 0,
};
const HEAD_EVENTS = [
  { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
  {
    type: 'user/message', seq: 1, time: 2, surfaceOp: 'append',
    data: {
      id: 'head-note', role: 'user',
      content: [{ type: 'text', text: '[工作说明 · 长期规则]\n头前规则' }],
      source: { kind: 'work-note', form: 'instructions' },
    },
  },
  { type: 'step/start', seq: 2, time: 3, data: { turn: 1, step: 1 } },
  {
    type: 'system/message', seq: 3, time: 4, surfaceOp: 'append',
    data: {
      turn: 1, step: 1,
      message: { id: 'head-sys', role: 'system', content: [], source: { kind: 'system-prompt' } },
    },
  },
  {
    type: 'user/message', seq: 4, time: 5, surfaceOp: 'append',
    data: {
      id: 'head-user', role: 'user',
      content: [{ type: 'text', text: '你好' }],
      source: { kind: 'user' },
    },
  },
  {
    type: 'compaction/summary', seq: 5, time: 6,
    data: {
      shadowedSeqs: [1, 3, 4],
      shadowedRange: { start: 1, end: 4 },
      messageSeqs: [4],
    },
  },
  {
    type: 'user/message', seq: 6, time: 7,
    surfaceOp: { op: 'replace', startSeq: 1, endSeq: 4 },
    sourceEventSeqs: [1, 3, 4],
    data: {
      id: 'head-replace', role: 'user',
      content: [{ type: 'text', text: '替换' }],
      source: { kind: 'compact-checkpoint' },
    },
  },
  {
    type: 'image/offload', seq: 7, time: 8,
    data: { targets: [{ seq: 4, imageIndexes: [0] }] },
  },
];
const headPlain = join(home, 'head.jsonl');
writeFileSync(headPlain, [HEAD_HEADER, ...HEAD_EVENTS].map((line) => JSON.stringify(line)).join('\n') + '\n', 'utf8');
execFileSync('zstd', ['-q', '-f', '-o', headFile, headPlain], { maxBuffer: 16 * 1024 * 1024 });
const headResult = repairLegacyWorkNoteLogs(['session-head'], {}, { force: true });
const headLines = execFileSync('zstdcat', [headFile], { maxBuffer: 16 * 1024 * 1024 })
  .toString('utf8').split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line));
const repairedHead = headLines.slice(1);
check('工作说明先于系统头时补出受保护的空系统头并重排',
  headResult.repaired === 1
    && repairedHead.length === HEAD_EVENTS.length + 1
    && repairedHead.every((event, index) => event.seq === index)
    && repairedHead[0].type === 'turn/start'
    && repairedHead[1].type === 'step/start'
    && repairedHead[2].type === 'system/message'
    && repairedHead[2].data.message.role === 'system'
    && repairedHead[2].data.message.content.length === 0
    && repairedHead[3].data.source?.kind === 'work-note'
    && repairedHead[4].data.message?.id === 'head-sys',
  JSON.stringify({ result: headResult, types: repairedHead.map((event) => event.type) }));
const refSummary = repairedHead.find((event) => event.type === 'compaction/summary');
const refReplace = repairedHead.find((event) => event.type === 'user/message' && event.data?.id === 'head-replace');
const refOffload = repairedHead.find((event) => event.type === 'image/offload');
check('重排后压缩和替换记录的 seq 引用同步改写',
  JSON.stringify(refSummary?.data?.shadowedSeqs) === JSON.stringify([3, 4, 5])
    && refSummary?.data?.shadowedRange?.start === 3
    && refSummary?.data?.shadowedRange?.end === 5
    && JSON.stringify(refSummary?.data?.messageSeqs) === JSON.stringify([5])
    && refReplace?.surfaceOp?.startSeq === 3
    && refReplace?.surfaceOp?.endSeq === 5
    && JSON.stringify(refReplace?.sourceEventSeqs) === JSON.stringify([3, 4, 5])
    && refOffload?.data?.targets?.[0]?.seq === 5,
  JSON.stringify({
    summary: refSummary?.data,
    replace: refReplace?.surfaceOp,
    sources: refReplace?.sourceEventSeqs,
    offload: refOffload?.data,
  }));
const headFrameInfo = execFileSync('zstd', ['-lv', headFile], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
check('系统头修复后仍然是两帧 zstd',
  /# Zstandard Frames:\s*2/.test(headFrameInfo),
  headFrameInfo.split('\n').filter((line) => line.includes('Frames')).join(' '));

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
