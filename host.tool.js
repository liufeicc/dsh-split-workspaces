/**
 * 多工作区平铺 —— 面向模型的 `dispatch_task` 工具。
 *
 * 工具描述是整套「让 A 知道该派给谁」的核心：模型不会主动派活，除非描述里同时给了
 * 「现在能派给谁」「他们各自在做什么」「什么时候该派」「这一批什么时候算完」。所以对
 * 连了箭头的会话，注册的是一份带目标名单的**作用域工具**（遮蔽同名全局工具）；没连
 * 箭头的人拿到通用那份。
 *
 * 本文件只做三件事：解析参数（把名字/序号解析成目标）、校验、把结果整形成返回值。
 * 真正的调度在 `host.batch.js`，投递与等待在 `host.wait.js`。
 *
 * @module @local/dsh-split-workspaces/host.tool
 */

import {
  CONSULT_TIMEOUT_MS,
  CONSULT_TOOL_NAME,
  MAX_BATCH_TARGETS,
  MAX_CONSULT_QUESTION_CHARS,
  MAX_CONSULT_TARGETS,
  MAX_REPORT_ASK_CHARS,
  MAX_REPORT_TARGETS,
  MAX_TASK_CHARS,
  REPORT_HISTORY_CHARS,
  REPORT_HISTORY_MESSAGES,
  REPORT_MAX_CHARS,
  REPORT_TIMEOUT_MS,
  REPORT_TOOL_NAME,
  TOOL_NAME,
} from './host.constants.js';
import { normalizeWait, runBatch } from './host.batch.js';
import { runConsults } from './host.consult.js';
import { runReports } from './host.report.js';
import { runReviews } from './host.reviews.js';
import { adoptOrphanGoals } from './host.watch.js';
import { describeCandidates, matchBinding } from './host.message.js';
import { consultDescription, dispatchDescription, reportDescription } from './host.tool.text.js';

/* 描述函数原先在这里定义，现在拆到 host.tool.text.js；对外导出保持不变。 */
export { consultDescription, dispatchDescription, reportDescription };

/**
 * 「派不出去」时到底该让用户做什么 —— 三种病因，三句话。
 *
 * 这段之所以值得写得这么细：第一次真机联调时，A 连着失败四次而用户以为已经派成了。
 * 原来的措辞只有一句「用户还没有画箭头」，无法区分「界面根本没同步到 Host」与
 * 「箭头画给了别的窗格」，用户照着它去检查只会越查越远。
 *
 * @param service - 绑定表（要读它的诊断计数与派出方名单）。
 * @param ownerId - 发起方会话 id。
 * @param bindings - 这个会话自己的绑定。
 * @returns 一整句可直接抛给模型、也适合原样转述给用户的话。
 */
export function explainNoTarget(service, ownerId, bindings) {
  if (Array.isArray(bindings) && bindings.length > 0) {
    return '还没确定要派给哪个目标，请用 targets 指定：\n' + describeCandidates(bindings);
  }
  const setCount = service?.stats?.set ?? 0;
  if (setCount === 0) {
    return [
      '没有确定要派给哪个会话：Host 一次都还没收到过界面的绑定同步。',
      '请让用户确认两件事：(1) 已经刷新过页面、并且「多工作区平铺」面板顶部能看到「平铺 | 设计」两个按钮；',
      '(2) 在「设计」里从这个会话所在的卡片右边缘圆点拖一条箭头到目标卡片上。',
    ].join('');
  }
  const relations = typeof service?.relations === 'function' ? service.relations() : [];
  const drawn = relations.length === 0
    ? 'Host 上现在一条委派关系都没有。'
    : 'Host 上现在只有这些委派关系：' + relations.map((item) => '「' + item.from + '」→「' + item.to.join('」「') + '」').join('；') + '。';
  return [
    '没有确定要派给哪个会话：以这个会话（' + ownerId + '）为起点的箭头一条都没有。',
    drawn,
    '请让用户核对：发起这次调用的会话，是不是就是那条箭头**起点**那张卡片。',
    '如果对不上，就在「多工作区平铺 → 设计」里把箭头从发起调用的那个会话所在的卡片连出去。',
  ].join('');
}

/**
 * 把模型给的目标名（序号 / 完整标题 / 标题的一部分 / 会话 id）解析成绑定对象。
 *
 * 任何一个名字认不出来都**整批拒绝**：猜错方向的代价是任务投给了不该投的会话，
 * 比让模型重试一次贵得多。
 *
 * @param bindings - 这个会话可派的目标。
 * @param rawTargets - 模型给的字符串数组。
 * @param verb - 错误文案里的动作（默认「派给」，汇报时传「汇报」）。
 * @returns 去重后的绑定数组（保持模型给的顺序）。
 */
