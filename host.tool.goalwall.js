/**
 * 多工作区平铺 —— 让会话里的模型读写「目标墙」的工具。
 *
 * 目标墙本身是给用户看的三级计划树（总目标 → 阶段目标 → 执行目标）。这个工具把
 * 同一份数据开放给模型，让它能替用户登记计划、推进状态，而不必手工点界面。
 *
 * ## 为什么是「一个工具五个动作」
 *
 * 拆成五个工具会让工具面变宽，模型每次都要在一堆名字里挑；而它们的参数结构高度
 * 一致（都是定位一棵树里的某个节点）。做成 `action` 枚举后，描述只有一份，模型
 * 也更容易记住「先 list 拿序号，再 add/remove/update/status」这条固定流程。
 *
 * ## 批量与单条的边界
 *
 * `list` / `add` / `remove` 接受多条：登记一批计划、删掉一批作废项都是常见的
 * 批量动作。`update`（改正文）强制单条：批量改正文没有语义（每条改成什么？）。
 * `status` 支持批量，每条自带目标状态；先整批校验（状态、节点、负责人），
 * 任一条不合法就整批不生效，避免改了一半再落盘。
 *
 * @module @local/dsh-split-workspaces/host.tool.goalwall
 */

import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';

import {
  MAX_PHASES,
  MAX_TASKS_PER_PHASE,
  TASK_STATUSES,
  emptyAcceptance,
  normalizeGoalTree,
  saveGoalWallOne,
} from './host.goalwall.js';
import { ownerText, ownersText, renderTree, statusLabel } from './host.tool.goalwall.text.js';
import { applyAcceptance, validateAcceptanceTargets } from './host.tool.goalwall.acceptance.js';

/** 工具名。 */
export const GOAL_WALL_TOOL_NAME = 'goal_wall';

/** 一次最多处理多少条，防止模型一口气塞几百条把响应撑爆。 */
const MAX_ITEMS = 50;

/**
 * 正文长度提示阈值。
 *
 * 不是硬上限：目标正文写多长由用户决定，这里只在回执里提醒一句
 * 「这条有点长」，写入照常进行。
 */
const TEXT_SOFT_LIMIT = 500;

/**
 * 把用户/模型给的「阶段定位」解析成阶段对象。
 *
 * 支持三种写法，按优先级：
 *   1. 阶段序号（从 1 开始，就是 list 输出里的 `1.`）—— 模型最常用；
 *   2. 阶段 id（`phase.id`）；
 *   3. 阶段正文的完整匹配 —— 兜底，允许模型直接抄正文。
 *
 * @param tree - 目标树。
 * @param ref - 定位值。
 * @returns 命中的阶段，或 undefined。
 */
function findPhase(tree, ref) {
  const phases = tree.phases ?? [];
  /* 只接受整数：`Math.trunc(1.9)` 会静默当成第 1 个，改错对象比报错更糟。 */
  if (typeof ref === 'number' && Number.isInteger(ref)) {
    const index = ref - 1;
    return index >= 0 && index < phases.length ? phases[index] : undefined;
  }
  if (typeof ref !== 'string') return undefined;
  const text = ref.trim();
  if (text === '') return undefined;
  /*
   * 纯数字字符串按序号理解：模型常把「第 1 个」写成 `"1"`，
   * 而 id 是 uuid、正文是自然语言，三者不会冲突。
   */
  if (/^[0-9]+$/.test(text)) {
    const index = Number(text) - 1;
    if (index >= 0 && index < phases.length) return phases[index];
  }
  const byId = phases.find((phase) => phase.id === text);
  if (byId !== undefined) return byId;
  return phases.find((phase) => phase.text === text);
}

/**
 * 解析执行目标定位。
 *
 * @param phase - 所属阶段。
 * @param ref - 定位值（阶段内序号从 1 开始，或执行目标 id）。
 * @returns 命中的执行目标，或 undefined。
 */
