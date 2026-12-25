/**
 * 多工作区平铺 —— Host 半边：把「窗格 A 把任务派给窗格 B」接上。
 *
 * ## 为什么这一段必须在 Host 上
 *
 * 「派任务」要由 **A 的模型**发起（它得先理解要派什么），而模型能看见的只有工具；
 * 工具只能在 Host 进程里注册，浏览器插件注册不了。所以插件在 Host 侧提供四样东西：
 *
 *   1. `paneDispatch` 服务 —— 客户端在界面上勾选了「A 可以派给谁」之后，把这个
 *      绑定关系同步过来，存在内存里；
 *   2. `dispatch_task` 工具 —— A 的模型调用它时，Host 负责把任务投进目标会话、
 *      等目标那一轮跑完、把它的回复原样交回去；
 *   3. `report_task` 工具 —— 只读的按需汇报：读目标会话的模型可见历史，
 *      按 A 的要求生成总结，不改变任何派单状态；
 *   4. `consult_task` 工具 —— 真投递的咨询：把问题作为一条用户消息送进目标会话，
 *      目标用自己的工具核实后回答；不建 goal、不进入交付/审核状态机。
 *
 * ## 一次可以派给多个目标
 *
 * 界面允许 A 同时连出多条箭头，一次调用也可以把同一件事拆给多个目标（`targets` 数组，
 * 见 `matchBinding` 的解析规则）。这些目标**同时**开工，每个目标一条独立等待。
 *
 * 「什么时候算这一批结束」由 `wait` 决定：`all`（默认）等全部有结论，`any` 第一个有
 * 结论就返回、其余留给下一次续等，`none` 根本不等（派完就走 / 只看一眼）。
 *
 * ## 派完就走，但收尾前一定被拉回来
 *
 * `wait: none` 把任务派出去就返回，A 可以先做自己的事。但结果不能就这么丢了：
 * `agent/turn-stopping` 会在 A 正要结束回合时触发，此时还有未结清的派单就往 `next-step`
 * inbox 里 `inject()` 一条提醒 —— agent loop 随后**重新检查** inbox，于是这个回合继续
 * 走一步，A 回头把结论收掉。同回合按 turn 去重，取完即不再提醒。
 *
 * ## 投递与等待的机制
 *
 *   - **投递**走 `ctx.sessionController.prompt()`：它和用户在 B 的输入框里打字是
 *     同一条链路 —— 校验、写进 B 的收件箱、必要时唤醒冷会话、落盘。所以 B 的对话里
 *     会出现一条「用户消息」，并自动开始跑。Host 这一侧不自己拼事件、不碰 B 的日志。
 *   - **等待**靠 `ctx.on('session/event', …)`：先认出我们自己那条消息（它的
 *     `source.rpcId` 就是本次生成的一次性 id），再从那条消息之后的事件里收集助手回复，
 *     直到 `turn/end`。用 rpcId 认领而不是「投递后第一个 turn/end」，是因为 B 可能
 *     正忙：我们的消息会排在它当前那一轮后面，直接取第一个结束信号会拿到**别人**的
 *     结果。
 *   - **取消**跟着 `exec.signal` 走：用户在 A 那边按停止，等待立即结束；但**不会**去
 *     停 B —— B 是独立会话，它不该因为 A 放弃等待就被掐断。
 *
 * ## 已知边界
 *
 *   - `turn/end` 只说明「这一轮停了」，不说明「任务做成了」。B 如果反问，反问就是
 *     这一轮的回复；所以任务包装里明确要求它别反问（见 `wrapTask`）。
 *   - 同一个目标一次只接一件事：它正在跑时再给 task 会被当成**纠正**（先停当前轮、
 *     再作为新消息重新提交），不会把新任务排到它自然结束之后。
 *   - 同一时刻 A 只挂一次派单调用（工具默认独占执行）；不同会话之间互不影响。
 *   - 绑定表落盘在 Host 的 storages 下：重启 Host 与刷新页面都不会丢（前者靠启动时读盘，
 *     后者靠客户端挂载时 `list()` 一遍再采纳）。
 *
 * ## 文件组织
 *
 * 本文件只做装配：注册服务、挂工具、维护生命周期。具体实现按职责分散在同目录：
 *
 *   - `host.constants.js` —— 服务键、远端方法清单、超时与长度上限；
 *   - `host.store.js` —— 绑定表的落盘与读回；
 *   - `host.layout.js` —— 平铺布局的落盘与读回（$DSH_HOME/storages/pane_layout.json）；
 *   - `host.service.js` —— `PaneDispatchService`（绑定表与派单状态）；
 *   - `host.message.js` —— 分派链路上的纯函数（包装任务、匹配目标、取文本）；
 *   - `host.wait.js` —— 投递与等待（目标模式 / 普通投递两条路）；
 *   - `host.batch.js` —— 一批目标的调度与收尾（预检、并发等待、all/any）；
 *   - `host.watch.js` —— 派出去之后的盯与认（后台监视、重启后认回孤儿单子）；
 *   - `host.report.js` —— 只读汇报的旁注请求（历史裁剪、提示词、并行与超时）；
 *   - `host.consult.js` —— 真投递咨询的并行调度与结果整形；
 *   - `host.control.js` —— 停止与唤醒（等目标真正 idle、暂停、重新开票）；
 *   - `host.tool.js` —— 面向模型的 `dispatch_task` / `report_task` 工具定义；
 *   - `host.tool.control.js` —— 面向模型的 `control_task` 工具定义。
 *
 * 下面仍把原有的公共符号原样转出去，`test/dispatch-contract.mjs` 等既有用例
 * 继续 `import('../index.js')` 就能拿到同一套东西。
 *
 * @module @local/dsh-split-workspaces/host
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CONSULT_TOOL_NAME,
  CONTROL_TOOL_NAME,
  REMOTE_MARKERS,
  REMOTE_METHODS,
  REPORT_TOOL_NAME,
  SERVICE_KEY,
  TOOL_NAME,
} from './host.constants.js';
import { adoptOrphanGoals } from './host.watch.js';
import { errorText, noticeMessage } from './host.message.js';
import { installWorkNoteInjection } from './host.worknotes.js';
import { installActivityPoller } from './host.activity.watch.js';
import { repairLegacyWorkNoteLogs } from './host.worknotes.repair.js';
import { notifyReviewsPending } from './host.review-notify.js';
import { installTerminalNotifier, notifyTerminalIfIdle } from './host.terminal-notify.js';
import { PaneDispatchService } from './host.service.js';
import { createConsultTool, createDispatchTool, createReportTool } from './host.tool.js';
import { createGoalWallTool } from './host.tool.goalwall.js';
import { createControlTool } from './host.tool.control.js';
import { createAccelerateController } from './host.accelerate.js';

/** 本行的 Loader row id 与插件名（必须与 cordis.patch.yml 里那一行一致）。 */
export const name = 'split-workspaces';