export function pickTargets(bindings, rawTargets, verb = '派给') {
  const out = [];
  const seen = new Set();
  for (const raw of rawTargets) {
    const binding = matchBinding(bindings, raw);
    if (binding === null) {
      throw new Error(
        '没认出要' + verb + '哪个目标：' + String(raw) + '。当前可派的是：\n' + describeCandidates(bindings),
      );
    }
    if (seen.has(binding.id)) continue;
    seen.add(binding.id);
    out.push(binding);
  }
  return out;
}

/**
 * 这个会话此刻还在跑的那些派单。
 *
 * 续等（不给 task）且没指定 targets 时用它：只等真正在跑的目标，而不是把全部可派
 * 目标都列一遍 —— 后者会让「等一个从没派过的目标」变成一次白等。
 *
 * @param service - 绑定表。
 * @param ownerId - 发起方会话 id。
 * @param bindings - 这个会话可派的目标。
 * @returns 有进行中派单的绑定。
 */
function pendingTargets(service, ownerId, bindings) {
  return bindings.filter((binding) => service.pending.has(ownerId + '\u0000' + binding.id));
}

/**
 * 决定这一次到底操作哪些目标。
 *
 * 三种来路，顺序即优先级：
 *   1. 显式给了 targets → 逐个解析；
 *   2. 没给 targets 但给了 task → 派给全部可派目标（只有一个时就是它）；
 *   3. 都没给 → 续等这个会话所有还在跑的目标。
 *
 * @returns 目标数组；空数组表示「没法决定，由调用方报错」。
 */
export function resolveRequested(service, ownerId, bindings, rawTargets, hasTask) {
  const list = Array.isArray(rawTargets) ? rawTargets : [];
  if (list.length > 0) return pickTargets(bindings, list);
  if (hasTask) return bindings.length === 1 ? bindings.slice() : [];
  return pendingTargets(service, ownerId, bindings);
}

/**
 * 这段工具描述是整套「让 A 知道该派给谁」的核心。
 *
 * 背景：工具本身只是「能调」，但模型要**主动**派活，得同时具备三样东西 ——
 *   1. 知道自己现在能派给谁（否则它得先失败一次才知道）；
 *   2. 知道那些会话各自在做什么（否则无从选择）；
 *   3. 一条「什么时候该派、什么时候不要派」的判断准则（否则它会一直自己做）。
 *
 * 所以对**已经连了箭头的会话**，注册的是一份 agent 作用域的工具（遮蔽同名的全局工具），
 * 描述里直接列出目标名单。没有连箭头的会话拿到的是全局那份通用描述。
 *
 * 刻意**不**把对方「忙不忙」写进描述：那会随每一轮变化而改写工具 schema，等于每次
 * 都让这个会话的提示词缓存失效。忙闲交给调用时的错误返回处理（那段话也说清了）。
 *
 * @param service - 绑定表。
 * @param ownerId - 发起方会话 id；undefined 表示生成通用的那份（全局工具）。
 * @returns 完整的工具描述。
 */

/**
 * 构造模型面向的那次工具调用说明。
 *
 * 描述里必须写清四件事，否则模型会拿它当「给用户发消息」用：
 *   1. 它把任务交给**用户在平铺面板里连出去的另一个会话**；
 *   2. 可以一次派给多个，这些目标同时开工；
 *   3. 它会**一直等到这一批有结论**才返回；
 *   4. 多个目标时用 `targets` 指定派给谁（序号或标题）。
 *
 * @param service - 绑定表。
 * @returns 一个可以直接交给 `ctx.tools.register()` 的工具定义。
 */
