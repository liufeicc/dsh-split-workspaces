/**
 * 多工作区平铺 —— 绑定关系、派单状态与布局落盘的宿主服务。
 *
 * 委派部分在 Host 侧只有一张表：`ownerId → Array<{ id, label, note? }>`，外加两个
 * 辅助索引（显示名、进行中的派单）。布局是另一份独立文件（`host.layout.js`），
 * 不混进这张表。客户端是选择的唯一权威，每次把完整集合推上来；
 * 这里只负责「原样存住、落盘、通知订阅者」。
 *
 * 服务本身不投递、不等待 —— 那是 `host.wait.js` 与 `host.tool.js` 的事。这样
 * 「表怎么存」与「任务怎么送」可以分别测。
 *
 * @module @local/dsh-split-workspaces/host-service
 */

import {
  DISPATCH_SLICE_MS,
  REPORT_HISTORY_CHARS,
  REPORT_HISTORY_MESSAGES,
  REPORT_MAX_CHARS,
  REPORT_TIMEOUT_MS,
  STOP_TIMEOUT_MS,
} from './host.constants.js';
import { loadReviews, loadStore, makeTarget, saveReviews, saveStore } from './host.store.js';
import { loadLayoutFile, saveLayoutFile } from './host.layout.js';
import { loadTargets, saveTargets } from './host.targets.js';
import { appendActivity, loadActivity, saveActivity } from './host.activity.js';
import { addNote, loadNotes, removeNote, saveNotes, updateNote } from './host.notes.js';
import { readCardStates, readSessionContent } from './host.states.js';
import { WORK_NOTE_MAX_CHARS, loadWorkNotes, saveWorkNotes } from './host.worknotes.js';
import { classifyGoal } from './host.goal-state.js';

/**
 * 绑定关系与工具执行的全部状态。
 *
 * 只有一张表：`ownerId → Array<{ id, label, note? }>`。`ownerId` 是发起方的会话 id，
 * 数组是**按用户在界面上勾选的顺序**排的 —— 这个顺序同时就是 `target` 参数里
 * 数字序号的依据（1 是第一个）。
 */
