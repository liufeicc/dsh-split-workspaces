/**
 * 多工作区平铺 —— 目标「完成 / 受阻」时主动叫醒空闲的 A。
 *
 * ## 它解决什么
 *
 * 派出去的任务结束后，结果只写在 `pending` 里等 A 来取。A 正在跑回合时，
 * `agent/turn-stopping` 的收尾提醒会把它拉回来收结果；但如果 **A 已经结束回合、
 * 处于空闲**，就没有任何东西叫醒它 —— 结果只能等用户下次开口。
 *
 * 这个模块补上这一半：B 的目标进入 `complete` 或 `blocked` 后，
 *   - A 空闲（`agent.status !== 'running'`）→ 用 `agent.followup()` 开一个新回合，
 *     告诉 A 哪个目标结束了、是完成还是受阻，让它回来 `dispatch_task` 收结果；
 *   - A 正在工作 → **不打断**，什么也不做；等 `agent/status` 转成 idle（或定时兜底
 *     扫到）时再检查 pending：结果还在就通知，已经被 A 取走就算了。
 *
 * ## 为什么只认这两种状态
 *
 * 用户明确划定的口径：只通知 `complete` 与 `blocked`。`paused`（含 Host 重启后的
 * 停止态）、`interrupted`（用户手停）、`cleared`、`unknown` 都不是「B 干完了 /
 * 卡住了」，不主动开回合 —— 它们要么是用户接管的，要么本来就需要 A 自己去看。
 *
 * ## 为什么用 pending 当队列，而不是单独记一份「待通知」
 *
 * `pending` 就是派单状态的真相：结果被 A 取走（`forget`）或箭头被撤掉时条目一起
 * 消失。通知要不要发、发给谁、是否已经发过，全都能从这一个对象上回答，不会出现
 * 「队列里还有一条，但结果早没了」的脏数据。
 *
 * ## 去重（避免叫醒风暴）
 *
 * 每条 pending 上的 `notified` 在成功投递后置 true，同一个结果只通知一次。
 * A 被叫醒后不理会、回合结束又回到 idle，也不会再次唤醒 —— 重复唤醒只会烧 token。
 * 新任务会重建 pending 条目，`notified` 自然归零，下一单仍会正常通知。
 *
 * @module @local/dsh-split-workspaces/host-terminal-notify
 */

import { noticeMessage } from './host.message.js';

/** 只通知这两种终态（用户明确要求：`paused` / `interrupted` 不算）。 */
const NOTIFY_STATUSES = new Set(['complete', 'blocked']);

/** 通知里最多带多少字的结论 / 原因摘要，避免把整篇交付结论灌进 A 的上下文。 */
const EXCERPT_MAX = 160;

/** 定时兜底的间隔（毫秒）；`agent/status` 事件才是主路径，这里防漏事件。 */
export const TERMINAL_NOTIFY_POLL_MS = 4000;

/**
 * 把一段文本压成一行摘要并截断。
 *
 * @param value - 原始文本（可能是结论、受阻原因或过程稿）。
 * @param max - 最多保留多少字符。
 * @returns 压平、去空白后的摘要；空内容返回空串。
 */
function excerptOf(value, max) {
  if (typeof value !== 'string') return '';
  const flat = value.replace(/\s+/g, ' ').trim();
  if (flat === '') return '';
  return flat.length > max ? flat.slice(0, max) + '…' : flat;
}

/**
 * 收集某个发起方手上「已经完成或受阻、还没通知过」的派单。
 *
 * 只从 `service.pending` 里找 —— 它只包含本插件派出去的单子；用户自己开的 goal
 * 不会出现在这里。绑定表里已经没有的目标（箭头被撤）也会被跳过。
 *
 * @param service - 绑定表服务（读 `pending` 与 `bindings`）。
 * @param ownerId - 发起方会话 id（A）。
 * @returns 通知条目数组，每项含
 *   `{ key, entry, targetId, label, status, excerpt }`。
 */
