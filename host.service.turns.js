/**
 * 任务分派卡片悬停预览的最新完整问答缓存。
 *
 * 从 host.service.js 拆出：事件监听走内存折叠，冷会话未命中时才读一次
 * sessionQuery；写入统一经过 storeTurn，按条数和字符预算淘汰最旧条目。
 * 当前无任何 UI 调用时也由 `session/event` 监听维护，悬停时直接命中内存。
 *
 * @module @local/dsh-split-workspaces/host-service-turns
 */
import { contentText, extractLatestTurn } from './host.lastturn.js';

/**
 * 写入一条最新问答缓存，并统一维护条数与字符预算。
 *
 * 上限：最多 200 个会话、约 200 万字符；超限时淘汰最久未更新的条目。
 * 完整回答不截断（用户需要看全部内容），只用 LRU 控制总量。
 */
export function storeTurn(service, sessionId, entry) {
  const previous = service.turns.get(sessionId);
  if (previous !== undefined) {
    service.turnChars -= (previous.prompt?.length ?? 0) + (previous.response?.length ?? 0);
    service.turns.delete(sessionId);
  }
  service.turns.set(sessionId, entry);
  service.turnChars += (entry.prompt?.length ?? 0) + (entry.response?.length ?? 0);
  while (service.turns.size > 200 || (service.turnChars > 2_000_000 && service.turns.size > 1)) {
    const oldest = service.turns.keys().next().value;
    const stale = service.turns.get(oldest);
    service.turnChars -= (stale?.prompt?.length ?? 0) + (stale?.response?.length ?? 0);
    service.turns.delete(oldest);
  }
}

/** 把一条会话事件折叠进最新问答缓存；只关心问题、回答和轮次号。 */
export function recordSessionEvent(service, session, event) {
  const sessionId = typeof session?.id === 'string' ? session.id : '';
  if (sessionId === '' || event === null || typeof event !== 'object') return;
  const current = service.turns.get(sessionId) ?? { prompt: '', response: '', turn: null };
  let next = null;
  if (event.type === 'turn/start' && Number.isFinite(event.data?.turn)) {
    next = { ...current, turn: event.data.turn };
  } else if (event.type === 'user/message' && event.data?.source?.kind === 'user') {
    const text = contentText(event.data?.content);
    if (text !== '') next = { ...current, prompt: text, response: '' };
  } else if (event.type === 'assistant/message') {
    const text = contentText(event.data?.message?.content);
    if (text !== '') next = { ...current, response: text };
  }
  if (next === null) return;
  storeTurn(service, sessionId, next);
}

/**
 * 读某个会话最近一轮完整问答。
 *
 * 优先返回事件监听缓存（活跃会话零磁盘读取）；缓存没有时，用 sessionQuery
 * 观察一次会话事件并提取，结果写回缓存。客户端先显示 turnOutline 预览，
 * 这个接口返回后再原位替换成全文，因此不会阻塞悬停的首次显示。
 *
 * @param request - `{ sessionId: string }`。
 * @returns `{ ok: true, prompt, response, turn }` 或 `{ ok: false, reason }`。
 */
export async function readLatestTurn(service, request) {
  const sessionId = typeof request?.sessionId === 'string' ? request.sessionId.trim() : '';
  if (sessionId === '') return { ok: false, reason: 'sessionId 不能为空' };
  const cached = service.turns.get(sessionId);
  if (cached !== undefined) return { ok: true, ...cached };
  const pending = service.turnLoads.get(sessionId);
  if (pending !== undefined) return pending;
  /*
   * 冷会话完整读取会比较重：同时最多允许两条，避免用户连续划过很多卡片时
   * 把 Host 主线程和内存一起压上来；超出时客户端保留预览，下次悬停再补。
   */
  if (service.turnLoads.size >= 2) return { ok: false, reason: '完整问答读取繁忙，请稍后重试' };
  const query = service.ctx.get('sessionQuery');
  if (query === undefined || query === null || typeof query.observeSession !== 'function') {
    return { ok: false, reason: 'sessionQuery 不可用' };
  }
  const load = (async () => {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timeout = controller === null ? null : setTimeout(() => controller.abort(), 8000);
    try {
      const lease = await query.observeSession(sessionId, {
        projectionMode: 'none',
        ...controller === null ? {} : { signal: controller.signal },
      });
      let events;
      try {
        events = lease.events;
      } finally {
        if (typeof lease?.[Symbol.dispose] === 'function') lease[Symbol.dispose]();
      }
      // 读取期间如果事件监听已经写入了更新的一轮，优先用更新的缓存。
      const latest = service.turns.get(sessionId) ?? extractLatestTurn(events);
      storeTurn(service, sessionId, latest);
      return { ok: true, ...latest };
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error) };
    } finally {
      if (timeout !== null) clearTimeout(timeout);
    }
  })();
  service.turnLoads.set(sessionId, load);
  try {
    return await load;
  } finally {
    service.turnLoads.delete(sessionId);
  }
}

