/**
 * 多工作区平铺 —— 「多会话会议」的数据模型与落盘。
 *
 * ## 这个功能在做什么
 *
 * 用户选一个工作区、勾几个会话、写一个会议主题，然后让这些会话**依次发言**。
 * 核心约束有两条，都是用户明确要求的：
 *
 *   1. **开会前的记忆要带进来**：每个参会会话发言时，要用到它自己已有的历史；
 *   2. **开会的记忆不要写回去**：会议发言不能污染参会会话本身的历史。
 *
 * 这两条同时成立，靠的是 DSH 的 fork：
 *
 * ```
 *   原会话 A ──fork──> 副本 A'（完整复制 A 的历史）
 *                       ↓ 在副本里投递会议问题
 *                       ↓ 发言记录进会议，不进 A
 *                     会议结束 → 删除 A'
 * ```
 *
 * ## 数据形状
 *
 * ```
 * {
 *   id, workspaceId, topic,
 *   status: 'running' | 'paused' | 'summarizing' | 'done' | 'cancelled' | 'failed',
 *   round: 已完成几轮,
 *   participants: [{ sessionId, label, forkId }],   // forkId = 临时副本，会议结束删
 *   turns: [{ round, sessionId, label, text, status, at }],
 *   summary: { sessionId, label, text } | null,
 *   note: string,                                    // 失败原因等
 *   createdAt, finishedAt,
 * }
 * ```
 *
 * 存储位置：`storages/pane_meetings/<meetingId>.json`，一场会议一个文件。
 * 与会话内容本身无关 —— 会议记录只是「谁说了什么」的流水账。
 *
 * @module @local/dsh-split-workspaces/host.meeting
 */

import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { listFiles, readJson, removeFile, writeJsonAtomic } from './host.persist.js';

/** 会议主题长度上限。 */
export const MEETING_TOPIC_MAX_CHARS = 2000;

/** 单次发言长度上限（超了截断，避免一次发言把整场记录撑爆）。 */
export const MEETING_SPEAK_MAX_CHARS = 4000;

/** 一场会议最多几个参会会话。 */
export const MEETING_MAX_PARTICIPANTS = 8;

/** 单场会议最多保留多少条发言（轮次多时防止无限增长）。 */
export const MEETING_MAX_TURNS = 200;

/** 一场会议最多跑几轮（自动继续时的安全上限）。 */
export const MEETING_MAX_ROUNDS = 10;

/** 会议状态枚举。 */
/*
 * `idle` = 刚创建、用户还没开口。归一化只认这张表里的值，漏了它会让
 * 新建会议被降级成 `failed`（白名单外一律按失败处理）。
 */
export const MEETING_STATUSES = Object.freeze(['idle', 'running', 'paused', 'summarizing', 'done', 'cancelled', 'failed']);

/** DSH 主目录。 */
function dshHome() {
  const home = process.env.DSH_HOME;
  return home === undefined || home === '' ? join(homedir(), '.dsh') : home;
}

/** 会议记录的落盘目录。 */
function storeDir() {
  return join(dshHome(), 'storages', 'pane_meetings');
}

/**
 * 一场会议的文件路径。
 *
 * 文件名由会议 id 清洗得到：id 自己生成（uuid），这里仍过滤掉会越出目录的字符。
 *
 * @param meetingId - 会议 id。
 * @returns 文件绝对路径。
 */
function meetingPath(meetingId) {
  const safe = String(meetingId).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120);
  return join(storeDir(), safe + '.json');
}

/**
 * 把任意输入收成一段正文。
 *
 * @param value - 输入。
 * @param limit - 长度上限。
 * @returns 规范化后的文本。
 */
function clampText(value, limit) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, limit);
}

/**
 * 规范化一条发言。
 *
 * @param row - 磁盘/内存里的记录。
 * @returns 合法发言，或 undefined。
 */
function normalizeTurn(row) {
  if (row === null || typeof row !== 'object') return undefined;
  const text = typeof row.text === 'string' ? row.text : '';
  const sessionId = typeof row.sessionId === 'string' ? row.sessionId : '';
  if (sessionId === '' && text === '') return undefined;
  const status = row.status === 'timeout' || row.status === 'skipped' || row.status === 'error' ? row.status : 'ok';
  return {
    round: Number.isFinite(row.round) ? row.round : 1,
    /* `user` 是用户本人的插话；`agent` 是参会会话的发言。 */
    kind: row.kind === 'user' ? 'user' : 'agent',
    sessionId,
    label: typeof row.label === 'string' ? row.label.slice(0, 120) : sessionId,
    text: text.slice(0, MEETING_SPEAK_MAX_CHARS),
    status,
    at: Number.isFinite(row.at) ? row.at : 0,
  };
}

/**
 * 规范化一场会议。
 *
 * 读不懂的字段一律退回默认值：会议记录是「回看用」的资料，坏一条不该让整场
 * 记录打不开。
 *
 * @param row - 磁盘或调用方给的对象。
 * @returns 合法的会议记录。
 */
