/**
 * 多工作区平铺 —— 把任务送进目标会话并等它停下来。
 *
 * 两条路：
 *   - **目标模式**（新部署）：任务被设成对方会话的 goal，等 phase 离开 active；
 *     一轮结束不等于任务做完，这是与下面那条路的本质区别。
 *   - **普通投递**（老部署没有 goals 服务）：按 rpcId 认领自己那条消息，等它之后
 *     的 turn/end。
 *
 * 两条路都遵守同一条取消约定：调用方在 A 那边按停止，等待立即结束，但**不会**去
 * 停 B —— B 是独立会话，不该因为 A 放弃等待被掐断。
 *
 * @module @local/dsh-split-workspaces/host-wait
 */

import { randomUUID } from 'node:crypto';

import {
  CONSULT_TIMEOUT_MS,
  DISPATCH_SLICE_MS,
  DISPATCH_TIMEOUT_MS,
  STATUS_INTERRUPTED,
} from './host.constants.js';
import { classifyGoal, liveAgent } from './host.goal-state.js';
import { assistantText, errorText, wrapConsult, wrapTask } from './host.message.js';

/** 从一条派生消息里拼出纯文本块；没有文本时返回空串。 */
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
 * 从目标会话的历史里取最后一条 assistant 文本。
 *
 * 为什么需要它：`waitForGoal()` 只从**实时** `session/event` 收集文本。如果 A 进入
 * 等待时 goal 已经 complete（典型场景：A 等满 5 分钟切片，B 在两次调用之间完成，
 * A 再续等），`settleIfTerminal()` 会立即返回，而 `lastText` 还是空串 —— 结论明明
 * 在 B 的历史里，却被丢掉了。
 *
 * 优先从当前 surface 反向找：surface 节点就是模型可见的消息来源，量级远小于整份
 * 事件日志；找不到时再退回 `deriveMessages()`（已有缓存）。两条路都失败就返回空串，
 * 绝不为了恢复一句话去重新解析整份 zstd 日志。
 *
 * @param session - 目标会话对象（`agent.session`）。
 * @returns 最后一条非空 assistant 文本，没有时返回空串。
 */
export function lastAssistantText(session) {
  if (session === undefined || session === null) return '';
  const nodes = session.surface === undefined || session.surface === null
    ? undefined
    : session.surface.nodes;
  if (Array.isArray(nodes) && typeof session.eventAt === 'function') {
    for (let index = nodes.length - 1; index >= 0; index -= 1) {
      try {
        const event = session.eventAt(nodes[index]);
        if (event === undefined || event === null || event.type !== 'assistant/message') continue;
        const text = assistantText(event.data);
        if (text !== '') return text;
      } catch {
        /* 单条事件读不出来就继续往前找 */
      }
    }
  }
  if (typeof session.deriveMessages === 'function') {
    try {
      const messages = session.deriveMessages();
      if (Array.isArray(messages)) {
        for (let index = messages.length - 1; index >= 0; index -= 1) {
          const message = messages[index];
          if (message === undefined || message === null || message.role !== 'assistant') continue;
          const text = messageText(message);
          if (text !== '') return text;
        }
      }
    } catch {
      /* 派生失败时保持空串；调用方仍能把 status 告诉 A */
    }
  }
  return '';
}

/**
 * 把「最后一段助手文本」按结束状态分成**交付结论**与**过程稿**。
 *
 * 这是本次改动最核心的一条约定：只有 `complete` / `completed` 才算交付，文本进
 * `reply`；其余状态（还在跑、受阻、暂停、用户接管、超时、取消）的文本一律进
 * `progress`，并让调用方标 `deliverable: false`。这样「B 说了一段像结论的话」不会
 * 被当成「B 交出了结论」。
 *
 * @param status - 结束状态。
 * @param text - 最后一段助手文本。
 * @param reason - 结束原因（给 composeReply 拼在括号里）。
 * @param interruptedBy - `'user'` 表示用户手动停止。
 * @returns 统一的等待结果。
 */
function outcomeOf(status, text, reason = '', interruptedBy = '') {
  const delivered = status === 'complete' || status === 'completed';
  return {
    status,
    reply: delivered ? text : '',
    progress: delivered ? '' : text,
    reason: typeof reason === 'string' ? reason : '',
    interruptedBy: interruptedBy === 'user' ? 'user' : '',
  };
}

