/**
 * 多工作区平铺 —— 自动加速（空闲会话内存回收）。
 *
 * ## 为什么需要 Host 侧回收
 *
 * DSH 的 live `Session` 会持有完整事件日志，且没有公开的按会话释放接口；
 * 打开过的大历史会话只要 Host 不重启就一直留在 `agents` / `sessions` 注册表里。
 * 本模块提供一个可关闭的后台回收器：
 *
 *   - 会话窗口关闭（没有任何 `session.follow` 订阅）后开始计时；
 *   - 同时 `agent.status` 为 `idle`、没有待处理输入、没有活跃 goal、
 *     没有被派单等待引用；
 *   - 连续 30 分钟不满足「运行中」条件，就调用核心补丁提供的
 *     `AgentLoop.releaseAgent(sessionId, { requireIdle: true, keepListed: true })`
 *     真正释放其内存；
 *   - 释放只清内存，不删日志；会话列表项通过 `keepListed` 保留，下次打开冷加载。
 *
 * 回收器的开关落盘在 `$DSH_HOME/storages/pane_auto_accelerate.json`，默认打开。
 * 核心补丁未安装时（`releaseAgent` / `followerCount` 不存在）本模块自动退化为
 * 空转，不会因为缺接口而误释放任何会话。
 *
 * @module @local/dsh-split-workspaces/host-accelerate
 */
import { freemem, homedir, totalmem } from 'node:os';
import { join } from 'node:path';
import { readJson, writeJsonAtomic } from './host.persist.js';

/** 空闲判定阈值：窗口关闭且连续 30 分钟没有运行。 */
export const AUTO_ACCELERATE_IDLE_MS = 30 * 60 * 1000;

/** 扫描间隔：每分钟看一次；实际释放最多比阈值晚一个扫描周期。 */
export const AUTO_ACCELERATE_TICK_MS = 60 * 1000;

/** 设置文件名。 */
const SETTING_FILE = 'pane_auto_accelerate.json';

/**
 * 读当前 Host 进程的 RSS 与本机总内存，供界面显示「DSH 内存占整机百分比」。
 *
 * 用 RSS 而不是 heapUsed：会话日志包含底层 Buffer / 各类缓存，RSS 更接近
 * 任务管理器里的实际占用；分母取整机物理内存。
 *
 * @returns `{ rss, total, percent }`（字节 / 字节 / 0~100 的百分数）。
 */
export function readMemoryUsage() {
  const total = totalmem();
  const rss = process.memoryUsage().rss;
  return {
    rss,
    total,
    percent: total > 0 ? (rss / total) * 100 : 0,
  };
}

/** 当前 DSH 主目录。 */
function dshHome() {
  const home = process.env.DSH_HOME;
  return home === undefined || home === '' ? join(homedir(), '.dsh') : home;
}

/** 自动加速设置文件位置。 */
function settingPath() {
  return join(dshHome(), 'storages', SETTING_FILE);
}

/**
 * 读取自动加速开关；文件缺失或损坏时默认打开。
 *
 * @returns 是否启用。
 */
export function loadAutoAccelerate() {
  const parsed = readJson(settingPath(), null);
  if (parsed !== null && typeof parsed === 'object' && typeof parsed.enabled === 'boolean') {
    return parsed.enabled;
  }
  return true;
}

/**
 * 写入自动加速开关（原子写）。
 *
 * @param enabled - 是否启用。
 * @returns 是否写入成功。
 */
export function saveAutoAccelerate(enabled) {
  return writeJsonAtomic(settingPath(), { version: 1, enabled: enabled === true });
}

/** 派单状态里是否还有引用这个会话的待处理项。 */
function dispatchBusy(service, id) {
  const pending = service?.pending;
  if (pending instanceof Map) {
    for (const key of pending.keys()) {
      if (typeof key !== 'string') continue;
      if (key === id || key.startsWith(id + '\u0000') || key.endsWith('\u0000' + id)) return true;
    }
  }
  const redirecting = service?.redirecting;
  if (redirecting instanceof Set) {
    for (const key of redirecting) {
      if (typeof key !== 'string') continue;
      if (key.startsWith(id + '\u0000') || key.endsWith('\u0000' + id)) return true;
    }
  }
  return false;
}

/**
 * 创建自动加速控制器。
 *
 * @param ctx - Host 上下文。
 * @param service - `PaneDispatchService`（只读它的 `pending` / `redirecting`）。
 * @param options - 测试注入：`now` 时钟、`idleMs`、`tickMs`。
 * @returns `{ tick, read, set, start, stop, isEnabled }`。
 */