function findTask(phase, ref) {
  const tasks = phase?.tasks ?? [];
  /* 同 `findPhase`：小数不猜，按「没找到」处理。 */
  if (typeof ref === 'number' && Number.isInteger(ref)) {
    const index = ref - 1;
    return index >= 0 && index < tasks.length ? tasks[index] : undefined;
  }
  if (typeof ref !== 'string') return undefined;
  const text = ref.trim();
  if (text === '') return undefined;
  /* 同 `findPhase`：纯数字字符串按阶段内序号理解。 */
  if (/^[0-9]+$/.test(text)) {
    const index = Number(text) - 1;
    if (index >= 0 && index < tasks.length) return tasks[index];
  }
  return tasks.find((task) => task.id === text);
}

/**
 * 造一个条目 id。
 *
 * 早期是 `前缀 + Date.now() + 序号`，同一毫秒内批量新增时序号可能撞；
 * 加上随机后缀避免重复 —— id 重复会让 `remove`/`update` 一次动到两条。
 *
 * @param prefix - `p`（阶段）或 `t`（执行目标）。
 * @param now - 时间戳。
 * @param index - 本批序号。
 * @returns 唯一 id。
 */
function newId(prefix, now, index) {
  return prefix + String(now) + String(index) + '-' + randomUUID().slice(0, 8);
}

/**
 * 解析目标墙所在的工作区。
 *
 * 优先用显式传入的 `workspace`（id 或名称）；没传时用会话 cwd 去匹配工作区根目录。
 * 都匹配不到就抛错并列出可选工作区 —— 让模型自己纠正，比默默写错地方安全。
 *
 * @param service - PaneDispatchService。
 * @param ctx - 插件上下文，用来取工作区清单。
 * @param explicit - 模型显式传入的工作区。
 * @param cwd - 会话的工作目录。
 * @returns 工作区 id。
 */
function resolveWorkspace(service, ctx, explicit, sessionId, cwd) {
  /*
   * 隔离原则：会话只能碰**自己工作区**的目标墙。
   *
   * 归属判定按可信度从高到低：
   *   1. 会话 id 反查 —— `workspaceRegistry` 的每个工作区带 `sessionIds`，
   *      这是平台自己维护的「谁属于谁」，最权威；
   *   2. cwd 精确等于工作区 path；
   *   3. cwd 与 path 经 realpath 规范化后相等（处理软链接、尾斜杠）。
   *
   * 三条都不成立就报错，不做「只有一个目标墙就给它」这类猜测 —— 那种兜底
   * 在目标开始给 agent 干活之后就是越权入口。
   */
  /*
   * 服务名踩过坑：Host 侧真实名字是 `workspaceRegistry`
   * （`ctx.workspaceRegistry.list()`），早期写成 `workspaces` 导致取不到任何
   * 工作区，所有会话都被判成「无法解析」。这里两个都试，兼容不同版本。
   */
  const pick = (key) => {
    try {
      return typeof ctx?.get === 'function' ? ctx.get(key) : undefined;
    } catch {
      return undefined;
    }
  };
  const registry = pick('workspaceRegistry') ?? pick('workspaces');
  let rows = [];
  if (registry !== undefined && registry !== null && typeof registry.list === 'function') {
    try {
      const listed = registry.list();
      if (Array.isArray(listed)) rows = listed;
    } catch {
      rows = [];
    }
  }

  /*
   * 工作区记录的 id 字段在不同层面叫法不同：实体上是 `id`，
   * 视图层（workspaceView）是 `workspaceId`。两种都认。
   */
  const idOf = (item) => {
    if (typeof item?.id === 'string' && item.id !== '') return item.id;
    if (typeof item?.workspaceId === 'string' && item.workspaceId !== '') return item.workspaceId;
    return '';
  };

  /* 1. 会话 id 反查：最权威，不依赖 cwd 是否规范化。 */
  let own;
  if (typeof sessionId === 'string' && sessionId !== '') {
    own = rows.find((item) => Array.isArray(item?.sessionIds) && item.sessionIds.includes(sessionId));
  }

  /* 2. cwd 精确匹配。 */
  if (own === undefined && typeof cwd === 'string' && cwd !== '') {
    own = rows.find((item) => item?.path === cwd || item?.root === cwd);
  }

  /* 3. realpath 规范化后再比一次。 */
  if (own === undefined && typeof cwd === 'string' && cwd !== '') {
    let real = '';
    try {
      real = realpathSync(cwd);
    } catch {
      real = '';
    }
    if (real !== '') {
      own = rows.find((item) => {
        const path = typeof item?.path === 'string' ? item.path : '';
        if (path === '') return false;
        try {
          return realpathSync(path) === real;
        } catch {
          return false;
        }
      });
    }
  }

  const ownId = own === undefined ? '' : idOf(own);
  if (ownId === '') {
    const known = rows.map((item) => item?.title ?? idOf(item)).filter((name) => name !== '');
    throw new Error('无法确定当前会话属于哪个工作区（cwd: ' + String(cwd || '空')
      + '）。目标墙按工作区隔离，请在某个工作区的会话里调用。'
      + (known.length === 0 ? '' : '已知工作区：' + known.join('、')));
  }

  const wanted = typeof explicit === 'string' ? explicit.trim() : '';
  if (wanted !== '' && wanted !== ownId) {
    throw new Error('只能访问当前工作区（' + ownId + '）的目标墙，不能跨工作区操作。');
  }
  return ownId;
}