/** 插件目录下的字体目录（入口与字体文件一起发布，路径相对入口）。 */
const FONT_DIR = join(dirname(fileURLToPath(import.meta.url)), 'fonts');

/**
 * 自带的字体通过一条独立前缀路由提供。
 *
 * 客户端代码块那条路由只服务 `client.*.js`，字体（.woff2）不是代码块，
 * 所以这里单独挂一条。路径前缀和字体文件名都写死，不做任何路径拼接校验 ——
 * 白名单之外的文件一律 404，因此不存在目录穿越。
 */
const FONT_ROUTE = '/split-workspaces-fonts';

/** 字体文件名 → Content-Type。 */
const FONT_FILES = new Map([
  ['zcool-kuaile-chinese-simplified.woff2', 'font/woff2'],
  ['zcool-kuaile-latin.woff2', 'font/woff2'],
]);

/**
 * 把字体路由挂到 Web 服务上。
 *
 * `webServer` 用**可选注入**：CLI / 无 Web 的部署里没有这个服务，插件应当照常
 * 加载（字体加载失败时客户端自动退回系统字体），不能让整个面板跟着起不来。
 *
 * @param ctx - 本行的宿主上下文。
 */
function registerFontRoutes(ctx) {
  /*
   * 测试替身与极简宿主可能没有 `inject`。字体是纯装饰，缺了它就少一层视觉效果，
   * 不该因此让整个插件加载失败 —— 所以这里放行，而不是硬性要求。
   */
  if (typeof ctx.inject !== 'function') return;
  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'prefix',
      path: FONT_ROUTE,
      handler: (req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
          res.end('method not allowed');
          return;
        }
        const url = new URL(req.url ?? '/', 'http://dsh.invalid');
        let name;
        try {
          name = decodeURIComponent(url.pathname.slice(FONT_ROUTE.length + 1));
        } catch {
          // 畸形百分号编码不值得区分；直接当作「没有这个字体」。
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
          res.end('font not found');
          return;
        }
        const type = FONT_FILES.get(name);
        if (type === undefined) {
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
          res.end('font not found');
          return;
        }
        let body;
        try {
          body = readFileSync(join(FONT_DIR, name));
        } catch {
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
          res.end('font not found');
          return;
        }
        res.writeHead(200, {
          'content-type': type,
          'content-length': String(body.length),
          // 字体很少变；URL 里带 ?v=1，换字体时改版本号即可穿透缓存。
          'cache-control': 'public, max-age=86400',
          'x-content-type-options': 'nosniff',
        });
        res.end(req.method === 'HEAD' ? undefined : body);
      },
    }), 'split-workspaces: font route');
  });
}

