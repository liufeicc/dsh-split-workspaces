/**
 * 修復舊版「工作說明」寫壞的會話日誌（啟動時自動執行一次）。
 *
 * ## 壞在哪
 *
 * 舊版把工作說明寫成 `developer/message`，資料裡帶 pre-step 的 `turn` / `step`。
 * 但 pre-step 發生在 `step/start` **之前**，這條事件因此落在 turn 內、step 之外；
 * 載入時 v4 關係校驗要求它「匹配一個打開的 turn 和 step」，於是整個會話打不開：
 *
 *   SessionFormatError: developer/message does not match an open turn and step
 *
 * ## 怎麼修
 *
 * 保留 seq / time / surfaceOp / sourceEventSeqs，只把这一行的 `type` + `data`
 * 換成新版寫法（`user/message` + `source.kind = 'work-note'`）。seq 仍然連續、
 * surface 鏈不變，不需要重排任何引用；改完之後模型也能真正看到說明。
 *
 * ## 另一種壞法：工作說明在系統頭之前
 *
 * 新會話在首個 `system/message` 之前先設了工作說明，會寫成
 * `user/message(work-note) → step/start → system/message`。v4 要求首個 surface
 * 節點是受保護的系統頭，重啟後就報 `system/message requires a protected first
 * surface head`。這種日誌不能簡單把工作說明往後搬：後續壓縮記錄的 shadowedSeqs
 * 會因此對不上。修法是在它前面補一個空的系統頭，只移動最初的 step/system 事件
 * 並重映射 seq 引用，歷史壓縮區間保持原樣。空系統頭不會出現在 deriveMessages()。
 *
 * ## 為什麼放在啟動時
 *
 * 會話日誌只有在沒被 Host 打開時才能安全改寫（改寫等於換一個新 inode，舊的寫入
 * 句柄會繼續往被替換掉的檔案追加）。插件在 `apply()` 階段跑，早於任何會話被載入，
 * 所以順序是安全的；同時用一個標記檔保證只掃一次。
 *
 * @module @local/dsh-split-workspaces/host-worknotes-repair
 */

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

/** 舊版工作說明正文裡的固定標記：只認這一類事件。 */
const MARKER = '[工作说明';

/** 新寫法使用的 source（與 host.worknotes.js 保持一致）。 */
const WORK_NOTE_SOURCE = Object.freeze({ kind: 'work-note', form: 'instructions' });

/**
 * 修复记录档的版本；改写规则时递增，让已经"扫过但没修到"的机器再跑一次。
 *
 * 1 -> 2：第一版把标记写成繁体「說明」，永远匹配不到简体正文，扫了 6 个文件却
 * 报了 0 条并写了标记；递增版本让这些机器重新扫一遍。
 * 3 -> 4：修复「首次工作说明先于系统提示写入」的会话——补一个空的受保护系统头、
 * 调整最初几步事件的顺序与 seq 引用，让历史压缩记录保持有效。
 */
const REPAIR_VERSION = 4;

/** DSH 主目錄。 */
function dshHome() {
  const home = process.env.DSH_HOME;
  return home === undefined || home === '' ? join(homedir(), '.dsh') : home;
}

/** 修復記錄檔：存在且版本一致時跳過掃描。 */
function markerPath() {
  return join(dshHome(), 'storages', 'pane_work_notes_repair.json');
}

/**
 * 這條事件是不是舊版寫入的工作說明。
 *
 * @param event - 解析後的事件。
 * @returns 是就返回 true。
 */
function isLegacyWorkNote(event) {
  if (event === null || typeof event !== 'object') return false;
  if (event.type !== 'developer/message') return false;
  const content = event.data?.message?.content;
  if (!Array.isArray(content)) return false;
  return content.some((block) => block !== null
    && typeof block === 'object'
    && block.type === 'text'
    && typeof block.text === 'string'
    && block.text.includes(MARKER));
}

/**
 * 这条事件是不是**已经改写过**的工作说明（新写法）。
 *
 * 用来判断这份日志还需要不需要重新打包：第 2 版把整份文件压成了**一个** zstd 帧，
 * 而 DSH 要求**第一帧必须正好是一行 header**，否则整个会话被判为损坏、从会话列表里
 * 消失。第 3 版要重新分帧，所以已经改写过、但帧布局不对的文件也要重写一遍。
 *
 * @param event - 解析后的事件。
 * @returns 是就返回 true。
 */
