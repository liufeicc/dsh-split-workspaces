/**
 * 多工作区平铺 —— 批处理链路上的两段「说人话」。
 *
 * `explainConflicts` 把「为什么派不出去」翻成模型能照着做的三步；
 * `idleNote` 把「还有谁闲着」挂在结果后面。两者都是纯文案拼装，不调度、不等待，
 * 与 `runBatch` 的并发/切片逻辑混在一起时，改一句话要翻过几百行调度代码。
 *
 * @module @local/dsh-split-workspaces/host-batch-text
 */

import { runningText } from './host.wait.js';

/**
 * 语义冲突时的说明。
 *
 * 现在只剩三种：
 *   - 目标刚被用户手动停止并接管（`interrupted`）；
 *   - 上一次派单有结论还没取（`uncollected`）；
 *   - 没给 task 却选中一个从没派过的目标（`idle`）。
 * 「目标正在跑」不再是冲突 —— 带 task 的调用会被当成纠正（先停当前轮再重新提交）。
 *
 * 四种都**直接拒绝**而不是猜：猜错的代价是模型以为事情已经办好了，而实际上没有。
 *
 * @param conflicts - `[{ binding, why, review? }]`，`why` 是 `'interrupted'` / `'uncollected'` / `'idle'` / `'review'`。
 * @returns 一整段可直接抛给模型的话。
 */
export function explainConflicts(conflicts) {
  const interrupted = conflicts.filter((item) => item.why === 'interrupted').map((item) => '「' + item.binding.label + '」');
  const uncollected = conflicts.filter((item) => item.why === 'uncollected').map((item) => '「' + item.binding.label + '」');
  const idle = conflicts.filter((item) => item.why === 'idle').map((item) => '「' + item.binding.label + '」');
  const review = conflicts.filter((item) => item.why === 'review');
  const lines = [];
  if (interrupted.length > 0) {
    lines.push(
      '这些目标刚被用户手动停止并接管：' + interrupted.join('、') + '。',
      '这一单未交付；先省略 task 取走中断说明，不要越过用户去纠正它。等用户处理完再派。',
    );
  }
  if (uncollected.length > 0) {
    lines.push(
      '这些目标上一次派单的**结果还没取**：' + uncollected.join('、') + '。',
      '先省略 task 把它们取回来（结果只会交付一次），再派新的。',
    );
  }
  if (review.length > 0) {
    lines.push(
      '这些目标上一单已经交付，但还没审核：' + review.map((item) => '「' + item.binding.label + '」').join('、') + '。',
      '先对照验收标准自己复核，再用 dispatch_task 带 reviews 记录审核结论（accepted / rejected + 理由）；',
      '审核之后才能给同一个目标派新任务。',
      '上一单的结论也留在各自目标会话的历史里，Host 重启后照样可以回去复核。',
      '如果目标已经删除或不再需要接活，撤掉箭头会一并清掉这条审核记录。',
    );
    for (const item of review) {
      const excerpt = typeof item.review?.excerpt === 'string' ? item.review.excerpt.trim() : '';
      if (excerpt !== '') lines.push('「' + item.binding.label + '」的结论开头：' + excerpt);
    }
  }
  if (idle.length > 0) {
    lines.push(
      '这些目标当前没有进行中的派单：' + idle.join('、') + '，没什么可等的。',
      '要派任务就给 task；可派目标多于一个时还要用 targets 指明派给谁。',
    );
  }
  return lines.join('\n');
}

/**
 * 等待一批目标，按 `wait` 语义决定什么时候收尾。
 *
 * @param waiters - 每个目标一条等待，解析成 `{ index, item, outcome }`。
 * @param wait - `'all'` 或 `'any'`。
 * @param links - 与 `waiters` 同序的取消把手，`any` 收手时要掐掉还没回来的那几条。
 * @returns 已经收到结果的条目（`any` 模式下没等到的会被收手并记成 running）。
 */

/**
 * 这一批之外、此刻空闲、可以直接接新单的目标名单。
 *
 * 为什么需要它：工具描述刻意不写忙闲（写了每轮都变，提示词缓存全废），于是 A 派完一批
 * 就不知道还有谁闲着 —— 真机上出现过「三个 worker 都空了，A 只派了一个就收工」。
 * 把空闲名单挂在**这一批的结果**后面，是既不增加往返、又不破坏缓存的时机。
 *
 * 三种目标不算空闲：
 *   1. 本批已经派过的（不重复提示）；
 *   2. 这个会话还有没取走的结论（要先收结果，再派会被拒）；
 *   3. 此刻正在跑一个回合（runningText 非 null）。
 *
 * @param ctx - 宿主上下文。
 * @param service - 绑定表。
 * @param ownerId - 发起方会话 id。
 * @param batch - 本批已操作的目标。
 * @returns 可直接拼进 note 的一句话；没有其他空闲目标时返回空串。
 */
export function idleNote(ctx, service, ownerId, batch) {
  const all = service.bindings.get(ownerId) ?? [];
  if (all.length <= 1) return '';
  const used = new Set(batch.map((item) => item.id));
  const idle = [];
  for (let index = 0; index < all.length; index += 1) {
    const item = all[index];
    if (used.has(item.id)) continue;
    // pending 存在 = 这个会话对它有在途单或没取的结论，两种情况都不该再派。
    if (service.pending.has(ownerId + '\u0000' + item.id)) continue;
    if (runningText(ctx, item) !== null) continue;
    idle.push((index + 1) + ') ' + item.label);
  }
  if (idle.length === 0) return '';
  return '另外还有 ' + String(idle.length) + ' 个可派目标此刻空闲：' + idle.join('、') + '。'
    + '如果这次没派完的活还能拆成相对独立的部分，优先继续派给它们（targets 一次列全），'
    + '不要让它们空着，也不要自己顺手做完 —— 用户连箭头就是希望这些活由它们承担。';
}

/**
 * 一次多目标派单的完整流程。
 *
 * @param options.ctx - 宿主上下文。
 * @param options.service - 绑定表（读写 pending）。
 * @param options.ownerId - 发起方会话 id。
 * @param options.bindings - 这一次要操作的（已解析好的）目标。
 * @param options.task - 任务正文；空串表示续等。
 * @param options.wait - `'all'` 或 `'any'`。
 * @param options.signal - 调用方取消信号。
 * @returns `{ status, results, stillRunning, note }`。
 */