export function createDispatchTool(service, ownerId) {
  return {
    name: TOOL_NAME,
    /*
     * 用 getter，而不是在注册那一刻算好字符串。
     *
     * DSH 每次组装提示词都会重新读 `definition.description`（`dsh-tools` 的
     * `schemaOf` 从工具定义上解构这个字段），所以绑定表一变，下一次 step 就能
     * 看见新的目标名单 —— 不需要重新注册工具，也不需要用户刷新页面。
     *
     * 早先是固定字符串：新增一条箭头时 Host 的绑定表已经更新，但模型看到的仍是
     * 注册时的旧名单，必须 Ctrl+R 刷新页面才认识新目标。改成 getter 后这条时间差
     * 从结构上消失了。
     */
    get description() {
      return dispatchDescription(service, ownerId);
    },
    parameters: {
      type: 'object',
      properties: {
        task: {
          type: 'string',
          description: '要交给目标完成的任务正文。写清楚背景、目标产物和验收标准；对方看不到当前会话的历史。续等时省略。',
        },
        targets: {
          type: 'array',
          items: { type: 'string' },
          description: '派给哪些目标，每项可以是界面上的序号、完整标题、标题的一部分或会话 id。'
            + '可派目标多于一个时必须指明；只有一个时可以省略。没给 task 时省略表示接着等所有还在跑的目标。'
            + '有多个空闲目标且活能拆开时，把它们一次列全，优先并行分配。',
        },
        wait: {
          type: 'string',
          enum: ['all', 'any', 'none'],
          description: '这一批什么时候返回。all（默认）等全部目标进入终态或 5 分钟切片到期；'
            + 'any 第一个目标进入终态就返回（可能是完成/失败/暂停），其余留到下次；'
            + 'none 不等 —— 给了 task 就是派完就走，没给 task 就是只看一眼状态。',
        },
        reviews: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              target: { type: 'string', description: '要审核的目标：序号、标题或会话 id。' },
              verdict: {
                type: 'string',
                enum: ['accepted', 'rejected'],
                description: 'accepted = 验收通过；rejected = 驳回。',
              },
              note: { type: 'string', description: '审核依据；驳回时必填，写清缺哪条证据、期望看到什么。' },
            },
            required: ['target', 'verdict'],
            additionalProperties: false,
          },
          description: '审核上一单的交付结论（每项 target + verdict + note）。与 task 互斥，必须单独调用；'
            + '只有 deliverable: true 的上一单需要审，未审核前不能再给同一个目标派新任务。',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          status: { type: 'string' },
          results: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                target: { type: 'string' },
                status: { type: 'string' },
                deliverable: { type: 'boolean' },
                reply: { type: 'string' },
                progress: { type: 'string' },
                interruptedBy: { type: 'string' },
                note: { type: 'string' },
              },
              required: ['target', 'status', 'deliverable', 'reply', 'progress', 'interruptedBy', 'note'],
              additionalProperties: false,
            },
          },
          stillRunning: { type: 'number' },
          note: { type: 'string' },
        },
        required: ['status', 'results', 'stillRunning', 'note'],
        additionalProperties: false,
      },
      render(_args, value) {
        const head = '整批状态：' + value.status
          + (value.stillRunning > 0 ? '（还有 ' + String(value.stillRunning) + ' 个在做）' : '');
        const lines = [head];
        for (const item of value.results) {
          let flag = '未交付';
          if (item.status === 'accepted') flag = '审核通过';
          else if (item.status === 'rejected') flag = '审核驳回';
          else if (item.deliverable === true) flag = '已交付';
          else if (item.interruptedBy === 'user') flag = '用户手动停止，未交付';
          lines.push('', '—— ' + item.target + '：' + item.status + '（' + flag + '）');
          /*
           * `reply` 与 `progress` 是两件事，必须都渲染，不能二选一：
           *   - 交付时 `reply` 是结论；未交付时它是结束原因（受阻的 blockedReason、
           *     暂停说明、用户手停等），`progress` 是过程稿；
           *   - 旧实现「有过程稿就不打印 reply」，于是只要目标卡住前说过一句话，
           *     受阻原因就被整个吞掉 —— A 只看到 blocked（未交付），不知道卡在哪。
           */
          const reply = typeof item.reply === 'string' ? item.reply : '';
          const progress = typeof item.progress === 'string' ? item.progress : '';
          if (reply !== '') lines.push(reply);
          if (progress !== '') lines.push(progress);
          if (reply === '' && progress === '' && item.status !== 'accepted' && item.status !== 'rejected') {
            lines.push('（没有可读的结论）');
          }
          if (item.note !== '') lines.push(item.note);
        }
        if (value.note !== '') lines.push('', value.note);
        return [{ type: 'text', text: lines.join('\n') }];
      },
    },
    async execute(args, exec) {
      const task = typeof args?.task === 'string' ? args.task.trim() : '';
      const ownerId = exec?.agent?.id;
      if (typeof ownerId !== 'string' || ownerId === '') {
        throw new Error('这个工具只能在会话里由模型调用。');
      }
      if (task.length > MAX_TASK_CHARS) {
        throw new Error('任务正文超过 ' + MAX_TASK_CHARS + ' 字符，请拆小一点再派。');
      }

      const bindings = service.bindings.get(ownerId) ?? [];
      const hasTask = task !== '';
      /*
       * 审核走单独的一条路：带 reviews 时不允许再带 task/targets，强制「先审后派」。
       * 不把两件事揉进一次调用，审核记录才是一条明确的决策，而不是派单前的勾选。
       */
      const rawReviews = Array.isArray(args?.reviews) ? args.reviews : [];
      if (rawReviews.length > 0) {
        if (hasTask) throw new Error('审核与派单要分开调用：带 reviews 时不要带 task。');
        if (Array.isArray(args?.targets) && args.targets.length > 0) {
          throw new Error('审核用 reviews 里的 target 指名目标，不要同时给 targets。');
        }
        if (rawReviews.length > MAX_BATCH_TARGETS) {
          throw new Error('一次最多审核 ' + MAX_BATCH_TARGETS + ' 个目标，请分几批。');
        }
        return runReviews({ ctx: service.ctx, service, ownerId, bindings, reviews: rawReviews });
      }
      /*
       * 续等（不给 task）时先认领一次「可能因 Host 重启而丢掉的记录」。
       *
       * `pending` 只在内存里，而目标会话的 goal 在 DSH 的目标服务里、重启不丢。少了这一步，
       * 重启后回来收结果会被当成「从没派过」而直接报错 —— 活已经干完，结论却永远拿不到。
       *
       * 放在这里而不是插件启动时：目标服务此刻一定就绪，而且只有真要用的时候才付
       * 「唤醒绑定目标」这笔成本。
       */
      if (!hasTask) await adoptOrphanGoals(service.ctx, service, ownerId);
      const requested = resolveRequested(service, ownerId, bindings, args?.targets, hasTask);
      if (requested.length === 0) {
        /*
         * 续等时「没有在跑的目标」与「不知道派给谁」是两件事：前者给一句能指导下一步的
         * 话，后者才走 explainNoTarget 那三条病因。
         */
        if (!hasTask) {
          /*
           * 没有 pending 不等于「什么都没发生」：审核账可能还在。旧实现只报「没有可接着
           * 等的派单」，模型据此以为门禁已清；这里把待审核目标列出来，并指向 reviews。
           */
          const labelById = new Map(bindings.map((item) => [item.id, item.label]));
          /*
           * 只列当前绑定表里还解析得到的目标：审核账可能因为「启动时不裁剪」而留下
           * 一条已经撤掉箭头的旧记录，提示模型去审一个 reviews 根本认不出的目标
           * 只会多绕一圈。真正的清理仍交给客户端下一次 `set()`。
           */
          const awaiting = service.reviewEntries(ownerId)
            .filter((item) => labelById.has(item.targetId));
          if (awaiting.length > 0) {
            const pending = awaiting.map((item) => '「' + labelById.get(item.targetId) + '」');
            throw new Error(
              '没有可接着等的派单；但这些目标上一单已经交付、还没审核：' + pending.join('、') + '。'
              + '先用 dispatch_task 带 reviews 记录审核结论（accepted / rejected + 理由），再派新任务。'
              + '结论留在目标会话的历史里。',
            );
          }
          throw new Error(
            '没有可接着等的派单：这个会话当前没有已派出、还没取结果的任务。'
            + '要派新任务就必须给出 task；省略 task 只用于「接着等上一次派出去的那件事」。',
          );
        }
        throw new Error(explainNoTarget(service, ownerId, bindings));
      }
      if (requested.length > MAX_BATCH_TARGETS) {
        throw new Error('一次最多派给 ' + MAX_BATCH_TARGETS + ' 个目标，请分几批派。');
      }

      /*
       * 真正开始投递之前记一条视觉事件。续等（没有 task）、审核、预检失败都已经在
       * 上面返回了，所以这里就是「这一单真的要派出去」的位置。
       */
      if (hasTask) service.noteDispatch(ownerId, requested.map((item) => item.id));
      return runBatch({
        ctx: service.ctx,
        service,
        ownerId,
        bindings: requested,
        task,
        wait: normalizeWait(args?.wait),
        signal: exec.signal,
      });
    },
  };
}