function isConvertedWorkNote(event) {
  if (event === null || typeof event !== 'object') return false;
  if (event.type !== 'user/message') return false;
  if (event.data?.source?.kind !== 'work-note') return false;
  const content = event.data?.content;
  if (!Array.isArray(content)) return false;
  return content.some((block) => block !== null
    && typeof block === 'object'
    && block.type === 'text'
    && typeof block.text === 'string'
    && block.text.includes(MARKER));
}

/**
 * 找出「首个工作说明写在系统头之前」的会话日志。
 *
 * 工作说明是在 `agent/pre-step` 追加的，而 `step/start` 和首个 `system/message`
 * 在那之后才写入。新会话如果先设了工作说明，日志会变成：
 *
 *   user/message(work-note) → step/start → system/message
 *
 * 但 v4 要求首个 surface 节点是受保护的系统头；重启加载就会报
 * `system/message requires a protected first surface head`，并连带让历史中那些
 * 压缩记录（它们会遮住系统提示）也无法通过校验。
 *
 * 修法不是重排工作说明（那会让历史压缩记录的 shadowedSeqs 失效），而是给它
 * 前面补一个**空系统头**：
 *
 *   step/start → 空 system/message → user/message(work-note) → 原 system/message
 *
 * 空系统头不出现在 `deriveMessages()` 里，模型看到的上下文与修复前一致；
 * 它又不在任何旧压缩区间内，因此原来的压缩记录仍然成立。
 *
 * @param events - 不含 header 的日志事件数组。
 * @returns `{ workSeq, stepSeq, systemSeq }`，不需要修复时返回 null。
 */
export function findWorkNoteHeadIssue(events) {
  if (!Array.isArray(events)) return null;
  const firstSystem = events.find((event) => event?.type === 'system/message');
  if (firstSystem === undefined || !Number.isInteger(firstSystem.seq)) return null;
  if (firstSystem.surfaceOp !== 'append') return null;
  const leading = events.filter((event) => Number.isInteger(event?.seq)
    && event.seq < firstSystem.seq
    && event.surfaceOp !== undefined
    && event.surfaceOp !== null);
  if (leading.length !== 1) return null;
  const work = leading[0];
  if (work.type !== 'user/message'
    || work.surfaceOp !== 'append'
    || work.data?.source?.kind !== 'work-note') return null;
  const workSeq = firstSystem.seq - 2;
  if (work.seq !== workSeq) return null;
  const step = events.find((event) => event?.seq === firstSystem.seq - 1);
  if (step?.type !== 'step/start') return null;
  if (step.data?.turn !== firstSystem.data?.turn || step.data?.step !== firstSystem.data?.step) return null;
  return { workSeq, stepSeq: firstSystem.seq - 1, systemSeq: firstSystem.seq };
}

/**
 * 上面那种修复的 seq 映射。
 *
 * 旧顺序是 [工作说明 w, step/start s, 系统提示 y]；新顺序是
 * [step/start, 空系统头, 工作说明, 系统提示]。编号连续，所以插入一条事件后，
 * y 之后的全部事件向后挪一位；事件内部引用这些 seq 的字段也要一起改写。
 *
 * @param issue - `findWorkNoteHeadIssue()` 的结果。
 * @returns 旧 seq 到新 seq 的函数。
 */
function headSeqMap(issue) {
  const { workSeq, stepSeq, systemSeq } = issue;
  return (value) => {
    if (!Number.isInteger(value)) return value;
    if (value < workSeq) return value;
    if (value === stepSeq) return workSeq;
    if (value === workSeq) return workSeq + 2;
    if (value === systemSeq) return workSeq + 3;
    if (value > systemSeq) return value + 1;
    throw new Error(`工作说明头修复遇到未知 seq：${String(value)}`);
  };
}

/** 改写数组里的 session seq 引用；不是整数的值原样保留。 */
function headRemapArray(values, mapSeq) {
  return values.map((value) => (Number.isInteger(value) ? mapSeq(value) : value));
}

