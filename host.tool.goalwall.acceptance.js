/**
 * 多工作区平铺 —— `goal_wall` 工具的 `acceptance` 动作辅助逻辑。
 *
 * 从 `host.tool.goalwall.js` 拆出来的理由：那边加入验收动作后超过 800 行，而
 * 「批量校验验收条目 + 写验收正文」与通用的 add/remove/update 流程无关，
 * 单独成文件更方便阅读和测试；工具主文件只保留调用入口。
 *
 * @module @local/dsh-split-workspaces/host-tool-goalwall-acceptance
 */

import { setAcceptance } from './host.goalwall.js';

/**
 * 校验一批 `acceptance` 条目，把问题追加到调用方的错误数组。
 *
 * 校验规则：
 *   - phase 必填且必须能定位到阶段；
 *   - 不能带 task（验收只属于阶段目标，不属于执行目标）；
 *   - text 必须是字符串（空串表示清空验收）；
 *   - 阶段有负责人（可多个）时只有负责人会话能改（沿用阶段其他内容的权限口径）；
 *   - 同一阶段在一批里重复出现拒绝（两条互相覆盖没有确定语义）。
 *
 * @param targets - 已解析的条目：`[{ item, label, phase }]`。
 * @param allowOwner - 负责人权限校验回调：`(phase, label) => boolean`；
 *   不通过时由它自己把错误写进调用方的 errors。
 * @param errors - 调用方的错误数组（本函数与 allowOwner 都往里追加）。
 */
export function validateAcceptanceTargets(targets, allowOwner, errors) {
  const seenPhases = new Set();
  for (const target of targets) {
    const { item, label, phase } = target;
    if (item?.phase === undefined) {
      errors.push(label + '：acceptance 需要 phase');
      continue;
    }
    if (item?.task !== undefined) {
      errors.push(label + '：acceptance 只作用于阶段目标，不能带 task');
      continue;
    }
    if (phase === undefined) {
      errors.push(label + '：找不到阶段 ' + String(item.phase));
      continue;
    }
    if (typeof item?.text !== 'string') {
      errors.push(label + '：acceptance 的 text 必须是字符串（空串表示清空验收）');
      continue;
    }
    if (!allowOwner(phase, label)) continue;
    if (seenPhases.has(phase.id)) errors.push(label + '：同一批次重复指定了同一个阶段');
    else seenPhases.add(phase.id);
  }
}

/**
 * 把一条已经通过校验的验收写进阶段。
 *
 * 只改验收正文：负责人原样保留，空串表示清空。超长只告警不截断，
 * 与目标正文的处理口径一致。
 *
 * @param target - `{ item, phase }`：条目与已解析的阶段。
 * @param textSoftLimit - 软长度提示阈值（只提示，不截断）。
 * @returns 是否写入成功；phase 不合法时返回 false。
 */
export function applyAcceptance(target, textSoftLimit) {
  const phase = target?.phase;
  if (phase === null || typeof phase !== 'object') return false;
  const body = typeof target?.item?.text === 'string' ? target.item.text.trim() : '';
  if (body.length > textSoftLimit) {
    console.warn('[split-workspaces] 验收描述偏长（' + String(body.length) + ' 字），已照常写入');
  }
  setAcceptance(phase, body, Date.now());
  return true;
}