/**
 * `report_task` 的工具描述。
 *
 * 它和 `dispatch_task` 的描述分开写：汇报是**只读**的，不能派活、不能审核、不能改变
 * 派单状态。描述里必须把「一次最多 8 个」「汇报是总结不是真相」「history 窗口有限」
 * 这三件事说清楚，否则 A 会拿它当结果接口，或者以为它能看到全部文件。
 *
 * @param service - 绑定表。
 * @param ownerId - 发起方会话 id。
 * @returns 工具描述。
 */

/**
 * 构造面向模型的 `report_task` 工具。
 *
 * @param service - 绑定表。
 * @param ownerId - 发起方会话 id。
 * @returns 可以直接交给 `ctx.tools.register()` 的工具定义。
 */
export function createReportTool(service, ownerId) {
  return {
    name: REPORT_TOOL_NAME,
    get description() {
      return reportDescription(service, ownerId);
    },
    parameters: {
      type: 'object',
      properties: {
        targets: {
          type: 'array',
          items: { type: 'string' },
          maxItems: MAX_REPORT_TARGETS,
          description: '要汇报哪些目标，每项可以是序号、完整标题、标题的一部分或会话 id。'
            + '一次最多 ' + MAX_REPORT_TARGETS + ' 个；多个目标会并行汇报。',
        },
        ask: {
          type: 'string',
          maxLength: MAX_REPORT_ASK_CHARS,
          description: '汇报要求。写清楚要回答什么、引用什么证据；'
            + '要求区分「有证据的事实 / 目标的自述 / 推断 / 未知」。',
        },
      },
      required: ['targets', 'ask'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          status: { type: 'string' },
          results: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                target: { type: 'string' },
                status: { type: 'string' },
                report: { type: 'string' },
                goalPhase: { type: 'string' },
                asOf: { type: 'string' },
                truncated: { type: 'boolean' },
                note: { type: 'string' },
              },
              required: ['target', 'status', 'report', 'goalPhase', 'asOf', 'truncated', 'note'],
              additionalProperties: false,
            },
          },
          note: { type: 'string' },
        },
        required: ['status', 'results', 'note'],
        additionalProperties: false,
      },
      render(_args, value) {
        const lines = ['汇报状态：' + value.status];
        for (const item of value.results) {
          lines.push('', '—— ' + item.target + '：' + item.status + '（goal: ' + item.goalPhase + '）');
          if (item.report !== '') lines.push(item.report);
          else lines.push('（没有返回内容）');
          if (item.note !== '') lines.push(item.note);
        }
        if (value.note !== '') lines.push('', value.note);
        return [{ type: 'text', text: lines.join('\n') }];
      },
    },
    async execute(args, exec) {
      const callerId = exec?.agent?.id;
      if (typeof callerId !== 'string' || callerId === '') {
        throw new Error('这个工具只能在会话里由模型调用。');
      }
      const bindings = service.bindings.get(callerId) ?? [];
      if (bindings.length === 0) {
        throw new Error(explainNoTarget(service, callerId, bindings));
      }
      const rawTargets = Array.isArray(args?.targets) ? args.targets : [];
      if (rawTargets.length === 0) {
        throw new Error('请用 targets 指明要汇报哪个目标：\n' + describeCandidates(bindings));
      }
      const ask = typeof args?.ask === 'string' ? args.ask.trim() : '';
      if (ask === '') {
        throw new Error('请用 ask 写清汇报要求：要它回答什么、引用什么证据、怎么区分事实与推断。');
      }
      if (ask.length > MAX_REPORT_ASK_CHARS) {
        throw new Error('汇报要求超过 ' + MAX_REPORT_ASK_CHARS + ' 字符，请精简。');
      }
      const requested = pickTargets(bindings, rawTargets, '汇报');
      if (requested.length > MAX_REPORT_TARGETS) {
        throw new Error('一次最多汇报 ' + MAX_REPORT_TARGETS + ' 个目标，请分几批。');
      }
      return runReports({
        ctx: service.ctx,
        bindings: requested,
        ask,
        signal: exec.signal,
        timeoutMs: service.reportTimeoutMs ?? REPORT_TIMEOUT_MS,
        historyMessages: service.reportHistoryMessages ?? REPORT_HISTORY_MESSAGES,
        historyChars: service.reportHistoryChars ?? REPORT_HISTORY_CHARS,
        maxChars: service.reportMaxChars ?? REPORT_MAX_CHARS,
      });
    },
  };
}