/**
 * 改写一条事件内部所有 session seq 引用。
 *
 * 只改有明确语义的字段，绝不动 `data.turn` / `data.step` / 流式 index 等
 * 与事件 seq 无关的小整数；踩错这些字段会把正常对话改坏。
 *
 * @param event - 旧事件。
 * @param mapSeq - 旧 seq 到新 seq 的映射。
 * @returns 新事件（不修改入参）。
 */
function headRemapEvent(event, mapSeq) {
  const next = { ...event, seq: mapSeq(event.seq) };
  if (event.surfaceOp !== null && typeof event.surfaceOp === 'object') {
    next.surfaceOp = { ...event.surfaceOp };
    for (const key of ['startSeq', 'endSeq']) {
      if (Number.isInteger(next.surfaceOp[key])) next.surfaceOp[key] = mapSeq(next.surfaceOp[key]);
    }
  }
  if (Array.isArray(event.sourceEventSeqs)) {
    next.sourceEventSeqs = headRemapArray(event.sourceEventSeqs, mapSeq);
  }
  if (event.data !== null && typeof event.data === 'object' && !Array.isArray(event.data)) {
    const data = { ...event.data };
    for (const key of ['shadowedSeqs', 'messageSeqs', 'sourceEventSeqs']) {
      if (Array.isArray(data[key])) data[key] = headRemapArray(data[key], mapSeq);
    }
    if (data.shadowedRange !== null && typeof data.shadowedRange === 'object') {
      const range = { ...data.shadowedRange };
      for (const key of ['start', 'end']) {
        if (Number.isInteger(range[key])) range[key] = mapSeq(range[key]);
      }
      data.shadowedRange = range;
    }
    for (const key of ['headerSeq', 'throughSeq', 'sourceEventSeq']) {
      if (Number.isInteger(data[key])) data[key] = mapSeq(data[key]);
    }
    /*
     * image/offload 把「哪条 surface 消息里的第几张图被卸载」记在
     * data.targets[].seq。它不是一个名字里带 Seq 的散列字段，最容易被漏掉；
     * 漏改后加载会在 ImageOffloadProjection 里报 target seq 不在当前 surface。
     */
    if (event.type === 'image/offload' && Array.isArray(data.targets)) {
      data.targets = data.targets.map((target) => (
        target !== null && typeof target === 'object' && Number.isInteger(target.seq)
          ? { ...target, seq: mapSeq(target.seq) }
          : target
      ));
    }
    next.data = data;
  }
  return next;
}

/**
 * 把「工作说明先于系统头」的日志事件改成合法 v4 顺序。
 *
 * @param events - 不含 header 的日志事件数组。
 * @param sessionId - 会话 id，用于生成可追踪的空系统消息 id。
 * @returns 新事件数组；不需要修复时返回 null。
 */
export function repairProtectedHeadEvents(events, sessionId) {
  const issue = findWorkNoteHeadIssue(events);
  if (issue === null) return null;
  const mapSeq = headSeqMap(issue);
  const step = events.find((event) => event?.seq === issue.stepSeq);
  if (step === undefined) throw new Error('工作说明头修复找不到初始 step/start');
  const next = events.map((event) => headRemapEvent(event, mapSeq));
  next.push({
    type: 'system/message',
    seq: issue.workSeq + 1,
    time: step.time,
    data: {
      turn: step.data.turn,
      step: step.data.step,
      message: {
        id: `work-note-head-${typeof sessionId === 'string' && sessionId !== '' ? sessionId : randomUUID()}`,
        role: 'system',
        content: [],
        source: { kind: 'system-prompt' },
      },
    },
    surfaceOp: 'append',
  });
  next.sort((left, right) => left.seq - right.seq);
  for (let index = 0; index < next.length; index += 1) {
    if (next[index].seq !== index) {
      throw new Error(`工作说明头修复后 seq 不连续：第 ${String(index)} 条是 ${String(next[index].seq)}`);
    }
  }
  return next;
}

/**
 * 把一條舊事件改寫成新寫法。
 *
 * @param event - 舊事件。
 * @returns 新事件（seq / time / surfaceOp / sourceEventSeqs 原樣保留）。
 */
function rewrite(event) {
  const message = event.data.message;
  return {
    ...event,
    type: 'user/message',
    data: {
      id: message.id,
      role: 'user',
      content: message.content,
      source: { ...WORK_NOTE_SOURCE },
    },
  };
}