/**
 * 激活前必须就绪的服务。
 *
 * 只列 `tools`：没有工具注册表，这个插件的全部意义就不存在。`sessionController`
 * 刻意**不**写进来 —— 精简宿主可能没装它，那种情况下插件应当照常加载，只是工具被
 * 调用时明确回答「这个部署没有会话服务」，而不是让整个平铺面板跟着加载失败。
 */
export const inject = ['tools'];

/**
 * 注册服务与工具。
 *
 * 生命周期用 `ctx.effect` 包住：热重载或插件卸载时，工具要从注册表摘掉、绑定要清空，
 * 否则下一份实例会看到上一份的残留。
 *
 * @param ctx - 本行的宿主上下文。
 */
export function apply(ctx) {
  registerFontRoutes(ctx);
  const service = new PaneDispatchService(ctx);
  /*
   * 任务分派卡片悬停预览用的最新完整问答：事件一到就折叠进内存缓存，
   * 活跃会话无需再读日志；冷会话第一次悬停时才由 readLatestTurn 补齐。
   */
  const stopTurnEvents = ctx.on('session/event', (session, event) => {
    service.recordSessionEvent(session, event);
  }, { global: true });
  ctx.effect(() => stopTurnEvents, 'split-workspaces: latest turn cache');
  /*
   * 自动加速控制器挂在 Service 实例上：远程 `readAccelerate` / `writeAccelerate`
   * 只做设置读写；真正的空闲回收由它自己的定时扫描驱动，不依赖客户端在线。
   */
  const accelerate = createAccelerateController(ctx, service);
  service.accelerate = accelerate;
  ctx.effect(() => {
    accelerate.start();
    return () => accelerate.stop();
  }, 'split-workspaces: auto accelerate');
  Object.defineProperty(service, 'typertRemote', {
    configurable: true,
    value: Object.freeze({ service, serviceKey: SERVICE_KEY, namespace: SERVICE_KEY }),
  });
  Object.defineProperty(PaneDispatchService.prototype, REMOTE_METHODS, {
    configurable: true,
    value: REMOTE_MARKERS,
  });
  ctx.provide(SERVICE_KEY, service);
  ctx.logger?.info?.('split-workspaces: 任务分派已激活（工具 '
    + TOOL_NAME + ' / ' + REPORT_TOOL_NAME + ' / ' + CONTROL_TOOL_NAME + '）');

  ctx.effect(() => {
    /*
     * 每个「连了箭头」的会话拿到一份**自己的**工具定义：名字相同、描述不同。
     *
     * dsh-tools 的契约是「作用域工具遮蔽同名全局工具」，于是：
     *   - 没连箭头的会话 → 走全局那份，描述里告诉它「还没有目标」；
     *   - 连了箭头 → 走自己的那份，描述里直接列出可派对象。
     * 目标名单写在 schema 里，模型在**规划阶段**就能看见，不必先失败一次才知道。
     *
     * 名单只在用户改箭头时变（人工动作，频率极低），所以不会造成提示词缓存抖动。
     */
    const scoped = new Map();
    const agents = ctx.get('agents');

    /** 让作用域工具的「有 / 无」与会话当前的绑定保持一致；描述内容由 getter 自己刷新。 */
    const refresh = (agentId) => {
      if (typeof agentId !== 'string' || agentId === '') return;
      const roster = service.bindings.get(agentId);
      const previous = scoped.get(agentId);
      /*
       * 没有绑定了：撤掉作用域工具，让全局那份（“还没有连箭头”）露出来。
       * 这是**唯一**必须重新注册的场景之一。
       */
      if (roster === undefined || roster.length === 0) {
        if (previous === undefined) return;
        scoped.delete(agentId);
        try {
          previous();
        } catch {
          /* 旧工具的 disposer 失败不该拦着清理 */
        }
        return;
      }
      /*
       * 已经有作用域工具：**不重新注册**。
       *
       * 工具描述的 `description` 是 getter（见 `host.tool.js`），DSH 每次组装
       * 提示词都会重新读它，所以新增/删除目标会自动反映到下一次 step。以前这里
       * 每次绑定变化都 dispose + register，既可能让当前回合的工具集抖动，也没能
       * 解决“新增连接要刷新才认识”的问题 —— 真正的原因是描述在注册时被算成了
       * 字符串。现在只负责「有 → 无」「无 → 有」的切换。
       */
      if (previous !== undefined) {
        void adoptOrphanGoals(ctx, service, agentId).catch(() => {});
        return;
      }
      const agent = agents === undefined || agents === null || typeof agents.get !== 'function'
        ? undefined
        : agents.get(agentId);
      if (agent === undefined || agent === null || agent.ctx === undefined) return;
      try {
        const disposers = [];
        try {
          disposers.push(agent.ctx.tools.register(createDispatchTool(service, agentId)));
          disposers.push(agent.ctx.tools.register(createReportTool(service, agentId)));
          disposers.push(agent.ctx.tools.register(createConsultTool(service, agentId)));
          disposers.push(agent.ctx.tools.register(createControlTool(service, agentId)));
          disposers.push(agent.ctx.tools.register(createGoalWallTool(service, agentId)));
        } catch (reason) {
          // 工具要么都注册，要么都不留：只留半个作用域会让 A 看到不完整的工具面。
          for (const dispose of disposers) {
            try {
              dispose();
            } catch {
              /* 回滚失败不改变「这次注册失败」的结论 */
            }
          }
          throw reason;
        }
        scoped.set(agentId, () => {
          for (const dispose of disposers) {
            try {
              dispose();
            } catch {
              /* 卸载失败不影响另一只工具的清理 */
            }
          }
        });
      } catch (reason) {
        ctx.logger?.warn?.('split-workspaces: 注册作用域委派工具失败: ' + errorText(reason));
      }
      /*
       * 顺手认领一次「可能因 Host 重启而丢掉的派单记录」。
       *
       * 为什么在这里：收尾提醒（下面 `agent/turn-stopping`）数的是 `pending`，而 `pending`
       * 只活在内存里。重启后如果只有「调用工具时」才认领，A 在自己回合里干完别的事、
       * 还没回头调工具就要结束回合时，`outstanding` 是空的 —— 提醒不会响，A 也不会想起来
       * 去收结果。所以趁会话创建/绑定变化时先认回来。
       *
       * 不 await：`refresh` 是同步的，认领要读目标状态。失败就静默跳过，真正要用的那一刻
       * （`dispatch_task` 续等）还会再认一次，那里才是兜底。
       */
      void adoptOrphanGoals(ctx, service, agentId).catch(() => {});
    };

    const offs = [];
    /*
     * 舊版把工作說明寫成 developer/message，落在 turn 內、step 之外，會讓整個
     * 會話載入失敗。這裡在 apply 階段、任何會話被載入之前修一次（只掃已設置
     * 工作說明的會話，並用標記檔保證只跑一次）。
     */
    try {
      repairLegacyWorkNoteLogs([...service.workNotes.keys()], ctx.logger);
    } catch (error) {
      ctx.logger?.warn?.('split-workspaces: 修复旧版工作说明日志失败：' + (error?.message ?? error));
    }
    offs.push(installWorkNoteInjection(ctx, service));
    /*
     * 活动流轮询：让「不是经由本插件派单」或「跨重启仍在跑」的目标也出现在右侧。
     * 只读活 agent 的 goal 状态，不唤醒冷会话。
     */
    offs.push(installActivityPoller(ctx, service));
    /*
     * 目标完成 / 受阻且 A 空闲时主动通知它：`agent/status` 转 idle 是主入口，
     * 4 秒定时扫描兜底事件丢失与 Host 重启后的认领。
     */
    offs.push(installTerminalNotifier(ctx, service));
    offs.push(ctx.on('agent/created', ({ agent }) => {
      refresh(agent.id);
      /*
       * 重启恢复：agent 重建后，`adoptOrphanGoals()` 可能刚从 complete goal 补出
       * 审核账；等它完成，再把当前待审核清单注入这个会话。
       *
       * 只注入、不唤醒（`inject` 的语义）：A 空闲时消息留在 inbox，等它下次活动
       * 时看到；A 正在跑则下一个 step 看到。用户明确选择温和版，不主动开回合。
       */
      void adoptOrphanGoals(ctx, service, agent.id)
        .then(() => {
          notifyReviewsPending(ctx, service, agent.id);
          /*
           * 重启前已经完成 / 受阻、还没通知过的结果：会话重建后 A 正是空闲状态，
           * 补一次主动通知（已通知过的不会重复）。
           */
          void notifyTerminalIfIdle(ctx, service, agent.id).catch(() => {});
        })
        .catch(() => {
          /*
           * 认领失败也提醒：审核账可能已经落盘，只是这一轮没认出 complete goal。
           * 宁可多提醒一次，也不要让 A 在重启后静默漏掉审核。
           */
          notifyReviewsPending(ctx, service, agent.id);
        });
    }));
    offs.push(ctx.on('agent/disposed', ({ agent }) => {
      const previous = scoped.get(agent.id);
      if (previous === undefined) return;
      scoped.delete(agent.id);
      try {
        previous();
      } catch {
        /* 会话都没了，卸载失败无所谓 */
      }
    }));
    offs.push(service.onChange((ownerId) => refresh(ownerId)));

    /*
     * 收尾前的自动检测：A 干完自己的事、正要结束回合时，如果手上还有派出去没取结果的
     * 任务，就在这里把它拉回来。
     *
     * 为什么必须是这个钩子，而不是「等空闲了再 followup」：`agent/turn-stopping` 触发
     * 之后，agent loop 会**再检查一次** inbox；此时 `inject()` 写进 `next-step` 的消息
     * 会让这个回合继续走一步，而不是结束。于是 A 是在**同一个回合里**回头收结果，
     * 不需要等用户再开口，也不需要把我们自己伪装成一次新的用户输入。
     *
     * 只在还有未结清的派单时才注入；注入后同一个回合不再重复注入（按 turn 去重），
     * 所以即使模型无视提醒，也不会在同一轮里反复被拉回来。
     */
    const nudgedTurn = new Map();
    offs.push(ctx.on('agent/turn-stopping', ({ agent, turn }) => {
      const ownerId = agent?.id;
      if (typeof ownerId !== 'string' || ownerId === '') return;
      const outstanding = service.outstanding(ownerId);
      if (outstanding.length === 0) return;
      if (nudgedTurn.get(ownerId) === turn) return;
      nudgedTurn.set(ownerId, turn);
      const names = outstanding
        .map((item) => service.bindings.get(ownerId)?.find((target) => target.id === item.key.split('\u0000')[1])?.label)
        .filter((label) => typeof label === 'string');
      const text = [
        '[任务分派 · 收尾提醒]',
        '你手上还有 ' + String(outstanding.length) + ' 个派出去的任务没取结果'
          + (names.length === 0 ? '。' : '（' + names.join('、') + '）。'),
        '结束这个回合之前，请调用 dispatch_task 并省略 task 与 targets 把它们收掉：',
        '- 想等它们做完就省略 wait（默认 all），会阻塞到有结论；',
        '- 只想看一眼就传 wait: none，不会阻塞。',
        '不接受「先不管」—— 这些结果如果不取，用户永远看不到。',
      ].join('\n');
      try {
        agent.inject(noticeMessage(text, '还有派出去的任务没取结果'));
      } catch (reason) {
        ctx.logger?.warn?.('split-workspaces: 收尾提醒注入失败: ' + errorText(reason));
      }
    }));

    /*
     * 启动时回收上次被中断的会议：Host 在发言途中被杀掉会留下临时副本，
     * 没人会再去清它们。失败不影响插件加载。
     */
    void Promise.resolve(service.recoverMeetings?.()).catch(() => undefined);

    const unregister = ctx.tools.register(createDispatchTool(service));
    const unregisterGoalWall = ctx.tools.register(createGoalWallTool(service, undefined));

    // 本行可能晚于会话加载（热重载、插件晚装），对已有活会话补挂一次。
    for (const agent of agents === undefined || typeof agents.list !== 'function' ? [] : agents.list()) {
      refresh(agent.id);
    }

    return () => {
      for (const off of offs) {
        try {
          off();
        } catch {
          /* ignore */
        }
      }
      for (const dispose of scoped.values()) {
        try {
          dispose();
        } catch {
          /* ignore */
        }
      }
      scoped.clear();
      for (const off of [unregister, unregisterGoalWall]) {
        try {
          off();
        } catch {
          /* 卸载失败不该阻断后续清理 */
        }
      }
      service.clear();
    };
  }, 'split-workspaces: dispatch tool');
}

