/**
 * 每张卡片自己的「工作说明」：持久化 + 每次模型请求前注入。
 *
 * ## 为什么不是 goal
 *
 * 顾问没有 goal：`consult_task` 故意不建 goal、不写 pending/reviews。工作说明是
 * 这个会话的**长期工作方式**，不是一次性任务目标，所以不能塞进 goal。
 *
 * ## 为什么用 user/message（而不是 developer/message）
 *
 * `developer/message` 是「工具增删」通道：两个 LLM 适配器都只把它的 text 块转成
 * **中转 system 消息**，是否真的进入请求取决于适配器/供应商；实测会话模型看不到
 * 内容。工作区指令（AGENTS.md）走的是另一条被验证过、模型一定看得到的通道：
 * `user/message` + `source.kind` 自定义 + `source.form: 'instructions'`。
 *
 * 这里照用那条通道：Web 端把它渲染成一条「注入/上下文」行（不是用户气泡），
 * 模型则在每次请求里把它当作用户消息之前的上下文。修改时用 `surfaceOp: replace`
 * 遮住旧节点、追加新节点，所以模型只会看到最新一版。
 *
 * 注入点选 `agent/pre-step`：每个回合开始前检查一次；文本没变就什么都不做，
 * 变了才替换。这样「每次模型请求都带上」成立，又不会每一步都往日志里追加。
 *
 * @module @local/dsh-split-workspaces/host-worknotes
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** 工作说明的字符上限。 */
export const WORK_NOTE_MAX_CHARS = 2000;

/** 清空时写入的占位文本：让模型知道旧说明已经失效，而不是继续遵守它。 */
const CLEARED_TEXT = '[工作说明已清空，之前的工作说明不再生效。]';

/** DSH 主目录。 */
function dshHome() {
  const home = process.env.DSH_HOME;
  return home === undefined || home === '' ? join(homedir(), '.dsh') : home;
}

/** 工作说明的落盘位置。 */
function storePath() {
  return join(dshHome(), 'storages', 'pane_work_notes.json');
}

/**
 * 读回工作说明。
 *
 * 和绑定表一样：文件缺失、JSON 坏了、版本对不上都当作空表。丢的是说明，不是会话；
 * 下一版界面重新输入即可，不该让插件加载失败。
 *
 * @returns `Map<sessionId, { text, messageId, updatedAt }>`。
 */
export function loadWorkNotes() {
  const notes = new Map();
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(storePath(), 'utf8'));
  } catch {
    return notes;
  }
  if (parsed === null || typeof parsed !== 'object' || parsed.version !== 1) return notes;
  const rows = parsed.notes;
  if (rows === null || typeof rows !== 'object') return notes;
  for (const [sessionId, row] of Object.entries(rows)) {
    if (typeof sessionId !== 'string' || sessionId === '') continue;
    if (row === null || typeof row !== 'object') continue;
    const text = typeof row.text === 'string' ? row.text.slice(0, WORK_NOTE_MAX_CHARS) : '';
    const messageId = typeof row.messageId === 'string' ? row.messageId : '';
    const updatedAt = Number.isFinite(row.updatedAt) ? row.updatedAt : 0;
    notes.set(sessionId, { text, messageId, updatedAt });
  }
  return notes;
}

/**
 * 把工作说明写回磁盘。
 *
 * 走「临时文件 + rename」原子替换；失败不抛，调用方是用户点保存，不该因此报错。
 *
 * @param notes - `Map<sessionId, { text, messageId, updatedAt }>`。
 * @returns 是否写成功。
 */
export function saveWorkNotes(notes) {
  const file = storePath();
  try {
    mkdirSync(dirname(file), { recursive: true });
    const rows = {};
    for (const [sessionId, row] of notes) {
      if (row === undefined || row === null) continue;
      rows[sessionId] = {
        text: typeof row.text === 'string' ? row.text : '',
        messageId: typeof row.messageId === 'string' ? row.messageId : '',
        updatedAt: Number.isFinite(row.updatedAt) ? row.updatedAt : 0,
      };
    }
    const temp = file + '.tmp-' + process.pid;
    writeFileSync(temp, JSON.stringify({ version: 1, notes: rows }, null, 2), 'utf8');
    renameSync(temp, file);
    return true;
  } catch {
    return false;
  }
}

/**
 * 把用户输入包装成模型能认出来的长期规则。
 *
 * @param text - 用户输入的工作说明。
 * @returns 写进 developer/message 的正文。
 */
export function formatWorkNote(text) {
  return [
    '[工作说明 · 长期规则]',
    '以下内容是这个会话的长期工作说明，不是本轮用户输入；每次回答都应遵守。',
    '如果它与用户当前指令冲突，以用户当前指令为准。',
    '',
    text,
  ].join('\n');
}

/** 从一条消息里拼出纯文本块。 */
function messageText(message) {
  const content = message?.content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue;
    if (block.type !== 'text' || typeof block.text !== 'string') continue;
    if (block.text.trim() === '') continue;
    parts.push(block.text);
  }
  return parts.join('\n').trim();
}

/**
 * 在会话当前 surface 里找这条工作说明节点。
 *
 * 只按 `data.message.id` 认领；不按文本匹配，避免用户把说明改回旧文本时误判。
 *
 * @param session - 目标会话。
 * @param messageId - 保存的工作说明消息 id。
 * @returns `{ seq, event }`，找不到时 null。
 */