/** 目标模式在 `outcomeOf` 之上再带一个「已推进到第几轮」。 */
function goalOutcome(status, text, reason, interruptedBy, rounds) {
  return { ...outcomeOf(status, text, reason, interruptedBy), rounds: rounds ?? 0 };
}

/**
 * 这条 `turn/end` 是不是「用户按了停止」。
 *
 * 真实事件形状是 `{ kind: 'aborted', reason: { kind: 'user' } }`（见 dsh-session 的
 * `TurnEndReasonMap`）。用户停目标会话时走的就是这条；A 自己取消等待不会产生目标侧的
 * `turn/end`，所以这里可以安全地把它当成「用户接管了目标」。
 *
 * @param event - `session/event` 事件。
 * @returns 是就返回 true。
 */
export function isUserStop(event) {
  if (event === undefined || event === null || event.type !== 'turn/end') return false;
  const reason = event.data?.reason;
  return reason?.kind === 'aborted' && reason.reason?.kind === 'user';
}

/**
 * 目标会话此刻是不是正忙；忙的话返回一句可以直接抛出去的说明。
 *
 * 为什么**拒绝**而不是排队：用户对这套功能的前提说得很清楚 ——「B、C 要空闲」。
 * 排队看似更宽容，实际会让「一轮结束」这个唯一的结果信号变得不可靠：我们的消息排在
 * 别人那一轮后面时，`turn/end` 先到的是**别人**的结束，于是取回来的回复对不上人。
 * 与其猜，不如如实拒绝，让人等目标空闲了再派。
 *
 * 冷会话（`ctx.agents.get` 取不到）一律当作空闲：它没有活着的回合，唤醒就是一次
 * 干净的新轮次，不会撞上别人的结束信号。
 *
 * @param ctx - 宿主上下文。
 * @param binding - 目标绑定 `{ id, label }`。
 * @returns 忙的时候是一句人话，空闲时 null。
 */
export function runningText(ctx, binding) {
  const agents = ctx.get('agents');
  if (agents === undefined || agents === null || typeof agents.get !== 'function') return null;
  let live;
  try {
    live = agents.get(binding.id);
  } catch {
    return null;
  }
  if (live === undefined || live === null) return null;
  if (live.status !== 'running') return null;
  return '目标会话「' + binding.label + '」正在跑一个回合，暂时不能接新任务。'
    + '等它闲下来再派；如果它正在做你派出去的那件事，可以用 dispatch_task 带 task 发纠正。';
}

/**
 * 等目标会话把「我们投进去的那条消息」跑完。
 *
 * 事件筛选的两道闸：
 *   - `user/message` 且 `source.rpcId === requestId` —— 认领我们这条消息，记下它的
 *     seq。在它之前的事件一律不收集（那可能是目标会话上一轮还在跑）。
 *   - 认领之后、seq 更大的 `assistant/message` 收集文本；遇到 `turn/end` 收尾。
 *
 * 三种结束方式：
 *   - 正常：返回那一轮的结束原因（completed / aborted / error / blocked）；
 *     只有 `completed` 的文本进 `reply`，其余状态一律进 `progress`（过程稿）；
 *   - 用户按停止：返回 `interrupted`，并注明 `interruptedBy: 'user'`；
 *   - 超时 / 取消：同样把已收到的文本放进 `progress`，不冒充结论。
 *
 * @param ctx - 宿主上下文（用来订阅 `session/event`）。
 * @param targetId - 目标会话 id。
 * @param requestId - 本次投递的一次性 id（会写进消息的 rpcId）。
 * @param signal - 调用方的取消信号。
 * @param options - `{ timeoutMs }`：普通派单用默认 20 分钟，咨询可以更短。
 * @returns `{ status, reply, progress, reason, interruptedBy }`。
 */