export function normalizeMeeting(row) {
  const source = row !== null && typeof row === 'object' ? row : {};
  const turns = [];
  for (const item of Array.isArray(source.turns) ? source.turns : []) {
    const turn = normalizeTurn(item);
    if (turn === undefined) continue;
    turns.push(turn);
    if (turns.length >= MEETING_MAX_TURNS) break;
  }
  const participants = [];
  for (const item of Array.isArray(source.participants) ? source.participants : []) {
    if (item === null || typeof item !== 'object') continue;
    const sessionId = typeof item.sessionId === 'string' ? item.sessionId : '';
    if (sessionId === '') continue;
    participants.push({
      sessionId,
      label: typeof item.label === 'string' && item.label !== '' ? item.label.slice(0, 120) : sessionId,
      /* forkId 是会议进行中才有的临时副本；记录里保留它便于排障。 */
      forkId: typeof item.forkId === 'string' ? item.forkId : '',
    });
    if (participants.length >= MEETING_MAX_PARTICIPANTS) break;
  }
  const status = MEETING_STATUSES.includes(source.status) ? source.status : 'failed';
  const summarySource = source.summary;
  const summary = summarySource !== null && typeof summarySource === 'object'
    ? {
        sessionId: typeof summarySource.sessionId === 'string' ? summarySource.sessionId : '',
        label: typeof summarySource.label === 'string' ? summarySource.label.slice(0, 120) : '',
        text: typeof summarySource.text === 'string' ? summarySource.text.slice(0, MEETING_SPEAK_MAX_CHARS) : '',
      }
    : null;
  return {
    id: typeof source.id === 'string' && source.id !== '' ? source.id : randomUUID(),
    workspaceId: typeof source.workspaceId === 'string' ? source.workspaceId : '',
    topic: clampText(source.topic, MEETING_TOPIC_MAX_CHARS),
    status,
    round: Number.isFinite(source.round) ? source.round : 0,
    participants,
    turns,
    summary,
    note: typeof source.note === 'string' ? source.note.slice(0, 500) : '',
    /* 自动继续：一轮结束不停下，直接开下一轮；到上限自动停。 */
    autoContinue: source.autoContinue === true,
    maxRounds: Number.isFinite(source.maxRounds) && source.maxRounds > 0
      ? Math.min(Math.trunc(source.maxRounds), MEETING_MAX_ROUNDS)
      : MEETING_MAX_ROUNDS,
    createdAt: Number.isFinite(source.createdAt) ? source.createdAt : Date.now(),
    /* 当前正在发言的会话 id（空串表示没人在跑），前端用它显示「正在思考」。 */
    speaking: typeof source.speaking === 'string' ? source.speaking : '',
    finishedAt: Number.isFinite(source.finishedAt) ? source.finishedAt : 0,
  };
}

/**
 * 新建一场会议。
 *
 * @param options.workspaceId - 工作区 id。
 * @param options.topic - 会议主题。
 * @param options.participants - `[{ sessionId, label }]`。
 * @returns 规范化后的会议记录（status 仍是 running，由执行引擎推进）。
 */
export function createMeeting(options) {
  return normalizeMeeting({
    id: randomUUID(),
    workspaceId: options?.workspaceId,
    topic: options?.topic,
    participants: options?.participants,
    /* 新建的会议先停在「未开始」：等用户开场发言之后才跑第一轮。 */
    status: 'idle',
    round: 0,
    turns: [],
    summary: null,
    note: '',
    autoContinue: options?.autoContinue === true,
    maxRounds: options?.maxRounds,
    createdAt: Date.now(),
    finishedAt: 0,
    speaking: '',
  });
}

/**
 * 读一场会议。
 *
 * @param meetingId - 会议 id。
 * @returns 会议记录，不存在时 undefined。
 */
export function loadMeeting(meetingId) {
  const parsed = readJson(meetingPath(meetingId), null);
  if (parsed === null || parsed.version !== 1) return undefined;
  const meeting = normalizeMeeting(parsed.meeting);
  return meeting.id === '' ? undefined : meeting;
}

/**
 * 写一场会议（整份覆盖）。
 *
 * @param meeting - 会议记录。
 * @returns 是否成功。
 */
export function saveMeeting(meeting) {
  const normalized = normalizeMeeting(meeting);
  if (typeof normalized.id !== 'string' || normalized.id === '') return false;
  return writeJsonAtomic(meetingPath(normalized.id), { version: 1, meeting: normalized });
}

/**
 * 读回某个工作区的会议历史（新的在前）。
 *
 * @param workspaceId - 工作区 id；省略时返回全部工作区的会议。
 * @param limit - 最多返回多少场。
 * @returns 会议记录数组。
 */
export function listMeetings(workspaceId, limit = 20) {
  const rows = [];
  for (const name of listFiles(storeDir())) {
    if (!name.endsWith('.json')) continue;
    const parsed = readJson(meetingPath(name.slice(0, -5)), null);
    if (parsed === null || parsed.version !== 1) continue;
    const meeting = normalizeMeeting(parsed.meeting);
    if (workspaceId !== undefined && workspaceId !== '' && meeting.workspaceId !== workspaceId) continue;
    rows.push(meeting);
  }
  rows.sort((left, right) => right.createdAt - left.createdAt);
  return rows.slice(0, limit);
}

/**
 * 删除一场会议记录。
 *
 * @param meetingId - 会议 id。
 * @returns 是否真的删掉了。
 */
export function removeMeeting(meetingId) {
  return removeFile(meetingPath(meetingId));
}