export class PaneDispatchService {
  /** @param ctx - 本行的宿主上下文。 */
  constructor(ctx) {
    this.ctx = ctx;
    /** ownerId → 绑定数组。 */
    this.bindings = new Map();
    /**
     * 诊断计数：客户端到底有没有跟 Host 对过话。
     *
     * 为什么值得记：绑定表**只有一条来路** —— 浏览器在设计模式里画完箭头，通过
     * `paneDispatch.set` 推上来。于是「工具说没有箭头」有两种完全不同的病因：
     *   - `set` 一次都没发生过 → 界面那半边没同步（客户端没重载、远端命名空间没挂上）；
     *   - `set` 发生过，但表里没有这个会话 → 箭头画给了别的窗格，或者方向反了。
     * 这两件事用户要做的事完全不一样，所以错误信息里必须能分开。
     */
    this.stats = { list: 0, set: 0 };
    /**
     * 派单视觉事件队列（只给浏览器播放光效用，不落盘、不进模型）。
     *
     * 每次「真的开始派一单」时追加一条 `{ seq, type: 'dispatch', source, targets, at }`；
     * 客户端每 300ms 用 `pullVisual({ since })` 取增量。它必须活在 Host 上：主会话可能
     * 没有铺在平铺面板里，只有 Host 知道这次派单从哪来、要飞向谁。
     */
    this.visualSeq = 0;
    this.visualEvents = [];
    /** 绑定变化后的回调（apply 用它在有活的会话时重建作用域工具）。 */
    this.listeners = new Set();
    /** ownerId → 这个会话的显示名（客户端随每次同步带上来）。 */
    this.labels = new Map();
    /**
     * 还没结清的派单：`「owner\u0000target」 → { settled, controller, progress, replaced }`。
     *
     * 它同时承担三件事：
     *   1. 区分「新派一单」与「接着等上一单」—— 有记录就是续等，不重建目标；
     *   2. 区分「接着等」与「纠正」—— 记录还在、`settled` 为空，说明目标正在跑，
     *      这时带 task 的调用是纠正，不是新任务；
     *   3. 存结果 —— `settled` 由后台监视在目标终态时写入；`progress` 是还没结算时的
     *      最新过程稿，供 `wait: none` 中途查看。
     * 领取（或撤箭头、卸载）之后条目被删掉，于是下一次调用又回到「新派」。
     */
    this.pending = new Map();
    /**
     * 正在执行「纠正」的目标：`ownerId\u0000targetId`。
     *
     * 纠正的中间态是 `goals.disarm` → 停当前轮 → 重发 → `resume`。这期间目标会短暂
     * 处于 `active + disarmed + idle`，与「Host 重启后停住」长得一模一样；后台监视
     * 如果这时结算，就会把一次正在进行的纠正误判成停止。这里记一个短命的窗口，
     * `watchDetached` 看到这个 key 时不把 disarmed 当终态。
     */
    this.redirecting = new Set();
    /**
     * 用户手动停止过的目标：`ownerId\u0000targetId`。
     *
     * `interruptedBy: 'user'` 的证据原先只活在 `pending` 里。A 取走中断结果之后
     * pending 被删掉，之后再调 `control_task resume` 就查不到「这是用户停的」——
     * 用户明确要求「不能越过用户自动唤醒」，所以这里把证据留到目标重新运行或
     * 接到新任务为止。
     *
     * 只活在内存里：Host 重启后 pending 也没了，这一轮就不再知道是谁停的；
     * 这种情况下由工具描述约束模型先问用户。
     */
    this.humanStopped = new Set();
    /**
     * 已经交付、还没审核的单子：`「owner\u0000target」 → { target, status, excerpt, at }`。
     *
     * 为什么要单独存：结论一旦被取走，`pending` 里那条记录就删了；而「验收」是交付之后
     * 的下一道闸 —— 没有这份状态，主会话派完一个立刻给同一个目标塞下一单，上一单的
     * 结论就没人看了。按目标记，只拦同一个 worker，不拖累其他空闲目标。
     *
     * **会落盘**（`storages/pane_dispatch_reviews.json`）：Host 重启后这条账继续有效。
     * 结论本身留在目标会话的历史里，主会话重启后照样能回去复核，所以没有理由把闸放开。
     */
    this.reviews = new Map();
    /**
     * 派单目标：`targetSessionId → { id, workspaceId, createdAt }`。
     *
     * 目标是一个真实会话，只是额外多这条记录 —— 空白会话默认不显示，带记录的空会话
     * 要在所有会话列表里显示成「未命名目标」。它**独立落盘**，创建即存在，不靠
     * 「保存画布」；画布只保存节点、边和位置。
     */
    this.targets = new Map();
    for (const target of loadTargets()) {
      this.targets.set(target.id, target);
    }
    /**
     * 每张卡片的「工作说明」：`sessionId → { text, messageId, updatedAt }`。
     *
     * 它不属于某条箭头：同一个会话被多个 A 派单时，工作说明是会话自己的长期
     * 工作方式，所有 A 共享。落盘在 `storages/pane_work_notes.json`。
     */
    this.workNotes = loadWorkNotes();
    /** 便签墙（所有工作区共享）：`[{ id, text, color, createdAt, updatedAt }]`。 */
    this.notes = loadNotes();
    /** 活动流：内存 seq/事件，落盘只留最近 50 条。 */
    this.activity = loadActivity();
    /**
     * 已经结清过的派单（`ownerId\u0000targetId`）。
     *
     * 只用来挡住「重启认领」的误判：正常领取之后 pending 会空，但目标上的 goal 还在，
     * 没有这份墓碑就会被重新认成孤儿。它**不跨进程** —— 重启后清空，正是想要的语义：
     * 只有跨进程丢掉的才算孤儿。
     */
    this.concluded = new Set();
    /**
     * 正在进行「重启认领」的发起方会话：`ownerId → Promise<number>`。
     *
     * 认领要读目标状态、还要挂后台监视，重入会挂出第二条监视。所以同一个发起方同时
     * 只允许一次认领在跑；**后到的那次等待同一个 Promise**，而不是像旧实现那样直接
     * 返回 0 —— 否则工具调用会误以为「没有可接着等的派单」，紧接着的新派单还可能
     * 跳过 complete goal 的审核闸。
     */
    this.adopting = new Map();
    /** 一段等多久。测试里会把它压到几十毫秒。 */
    this.sliceMs = DISPATCH_SLICE_MS;
    /**
     * 停止时等目标真正 idle 的上限。
     *
     * 放在服务上而不是写死在 `host.control.js`：测试要把 30 秒压到几十毫秒，才能
     * 在不真等半分钟的情况下验证「超时返回 stopping、且不谎报 paused」。
     */
    this.stopTimeoutMs = STOP_TIMEOUT_MS;
    /*
     * 只读汇报的默认参数。
     *
     * 放在服务上而不是写死在 host.report.js：测试要把超时压到几十毫秒、把历史上限
     * 压到几条消息，才能在不 sleep 一分钟的情况下验证超时与截断。
     */
    this.reportTimeoutMs = REPORT_TIMEOUT_MS;
    this.reportHistoryMessages = REPORT_HISTORY_MESSAGES;
    this.reportHistoryChars = REPORT_HISTORY_CHARS;
    this.reportMaxChars = REPORT_MAX_CHARS;
    /*
     * 启动时把上次的绑定表读回来。
     *
     * 这样「重启 Host」与「刷新页面」都不会丢掉用户画的树 —— 前者靠这里，后者靠客户端
     * 挂载时 `list()` 一遍再采纳（见 `client.view.js`）。
     */
    const stored = loadStore();
    for (const owner of stored.owners) {
      this.bindings.set(owner.id, owner.targets.map((item) => Object.freeze(makeTarget(item.id, item.label, item.note))));
      this.labels.set(owner.id, owner.label);
    }
    /*
     * 待审核记录全部读回来，**不在启动时按绑定表裁剪**。
     *
     * 为什么：绑定表读盘失败（文件缺失、损坏、时序）时，旧实现会把「当前绑定表里
     * 没有」误判成「箭头被删了」，然后立刻 persist 把审核账永久清空。审核账是跨重启
     * 的事实，不能因为另一份文件读不到就丢掉。真正撤掉的箭头会在客户端下一次
     * `set()` 时被清理；在那之前，多余记录也不会拦住任何目标（工具只按当前绑定表
     * 解析目标）。
     */
    for (const row of loadReviews().entries) {
      this.reviews.set(row.owner + '\u0000' + row.target, {
        target: row.label,
        status: row.status,
        excerpt: row.excerpt,
        at: row.at,
      });
    }
  }

