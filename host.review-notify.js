/**
 * 多工作区平铺 —— 待审核的主动提醒。
 *
 * ## 它解决什么
 *
 * 审核账（`service.reviews`）会落盘，DSH 重启后记录还在；但 A 的模型不会自动知道。
 * 旧实现只有「想给同一个目标派新任务」时才会被审核闸拦住，A 取完结论直接干别的、
 * 或者重启后再也不提，审核就一直挂着。
 *
 * 这个模块只做一件事：把「你有待审核的交付」以一条系统消息注入 A 的会话。
 *
 * ## 为什么用 inject，而不是 followup
 *
 * 用户明确选了温和版：**不主动唤醒空闲会话**。
 *   - `agent.inject()` 只写 next-step inbox，不唤醒；A 正在跑回合时下一个 step 看到，
 *     A 空闲时留到它下次活动（用户发消息 / 别的回合）时看到；
 *   - 交付结果返回后调用一次，A 通常正在跑，所以下一个 step 就能看到；
 *   - agent 重建后调用一次，覆盖 DSH 重启后的恢复场景。
 *
 * 如果以后要「A 空闲也主动叫醒它审核」，把这里换成 `agent.followup()` 即可，
 * 但那是另一个产品决定。
 *
 * @module @local/dsh-split-workspaces/host-review-notify
 */

import { noticeMessage } from './host.message.js';

/** 同一批待审核在这段时间内不重复注入（避免一次批量收尾刷好几条）。 */
const NOTICE_THROTTLE_MS = 5000;

/** `ownerId -> { signature, at }`：只在进程内记，重启后自然清空。 */
const lastNotice = new Map();

/**
 * 把毫秒时间戳格式化成一段好读的时间。
 *
 * @param at - 毫秒时间戳；非法时用当前时间。
 * @returns 本地时间字符串。
 */
function formatAt(at) {
  const time = Number.isFinite(at) ? at : Date.now();
  try {
    return new Date(time).toLocaleString('zh-CN', { hour12: false });
  } catch {
    return new Date(time).toISOString();
  }
}

/**
 * 生成待审核提醒的正文。
 *
 * 纯函数，方便测试直接断言文案；不读 service、不碰 agent。
 *
 * @param entries - `service.reviewEntries(ownerId)` 返回的数组
 *   （每项含 `targetId` / `target` / `status` / `excerpt` / `at`）。
 * @returns 可直接放进 inject 的文本。
 */
export function reviewReminderText(entries) {
  const list = Array.isArray(entries) ? entries : [];
  const lines = [
    '[任务分派 · 审核提醒]',
    '你有 ' + String(list.length) + ' 个目标已经交付、还没审核：',
  ];
  for (let index = 0; index < list.length; index += 1) {
    const entry = list[index];
    const label = typeof entry?.target === 'string' && entry.target !== ''
      ? entry.target
      : String(entry?.targetId ?? '');
    lines.push((index + 1) + ') ' + label + ' —— 完成于 ' + formatAt(entry?.at));
    if (typeof entry?.excerpt === 'string' && entry.excerpt !== '') {
      lines.push('   摘要：' + entry.excerpt);
    }
  }
  lines.push(
    '',
    '在继续使用这些结论或给它们派新任务之前，先用 dispatch_task 带 reviews 记录审核结论：',
    'reviews: [{ target: "序号或标题", verdict: "accepted" | "rejected", note: "验收依据 / 缺什么" }]',
    '未审核前，这些目标不能接新任务。',
  );
  return lines.join('\n');
}

/**
 * 把当前待审核清单注入 A 的会话。
 *
 * 调用时机由调用方决定（交付结果返回后 / agent 重建后）；本函数不做“要不要提醒”
 * 的业务判断，只负责取 agent、节流、注入。
 *
 * @param ctx - 宿主上下文。
 * @param service - 绑定表（提供 `reviewEntries`）。
 * @param ownerId - 发起方会话 id（A）。
 * @param entries - 可选：指定的待审核项；省略时读 `service.reviewEntries(ownerId)`。
 * @returns 是否真的注入了一条消息。
 */
export function notifyReviewsPending(ctx, service, ownerId, entries) {
  if (typeof ownerId !== 'string' || ownerId === '') return false;
  const list = Array.isArray(entries) ? entries : service.reviewEntries(ownerId);
  if (list.length === 0) return false;
  const agents = ctx.get('agents');
  const agent = agents !== undefined && agents !== null && typeof agents.get === 'function'
    ? agents.get(ownerId)
    : undefined;
  if (agent === undefined || agent === null || typeof agent.inject !== 'function') return false;
  const signature = list
    .map((entry) => String(entry?.targetId ?? '') + ':' + String(entry?.at ?? ''))
    .join('|');
  const last = lastNotice.get(ownerId);
  if (last !== undefined && last.signature === signature && Date.now() - last.at < NOTICE_THROTTLE_MS) {
    return false;
  }
  try {
    agent.inject(noticeMessage(reviewReminderText(list), '有待审核的交付'));
    lastNotice.set(ownerId, { signature, at: Date.now() });
    return true;
  } catch {
    return false;
  }
}