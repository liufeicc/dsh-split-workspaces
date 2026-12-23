/**
 * 多工作区平铺 —— `goal_wall` 工具的回执文本渲染。
 *
 * 从 `host.tool.goalwall.js` 拆出来的理由：那边已经超过 800 行，而「把目标树
 * 渲染成模型可读文本」是纯函数、不依赖服务与参数解析，单独一个文件更好读。
 *
 * @module @local/dsh-split-workspaces/host-tool-goalwall-text
 */

/**
 * 状态键 → 中文名，用于回执里显示。
 *
 * @param status - 状态键。
 * @returns 可读文案。
 */
export function statusLabel(status) {
  if (status === 'doing') return '执行中';
  if (status === 'done') return '已完成';
  if (status === 'settled') return '已裁决';
  if (status === 'closed') return '已关闭';
  return '未开始';
}

/**
 * 负责人显示名：有标题用标题，没有时退回 id 前 12 位。
 *
 * @param ownerId - 会话 id。
 * @param ownerLabel - 会话标题。
 * @returns 可读名字；未指定时为空串。
 */
export function ownerText(ownerId, ownerLabel) {
  if (typeof ownerId !== 'string' || ownerId === '') return '';
  return typeof ownerLabel === 'string' && ownerLabel !== '' ? ownerLabel : ownerId.slice(0, 12);
}

/**
 * 把一组阶段负责人拼成可读文本。
 *
 * @param owners - `[{ id, label }]`。
 * @returns 用「、」连接的名字；没有负责人时为空串。
 */
export function ownersText(owners) {
  if (!Array.isArray(owners)) return '';
  return owners
    .map((owner) => ownerText(owner?.id, owner?.label))
    .filter((name) => name !== '')
    .join('、');
}

/**
 * 把一棵目标树渲染成可读文本。
 *
 * 序号就是后续 `phase` / `task` 参数该填的值 —— 让模型「看得见就能直接用」，
 * 不用再猜 id。每个阶段附带阶段负责人（可多个）、验收的首行摘要（完整正文用 read 取）
 * 与验收负责人（单个）。
 *
 * @param workspaceId - 工作区 id。
 * @param tree - 目标树。
 * @returns 多行文本。
 */
export function renderTree(workspaceId, tree) {
  /**
   * 正文实际占几行：模型据此判断「要不要 read 完整内容」。
   *
   * @param text - 目标正文。
   * @returns 行数。
   */
  const lineCount = (text) => (typeof text === 'string' && text !== '' ? text.split('\n').length : 0);
  const lines = ['工作区：' + workspaceId];
  const total = tree.total?.text ?? '';
  lines.push('总目标：' + (total === ''
    ? '（未填写）'
    : total.split('\n')[0] + '  [' + String(lineCount(total)) + ' 行]'));
  const phases = tree.phases ?? [];
  if (phases.length === 0) {
    lines.push('（还没有阶段目标）');
    return lines.join('\n');
  }
  phases.forEach((phase, phaseIndex) => {
    lines.push('');
    const ownerName = ownersText(phase.owners);
    const owner = ownerName === '' ? '' : '  [负责人: ' + ownerName + ']';
    lines.push(String(phaseIndex + 1) + '. ' + phase.text.split('\n')[0]
      + '  [' + statusLabel(phase.status) + ']'
      + '  [' + String(lineCount(phase.text)) + ' 行]' + owner);
    /*
     * 验收：一个阶段最多一个。摘要只给首行 + 行数，完整正文用 read 取；
     * 验收负责人单独标出来，避免和阶段负责人混淆。
     */
    const acceptanceText = typeof phase.acceptance?.text === 'string' ? phase.acceptance.text : '';
    const acceptanceOwner = ownerText(phase.acceptance?.ownerId, phase.acceptance?.ownerLabel);
    lines.push('   验收：' + (acceptanceText === ''
      ? '（未填写）'
      : acceptanceText.split('\n')[0] + '  [' + String(lineCount(acceptanceText)) + ' 行]')
      + (acceptanceOwner === '' ? '' : '  [验收负责人: ' + acceptanceOwner + ']'));
    const tasks = phase.tasks ?? [];
    if (tasks.length === 0) {
      lines.push('   （还没有执行目标）');
      return;
    }
    tasks.forEach((task, taskIndex) => {
      lines.push('   ' + String(taskIndex + 1) + ') [' + statusLabel(task.status) + '] '
        + task.text.split('\n')[0] + '  [' + String(lineCount(task.text)) + ' 行]');
    });
  });
  return lines.join('\n');
}