/**
 * `consult_task` 的工具描述。
 *
 * 必须同时讲清三件事，否则模型会继续拿 `report_task` 当咨询：
 *   1. 它是**真实投递**，目标会用自己的工具核实后回答；
 *   2. 它不建 goal、不交付、不审核，每一轮回答完就停，A 可以再发一次继续；
 *   3. 目标忙的时候会被跳过。
 *
 * @param service - 绑定表。
 * @param ownerId - 发起方会话 id。
 * @returns 工具描述。
 */

/**
 * 构造面向模型的 `consult_task` 工具。
 *
 * @param service - 绑定表。
 * @param ownerId - 发起方会话 id。
 * @returns 可以直接交给 `ctx.tools.register()` 的工具定义。
 */
export function createConsultTool(service, ownerId) {
  return {
    name: CONSULT_TOOL_NAME,
    get description() {
      return consultDescription(service, ownerId);
    },
    parameters: {
      type: 'object',
      properties: {
        targets: {
          type: 'array',
          items: { type: 'string' },
          maxItems: MAX_CONSULT_TARGETS,
          description: '要咨询哪些目标，每项可以是界面上的序号、完整标题、标题的一部分或会话 id。'
            + '一次最多 ' + MAX_CONSULT_TARGETS + ' 个；多个目标会并行问。'
            + '只能选标题含「专家」「顾问」等字样、或连接线描述明确表示可以咨询的目标；'
            + '没有明确信息时不要调用本工具。',
        },
        question: {
          type: 'string',
          maxLength: MAX_CONSULT_QUESTION_CHARS,
          description: '要咨询的问题。写清要它回答什么、看哪些文件/模块、给什么证据；'
            + '对方看不到当前会话的历史。',
        },
      },
      required: ['targets', 'question'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          status: { type: 'string' },
          results: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                target: { type: 'string' },
                status: { type: 'string' },
                reply: { type: 'string' },
                progress: { type: 'string' },
                note: { type: 'string' },
              },
              required: ['target', 'status', 'reply', 'progress', 'note'],
              additionalProperties: false,
            },
          },
          note: { type: 'string' },
        },
        required: ['status', 'results', 'note'],
        additionalProperties: false,
      },
      render(_args, value) {
        const lines = ['咨询状态：' + value.status];
        for (const item of value.results) {
          lines.push('', '—— ' + item.target + '：' + item.status);
          if (typeof item.reply === 'string' && item.reply !== '') lines.push(item.reply);
          else if (typeof item.progress === 'string' && item.progress !== '') lines.push(item.progress);
          else lines.push('（没有可读的回答）');
          if (item.note !== '') lines.push(item.note);
        }
        if (value.note !== '') lines.push('', value.note);
        return [{ type: 'text', text: lines.join('\n') }];
      },
    },
    async execute(args, exec) {
      const callerId = exec?.agent?.id;
      if (typeof callerId !== 'string' || callerId === '') {
        throw new Error('这个工具只能在会话里由模型调用。');
      }
      const bindings = service.bindings.get(callerId) ?? [];
      if (bindings.length === 0) {
        throw new Error(explainNoTarget(service, callerId, bindings));
      }
      const rawTargets = Array.isArray(args?.targets) ? args.targets : [];
      if (rawTargets.length === 0) {
        throw new Error('请用 targets 指明要咨询哪个目标：\n' + describeCandidates(bindings));
      }
      const question = typeof args?.question === 'string' ? args.question.trim() : '';
      if (question === '') {
        throw new Error('请用 question 写清你要咨询什么：要它回答什么、看哪些文件/模块、给什么证据。');
      }
      if (question.length > MAX_CONSULT_QUESTION_CHARS) {
        throw new Error('咨询问题超过 ' + MAX_CONSULT_QUESTION_CHARS + ' 字符，请精简。');
      }
      const requested = pickTargets(bindings, rawTargets, '咨询');
      if (requested.length > MAX_CONSULT_TARGETS) {
        throw new Error('一次最多咨询 ' + MAX_CONSULT_TARGETS + ' 个目标，请分几批。');
      }
      /*
       * 先记「咨询」再等回答：咨询可能要几分钟，活动流应当立刻显示「谁问了谁」，
       * 而不是等回答完才出现。
       */
      for (const binding of requested) service.recordActivity('consult', callerId, binding.id);
      return runConsults({
        ctx: service.ctx,
        bindings: requested,
        question,
        sourceLabel: service.labels.get(callerId) ?? callerId,
        signal: exec.signal,
        timeoutMs: service.consultTimeoutMs ?? CONSULT_TIMEOUT_MS,
      });
    },
  };
}