/**
 * 取某个工作区的目标树（不存在时给空树）。
 *
 * @param service - PaneDispatchService。
 * @param workspaceId - 工作区 id。
 * @returns 规范化的目标树。
 */
function treeOf(service, workspaceId) {
  return normalizeGoalTree(service.goalWall.get(workspaceId));
}

/**
 * 写回目标树并落盘。
 *
 * @param service - PaneDispatchService。
 * @param workspaceId - 工作区 id。
 * @param tree - 目标树。
 */
/**
 * 把树写回内存并落盘。
 *
 * @param service - PaneDispatchService。
 * @param workspaceId - 工作区 id。
 * @param tree - 目标树。
 * @returns `{ ok, reason }`：落盘失败时 ok 为假，调用方必须把原因报给模型，
 *   不能「内存写成功就回执成功」—— 那样重启后数据会凭空消失。
 */
function commitTree(service, workspaceId, tree) {
  const previous = service.goalWall.get(workspaceId);
  /*
   * 每次工具写入都推进版本：浏览器端靠 rev 判断有没有远端新树，
   * 客户端整树写入的乐观并发校验也依赖它识别别的写入方。
   */
  tree.rev = (Number.isFinite(previous?.rev) ? previous.rev : 0) + 1;
  const emptying = tree.total.text === '' && tree.phases.length === 0;
  if (emptying) service.goalWall.delete(workspaceId);
  else service.goalWall.set(workspaceId, tree);

  /*
   * **只写当前工作区**。
   *
   * 用 `saveGoalWall`（写全部）时，别的任何一个工作区写失败都会让这里的
   * 布尔值为假，于是当前工作区被回滚、磁盘却已经写好了 —— 报「失败」但
   * 数据其实在磁盘上，重启后又冒出来，重试还会写成两条。
   * 单工作区写的结果才和这里的回滚一一对应。
   */
  const saved = saveGoalWallOne(workspaceId, emptying ? undefined : tree);
  if (saved) return { ok: true, reason: '' };

  /*
   * 落盘失败必须回滚内存：否则模型看到「失败」，内存里却已经有了这条，
   * 恢复写盘后重试同一次 add 就会写出两条。
   */
  if (previous === undefined) service.goalWall.delete(workspaceId);
  else service.goalWall.set(workspaceId, previous);
  return { ok: false, reason: emptying ? '删除目标墙文件失败' : '写入目标墙文件失败' };
}

/**
 * 创建目标墙工具。
 *
 * @param service - PaneDispatchService。
 * @param agentId - 当前会话 id（保留给未来按会话限定工作区用）。
 * @returns 可以直接交给 `ctx.tools.register()` 的工具定义。
 */