export function collectTerminalNotices(service, ownerId) {
  const list = [];
  if (service === undefined || service === null) return list;
  if (typeof ownerId !== 'string' || ownerId === '') return list;
  const bindings = service.bindings?.get(ownerId) ?? [];
  if (bindings.length === 0) return list;
  const byId = new Map(bindings.map((binding) => [binding.id, binding]));
  const prefix = ownerId + '\u0000';
  for (const [key, entry] of service.pending ?? []) {
    if (!key.startsWith(prefix)) continue;
    if (entry === undefined || entry === null || entry.notified === true) continue;
    const settled = entry.settled;
    if (settled === undefined || settled === null) continue;
    if (!NOTIFY_STATUSES.has(settled.status)) continue;
    const targetId = key.slice(prefix.length);
    const binding = byId.get(targetId);
    if (binding === undefined) continue;
    /*
     * 完成的摘要是交付结论；受阻的摘要优先用受阻原因，没有原因时退到过程稿。
     * 两者都只取开头一小段 —— 完整结论在 A 调 dispatch_task 领取时再给。
     */
    const raw = settled.status === 'complete'
      ? settled.reply
      : (typeof settled.reason === 'string' && settled.reason.trim() !== ''
        ? settled.reason
        : settled.progress);
    list.push({
      key,
      entry,
      targetId,
      label: binding.label,
      status: settled.status,
      excerpt: excerptOf(raw, EXCERPT_MAX),
    });
  }
  return list;
}

/**
 * 生成通知正文（纯函数，方便契约测试直接断言）。
 *
 * @param items - `collectTerminalNotices()` 返回的条目。
 * @returns 可直接交给 `followup` / `inject` 的文本；没有条目时返回空串。
 */
export function terminalNoticeText(items) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return '';
  const hasComplete = list.some((item) => item.status === 'complete');
  const hasBlocked = list.some((item) => item.status === 'blocked');
  const heading = hasComplete && hasBlocked ? '完成/受阻通知'
    : hasComplete ? '完成通知' : '受阻通知';
  const lines = ['[任务分派 · ' + heading + ']'];

  if (list.length === 1) {
    const item = list[0];
    if (item.status === 'complete') {
      lines.push('你派给「' + item.label + '」的任务已经完成，结论还没取走。');
      if (item.excerpt !== '') lines.push('结论开头：' + item.excerpt);
    } else {
      lines.push('你派给「' + item.label + '」的任务受阻（blocked），这一单没有交付。');
      if (item.excerpt !== '') lines.push('受阻原因：' + item.excerpt);
      else lines.push('受阻原因：目标没有给出原因，请到那个会话查看详情。');
    }
  } else {
    lines.push('你派出去的任务有新进展：');
    for (let index = 0; index < list.length; index += 1) {
      const item = list[index];
      const what = item.status === 'complete' ? '完成' : '受阻';
      lines.push(
        String(index + 1) + ') 「' + item.label + '」' + what
        + (item.excerpt === '' ? '' : ' —— ' + item.excerpt),
      );
    }
  }

  lines.push('');
  lines.push(
    '请调用 dispatch_task（省略 task 与 targets）取回结果'
    + (hasComplete
      ? '；完成的结论还要先独立审核，不要受结论影响。未审核前不能再给该目标派新任务'
      : '') + '。',
  );
  if (hasBlocked) {
    lines.push('受阻的目标没有交付，不需要审核；可以到那个会话查看详情，再决定重派或处理阻塞原因。');
  }
  return lines.join('\n');
}

/**
 * 取发起方 A 当前的活 agent；没有就尝试冷唤醒。
 *
 * 为什么叫「冷唤醒」而不是直接放弃：A 可能因为 Host 重启或空闲回收不在注册表里，
 * 但它的会话还在、绑定也还在 —— 此时它仍然是「没在工作」。
 *
 * @param ctx - 宿主上下文。
 * @param ownerId - 发起方会话 id。
 * @returns 活 agent，或 undefined（会话不存在 / 无法唤醒）。
 */
async function resolveOwnerAgent(ctx, ownerId) {
  const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined;
  let agent;
  if (agents !== undefined && agents !== null && typeof agents.get === 'function') {
    try {
      agent = agents.get(ownerId);
    } catch {
      agent = undefined;
    }
  }
  if (agent !== undefined && agent !== null) return agent;

  const sessions = typeof ctx.get === 'function' ? ctx.get('sessionController') : undefined;
  if (sessions === undefined || sessions === null || typeof sessions.resolveAgent !== 'function') {
    return undefined;
  }
  try {
    const resolved = await sessions.resolveAgent(ownerId);
    if (resolved === undefined || resolved === null) return undefined;
    if (resolved.error !== undefined && resolved.error !== null) return undefined;
    const loaded = resolved.agent;
    if (loaded === undefined || loaded === null) return undefined;
    /*
     * 冷唤醒之后注册表里通常已经有活实例，优先用注册表里的那份（方法完整）；
     * 测试替身或精简宿主可能不登记，就退回 resolve 返回的 agent。
     */
    if (agents !== undefined && agents !== null && typeof agents.get === 'function') {
      try {
        const live = agents.get(ownerId);
        if (live !== undefined && live !== null) return live;
      } catch {
        /* 读注册表失败就退回 loaded */
      }
    }
    return loaded;
  } catch {
    return undefined;
  }
}

