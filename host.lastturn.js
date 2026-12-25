/**
 * 任务分派卡片悬停预览 —— 从会话事件里提取最近一次问答的完整文本。
 *
 * DSH 自带的 `turnOutline` 投影只保留 50/120 字的预览，用来在卡片上快速显示够用，
 * 但用户要看“全部内容”时必须回到原始事件。这里只做纯函数提取，不读盘、不依赖
 * 会话是否 live，方便 Host 服务调用，也方便离线测试。
 *
 * @module @local/dsh-split-workspaces/host-lastturn
 */

/**
 * 把消息内容块拼成纯文本。
 *
 * 只取 `type === 'text'` 的块；多个文本块之间保留换行，图片/工具块不参与。
 *
 * @param content - 事件里的 content（数组或字符串）。
 * @returns 去首尾空白后的文本；没有文本时返回空串。
 */
export function contentText(content) {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue;
    if (block.type !== 'text' || typeof block.text !== 'string') continue;
    if (block.text === '') continue;
    parts.push(block.text);
  }
  return parts.join('\n').trim();
}

/**
 * 从一串会话事件里找最近一轮完整问答。
 *
 * 规则：
 *   - `turn/start` 更新轮次号，不清空已有问答（避免 goal 轮没有 user 消息时丢失上一问）；
 *   - `user/message` 且来源是用户时，记录完整问题并清空回答；
 *   - `assistant/message` 里有文本时，记录为最新回答；没有文本的工具/空消息不覆盖；
 *   - 最后返回当前保留的最新问题、最新回答与轮次号。
 *
 * @param events - 升序排列的会话事件数组。
 * @returns `{ prompt, response, turn }`，均为完整文本，不截断。
 */
export function extractLatestTurn(events) {
  let prompt = '';
  let response = '';
  let turn = null;
  for (const event of Array.isArray(events) ? events : []) {
    if (event === null || typeof event !== 'object') continue;
    if (event.type === 'turn/start') {
      const nextTurn = event.data?.turn;
      if (Number.isFinite(nextTurn)) turn = nextTurn;
      continue;
    }
    if (event.type === 'user/message') {
      if (event.data?.source?.kind !== 'user') continue;
      const text = contentText(event.data?.content);
      if (text !== '') {
        prompt = text;
        response = '';
      }
      continue;
    }
    if (event.type === 'assistant/message') {
      const text = contentText(event.data?.message?.content);
      if (text !== '') response = text;
    }
  }
  return { prompt, response, turn };
}
