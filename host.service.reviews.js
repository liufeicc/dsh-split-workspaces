/**
 * 多工作区平铺 —— 待审核记录（交付之后的验收闸）。
 *
 * 记录本身与绑定表分开：绑定被撤掉不代表上一单没交付；审核账是跨重启的事实，
 * 不能因为另一份文件读不到就丢掉。这里只做内存 Map 的增删查与落盘，不调度。
 *
 * 方法都接收 `service` 而不是 `this`：`PaneDispatchService` 保留同名门面方法，
 * 远程方法清单与调用方无需改变。
 *
 * @module @local/dsh-split-workspaces/host-service-reviews
 */

import { saveReviews } from './host.store.js';

/** 把当前内存里的待审核记录原样写成落盘格式。 */
export function snapshotReviews(service) {
  const entries = [];
  for (const [key, entry] of service.reviews) {
    const [owner, target] = key.split('\u0000');
    entries.push({
      owner,
      target,
      label: entry.target,
      status: entry.status,
      excerpt: entry.excerpt,
      at: entry.at,
    });
  }
  return entries;
}

/** 把待审核记录写回磁盘；失败不抛，主流程不该被一次写盘中断。 */
export function persistReviews(service) {
  return saveReviews(snapshotReviews(service));
}

/** 交付完成后记一条待审核记录。 */
export function markReviewNeeded(service, ownerId, binding, outcome) {
  const reply = typeof outcome?.reply === 'string' ? outcome.reply : '';
  service.reviews.set(ownerId + '\u0000' + binding.id, {
    target: binding.label,
    status: typeof outcome?.status === 'string' ? outcome.status : 'complete',
    excerpt: reply.length > 240 ? reply.slice(0, 240) + '…' : reply,
    at: Date.now(),
  });
  persistReviews(service);
  service.recordActivity('review', ownerId, binding.id);
}

/** 某个目标有没有待审核的交付。 */
export function reviewOf(service, ownerId, targetId) {
  return service.reviews.get(ownerId + '\u0000' + targetId);
}

/** 列出某个发起方全部待审核记录。 */
export function reviewEntries(service, ownerId) {
  const list = [];
  for (const [key, entry] of service.reviews) {
    const [owner, targetId] = key.split('\u0000');
    if (owner !== ownerId) continue;
    list.push({ targetId, ...entry });
  }
  return list;
}

/** 取走待审核记录（审核通过或驳回都算审过）。 */
export function takeReview(service, ownerId, targetId) {
  const key = ownerId + '\u0000' + targetId;
  const entry = service.reviews.get(key);
  if (entry !== undefined) {
    service.reviews.delete(key);
    persistReviews(service);
  }
  return entry;
}