function findWorkNoteNode(session, messageId) {
  if (typeof messageId !== 'string' || messageId === '') return null;
  const nodes = session?.surface?.nodes;
  if (!Array.isArray(nodes) || typeof session.eventAt !== 'function') return null;
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    try {
      const event = session.eventAt(nodes[index]);
      if (event === undefined || event === null) continue;
      /*
       * 兼容旧版本：早期把工作说明写成 `developer/message`。那个通道模型看不到，
       * 但节点还在 surface 里 —— 按 messageId 认出来后用 replace 换掉，
       * 避免升级后同一个 messageId 变成两条同时存在的说明。
       */
      if (event.type === 'user/message' && event.data?.id === messageId) {
        return { seq: nodes[index], event };
      }
      if (event.type === 'developer/message' && event.data?.message?.id === messageId) {
        return { seq: nodes[index], event };
      }
    } catch {
      /* 单条事件读不出来就继续往前找 */
    }
  }
  return null;
}

/**
 * 取一条 surface 节点的正文。
 *
 * `user/message` 的 data 就是消息本身，旧版 `developer/message` 的 data 是
 * `{ turn, step, message }`；两种形状都要能读，否则升级时会误判「文本变了」
 * 而多写一条节点。
 *
 * @param event - surface 节点事件。
 * @returns 纯文本正文。
 */
function nodeText(event) {
  return messageText(event?.data?.message ?? event?.data);
}

/**
 * 追加一条工作说明的 user/message；有旧节点时用 surface replace 遮住它。
 *
 * 数据形状与 `dsh-agent-instructions` 完全一致：`user/message` 的 data 就是消息
 * 本身，`source` 带自定义 kind 与 `form: 'instructions'`。这样：
 *   - `deriveMessages()` 一定包含它，模型每次请求都能看到；
 *   - Web 端按 source.kind 把它渲染成注入行，而不是用户气泡；
 *   - 用 replace 保证同一时刻只有一条生效的说明。
 *
 * @param session - 目标会话。
 * @param text - 消息正文。
 * @param replaceSeq - 要替换的旧节点 seq；null 表示追加。
 * @returns `{ messageId, seq }`。
 */
function appendWorkNote(session, text, replaceSeq) {
  const messageId = randomUUID();
  const message = {
    id: messageId,
    role: 'user',
    content: [{ type: 'text', text }],
    source: {
      kind: 'work-note',
      form: 'instructions',
    },
  };
  const intent = replaceSeq === null
    ? { surfaceOp: 'append' }
    : {
        surfaceOp: { op: 'replace', startSeq: replaceSeq, endSeq: replaceSeq },
        sourceEventSeqs: [replaceSeq],
      };
  const event = session.append('user/message', message, intent);
  return { messageId, seq: event.seq };
}

/**
 * 把一条工作说明同步到目标会话。
 *
 * 返回 null 表示无需改动；返回 `{ messageId }` 表示追加/替换了一条新消息，调用方
 * 应把新 id 存回工作说明记录。
 *
 * @param session - 目标会话。
 * @param record - `{ text, messageId }`。
 * @returns `{ messageId } | null`。
 */
export function applyWorkNote(session, record) {
  if (session === undefined || session === null || record === undefined || record === null) return null;
  const desired = typeof record.text === 'string' ? record.text.trim() : '';
  const found = findWorkNoteNode(session, record.messageId);
  if (desired === '') {
    /*
     * 清空：已经有一条旧说明时，用占位消息替换它，模型下一轮就知道旧规则失效；
     * 没有旧说明时什么都不用做。已经在占位状态时不重复替换。
     */
    if (found === null) return null;
    if (nodeText(found.event) === CLEARED_TEXT) return null;
    return appendWorkNote(session, CLEARED_TEXT, found.seq);
  }
  const formatted = formatWorkNote(desired);
  if (found !== null) {
    const current = nodeText(found.event);
    if (current === formatted) return null;
    return appendWorkNote(session, formatted, found.seq);
  }
  return appendWorkNote(session, formatted, null);
}

/**
 * 注册 `agent/pre-step` 注入点。
 *
 * 在 `next()` 之前同步追加/替换：pre-step 之后请求才会从 surface 派生消息，
 * 所以同一轮的请求就能看到最新说明。异常一律吞掉：工作说明坏了不能阻断会话。
 *
 * @param ctx - 宿主上下文。
 * @param service - 提供 `workNoteOf` / `recordWorkNoteMessage` 的服务。
 * @returns 取消订阅函数。
 */
export function installWorkNoteInjection(ctx, service) {
  return ctx.on('agent/pre-step', (payload, next) => {
    try {
      const session = payload?.agent?.session;
      const sessionId = session?.id;
      if (typeof sessionId === 'string' && sessionId !== '') {
        const record = service.workNoteOf(sessionId);
        if (record !== undefined && record !== null) {
          const applied = applyWorkNote(session, record);
          if (applied !== null) service.recordWorkNoteMessage(sessionId, applied.messageId);
        }
      }
    } catch {
      /* 工作说明注入失败不该阻断这一轮 */
    }
    return next();
  });
}