/* ------------------------------------------------------------------ *
 * 公共符号转出：保持拆分前的导出面完全不变
 * ------------------------------------------------------------------ */

export {
  CONSULT_TOOL_NAME,
  CONTROL_TOOL_NAME,
  DISPATCH_SLICE_MS,
  DISPATCH_TIMEOUT_MS,
  REPORT_TOOL_NAME,
  SERVICE_KEY,
  TOOL_NAME,
} from './host.constants.js';
export { PaneDispatchService } from './host.service.js';
export { assistantText, describeCandidates, matchBinding, wrapConsult, wrapTask } from './host.message.js';
export {
  consultAndWait,
  deliverAndWait,
  goalSupport,
  resolveTargetAgent,
  runningText,
  waitForGoal,
  waitForTurn,
} from './host.wait.js';
export {
  consultDescription,
  createConsultTool,
  createDispatchTool,
  createReportTool,
  dispatchDescription,
  explainNoTarget,
  reportDescription,
} from './host.tool.js';
export { GOAL_WALL_TOOL_NAME, createGoalWallTool } from './host.tool.goalwall.js';
export { runConsult, runConsults } from './host.consult.js';
export { runReport, runReports } from './host.report.js';
export { notifyReviewsPending, reviewReminderText } from './host.review-notify.js';
export {
  collectTerminalNotices,
  installTerminalNotifier,
  notifyTerminalIfIdle,
  terminalNoticeText,
} from './host.terminal-notify.js';
export { resumeBatch, stopBatch } from './host.control.js';
export { controlDescription, createControlTool } from './host.tool.control.js';
export {
  batchStatus,
  isSuccessStatus,
  isTerminalStatus,
  normalizeWait,
  runBatch,
} from './host.batch.js';
export { adoptOrphanGoals } from './host.watch.js';
export { resolveRequested } from './host.tool.js';