export function waitForTurn(ctx, targetId, requestId, signal, options) {
  const timeoutMs = Number.isInteger(options?.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : DISPATCH_TIMEOUT_MS;
  return new Promise((resolve) => {
    let claimed = false;
    let acceptSeq = -1;
    let lastText = '';
    let settled = false;
    let timer = null;
    let off = () => {};
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      try {
        off();
      } catch {
        /* 取消订阅失败不该盖住结果 */
      }
      signal.removeEventListener('abort', onAbort);
      resolve(outcome);
    };
    const onAbort = () => finish(outcomeOf('cancelled', lastText));
    off = ctx.on('session/event', (session, event) => {
      if (settled || session === undefined || event === undefined) return;
      if (session.id !== targetId) return;
      if (event.type === 'user/message') {
        const source = event.data === undefined ? undefined : event.data.source;
        if (source !== undefined && source !== null && source.rpcId === requestId) {
          claimed = true;
          acceptSeq = event.seq;
        }
        return;
      }
      if (!claimed || event.seq <= acceptSeq) return;
      if (event.type === 'assistant/message') {
        const text = assistantText(event.data);
        if (text !== '') lastText = text;
        return;
      }
      if (event.type === 'turn/end') {
        // 用户按停止：这一轮不是「做完了」，而是「被接管了」。
        if (isUserStop(event)) {
          finish(outcomeOf(STATUS_INTERRUPTED, lastText, '用户手动停止了目标会话。', 'user'));
          return;
        }
        const kind = event.data?.reason?.kind;
        finish(outcomeOf(typeof kind === 'string' ? kind : 'completed', lastText));
      }
    });
    if (signal.aborted) {
      finish(outcomeOf('cancelled', ''));
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => finish(outcomeOf('timeout', lastText)), timeoutMs);
    /*
     * 兜底定时器**不许吊住事件循环**：它最长由调用方指定（派单与咨询默认 20 分钟），
     * 而它唯一的作用是「万一没人叫醒这个 Promise」。在长驻宿主里这没什么，但在短命进程
     * （离线测试、一次性脚本）里，一个没人再等的计时器会让进程白白挂到超时才退出。
     */
    timer.unref?.();
  });
}

/**
 * 等目标会话把「目标」推进到终态。
 *
 * 与 `waitForTurn` 的区别在于「完成」的定义：一轮结束不等于任务做完 —— 目标模式的价值
 * 恰恰是它会在多轮里继续推进。所以这里等的是 **goal 的 phase 离开 active**
 * （complete / blocked / paused），而不是某一个 turn/end。
 *
 * 三个细节：
 *   - 每收到一条该会话的事件就读一次 goal：goal 变化本身就是会话事件，不必自己维护状态；
 *   - 助手文本取**最后一个非空**的：终态 `complete` 时它就是交付结论；其余状态（还在跑、
 *     受阻、暂停、用户接管、超时）一律作为**过程稿**，因为最后一轮也可能被后面推翻；
 *   - `turn/end` 的 `aborted.user` 是「用户按了停止」：立刻收口成 `interrupted`，
 *     不能等 goal 变 paused（用户停普通轮时 goal 仍 active，会一直等到切片超时）。
 *
 * @param ctx - 宿主上下文。
 * @param agent - 目标会话的活 agent。
 * @param signal - 调用方取消信号。
 * @returns `{ status, reply, progress, reason, interruptedBy, rounds }`。
 */