/**
 * 解壓一份日誌為非空行。
 *
 * @param file - 日誌路徑。
 * @returns 行陣列。
 */
function readLines(file) {
  const text = execFileSync('zstdcat', [file], { maxBuffer: 512 * 1024 * 1024 }).toString('utf8');
  return text.split('\n').filter((line) => line.trim() !== '');
}

/**
 * 找出一個會話 id 對應的所有日誌檔。
 *
 * 會話目錄按工作區分組（`sessions/<workspace>/session-<id>/`），所以按 id 在
 * 一層子目錄裡找，不做深層遞歸 —— 掃描面越小，啟動時越安全。
 *
 * @param sessionId - 會話 id。
 * @returns 日誌檔路徑陣列。
 */
function logsOf(sessionId) {
  const root = join(dshHome(), 'sessions');
  const found = [];
  let workspaces;
  try {
    workspaces = readdirSync(root, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of workspaces) {
    if (!entry.isDirectory()) continue;
    const dir = join(root, entry.name, sessionId);
    let files;
    try {
      files = readdirSync(dir);
    } catch {
      continue;
    }
    for (const file of files) {
      if (/^session\.v\d+\.jsonl\.zstd$/.test(file)) found.push(join(dir, file));
    }
  }
  return found;
}

/**
 * 读一份 zstd 文件有几帧。
 *
 * 用来判断「已经改写过但帧布局不对」的文件要不要重新打包：第 2 版输出单帧，
 * 第 3 版要求「header 一帧 + 其余一帧」。已经是多帧的直接跳过，保证重复启动
 * 不会每次都重写一遍、把备份文件越堆越多。
 *
 * @param file - 日志路径。
 * @returns 帧数；读不出来时返回 0。
 */
function frameCount(file) {
  try {
    const text = execFileSync('zstd', ['-lv', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const match = /# Zstandard Frames:\s*(\d+)/.exec(text);
    return match === null ? 0 : Number(match[1]);
  } catch {
    return 0;
  }
}

/**
 * 改写一份日志：先迁移旧版事件，再处理系统头之前的工作说明，校验 seq 连续，
 * 最后原子替换并保留备份。
 *
 * @param file - 日志路径。
 * @returns 改写的记录数（0 表示不需要动）。
 */
function repairFile(file) {
  const lines = readLines(file);
  const records = lines.map((line) => JSON.parse(line));
  const header = records[0];
  const headerLine = lines[0];
  const sourceEvents = records.slice(1);
  let legacy = 0;
  let converted = 0;
  /*
   * 先把旧版 developer/message 改成 user/message。顺序很重要：改完之后可能正好
   * 暴露「工作说明在首个系统提示之前」的形态，后面的系统头修复会一并处理。
   */
  const rewritten = sourceEvents.map((event) => {
    const legacyEvent = isLegacyWorkNote(event);
    if (legacyEvent) legacy += 1;
    else if (isConvertedWorkNote(event)) converted += 1;
    return legacyEvent ? rewrite(event) : event;
  });
  let events = rewritten;
  let headRepaired = 0;
  if (header?.type === 'session' && header.version === 4) {
    const repaired = repairProtectedHeadEvents(rewritten, typeof header.id === 'string' ? header.id : '');
    if (repaired !== null) {
      events = repaired;
      headRepaired = 1;
    }
  }
  /*
   * 没有旧事件、也没有已改写事件：这份日志与工作说明无关，不动。
   * 有已改写事件时要看帧布局：第 2 版留下的是单帧文件（第一帧不是 header 一行），
   * DSH 会判成损坏；已经是多帧的说明第 3 版修过，跳过。
   */
  if (legacy === 0 && converted === 0 && headRepaired === 0) return 0;
  if (legacy === 0 && headRepaired === 0 && frameCount(file) !== 1) return 0;

  /*
   * seq 必须严格连续。旧写法修复不改 seq；系统头修复会重排 seq，所以统一在
   * 写盘前校验一次，真有偏差就抛错停下，而不是把坏文件覆盖回去。
   */
  let lastSeq = -1;
  for (const event of events) {
    if (typeof event.seq !== 'number') continue;
    if (event.seq !== lastSeq + 1) {
      throw new Error(`${file} 的 seq 不连续：${lastSeq} -> ${event.seq}`);
    }
    lastSeq = event.seq;
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  copyFileSync(file, file + '.bak-worknote-' + stamp);

  const tempDir = mkdtempSync(join(tmpdir(), 'worknote-repair-'));
  const plain = join(tempDir, basename(file).replace(/\.zstd$/, ''));
  const packed = plain + '.zstd';
  try {
    /*
     * DSH 的读取器要求**第一帧正好是一行 header**（`assertZstdHeaderFrame`），
     * 因为它的写入器每次 append 写一帧、header 自己单独一帧。整份文件压成一个帧
     * 会被判成「损坏」，会话直接从列表里消失。
     *
     * 所以这里拆成两帧：header 一帧、其余一帧。zstd 多帧拼接是合法的，DSH 的
     * `scanZstdFrames` 也按帧遍历，之后 Host 继续 append 的新帧接在后面即可。
     */
    const bodyText = events.map((event) => JSON.stringify(event) + '\n').join('');
    const headerPlain = join(tempDir, 'header.jsonl');
    const bodyPlain = join(tempDir, 'body.jsonl');
    writeFileSync(headerPlain, headerLine + '\n', 'utf8');
    writeFileSync(bodyPlain, bodyText, 'utf8');
    const headerFrame = headerPlain + '.zst';
    const bodyFrame = bodyPlain + '.zst';
    execFileSync('zstd', ['-q', '-f', '-o', headerFrame, headerPlain], { maxBuffer: 64 * 1024 * 1024 });
    execFileSync('zstd', ['-q', '-f', '-o', bodyFrame, bodyPlain], { maxBuffer: 64 * 1024 * 1024 });
    writeFileSync(packed, Buffer.concat([readFileSync(headerFrame), readFileSync(bodyFrame)]));
    /*
     * 先复制到同目录的临时名再 rename：rename 在同一文件系统内是原子的，
     * 进程中途被杀只会留下上一份完整日志。
     */
    const staged = file + '.tmp-' + process.pid;
    copyFileSync(packed, staged);
    renameSync(staged, file);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
  return legacy + converted + headRepaired;
}

/**
 * 掃描並修復所有「已設置工作說明」的會話日誌。
 *
 * 只掃這些會話：舊版的壞事件只可能由工作說明產生，掃全部 120+ 個會話純屬浪費。
 *
 * @param sessionIds - 已設置工作說明的會話 id。
 * @param logger - 可選的 Host logger。
 * @param options - `{ force?: boolean }`；手动修复时忽略标记档。
 * @returns `{ scanned, repaired, events }` 統計。
 */
export function repairLegacyWorkNoteLogs(sessionIds, logger, options = {}) {
  const marker = markerPath();
  const force = options?.force === true;
  try {
    if (!force && existsSync(marker)) {
      const record = JSON.parse(readFileSync(marker, 'utf8'));
      if (record?.version === REPAIR_VERSION) return { scanned: 0, repaired: 0, events: 0, skipped: true };
    }
  } catch {
    /* 讀不懂標記檔就當沒修過，重跑一次 */
  }

  let scanned = 0;
  let repaired = 0;
  let events = 0;
  let failures = 0;
  for (const sessionId of sessionIds) {
    for (const file of logsOf(sessionId)) {
      scanned += 1;
      try {
        const count = repairFile(file);
        if (count > 0) {
          repaired += 1;
          events += count;
          logger?.info?.('split-workspaces: 已修复工作说明日志 ' + file + '（' + String(count) + ' 条）');
        }
      } catch (error) {
        failures += 1;
        logger?.warn?.('split-workspaces: 修复 ' + file + ' 失败：' + (error?.message ?? error));
      }
    }
  }

  /*
   * 有檔案修復失敗時不寫標記：下次啟動會再試一次，避免一次權限/IO 抖動
   * 就把壞日誌永久留在那裡。
   */
  if (failures === 0) {
    try {
      mkdirSync(dirname(marker), { recursive: true });
      writeFileSync(marker, JSON.stringify({ version: REPAIR_VERSION, at: Date.now(), scanned, repaired, events }, null, 2), 'utf8');
    } catch {
      /* 標記寫不進去只會讓下次啟動再掃一遍，不影響正確性 */
    }
  }
  return { scanned, repaired, events, failures, skipped: false };
}