  /**
   * 订阅「某个发起方的绑定变了」。
   * @param listener - 收到 ownerId；抛错会被吞掉，不影响其它订阅者。
   * @returns 取消订阅。
   */
  onChange(listener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 把当前内存里的绑定表原样写成落盘格式。 */
  snapshotOwners() {
    const owners = [];
    for (const [id, targets] of this.bindings) {
      owners.push({
        id,
        label: this.labels.get(id) ?? id,
        targets: targets.map((item) => (item.note === undefined
          ? { id: item.id, label: item.label }
          : { id: item.id, label: item.label, note: item.note })),
      });
    }
    return owners;
  }

  /** 把当前内存里的待审核记录原样写成落盘格式。 */
  snapshotReviews() {
    const entries = [];
    for (const [key, entry] of this.reviews) {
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

  /**
   * 把待审核记录写回磁盘。
   *
   * 落盘失败不抛：审核/派单的主流程不该因为一次写盘失败而中断 —— 内存里的闸还在，
   * 只是这一条记录熬不过下一次重启。
   *
   * @returns 是否写成功。
   */
  persistReviews() {
    return saveReviews(this.snapshotReviews());
  }

  /**
   * 现有的委派关系，写成 `派出方 → 目标1、目标2` 的样子。
   *
   * 这里必须**分别**取派出方名与目标名。第一版写错过：遍历的是目标数组却当成派出方
   * 报出去，于是错误信息说「箭头是从 A 出发的」，而 A 其实是目标 —— 用户照着这句去
   * 检查，越查越远。
   *
   * @returns 每项 `{ from, to: string[] }`。
   */
  relations() {
    const list = [];
    for (const [owner, targets] of this.bindings) {
      const from = this.labels.get(owner) ?? owner;
      list.push({ from, to: targets.map((item) => item.label) });
    }
    return list;
  }

  /**
   * 整体替换某个会话的绑定集合（客户端每次勾选/取消都发完整的一份）。
   *
   * 为什么是「整体替换」而不是「增删一项」：客户端才是选择的唯一权威，它手里的状态
   * 就是用户看到的状态；让它每次把完整集合发过来，「Host 与界面不一致」这类问题从
   * 结构上就不存在。
   *
   * @param request - `{ owner, targets: [{ id, label }] }`。
   * @returns `{ ok: true, count }`。
   */
  set(request) {
    this.stats.set += 1;
    const owner = typeof request?.owner === 'string' ? request.owner.trim() : '';
    if (owner === '') throw new Error('paneDispatch.set 需要 owner（发起方会话 id）');
    const ownerLabel = typeof request?.ownerLabel === 'string' ? request.ownerLabel.trim() : '';
    if (ownerLabel !== '') this.labels.set(owner, ownerLabel);
    const raw = Array.isArray(request?.targets) ? request.targets : [];
    const seen = new Set();
    const next = [];
    for (const item of raw) {
      const id = typeof item?.id === 'string' ? item.id.trim() : '';
      if (id === '' || id === owner || seen.has(id)) continue;
      seen.add(id);
      const label = typeof item?.label === 'string' ? item.label.trim() : '';
      next.push(Object.freeze(makeTarget(id, label, item?.note)));
    }
    if (next.length === 0) {
      this.bindings.delete(owner);
      this.labels.delete(owner);
    } else this.bindings.set(owner, next);
    /*
     * 箭头被删掉就是授权被撤回，「还在等这个目标」也必须一起作废。
     *
     * 不清的话，模型下次「省略 task 接着等」会等一个已经不该再等的目标 —— 而用户在
     * 界面上看到的是「这条箭头我已经删了」。
     */
    const kept = new Set(next.map((item) => item.id));
    for (const key of [...this.pending.keys()]) {
      const [pendingOwner, target] = key.split('\u0000');
      if (pendingOwner === owner && !kept.has(target)) this.forget(key);
    }
    /*
     * 撤箭头同样撤回「上一单待审核」：这个目标已经不该再从这个会话接活了，
     * 留一条审不了、又拦不住（因为不再可派）的记录只会让状态越积越脏。
     */
    let reviewsChanged = false;
    for (const key of [...this.reviews.keys()]) {
      const [reviewOwner, target] = key.split('\u0000');
      if (reviewOwner === owner && !kept.has(target)) {
        this.reviews.delete(key);
        reviewsChanged = true;
      }
    }
    if (reviewsChanged) this.persistReviews();
    // 每次改动都落盘：箭头是人工一条条画的，频率极低，不值得为它做防抖。
    this.saved = saveStore(this.snapshotOwners());
    for (const listener of [...this.listeners]) {
      try {
        listener(owner);
      } catch {
        /* 一个订阅者出错不该影响绑定本身已经写入的事实 */
      }
    }
    return { ok: true, count: next.length, saved: this.saved };
  }

  /**
   * 记录一次派单开始，供浏览器播放「主窗格 → 目标窗格」的光点。
   *
   * **只在真的开始投递时调用**：续等（没有 task）、审核、预检失败都不该让光点飞。
   * 队列只保留最近 64 条，避免长时间运行时无限增长；重启后清空，旧派单不会被重播。
   *
   * @param sourceSessionId - 发起派单的会话 id。
   * @param targetSessionIds - 本次实际要投递的目标会话 id 数组。
   */
  noteDispatch(sourceSessionId, targetSessionIds) {
    if (typeof sourceSessionId !== 'string' || sourceSessionId === '') return;
    const targets = Array.isArray(targetSessionIds)
      ? targetSessionIds.filter((id) => typeof id === 'string' && id !== '')
      : [];
    if (targets.length === 0) return;
    this.visualSeq += 1;
    this.visualEvents.push({
      seq: this.visualSeq,
      type: 'dispatch',
      source: sourceSessionId,
      targets,
      at: Date.now(),
    });
    if (this.visualEvents.length > 64) this.visualEvents.splice(0, this.visualEvents.length - 64);
    for (const target of targets) this.recordActivity('dispatch', sourceSessionId, target);
  }

  /**
   * 记一条活动流事件。
   *
   * @param kind - `dispatch` / `complete` / `blocked` / `paused` / `interrupted` /
   *   `review` / `corrected` / `stopped` / `unknown`。
   * @param source - 发起方会话 id；没有时传空串。
   * @param target - 目标会话 id。
   * @param detail - 可选的一句补充。
   */
  recordActivity(kind, source, target, detail) {
    if (typeof target !== 'string' || target === '') return;
    appendActivity(this.activity, kind, source, target, detail);
    saveActivity(this.activity.events);
  }

  /**
   * 取 `since` 之后的活动流事件。
   *
   * @param request - `{ since?: number }`。
   * @returns `{ events, latest }`。
   */
  readActivity(request) {
    const raw = Number(request?.since);
    const since = Number.isFinite(raw) ? raw : 0;
    return {
      events: this.activity.events.filter((event) => event.seq > since),
      latest: this.activity.seq,
    };
  }

  /**
   * 卡片条要的轻量状态：谁在跑、什么阶段、surface 到哪个节点。
   *
   * @param request - `{ sessionIds: string[] }`。
   * @returns `{ ok: true, cards }`。
   */
  readCardStates(request) {
    return readCardStates(this.ctx, request);
  }

  /**
   * 某个会话最近一次的输入与回答（大文本，按需取）。
   *
   * @param request - `{ sessionId }`。
   * @returns `{ ok: true, content }`。
   */
  readSessionContent(request) {
    return readSessionContent(this.ctx, request);
  }

  /**
   * 读便签墙。
   *
   * @returns `{ ok: true, notes }`。
   */
  listNotes() {
    return { ok: true, notes: this.notes.map((note) => ({ ...note })) };
  }

  /**
   * 新建便签。
   *
   * @param request - `{ text, color? }`。
   * @returns `{ ok: true, note }`。
   */
  addNote(request) {
    const note = addNote(this.notes, request);
    saveNotes(this.notes);
    return { ok: true, note: { ...note } };
  }

  /**
   * 修改便签。
   *
   * @param request - `{ id, text?, color? }`。
   * @returns `{ ok: true, note }`。
   */
  updateNote(request) {
    const note = updateNote(this.notes, request);
    saveNotes(this.notes);
    return { ok: true, note: { ...note } };
  }

  /**
   * 删除便签。
   *
   * @param request - `{ id }`。
   * @returns `{ ok: true }`。
   */
  removeNote(request) {
    removeNote(this.notes, request);
    saveNotes(this.notes);
    return { ok: true };
  }

  /**
   * 取 `since` 之后的派单视觉事件。
   *
   * 客户端首次挂载时先只读 `latest`、不播放历史事件，否则刷新页面会把很久以前的
   * 派单重新飞一遍。返回 `latest` 让客户端记住水位。
   *
   * @param request - `{ since: number }`。
   * @returns `{ events: Array, latest: number }`。
   */
  pullVisual(request) {
    const raw = Number(request?.since);
    const since = Number.isFinite(raw) ? raw : 0;
    return {
      events: this.visualEvents.filter((event) => event.seq > since),
      latest: this.visualSeq,
    };
  }

  /**
   * 列出全部绑定，供客户端启动时重建界面。
   *
   * 为什么需要它：绑定存在 Host 内存里，而浏览器页面刷新会丢掉客户端状态。没有
   * `list`，用户刷新一次页面之后，「分派给谁」的勾选就看起来被清空了，而工具其实
   * 还认得目标 —— 两边不一致比清空更难排查。
   *
   * @returns `{ targets: [{ owner, items: [{ id, label }] }] }`。
   */
  /**
   * 读出全部绑定。
   *
   * `request` 这个形参**现在没用到，但必须留着**：
   * Typert 网关按**宿主方法的签名**校验调用参数，客户端描述符里声明了名为 `request`
   * 的参数、实际也会发 `{ request: {} }`，宿主这边少一个形参就会被判成
   * `args fields do not match the descriptor: unexpected "request"`。
   *
   * 这个错误真机上出现过：`set` 有形参所以一直正常，`list` 没有，于是**箭头能存下来、
   * 却永远读不回去**（刷新/重启就"没了"）。留着它也给将来的筛选条件留了位置。
   *
   * @param request - 目前忽略；将来可放「只要某个发起方的绑定」之类的筛选。
   * @returns `{ targets: [{ owner, ownerLabel, items }] }`。
   */
  list(request) {
    void request;
    this.stats.list += 1;
    const targets = [];
    for (const [owner, items] of this.bindings) {
      targets.push({
        owner,
        ownerLabel: this.labels.get(owner) ?? owner,
        items: items.map((item) => makeTarget(item.id, item.label, item.note)),
      });
    }
    return { targets };
  }

  /**
   * 读取任务分派卡片的实时状态：目标阶段 + 待审核计数。
   *
   * 为什么不能只靠客户端会话列表：`sessions.list` 只知道回合 running/idle，
   * 不知道这个会话有没有 goal、goal 是否 paused/blocked/complete，更不知道
   * 有没有交付在等审核。目标状态只活在 Host 的 `goals` 服务里，审核账只活在本
   * 服务的 `reviews` 里，所以必须由 Host 合成一次再交给卡片显示。
   *
   * 读 goal 走 `agents.get(id)` 拿活 agent；冷会话取不到 agent 时按「读不到」处理
   * （不为了看状态去 `resolveAgent` 唤醒它，那会产生副作用）。
   *
   * @param request - `{ sessionIds: string[] }`。
   * @returns `{ states: { [sessionId]: { goal, terminal, reviewOwned, reviewWaiting } } }`。
   */
  readStates(request) {
    const raw = Array.isArray(request?.sessionIds) ? request.sessionIds : [];
    const ids = [];
    const seen = new Set();
    for (const id of raw) {
      if (typeof id !== 'string' || id === '' || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
      // 画布上的卡片数量有限；设个上限，避免一次远端调用被塞进整张会话表。
      if (ids.length >= 200) break;
    }
    const goals = this.ctx.get('goals');
    const agents = this.ctx.get('agents');
    const states = {};
    for (const id of ids) {
      let agent;
      try {
        agent = agents !== undefined && agents !== null && typeof agents.get === 'function'
          ? agents.get(id)
          : undefined;
      } catch {
        agent = undefined;
      }
      let view;
      if (goals !== undefined && goals !== null && typeof goals.get === 'function') {
        try {
          view = goals.get(agent);
        } catch {
          view = undefined;
        }
      }
      const goal = classifyGoal(view, agent);
      let reviewOwned = 0;
      let reviewWaiting = 0;
      for (const key of this.reviews.keys()) {
        const separator = key.indexOf('\u0000');
        if (separator < 0) continue;
        if (key.slice(0, separator) === id) reviewOwned += 1;
        if (key.slice(separator + 1) === id) reviewWaiting += 1;
      }
      /*
       * 只读补账：审核记录只在「派单交付」或「派新任务前的审核闸」落盘，
       * 目标自己跑完（goal complete）时并不会主动写账。这里按同一套真相
       * （complete goal）补计数，但不写账 —— 写账仍然只发生在审核动作里。
       * 否则卡片上永远看不到「待审核」，直到下次派单。
       */
      if (goal.status === 'complete' && reviewWaiting === 0) {
        for (const [ownerId, targets] of this.bindings) {
          if (ownerId === id) continue;
          if (targets.some((target) => target.id === id)) { reviewWaiting += 1; break; }
        }
      }
      if (reviewOwned === 0) {
        const owned = this.bindings.get(id) ?? [];
        for (const target of owned) {
          if (this.reviews.has(id + '\u0000' + target.id)) continue;
          let targetAgent;
          try {
            targetAgent = agents !== undefined && agents !== null && typeof agents.get === 'function'
              ? agents.get(target.id)
              : undefined;
          } catch {
            targetAgent = undefined;
          }
          let targetView;
          try {
            targetView = goals !== undefined && goals !== null && typeof goals.get === 'function'
              ? goals.get(targetAgent)
              : undefined;
          } catch {
            targetView = undefined;
          }
          if (classifyGoal(targetView, targetAgent).status === 'complete') reviewOwned += 1;
        }
      }
      states[id] = {
        goal: goal.status,
        terminal: goal.terminal,
        reviewOwned,
        reviewWaiting,
      };
    }
    return { states };
  }

  /**
   * 列出全部派单目标。
   *
   * 客户端启动时读一次，用来决定哪些空白会话要显示成「未命名目标」。
   * 返回浅拷贝，调用方改字段不影响服务状态。
   *
   * @param request - Typert 网关要求保留的形参。
   * @returns `{ targets: [{ id, workspaceId, createdAt }] }`。
   */
  listTargets(request) {
    void request;
    return { targets: [...this.targets.values()] };
  }

  /**
   * 登记一个派单目标；已存在时只更新工作区，保留创建时间。
   *
   * 写盘失败会回滚内存并抛错，让客户端能明确提示；不会留下「界面有、磁盘没有」的
   * 半截状态。
   *
   * @param request - `{ sessionId, workspaceId }`。
   * @returns `{ ok: true, target }`。
   */
  addTarget(request) {
    const id = typeof request?.sessionId === 'string' ? request.sessionId.trim() : '';
    const workspaceId = typeof request?.workspaceId === 'string' ? request.workspaceId.trim() : '';
    if (id === '' || workspaceId === '') {
      throw new Error('paneDispatch.addTarget: sessionId and workspaceId are required');
    }
    const existing = this.targets.get(id);
    const target = {
      id,
      workspaceId,
      createdAt: existing === undefined ? Date.now() : existing.createdAt,
    };
    this.targets.set(id, target);
    if (!saveTargets([...this.targets.values()])) {
      if (existing === undefined) this.targets.delete(id);
      else this.targets.set(id, existing);
      throw new Error('paneDispatch.addTarget: targets could not be saved');
    }
    return { ok: true, target };
  }

  /**
   * 删除一个派单目标记录。
   *
   * 只删记录，不删会话：会话由会话删除插件负责。没有这条记录时返回
   * `removed: false`，让调用方可以安全地重复清理。
   *
   * @param request - `{ sessionId }`。
   * @returns `{ ok: true, removed: boolean }`。
   */
  removeTarget(request) {
    const id = typeof request?.sessionId === 'string' ? request.sessionId.trim() : '';
    if (id === '') return { ok: true, removed: false };
    const existing = this.targets.get(id);
    if (existing === undefined) return { ok: true, removed: false };
    this.targets.delete(id);
    if (!saveTargets([...this.targets.values()])) {
      this.targets.set(id, existing);
      throw new Error('paneDispatch.removeTarget: targets could not be saved');
    }
    return { ok: true, removed: true };
  }

  /**
   * 读取当前 profile 的平铺布局。
   *
   * 布局存在 Host 磁盘上而不是浏览器 localStorage：桌面版重启会换端口，
   * localStorage 按 origin 隔离，旧布局读不到。这里返回客户端保存结构本身，
   * 字段版本和降级仍由客户端 `client.layout.js` 负责。
   *
   * @param request - Typert 网关要求保留的形参。
   * @returns 保存结构；没有保存过时返回 null。
   */
  readLayout(request) {
    void request;
    return loadLayoutFile();
  }

  /**
   * 覆盖保存当前布局。
   *
   * @param request - `{ layout: object }`。
   * @returns `{ ok: true }`；写盘失败时抛错，让远程调用返回明确错误。
   */
  writeLayout(request) {
    if (!saveLayoutFile(request?.layout)) {
      throw new Error('paneDispatch.writeLayout: layout could not be saved');
    }
    // 返回对象而不是裸 true：Typert 的 src-json 结果路径对原始布尔值不保证
    // 能原样回传，客户端会拿不到“写入成功”的确认。
    return { ok: true };
  }

  /**
   * 忘掉一条进行中的派单：先掐掉它在后台的监视，再删记录。
   *
   * 顺序不能反 —— 监视回调会在结束时写回 `settled`，先删的话那条回调会往一个已经
   * 不存在的对象上写，等于白跑一趟还占着订阅。
   *
   * @param key - `ownerId\u0000targetId`。
   */
  forget(key) {
    const entry = this.pending.get(key);
    try {
      entry?.controller?.abort?.();
    } catch {
      /* 掐监视失败不该拦着把记录删掉 */
    }
    this.pending.delete(key);
    /*
     * 留一个「已经结清」的墓碑。
     *
     * 为什么需要：`adoptOrphanGoals` 靠「pending 里没有 + 目标上还有本插件的 goal」
     * 来判断「这是 Host 重启丢掉的单子」。但**正常领取**之后 pending 也会没有，而目标
     * 上的 goal 还留着（尤其已经 complete 的）—— 没有墓碑就会被当成孤儿再认领一次，
     * A 于是拿到一条假的「Host 重启过」提示。
     *
     * 墓碑只活在内存里，重启后自然清空 —— 这正是我们要的语义：只有跨进程时才算孤儿。
     */
    this.concluded.add(key);
  }

  /**
   * 这个会话手上还没结清的派单（派出去没取结果的）。
   *
   * 用它来回答「A 收尾之前还有没有事没了」：只要有，就在 `agent/turn-stopping`
   * 时把 A 拉回来，而不是让回合静静地结束、结果等到用户下一次开口才被看见。
   *
   * @param ownerId - 发起方会话 id。
   * @returns 还没结清的条目数组。
   */
  outstanding(ownerId) {
    const list = [];
    for (const [key, entry] of this.pending) {
      if (key.startsWith(ownerId + '\u0000')) list.push({ key, entry });
    }
    return list;
  }

  /**
   * 记一条「已交付、待审核」。
   *
   * 只留结论开头一小段：未审核时要用它提醒主会话「你还有哪一单没验收」，但不能把
   * 整篇结论再灌一次上下文。
   *
   * @param ownerId - 发起方会话 id。
   * @param binding - 目标绑定 `{ id, label }`。
   * @param outcome - 交付结果 `{ status, reply }`。
   */
  markReviewNeeded(ownerId, binding, outcome) {
    const reply = typeof outcome?.reply === 'string' ? outcome.reply : '';
    this.reviews.set(ownerId + '\u0000' + binding.id, {
      target: binding.label,
      status: typeof outcome?.status === 'string' ? outcome.status : 'complete',
      excerpt: reply.length > 240 ? reply.slice(0, 240) + '…' : reply,
      at: Date.now(),
    });
    this.persistReviews();
    this.recordActivity('review', ownerId, binding.id);
  }

  /**
   * 某个目标有没有待审核的交付。
   *
   * @param ownerId - 发起方会话 id。
   * @param targetId - 目标会话 id。
   * @returns 记录；没有时 undefined。
   */
  reviewOf(ownerId, targetId) {
    return this.reviews.get(ownerId + '\u0000' + targetId);
  }

  /**
   * 列出某个发起方全部待审核记录。
   *
   * 工具在没有 pending、但审核账还有记录时用它给出一句准确的话，而不是笼统地
   * 「没有可接着等的派单」。返回的是浅拷贝，调用方改字段不会影响服务状态。
   *
   * @param ownerId - 发起方会话 id。
   * @returns `[{ targetId, target, status, excerpt, at }]`。
   */
  reviewEntries(ownerId) {
    const list = [];
    for (const [key, entry] of this.reviews) {
      const [owner, targetId] = key.split('\u0000');
      if (owner !== ownerId) continue;
      list.push({ targetId, ...entry });
    }
    return list;
  }

  /**
   * 取走待审核记录（审核通过或驳回都算审过）。
   *
   * @param ownerId - 发起方会话 id。
   * @param targetId - 目标会话 id。
   * @returns 被取走的记录；没有时 undefined。
   */
  takeReview(ownerId, targetId) {
    const key = ownerId + '\u0000' + targetId;
    const entry = this.reviews.get(key);
    if (entry !== undefined) {
      this.reviews.delete(key);
      this.persistReviews();
    }
    return entry;
  }

  /**
   * 取某个会话的工作说明记录。
   *
   * @param sessionId - 会话 id。
   * @returns `{ text, messageId, updatedAt }` 或 undefined。
   */
  workNoteOf(sessionId) {
    return typeof sessionId === 'string' && sessionId !== ''
      ? this.workNotes.get(sessionId)
      : undefined;
  }

  /**
   * 注入后记录新的工作说明消息 id；文本没变时不重复落盘。
   *
   * @param sessionId - 会话 id。
   * @param messageId - 新写入的 developer/message id。
   */
  recordWorkNoteMessage(sessionId, patch) {
    const record = this.workNoteOf(sessionId);
    if (record === undefined || patch === undefined || patch === null || typeof patch !== 'object') return;
    let changed = false;
    for (const key of ['messageId', 'reminderId']) {
      const value = patch[key];
      if (typeof value !== 'string') continue;
      if (record[key] === value) continue;
      record[key] = value;
      changed = true;
    }
    if (changed) saveWorkNotes(this.workNotes);
  }

  /**
   * 读一批会话的工作说明（客户端弹层打开时用）。
   *
   * @param request - `{ sessionIds?: string[] }`；省略时返回全部。
   * @returns `{ ok: true, notes: { [sessionId]: text } }`。
   */
  readWorkNotes(request) {
    const requested = Array.isArray(request?.sessionIds)
      ? new Set(request.sessionIds.filter((id) => typeof id === 'string' && id !== ''))
      : null;
    const notes = {};
    for (const [sessionId, record] of this.workNotes) {
      if (requested !== null && !requested.has(sessionId)) continue;
      notes[sessionId] = record.text;
    }
    return { ok: true, notes };
  }

  /**
   * 保存一张卡片的工作说明。
   *
   * 保留旧的 `messageId`：下一次 `agent/pre-step` 会据此找到旧节点并替换，
   * 不会在会话里留下两份同时生效的说明。
   *
   * @param request - `{ sessionId, text }`。
   * @returns `{ ok: true, text }`（text 已按上限截断）。
   */
  setWorkNote(request) {
    const sessionId = typeof request?.sessionId === 'string' ? request.sessionId.trim() : '';
    if (sessionId === '') throw new Error('paneDispatch.setWorkNote 需要 sessionId');
    const raw = typeof request.text === 'string' ? request.text.trim() : '';
    const text = raw.slice(0, WORK_NOTE_MAX_CHARS);
    const existing = this.workNotes.get(sessionId);
    this.workNotes.set(sessionId, {
      text,
      messageId: existing === undefined ? '' : existing.messageId,
      /* 保留短提醒的 id：说明变更时要能找到旧提醒并清掉它。 */
      reminderId: existing === undefined || typeof existing.reminderId !== 'string'
        ? ''
        : existing.reminderId,
      updatedAt: Date.now(),
    });
    saveWorkNotes(this.workNotes);
    return { ok: true, text };
  }

  /**
   * 删除一张卡片的工作说明。
   *
   * 记录保留到下一次注入：注入会用一条「已清空」占位替换旧说明，让模型知道旧规则
   * 不再生效；这里不能直接把记录删掉，否则旧 developer/message 会一直留在 surface。
   *
   * @param request - `{ sessionId }`。
   * @returns `{ ok: true }`。
   */
  removeWorkNote(request) {
    const sessionId = typeof request?.sessionId === 'string' ? request.sessionId.trim() : '';
    if (sessionId === '') throw new Error('paneDispatch.removeWorkNote 需要 sessionId');
    const existing = this.workNotes.get(sessionId);
    if (existing !== undefined) {
      this.workNotes.set(sessionId, {
        text: '',
        messageId: existing.messageId,
        updatedAt: Date.now(),
      });
      saveWorkNotes(this.workNotes);
    }
    return { ok: true };
  }

  /** 插件卸载时清空，避免热重载留下上一份绑定。 */
  clear() {
    for (const key of [...this.pending.keys()]) this.forget(key);
    this.bindings.clear();
    this.labels.clear();
    this.concluded.clear();
    this.adopting.clear();
    this.redirecting.clear();
    this.humanStopped.clear();
    this.reviews.clear();
    this.workNotes.clear();
    this.notes = [];
    this.activity = { seq: this.activity.seq, events: [] };
  }
}
