/**
 * 自动加速（空闲会话内存回收）的离线契约测试。
 *
 * 用假的 agents / agentLoop / sessionController 驱动 `tick(now)`，验证：
 *   - 默认开关打开、设置落盘；
 *   - 窗口关闭 + 空闲满 30 分钟才释放；
 *   - 仍被 follow、运行中、有 pending 输入、活跃 goal、派单 pending 时都跳过；
 *   - 释放调用带 `requireIdle: true, keepListed: true`；
 *   - 核心补丁接口缺失时空转不释放。
 *
 * 跑法：`node test/accelerate-contract.mjs`
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  AUTO_ACCELERATE_IDLE_MS,
  createAccelerateController,
  loadAutoAccelerate,
  readMemoryUsage,
  saveAutoAccelerate,
} from '../host.accelerate.js';

const failures = [];
function check(label, condition, detail) {
  if (condition) {
    console.log('ok   ' + label);
    return;
  }
  failures.push(label);
  console.log('FAIL ' + label + (detail === undefined ? '' : ' — ' + detail));
}

process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'dsh-accelerate-'));

check('设置文件不存在时默认打开', loadAutoAccelerate() === true);

/** 每个场景一套独立的假服务。 */
function makeHarness(options = {}) {
  const released = [];
  const agent = {
    id: options.id ?? 'session-test',
    status: options.status ?? 'idle',
    phase: { kind: options.phaseKind ?? 'idle' },
    inbox: { hasPending: options.pendingInput === true },
    session: { header: { origin: options.origin ?? 'main' } },
  };
  const service = { pending: new Map(), redirecting: new Set() };
  let followerCount = options.followers ?? 0;
  let goal = options.goal;
  const ctx = {
    get(name) {
      if (name === 'agents') return { list: () => (options.noAgents === true ? [] : [agent]) };
      if (name === 'agentLoop') {
        return options.noRelease === true ? {} : {
          releaseAgent: async (id, releaseOptions) => {
            released.push({ id, options: releaseOptions });
            return { released: true };
          },
        };
      }
      if (name === 'sessionController') {
        return options.noFollowerCount === true ? {} : { followerCount: () => followerCount };
      }
      if (name === 'goals') return { get: () => goal };
      return undefined;
    },
    logger: { info() {}, warn() {} },
  };
  const controller = createAccelerateController(ctx, service, {
    idleMs: AUTO_ACCELERATE_IDLE_MS,
  });
  return {
    controller,
    released,
    agent,
    service,
    setFollowers: (value) => { followerCount = value; },
    setGoal: (value) => { goal = value; },
  };
}

saveAutoAccelerate(true);

{
  const h = makeHarness();
  await h.controller.tick(0);
  await h.controller.tick(AUTO_ACCELERATE_IDLE_MS - 1);
  check('未满 30 分钟不释放', h.released.length === 0);
  await h.controller.tick(AUTO_ACCELERATE_IDLE_MS);
  check('关闭且空闲满 30 分钟释放一次', h.released.length === 1 && h.released[0].id === 'session-test');
  check('释放带空闲保护和保留列表项标记',
    h.released[0]?.options?.requireIdle === true && h.released[0]?.options?.keepListed === true,
    JSON.stringify(h.released[0]?.options));
}

{
  const h = makeHarness({ followers: 1 });
  await h.controller.tick(0);
  await h.controller.tick(AUTO_ACCELERATE_IDLE_MS * 3);
  check('仍被 session.follow 订阅时不释放', h.released.length === 0);
  h.setFollowers(0);
  await h.controller.tick(AUTO_ACCELERATE_IDLE_MS * 3 + 1);
  check('关闭后的第一个扫描周期只开始计时', h.released.length === 0);
  await h.controller.tick(AUTO_ACCELERATE_IDLE_MS * 4 + 1);
  check('窗口关闭后再过 30 分钟才释放', h.released.length === 1);
}

{
  const h = makeHarness({ status: 'running' });
  await h.controller.tick(0);
  await h.controller.tick(AUTO_ACCELERATE_IDLE_MS + 1);
  check('运行中的会话不释放', h.released.length === 0);
}

{
  const h = makeHarness({ phaseKind: 'maintenance' });
  await h.controller.tick(0);
  await h.controller.tick(AUTO_ACCELERATE_IDLE_MS + 1);
  check('maintenance 相位不释放', h.released.length === 0);
}

{
  const h = makeHarness({ pendingInput: true });
  await h.controller.tick(0);
  await h.controller.tick(AUTO_ACCELERATE_IDLE_MS + 1);
  check('有待处理输入时不释放', h.released.length === 0);
}

{
  const h = makeHarness({ goal: { phase: 'active', activation: 'armed' } });
  await h.controller.tick(0);
  await h.controller.tick(AUTO_ACCELERATE_IDLE_MS + 1);
  check('有活跃目标时不释放', h.released.length === 0);
}

{
  const h = makeHarness();
  h.service.pending.set('owner-session\u0000session-test', {});
  await h.controller.tick(0);
  await h.controller.tick(AUTO_ACCELERATE_IDLE_MS + 1);
  check('派单仍在等待结果时不释放', h.released.length === 0);
  h.service.pending.clear();
  await h.controller.tick(AUTO_ACCELERATE_IDLE_MS + 2);
  check('派单结束后恢复可回收', h.released.length === 1);
}

{
  const h = makeHarness({ origin: 'subagent' });
  await h.controller.tick(0);
  await h.controller.tick(AUTO_ACCELERATE_IDLE_MS + 1);
  check('子代理会话不由回收器释放', h.released.length === 0);
}

{
  const h = makeHarness({ noRelease: true });
  await h.controller.tick(0);
  await h.controller.tick(AUTO_ACCELERATE_IDLE_MS + 1);
  check('核心 releaseAgent 缺失时空转', h.released.length === 0);

  const h2 = makeHarness({ noFollowerCount: true });
  await h2.controller.tick(0);
  await h2.controller.tick(AUTO_ACCELERATE_IDLE_MS + 1);
  check('核心 followerCount 缺失时空转', h2.released.length === 0);
}

{
  const h = makeHarness();
  check('read 返回当前开关', h.controller.read().enabled === true);
  const memory = h.controller.read().memory;
  check('read 附带 Host 内存占整机百分比',
    memory !== undefined && memory.total > 0 && memory.rss > 0
      && Number.isFinite(memory.percent) && memory.percent >= 0 && memory.percent <= 100,
    JSON.stringify(memory));
  const direct = readMemoryUsage();
  check('readMemoryUsage 可直接读取 RSS 与整机内存',
    direct.total > 0 && direct.rss > 0 && Number.isFinite(direct.percent), JSON.stringify(direct));
  const off = h.controller.set({ enabled: false });
  check('set 可以关闭并落盘', off.ok === true && off.enabled === false && loadAutoAccelerate() === false);
  await h.controller.tick(0);
  await h.controller.tick(AUTO_ACCELERATE_IDLE_MS + 1);
  check('关闭自动加速后不回收', h.released.length === 0);
  check('非法值被拒绝', h.controller.set({ enabled: 'yes' }).ok === false);
  saveAutoAccelerate(true);
}

if (failures.length > 0) {
  console.log('\n' + failures.length + ' check(s) failed');
  process.exit(1);
}
console.log('\nall checks passed');