/**
 * A 空闲时，把已结算的完成 / 受阻结果主动告诉 A。
 *
 * - 没有可通知的结果 → 返回 0；
 * - A 正在跑回合 → 返回 0，等 `agent/status` 转 idle 后由安装器再调一次；
 * - A 空闲 → `agent.followup()` 开一个新回合，一条消息列出所有待通知目标，
 *   成功后把条目标成 `notified`，同一个结果不再重复通知；
 * - 老宿主没有 `followup` 时退化为 `inject()`（不唤醒，至少不丢消息）。
 *
 * 同一个 A 同时只跑一次检查，避免事件与定时器同时触发时发两条重复消息。
 *
 * @param ctx - 宿主上下文。
 * @param service - 绑定表服务。
 * @param ownerId - 发起方会话 id（A）。
 * @returns 兑现本次实际通知的条数。
 */
export async function notifyTerminalIfIdle(ctx, service, ownerId) {
  if (typeof ownerId !== 'string' || ownerId === '') return 0;
  if (service === undefined || service === null) return 0;
  const inflight = service.terminalNotify;
  const existing = inflight?.get(ownerId);
  if (existing !== undefined) return existing;

  const task = (async () => {
    let items = collectTerminalNotices(service, ownerId);
    if (items.length === 0) return 0;

    const agent = await resolveOwnerAgent(ctx, ownerId);
    if (agent === undefined || agent === null) return 0;
    if (agent.status === 'running') return 0;

    /*
     * `resolveOwnerAgent` 可能是异步的（冷唤醒）。这期间 A 可能已经把结果取走了、
     * 箭头可能被撤了、也可能又结束了一单 —— 所以拿 agent 之后重新收集一次。
     */
    items = collectTerminalNotices(service, ownerId);
    if (items.length === 0) return 0;
    if (agent.status === 'running') return 0;

    let message;
    try {
      message = noticeMessage(terminalNoticeText(items), '任务完成或受阻通知');
      if (typeof agent.followup === 'function') {
        agent.followup(message);
      } else if (typeof agent.inject === 'function') {
        agent.inject(message);
      } else {
        return 0;
      }
    } catch {
      /* 投递失败不标 notified，留给下一次空闲检查重试 */
      return 0;
    }
    for (const item of items) item.entry.notified = true;
    return items.length;
  })();

  inflight?.set(ownerId, task);
  try {
    return await task;
  } finally {
    if (inflight?.get(ownerId) === task) inflight.delete(ownerId);
  }
}

/**
 * 安装「空闲时主动通知」的两个入口：
 *
 *   1. `agent/status` 转为非 running（也就是 A 空闲下来）时立刻检查；
 *   2. 每 4 秒扫一遍所有发起方 —— 兜底事件丢失、Host 重启后 pending 被认回来的场景。
 *
 * 定时器 `unref()`，不决定进程能否退出。
 *
 * @param ctx - 宿主上下文。
 * @param service - 绑定表服务。
 * @param options - `{ everyMs?: number }`，测试可以加速或手动调 `tick()`。
 * @returns 卸载函数（带 `tick()`，方便测试不依赖定时器手动推进一步）。
 */
export function installTerminalNotifier(ctx, service, options = {}) {
  const everyMs = Number.isFinite(options.everyMs) && options.everyMs > 0
    ? options.everyMs
    : TERMINAL_NOTIFY_POLL_MS;

  const offStatus = typeof ctx.on === 'function'
    ? ctx.on('agent/status', (payload) => {
      if (payload === undefined || payload === null) return;
      if (payload.status === 'running') return;
      const ownerId = payload.agent?.id;
      if (typeof ownerId !== 'string' || ownerId === '') return;
      void notifyTerminalIfIdle(ctx, service, ownerId).catch(() => {});
    })
    : null;

  const tick = () => {
    for (const ownerId of [...(service.bindings?.keys() ?? [])]) {
      void notifyTerminalIfIdle(ctx, service, ownerId).catch(() => {});
    }
  };
  const timer = setInterval(tick, everyMs);
  timer.unref?.();

  const uninstall = () => {
    if (typeof offStatus === 'function') {
      try {
        offStatus();
      } catch {
        /* 卸载失败不该拦着清定时器 */
      }
    }
    clearInterval(timer);
  };
  uninstall.tick = tick;
  return uninstall;
}