export function waitForGoal(ctx, agent, signal, options) {
  const goals = ctx.get('goals');
  const sliceMs = options?.sliceMs ?? DISPATCH_SLICE_MS;
  const sessionId = agent.session === undefined ? undefined : agent.session.id;
  /*
   * 纠正的中间窗口（disarm → 停当前轮 → 重发 → resume）里，classifyGoal 会把
   * `active + disarmed` 判成 paused。但目标马上会被重新 arm，这不是真的停止 ——
   * 正在等待的派单方不能被这一拍打断（后台监视用 service.redirecting 做同样的事）。
   */
  const isRedirecting = () => {
    if (typeof options?.isRedirecting !== 'function') return false;
    try {
      return options.isRedirecting() === true;
    } catch {
      return false;
    }
  };
  return new Promise((resolve) => {
    let lastText = '';
    let settled = false;
    let timer = null;
    let off = () => {};
    const finish = (outcome) => {
      if (settled) return;
      /*
       * 只在「真正交付」且实时文本为空时恢复历史。`running` 切片不读历史：
       * 它只是过程稿，恢复旧结论会误导 A 以为 B 已经做完。
       */
      let final = outcome;
      if ((final.status === 'complete' || final.status === 'completed') && final.reply === '') {
        const live = liveAgent(ctx, agent);
        const recovered = lastAssistantText(live === undefined ? undefined : live.session);
        if (recovered !== '') final = { ...final, reply: recovered };
      }
      settled = true;
      if (timer !== null) clearTimeout(timer);
      try {
        off();
      } catch {
        /* 取消订阅失败不该盖住结果 */
      }
      signal.removeEventListener('abort', onAbort);
      resolve(final);
    };
    const onAbort = () => finish(goalOutcome('cancelled', lastText, '', '', rounds()));
    /**
     * 读一次目标状态，并合成为派单状态。
     *
     * 读不到（agent 已不是活实例）时返回 `{ status: null }` —— 表示「不知道」，继续等。
     * 目标被清掉（`undefined`）时分类成 `cleared` —— 这是一种终态。
     *
     * 注意 `active + disarmed + agent idle` 会被分类成 `paused`：DSH 重启后
     * round-driver 只 disarm、不改 durable phase，继续把 `active` 当 running 会让 A
     * 永远看不到「已经停了」。
     */
    const read = () => {
      try {
        const live = liveAgent(ctx, agent);
        const view = goals.get(live);
        const state = classifyGoal(view, live);
        return {
          status: state.status,
          rounds: view === undefined || view === null ? 0 : (view.roundsStarted ?? 0),
          reason: state.reason,
        };
      } catch {
        return { status: null, rounds: 0, reason: '' };
      }
    };
    const rounds = () => read().rounds;
    /** 到了终态就收尾；`running` 不算终态，纠正窗口里的 paused 也不算。 */
    const settleIfTerminal = () => {
      const current = read();
      if (current.status === null || current.status === 'running') return false;
      if (current.status === 'paused' && isRedirecting()) return false;
      finish(goalOutcome(current.status, lastText, current.reason, '', current.rounds));
      return true;
    };
    off = ctx.on('session/event', (session, event) => {
      if (settled || session === undefined || sessionId === undefined || session.id !== sessionId) return;
      if (event !== undefined && event.type === 'assistant/message') {
        const text = assistantText(event.data);
        if (text !== '') lastText = text;
      }
      /*
       * 用户按停止：这不一定等得到 goal 变成 `paused`。
       *
       * 两种情况都要收口：
       *   - 停的是 goal 轮：goal-round-driver 会在 agent 空闲时把它置为 paused；
       *   - 停的是普通轮：goal 仍是 active，但自动推进已经被 disarm —— 再等下去
       *     只会让 A 一直看到 running，误以为 B 还在做。
       * 所以直接以 `turn/end` 的 `aborted.user` 为准，立刻告诉 A「用户接管了这一单」。
       */
      if (isUserStop(event)) {
        finish(goalOutcome(STATUS_INTERRUPTED, lastText, '用户手动停止了目标会话。', 'user', rounds()));
        return;
      }
      // 任何事件之后都重读一次：目标的推进与结束都体现在会话日志里。
      settleIfTerminal();
    });
    if (signal.aborted) {
      finish(goalOutcome('cancelled', '', '', '', 0));
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    /*
     * 进来先看一眼：目标可能在我们挂上监听之前就结束了（两次调用之间对方刚好做完）。
     * 少了这一步，续等的那一次会白等满 5 分钟才报「还在跑」。
     */
    if (settleIfTerminal()) return;
    timer = setTimeout(() => {
      const current = read();
      if (current.status === null || current.status === 'running'
        || (current.status === 'paused' && isRedirecting())) {
        // 还在跑（或正处于纠正的中间窗口）：带着目前的进度返回，让派单方接着等。
        finish(goalOutcome('running', lastText, '', '', current.rounds));
        return;
      }
      finish(goalOutcome(current.status, lastText, current.reason, '', current.rounds));
    }, sliceMs);
    timer.unref?.();
  });
}

/**
 * 把任务当作「目标」交给目标会话。
 *
 * 为什么走 `resolveAgent` 而不是直接 `agents.get`：目标可能是冷会话，需要按控制器自己的
 * 策略（预设、子代理归属）把它唤醒。`resolveAgent` 正是这条公开入口。
 *
 * @param ctx - 宿主上下文。
 * @param binding - 目标绑定。
 * @param objective - 写进目标的目标描述。
 * @param signal - 调用方取消信号。
 * @returns `{ status, reply, reason }`，或 `null` 表示这个部署没有目标服务、应回落到普通投递。
 */
export function goalSupport(ctx) {
  const sessions = ctx.get('sessionController');
  const goals = ctx.get('goals');
  if (goals === undefined || goals === null || typeof goals.create !== 'function') return null;
  if (sessions === undefined || sessions === null || typeof sessions.resolveAgent !== 'function') return null;
  return { sessions, goals };
}

/**
 * 唤醒目标会话并拿到它的活 agent。
 *
 * 走 `resolveAgent` 而不是 `agents.get`：目标可能是冷会话，需要按控制器自己的策略
 * （预设、子代理归属）把它唤醒 —— 这正是那条公开入口做的事。
 *
 * @param support - `goalSupport()` 的返回值。
 * @param binding - 目标绑定。
 * @returns 活的 agent。
 */
export async function resolveTargetAgent(support, binding) {
  const resolved = await support.sessions.resolveAgent(binding.id);
  if (resolved === undefined || resolved === null) {
    throw new Error('无法唤醒目标会话「' + binding.label + '」。');
  }
  if (resolved.error !== undefined) {
    if (resolved.error.code === 'session/not-found') {
      throw new Error('无法唤醒目标会话「' + binding.label + '」：目标会话不存在（可能已被删除或归档）。'
        + '请从任务分派画布移除指向它的连线，或重新创建并绑定一个会话。');
    }
    const message = resolved.error.message ?? resolved.error.code ?? '未知原因';
    throw new Error('无法唤醒目标会话「' + binding.label + '」：' + message);
  }
  return resolved.agent;
}

/**
 * 把一条任务投递给目标会话并等它停下来。
 *
 * 顺序很关键：**先装监听、再投递**。反过来的话，目标会话很快的那一轮可能在
 * `prompt()` 的 Promise 兑现之前就跑完并发出 `turn/end`，我们就永远等不到了。
 *
 * 投递失败时，那条「等待」必须被主动取消 —— 否则它会一直挂到 20 分钟超时，白白占着
 * 一个订阅。这里用一个内部 AbortController 把两条路并起来。
 *
 * @param ctx - 宿主上下文。
 * @param binding - 目标绑定 `{ id, label }`。
 * @param task - 任务正文（已由模型给出）。
 * @param sourceLabel - 发起方的显示名。
 * @param signal - 调用方取消信号。
 * @returns `{ status, reply }`。
 */
export async function deliverAndWait(ctx, binding, task, sourceLabel, signal) {
  const busy = runningText(ctx, binding);
  if (busy !== null) throw new Error(busy);
  const sessions = ctx.get('sessionController');
  if (sessions === undefined || sessions === null || typeof sessions.prompt !== 'function') {
    throw new Error('这个部署没有会话服务（sessionController），没法向另一个会话投递任务。');
  }
  const requestId = randomUUID();
  const inner = new AbortController();
  const onOuterAbort = () => inner.abort();
  if (signal.aborted) inner.abort();
  signal.addEventListener('abort', onOuterAbort, { once: true });
  const waiting = waitForTurn(ctx, binding.id, requestId, inner.signal);
  let accepted;
  try {
    /*
     * 第二个参数是 **AbortSignal**，不是消息来源。
     *
     * `SessionController.prompt(request, signal)` 的第一行就是 `signal.throwIfAborted()`
     * （见 dsh-api-session-controller 的 lib/index.js），而 `user-rpc` 那条消息来源是
     * 它自己用 `request.requestId` 拼出来的 —— 所以这里只交信号，不交 source。
     * 传错会得到「signal.throwIfAborted is not a function」，也就是这条注释的由来。
     *
     * 交的是 `inner.signal`（已与调用方信号联动）：用户在 A 那边按停止时，正在进行的
     * 投递也会被取消，而不是先把消息塞进 B 再丢掉等待。
     */
    accepted = await sessions.prompt(
      {
        requestId,
        sessionId: binding.id,
        mode: 'queue',
        content: [{ type: 'text', text: wrapTask(task, sourceLabel) }],
      },
      inner.signal,
    );
  } catch (reason) {
    inner.abort();
    await waiting.catch(() => undefined);
    throw new Error('向目标会话投递任务失败：' + errorText(reason));
  }
  if (accepted === undefined || accepted === null || accepted.accepted !== true) {
    inner.abort();
    await waiting.catch(() => undefined);
    throw new Error('目标会话没有接受这条任务。');
  }
  /*
   * 联动必须在**整个等待期间**都挂着，所以解绑放在这里而不是 `finally`。
   *
   * 踩过的坑：第一版把 `signal.removeEventListener` 写进 `prompt()` 那一段的
   * `finally`，于是投递一返回联动就断了 —— 用户在 A 那边按停止时，正在等 B 的这个
   * 等待收不到任何通知，会一直挂到 20 分钟兜底。而「投递完成后等 B 跑完」正是这段
   * 功能里**最长**、也最需要能取消的那一段。
   */
  try {
    return await waiting;
  } finally {
    signal.removeEventListener('abort', onOuterAbort);
  }
}

/**
 * 把一条咨询投递给目标会话，并等它回答完这一轮。
 *
 * 与 `deliverAndWait` 的差别：
 *   - 不建 goal、不查目标服务，老部署也能用；
 *   - 超时更短（咨询不该等 20 分钟）；
 *   - 包装用 `wrapConsult`，明确「这是咨询，不是派活」。
 *
 * 忙检查与派单一致：目标正在跑一个回合时直接拒绝，不排队。理由见 `runningText` ——
 * 把咨询混进目标正在执行的任务上下文，回答会不可靠，也会污染它正在做的事。
 *
 * @param ctx - 宿主上下文。
 * @param binding - 目标绑定 `{ id, label }`。
 * @param question - 问题正文。
 * @param sourceLabel - 发起方显示名。
 * @param signal - 调用方取消信号。
 * @param options - `{ timeoutMs }`。
 * @returns `{ status, reply, progress, reason, interruptedBy }`。
 */
export async function consultAndWait(ctx, binding, question, sourceLabel, signal, options) {
  const busy = runningText(ctx, binding);
  if (busy !== null) {
    throw new Error('目标会话「' + binding.label + '」正在跑一个回合，暂时不能接受咨询；等它闲下来再问。');
  }
  const sessions = ctx.get('sessionController');
  if (sessions === undefined || sessions === null || typeof sessions.prompt !== 'function') {
    throw new Error('这个部署没有会话服务（sessionController），没法向另一个会话投递咨询。');
  }
  const requestId = randomUUID();
  const inner = new AbortController();
  const onOuterAbort = () => inner.abort();
  if (signal.aborted) inner.abort();
  signal.addEventListener('abort', onOuterAbort, { once: true });
  const timeoutMs = Number.isInteger(options?.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : CONSULT_TIMEOUT_MS;
  const waiting = waitForTurn(ctx, binding.id, requestId, inner.signal, { timeoutMs });
  let accepted;
  try {
    /*
     * 只交 AbortSignal，不交 source：`SessionController.prompt(request, signal)` 在
     * 真实实现里固定把消息来源写成 `{ kind: 'user', rpcId }`。目标界面看到的是一条
     * 普通用户消息，来源靠 `wrapConsult` 的正文说明 —— 与派单链路完全一致。
     */
    accepted = await sessions.prompt(
      {
        requestId,
        sessionId: binding.id,
        mode: 'queue',
        content: [{ type: 'text', text: wrapConsult(question, sourceLabel) }],
      },
      inner.signal,
    );
  } catch (reason) {
    inner.abort();
    await waiting.catch(() => undefined);
    throw new Error('向目标会话投递咨询失败：' + errorText(reason));
  }
  if (accepted === undefined || accepted === null || accepted.accepted !== true) {
    inner.abort();
    await waiting.catch(() => undefined);
    throw new Error('目标会话没有接受这条咨询。');
  }
  /*
   * 联动必须挂满整个等待期：投递一返回就解绑的话，用户在 A 那边按停止时，
   * 正在等目标回答的这个 Promise 收不到通知，会一直挂到超时。
   */
  try {
    return await waiting;
  } finally {
    signal.removeEventListener('abort', onOuterAbort);
  }
}