export function createAccelerateController(ctx, service, options = {}) {
  const clock = typeof options.now === 'function' ? options.now : () => Date.now();
  const idleMs = Number.isFinite(options.idleMs) ? options.idleMs : AUTO_ACCELERATE_IDLE_MS;
  const tickMs = Number.isFinite(options.tickMs) ? options.tickMs : AUTO_ACCELERATE_TICK_MS;
  /** 开关状态；构造时从磁盘读，默认打开。 */
  let enabled = loadAutoAccelerate();
  /** 每个会话第一次被观察到「窗口已关闭」的时间（关闭时间最多晚一个扫描周期）。 */
  const closedSince = new Map();
  /** 每个会话最后一次事件/状态变化的时间；运行中被刷新，空闲后用它和关闭时间取较晚者。 */
  const lastActivity = new Map();
  let timer = null;
  let ticking = false;
  const disposers = [];

  const touch = (sessionId) => {
    if (typeof sessionId === 'string' && sessionId !== '') lastActivity.set(sessionId, clock());
  };

  /** 是否还有活跃 goal（active 阶段，无论是否 armed 都保守跳过）。 */
  const hasActiveGoal = (agent, goals) => {
    if (goals === undefined || goals === null || typeof goals.get !== 'function') return false;
    try {
      const goal = goals.get(agent);
      return goal !== undefined && goal !== null && goal.phase === 'active';
    } catch {
      /* 读不到目标状态时保守跳过，宁可这次不回收也不误杀正在推进目标的会话。 */
      return true;
    }
  };

  /**
   * 扫描一次并回收符合条件的空闲会话。
   *
   * @param nowArg - 测试可注入的当前时间，缺省读时钟。
   * @returns `{ enabled, released, unavailable? }`。
   */
  async function tick(nowArg) {
    if (!enabled) return { enabled: false, released: [] };
    if (ticking) return { enabled: true, released: [], busy: true };

    const agents = ctx.get('agents');
    const agentLoop = ctx.get('agentLoop');
    const sessionController = ctx.get('sessionController');
    /*
     * 核心补丁没装时不要靠猜：无法确认订阅数，也无法真正 teardown；
     * 直接空转，避免把仍打开的会话当成可回收对象。
     */
    if (agents === undefined || typeof agents.list !== 'function'
      || agentLoop === undefined || typeof agentLoop.releaseAgent !== 'function'
      || sessionController === undefined || typeof sessionController.followerCount !== 'function') {
      return { enabled: true, released: [], unavailable: true };
    }

    ticking = true;
    const now = Number.isFinite(nowArg) ? nowArg : clock();
    const released = [];
    try {
      const goals = ctx.get('goals');
      for (const agent of agents.list()) {
        const id = agent?.id;
        if (typeof id !== 'string' || id === '') continue;
        /* 子代理由父级会话管理，不能在这里单独释放。 */
        if (agent.session?.header?.origin === 'subagent') continue;

        const followers = sessionController.followerCount(id);
        if (followers > 0) {
          /* 仍被任一个浏览器/窗格订阅：清掉关闭时间，等真正关闭后重新计时。 */
          closedSince.delete(id);
          continue;
        }
        if (!closedSince.has(id)) closedSince.set(id, now);
        if (!lastActivity.has(id)) lastActivity.set(id, now);
        const idleSince = Math.max(closedSince.get(id), lastActivity.get(id));
        if (now - idleSince < idleMs) continue;

        if (agent.status !== 'idle') continue;
        if (agent.phase !== undefined && agent.phase?.kind !== 'idle') continue;
        if (agent.inbox?.hasPending === true) continue;
        if (hasActiveGoal(agent, goals)) continue;
        if (dispatchBusy(service, id)) continue;

        let result;
        try {
          result = await agentLoop.releaseAgent(id, { requireIdle: true, keepListed: true });
        } catch (error) {
          ctx.logger?.warn?.('split-workspaces: 自动加速释放会话失败 ' + id + ': ' + (error?.message ?? error));
          continue;
        }
        if (result?.released === true) {
          released.push(id);
          closedSince.delete(id);
          lastActivity.delete(id);
          ctx.logger?.info?.('split-workspaces: 自动加速释放空闲会话 ' + id);
        } else if (result?.reason === 'not-live') {
          closedSince.delete(id);
          lastActivity.delete(id);
        }
      }
    } finally {
      ticking = false;
    }
    return { enabled: true, released };
  }

  /** 读当前开关与 Host 内存占用快照。 */
  function read() {
    return { ok: true, enabled, memory: readMemoryUsage() };
  }

  /**
   * 修改开关并落盘；只有合法布尔值才接受。
   *
   * @param request - `{ enabled: boolean }`。
   * @returns `{ ok, enabled?, reason? }`。
   */
  function set(request) {
    if (request === null || typeof request !== 'object' || typeof request.enabled !== 'boolean') {
      return { ok: false, reason: 'enabled 必须是布尔值' };
    }
    if (!saveAutoAccelerate(request.enabled)) return { ok: false, reason: '自动加速设置落盘失败' };
    enabled = request.enabled;
    if (!enabled) closedSince.clear();
    return { ok: true, enabled };
  }

  /** 开始监听活动事件并启动分钟级扫描。 */
  function start() {
    if (timer !== null) return;
    const listen = (name, handler) => {
      if (typeof ctx.on !== 'function') return;
      const off = ctx.on(name, handler, { global: true });
      if (typeof off === 'function') disposers.push(off);
    };
    listen('session/event', (session) => touch(session?.id));
    listen('agent/status', (payload) => touch(payload?.agent?.id));
    listen('agent/created', (payload) => touch(payload?.agent?.id));
    listen('agent/disposed', (payload) => {
      const id = payload?.agent?.id;
      if (typeof id !== 'string') return;
      closedSince.delete(id);
      lastActivity.delete(id);
    });
    timer = setInterval(() => {
      void tick().catch((error) => {
        ctx.logger?.warn?.('split-workspaces: 自动加速扫描失败: ' + (error?.message ?? error));
      });
    }, tickMs);
    timer.unref?.();
  }

  /** 停止扫描并注销事件监听（插件卸载 / Host 关闭时调用）。 */
  function stop() {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
    for (const off of disposers.splice(0)) {
      try {
        off();
      } catch {
        /* 单个监听器卸载失败不影响其他清理 */
      }
    }
  }

  return { tick, read, set, start, stop, isEnabled: () => enabled };
}