export function createGoalWallTool(service, agentId) {
  return {
    name: GOAL_WALL_TOOL_NAME,
    description: '读写当前工作区的「目标墙」：一棵三级计划树（总目标 → 阶段目标 → 执行目标）。'
      + '先用 action=list 看结构（每项标出正文行数，只给首行摘要），再用 action=read 按序号拉某一条的**完整正文**（含 Markdown）；'
      + '阶段验收也是同一套读法：list 给首行摘要，read 阶段时给完整验收正文和验收负责人；'
      + '新增阶段目标（add 且省略 phase）时，**强烈建议**在 item 里一并写 acceptance（怎么验收这个阶段，支持 Markdown），'
      + '但不是必填：不写也能建，目标墙会显示「未填写验收」；add 往已有阶段加执行目标时忽略 acceptance。'
      + '然后：add 登记新计划（可批量）、remove 删除（可批量）、'
      + 'update 改某一条的正文（单条）、'
      + 'acceptance 单独新增或修改阶段目标的「验收」内容（可批量，每条给 { phase, text }；'
      + 'text 传空串表示清空验收、保留验收负责人），'
      + 'status 改阶段或执行目标状态（可批量，每条自带 status；'
      + '任一条校验失败则整批不生效；只给 phase 改阶段状态，给 phase+task 改执行目标状态）。'
      + '阶段目标若指定了负责人（可多个），只有这些负责人会话能修改它（改阶段状态、加/改/删执行目标、改正文、改验收内容、改执行目标状态）。'
      + '阶段目标和执行目标共用五种状态：todo（未开始）、doing（执行中）、done（已完成）、'
      + 'settled（已裁决）、closed（已关闭/作废）。'
      + '目标墙是给用户看的计划记录，不会自动派发任务，也不影响会话本身。',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'read', 'add', 'remove', 'update', 'status', 'acceptance'],
          description: 'list 查看；add 新增；remove 删除；update 改正文（单条）；'
            + 'acceptance 新增/修改阶段目标的验收内容（可批量，每条给 { phase, text }，内容放 text；空串清空）；'
            + 'status 改阶段或执行目标（可批量）。',
        },
        workspace: {
          type: 'string',
          description: '目标墙所属工作区的 id。省略时按当前会话的归属自动推断；'
            + '只能访问自己工作区（传别人的 id 会被拒绝）。',
        },
        items: {
          type: 'array',
          description: '要处理的条目。list/read 只作用在当前工作区；'
            + 'add/remove/acceptance/status 可给多条（acceptance 每条带 phase 与 text；status 每条必须带自己的 status）；'
            + 'update 必须且只能给一条。',
          items: {
            type: 'object',
            properties: {
              /*
               * 用 `oneOf` 而不是 `type: ['number','string']`：DSH 的工具 schema
               * 只接受单一 type 字符串，type 数组会被判成
               * 「type arrays are not supported」，工具直接注册不上。
               */
              phase: {
                oneOf: [{ type: 'number' }, { type: 'string' }],
                description: '阶段定位：序号（从 1 开始，就是 list 里的 `1.`）或阶段 id。'
                  + 'add 时省略表示新增一个阶段；acceptance 时必填，用来定位要改验收的阶段。',
              },
              task: {
                oneOf: [{ type: 'number' }, { type: 'string' }],
                description: '执行目标定位：阶段内序号（从 1 开始）或执行目标 id。'
                  + 'add 时**忽略**本字段 —— 新增什么只看 phase：省略 phase 是加阶段目标，'
                  + '给了 phase 就是往那个阶段加执行目标。'
                  + 'remove 时省略它会删除整个阶段，update 时省略它改阶段正文；'
                  + 'status 时省略它改阶段状态；给了 task 则操作对应执行目标。',
              },
              text: {
                type: 'string',
                description: '正文。add/update/acceptance 必填；支持 Markdown（标题、列表、引用等）。'
                  + 'acceptance 动作时 text 是验收内容，传空串表示清空验收。',
              },
              acceptance: {
                type: 'string',
                description: '验收描述：怎么验收这个阶段目标（支持 Markdown）。'
                  + 'add 新建阶段目标（省略 phase）时可一并填写 —— **强烈建议填写**，但不是必填；'
                  + '省略或留空时目标墙显示「未填写验收」，之后可在界面补。'
                  + 'add 往已有阶段加执行目标（给了 phase）时忽略本字段；其他动作不使用本字段'
                  + '（acceptance 动作的验收内容放在 text）。',
              },
              status: {
                type: 'string',
                enum: ['todo', 'doing', 'done', 'settled', 'closed'],
                description: 'status 动作要设置的新状态（阶段目标与执行目标共用）；批量时每条都必须带。',
              },
            },
            additionalProperties: false,
          },
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          action: { type: 'string' },
          workspace: { type: 'string' },
          text: { type: 'string' },
          applied: { type: 'number' },
          failed: { type: 'number' },
          errors: { type: 'array', items: { type: 'string' } },
        },
        required: ['action', 'workspace', 'text', 'applied', 'failed', 'errors'],
        additionalProperties: false,
      },
      render(_args, value) {
        const head = value.action + ' · ' + value.workspace
          + '（成功 ' + String(value.applied) + ' 条'
          + (value.failed > 0 ? '，失败 ' + String(value.failed) + ' 条' : '') + '）';
        const lines = [head, '', value.text];
        if (value.errors.length > 0) {
          lines.push('', '失败明细：');
          for (const message of value.errors) lines.push('- ' + message);
        }
        return [{ type: 'text', text: lines.join('\n') }];
      },
    },
    async execute(args, exec) {
      const action = typeof args?.action === 'string' ? args.action : '';
      const items = Array.isArray(args?.items) ? args.items : [];
      const ownerId = exec?.agent?.id;
      const cwd = exec?.agent?.session?.header?.cwd;
      const workspaceId = resolveWorkspace(service, service.ctx, args?.workspace, ownerId, cwd);
      const errors = [];

      /* ── list：只读，可以一次列多个工作区 ───────────────────────────── */
      if (action === 'list') {
        /*
         * items 里也能指定工作区，但只允许重复自己的那一个：列表本身就是为了
         * 「看清结构」，跨工作区列举属于越权，和 read/add 的口径保持一致。
         */
        const wanted = items
          .map((item) => (typeof item?.workspace === 'string' ? item.workspace : ''))
          .filter((id) => id !== '');
        const foreign = wanted.find((id) => id !== workspaceId);
        if (foreign !== undefined) {
          throw new Error('只能访问当前工作区（' + workspaceId + '）的目标墙，不能跨工作区操作。');
        }
        const text = renderTree(workspaceId, treeOf(service, workspaceId));
        return { action, workspace: workspaceId, text, applied: 1, failed: 0, errors };
      }

      /*
       * read：拉某一条的完整正文。
       *
       * `list` 只给首行摘要，是为了让模型先看清结构、少烧上下文；真正要动手
       * 做某一项时，再用 read 把完整内容（含 Markdown 正文）取回来。
       * 支持三种粒度：整个目标树 / 某个阶段 / 某个执行目标。
       */
      if (action === 'read') {
        const target = items[0] ?? {};
        const tree = treeOf(service, workspaceId);
        /*
         * 必须指定定位：不提供「整棵树全文」这个入口 —— 一次把整面墙灌进上下文
         * 既费 token，也容易让模型在长文本里抓错重点。要看结构用 list，
         * 要看细节就精确 read 某一条。
         */
        if (target.phase === undefined) {
          throw new Error('read 必须指定 phase：先 list 看结构，再按序号读某一条。');
        }
        /*
         * 只接受一条：早先会静默忽略多余 item，模型以为读了两条其实只有一条。
         */
        if (items.length !== 1) {
          throw new Error('read 一次只能读一条：items 里给一个 { phase, task? }。');
        }
        const phase = findPhase(tree, target.phase);
        if (phase === undefined) throw new Error('找不到阶段 ' + String(target.phase));
        if (target.task === undefined) {
          const acceptanceText = typeof phase.acceptance?.text === 'string' ? phase.acceptance.text : '';
          const acceptanceOwner = ownerText(phase.acceptance?.ownerId, phase.acceptance?.ownerLabel);
          const phaseOwners = ownersText(phase.owners);
          return {
            action,
            workspace: workspaceId,
            text: '# ' + phase.text + '\n\n状态：' + statusLabel(phase.status)
              + (phaseOwners === '' ? '' : '\n负责人：' + phaseOwners)
              + '\n\n验收：' + (acceptanceText === '' ? '（未填写）' : acceptanceText)
              + (acceptanceOwner === '' ? '' : '\n验收负责人：' + acceptanceOwner)
              + '\n\n（本阶段执行目标：' + String(phase.tasks.length) + ' 个）',
            applied: 1,
            failed: 0,
            errors,
          };
        }
        const task = findTask(phase, target.task);
        if (task === undefined) throw new Error('找不到执行目标 ' + String(target.task));
        return {
          action,
          workspace: workspaceId,
          text: task.text,
          applied: 1,
          failed: 0,
          errors,
        };
      }

      if (items.length === 0) throw new Error(action + ' 需要 items。');
      if (items.length > MAX_ITEMS) throw new Error('一次最多处理 ' + MAX_ITEMS + ' 条，请分几批。');
      if (action === 'update' && items.length > 1) {
        throw new Error('update 只能一次改一条：批量改正文没有语义，请逐条调用。');
      }

      const tree = treeOf(service, workspaceId);
      let applied = 0;
      /*
       * 已生效的目标 id，避免 `remove [{phase:1},{phase:1}]` 把 applied 计成 2
       * 而树只删了一次（回执数字要能对上实际改动）。
       */
      const done = new Set();

      /*
       * **先把每条要操作的节点解析出来，再统一执行。**
       *
       * 序号是「调用前方看到的列表位置」。如果边删边解析，删掉第 1 个之后
       * 原来的第 2 个就变成了第 1 个，`remove [{phase:1},{phase:2}]` 会删掉
       * 第 1、3 个，留下第 2 个 —— 批量删除会静默删错对象。
       * 所以这里按原始树快照一次算好，后面只按 id 动手。
       */
      const targets = items.map((item, index) => {
        /*
         * `add` 不预解析阶段：同一批里「先建阶段、再往它下面加任务」是常见用法，
         * 预解析时那个阶段还不存在。它在循环里按当时的树现找（见下方）。
         * 其余动作都按调用方看到的列表位置解析一次，避免边删边错位。
         */
        if (action === 'add') {
          return { item, index, label: '第 ' + String(index + 1) + ' 条', phase: undefined, task: undefined };
        }
        const phase = item?.phase === undefined ? undefined : findPhase(tree, item.phase);
        const task = phase !== undefined && item?.task !== undefined ? findTask(phase, item.task) : undefined;
        return { item, index, label: '第 ' + String(index + 1) + ' 条', phase, task };
      });

      /**
       * 负责人校验：阶段指定了负责人时，只有该会话能改它下面的东西。
       *
       * 早先只在 `add` 里查，于是非负责人照样能改正文、改状态、甚至删掉
       * 整个阶段 —— 「只有负责人能拆解这个阶段」的边界就被架空了。
       *
       * @param phase - 目标阶段。
       * @param label - 当前条目在回执里的序号说明。
       * @returns 允许继续时 true；已记错误时 false。
       */
      const allowOwner = (phase, label) => {
        const owners = Array.isArray(phase.owners) ? phase.owners : [];
        if (owners.length === 0 || owners.some((owner) => owner?.id === ownerId)) return true;
        const names = ownersText(owners);
        errors.push(label + '：阶段「' + phase.text.split('\n')[0] + '」的负责人是 '
          + (names === '' ? owners.map((owner) => String(owner?.id ?? '')).join('、') : names)
          + '，当前会话无权修改');
        return false;
      };

      if (action === 'status') {
        /*
         * 批量改状态先整批校验，再统一应用。
         *
         * 任何一条非法都抛错且不落盘；旧状态、rev 保持原样，模型可以修正后
         * 重试。同一目标在一批里重复出现也拒绝：两条互相矛盾的状态没有确定
         * 语义，而且会让 applied 数字对不上实际改动。
         */
        const seenTargets = new Set();
        for (const target of targets) {
          const { item, label, phase, task } = target;
          const status = typeof item?.status === 'string' ? item.status : '';
          if (!TASK_STATUSES.includes(status)) {
            errors.push(label + '：status 必须是 ' + TASK_STATUSES.join(' / '));
            continue;
          }
          if (phase === undefined) {
            errors.push(label + '：找不到阶段 ' + String(item?.phase));
            continue;
          }
          if (!allowOwner(phase, label)) continue;
          if (item?.task !== undefined && task === undefined) {
            errors.push(label + '：找不到执行目标 ' + String(item.task));
            continue;
          }
          const key = task === undefined ? 'p:' + phase.id : 't:' + task.id;
          if (seenTargets.has(key)) errors.push(label + '：同一批次重复指定了同一个目标');
          else seenTargets.add(key);
        }
        if (errors.length > 0) throw new Error(errors.join('；'));
      }

      if (action === 'acceptance') {
        /* 整批校验：任一条非法就抛错且不落盘，避免改了一半。 */
        validateAcceptanceTargets(targets, allowOwner, errors);
        if (errors.length > 0) throw new Error(errors.join('；'));
      }

      for (const target of targets) {
        const { item, index, label, task } = target;
        /*
         * `add` 现找阶段：这样「先建阶段、再往它下面加任务」可以在同一批完成。
         * 其他动作用循环外快照好的 `target.phase`。
         */
        const phase = action === 'add'
          ? (item?.phase === undefined ? undefined : findPhase(tree, item.phase))
          : target.phase;
        const text = typeof item?.text === 'string' ? item.text.trim() : '';
        /* 验收描述只用于「新增阶段目标」：加执行目标时即使传了也忽略。 */
        const acceptanceText = typeof item?.acceptance === 'string' ? item.acceptance.trim() : '';

        if (action === 'add') {
          if (text === '') {
            errors.push(label + '：text 不能为空');
            continue;
          }
          if (text.length > TEXT_SOFT_LIMIT) {
            /*
             * 只记日志，不进 errors：正文写进去了，回执不该显示成失败。
             * 长度由用户决定，截断才是错（早期版本干过）。
             */
            console.warn('[split-workspaces] 目标正文偏长（' + String(text.length) + ' 字），已照常写入');
          }
          if (item?.phase !== undefined && phase === undefined) {
            errors.push(label + '：找不到阶段 ' + String(item.phase));
            continue;
          }
          const now = Date.now();
          if (phase === undefined) {
            /* 上限与 Host 存储一致：超了就报错，不能静默丢。 */
            if (tree.phases.length >= MAX_PHASES) {
              errors.push(label + '：阶段目标已达上限 ' + String(MAX_PHASES) + ' 个');
              continue;
            }
            if (acceptanceText.length > TEXT_SOFT_LIMIT) {
              /* 与目标正文一致：超长只提醒，不截断（截断属于数据损坏）。 */
              console.warn('[split-workspaces] 验收描述偏长（' + String(acceptanceText.length) + ' 字），已照常写入');
            }
            const acceptance = emptyAcceptance();
            if (acceptanceText !== '') {
              acceptance.text = acceptanceText;
              acceptance.updatedAt = now;
            }
            tree.phases.push({
              id: newId('p', now, index),
              text,
              status: 'todo',
              owners: [],
              acceptance,
              tasks: [],
              createdAt: now,
              updatedAt: now,
            });
          } else {
            if (!allowOwner(phase, label)) continue;
            if (phase.tasks.length >= MAX_TASKS_PER_PHASE) {
              errors.push(label + '：该阶段的执行目标已达上限 ' + String(MAX_TASKS_PER_PHASE) + ' 个');
              continue;
            }
            phase.tasks.push({
              id: newId('t', now, index),
              text,
              status: 'todo',
              createdAt: now,
              updatedAt: now,
            });
            phase.updatedAt = now;
          }
          applied += 1;
          continue;
        }

        if (action === 'remove') {
          if (phase === undefined) {
            errors.push(label + '：找不到阶段 ' + String(item?.phase));
            continue;
          }
          if (!allowOwner(phase, label)) continue;
          if (item?.task === undefined) {
            if (done.has('p:' + phase.id)) continue;
            done.add('p:' + phase.id);
            tree.phases = tree.phases.filter((row) => row.id !== phase.id);
            applied += 1;
            continue;
          }
          if (task === undefined) {
            errors.push(label + '：找不到执行目标 ' + String(item.task));
            continue;
          }
          if (done.has('t:' + task.id)) continue;
          done.add('t:' + task.id);
          phase.tasks = phase.tasks.filter((row) => row.id !== task.id);
          phase.updatedAt = Date.now();
          applied += 1;
          continue;
        }

        if (action === 'update') {
          if (text === '') {
            errors.push(label + '：text 不能为空');
            continue;
          }
          if (phase === undefined) {
            errors.push(label + '：找不到阶段 ' + String(item?.phase));
            continue;
          }
          if (!allowOwner(phase, label)) continue;
          if (item?.task === undefined) {
            phase.text = text;
            phase.updatedAt = Date.now();
            applied += 1;
            continue;
          }
          if (task === undefined) {
            errors.push(label + '：找不到执行目标 ' + String(item.task));
            continue;
          }
          task.text = text;
          task.updatedAt = Date.now();
          applied += 1;
          continue;
        }

        if (action === 'status') {
          const status = typeof item?.status === 'string' ? item.status : '';
          if (!TASK_STATUSES.includes(status)) {
            errors.push(label + '：status 必须是 ' + TASK_STATUSES.join(' / '));
            continue;
          }
          if (phase === undefined) {
            errors.push(label + '：找不到阶段 ' + String(item?.phase));
            continue;
          }
          if (!allowOwner(phase, label)) continue;
          /*
           * 只给 phase、不给 task：修改阶段目标自己的状态。
           * 给了 task 却找不到时仍按错误处理，不能把拼错的执行目标
           * 悄悄理解成改阶段状态。
           */
          if (item?.task === undefined) {
            phase.status = status;
            phase.updatedAt = Date.now();
            applied += 1;
            continue;
          }
          if (task === undefined) {
            errors.push(label + '：找不到执行目标 ' + String(item.task));
            continue;
          }
          task.status = status;
          task.updatedAt = Date.now();
          applied += 1;
          continue;
        }

        if (action === 'acceptance') {
          if (phase === undefined) {
            errors.push(label + '：找不到阶段 ' + String(item?.phase));
            continue;
          }
          if (!allowOwner(phase, label)) continue;
          /*
           * 只改验收正文：验收负责人原样保留，空串表示清空验收内容。
           * 与界面共用 host.goalwall.js 的 setAcceptance，保证 trim/清洗一致。
           */
          if (applyAcceptance({ item, phase }, TEXT_SOFT_LIMIT)) applied += 1;
          continue;
        }

        errors.push(label + '：未知 action ' + action);
      }

      if (applied > 0) {
        /*
         * 落盘失败必须报出来。内存写成功就回执成功的话，Host 一重启数据
         * 就凭空消失，而模型以为自己登记好了 —— 这是最难排查的一类错。
         */
        const committed = commitTree(service, workspaceId, tree);
        if (!committed.ok) {
          errors.push(committed.reason);
          applied = 0;
        }
      }
      if (applied === 0 && errors.length > 0) {
        throw new Error(errors.join('；'));
      }
      return {
        action,
        workspace: workspaceId,
        text: renderTree(workspaceId, treeOf(service, workspaceId)),
        applied,
        failed: errors.length,
        errors,
      };
    },
  };
}