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
 * 保留 seq / time / surfaceOp / sourceEventSeqs，只把這一行的 `type` + `data`
 * 換成新版寫法（`user/message` + `source.kind = 'work-note'`）。seq 仍然連續、
 * surface 鏈不變，不需要重排任何引用；改完之後模型也能真正看到說明。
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
 */
const REPAIR_VERSION = 3;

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
 * 改寫一份日誌：逐行替換、校驗 seq 連續、原子替換並保留備份。
 *
 * @param file - 日誌路徑。
 * @returns 改寫的事件數。
 */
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
 * 改写一份日志：逐行替换、校验 seq 连续、原子替换并保留备份。
 *
 * @param file - 日志路径。
 * @returns 改写的记录数（0 表示不需要动）。
 */
function repairFile(file) {
  const lines = readLines(file);
  const out = [];
  let legacy = 0;
  let converted = 0;
  let lastSeq = -1;
  for (const line of lines) {
    const event = JSON.parse(line);
    const next = isLegacyWorkNote(event) ? rewrite(event) : event;
    if (isLegacyWorkNote(event)) legacy += 1;
    else if (isConvertedWorkNote(event)) converted += 1;
    /*
     * seq 必須嚴格連續。改寫不改變任何 seq，但寫盤前校驗一次：
     * 真有問題就拋錯停下，而不是把壞檔案覆蓋回去。
     */
    if (typeof next.seq === 'number') {
      if (lastSeq >= 0 && next.seq !== lastSeq + 1) {
        throw new Error(`${file} 的 seq 不連續：${lastSeq} -> ${next.seq}`);
      }
      lastSeq = next.seq;
    }
    out.push(JSON.stringify(next));
  }
  /*
   * 没有旧事件、也没有已改写事件：这份日志与工作说明无关，不动。
   * 有已改写事件时要看帧布局：第 2 版留下的是单帧文件（第一帧不是 header 一行），
   * DSH 会判成损坏；已经是多帧的说明第 3 版修过，跳过。
   */
  if (legacy === 0 && converted === 0) return 0;
  if (legacy === 0 && frameCount(file) !== 1) return 0;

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
    const headerLine = out[0];
    const bodyText = out.slice(1).map((line) => line + '\n').join('');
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
     * 先複製到同目錄的臨時名再 rename：rename 在同一檔案系統內是原子的，
     * 進程中途被殺只會留下上一份完整日誌。
     */
    const staged = file + '.tmp-' + process.pid;
    copyFileSync(packed, staged);
    renameSync(staged, file);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
  return legacy + converted;
}

/**
 * 掃描並修復所有「已設置工作說明」的會話日誌。
 *
 * 只掃這些會話：舊版的壞事件只可能由工作說明產生，掃全部 120+ 個會話純屬浪費。
 *
 * @param sessionIds - 已設置工作說明的會話 id。
 * @param logger - 可選的 Host logger。
 * @returns `{ scanned, repaired, events }` 統計。
 */
export function repairLegacyWorkNoteLogs(sessionIds, logger) {
  const marker = markerPath();
  try {
    if (existsSync(marker)) {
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
          logger?.info?.('split-workspaces: 已修复旧版工作说明日志 ' + file + '（' + String(count) + ' 条）');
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
