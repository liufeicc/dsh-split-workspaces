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
 * 批量动作。`update`（改正文）与 `status`（改状态）强制单条 —— 批量改正文没有
 * 语义（每条改成什么？），批量改状态则容易一次点错一串，必须逐条确认。
 *
 * @module @local/dsh-split-workspaces/host.tool.goalwall
 */

import { realpathSync } from 'node:fs';

import { TASK_STATUSES, normalizeGoalTree, saveGoalWall } from './host.goalwall.js';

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
  if (typeof ref === 'number' && Number.isFinite(ref)) {
    const index = Math.trunc(ref) - 1;
    return index >= 0 && index < phases.length ? phases[index] : undefined;
  }
  if (typeof ref !== 'string') return undefined;
  const text = ref.trim();
  if (text === '') return undefined;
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
  if (typeof ref === 'number' && Number.isFinite(ref)) {
    const index = Math.trunc(ref) - 1;
    return index >= 0 && index < tasks.length ? tasks[index] : undefined;
  }
  if (typeof ref !== 'string') return undefined;
  const text = ref.trim();
  if (text === '') return undefined;
  return tasks.find((task) => task.id === text);
}

/**
 * 状态键 → 中文名，用于回执里显示。
 *
 * @param status - 状态键。
 * @returns 可读文案。
 */
function statusLabel(status) {
  if (status === 'doing') return '执行中';
  if (status === 'done') return '已完成';
  if (status === 'settled') return '已裁决';
  if (status === 'closed') return '已关闭';
  return '未开始';
}

/**
 * 把一棵目标树渲染成可读文本。
 *
 * 序号就是后续 `phase` / `task` 参数该填的值 —— 让模型「看得见就能直接用」，
 * 不用再猜 id。
 *
 * @param workspaceId - 工作区 id。
 * @param tree - 目标树。
 * @returns 多行文本。
 */
function renderTree(workspaceId, tree) {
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
    lines.push(String(phaseIndex + 1) + '. ' + phase.text.split('\n')[0] + '  [' + String(lineCount(phase.text)) + ' 行]');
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
function commitTree(service, workspaceId, tree) {
  if (tree.total.text === '' && tree.phases.length === 0) service.goalWall.delete(workspaceId);
  else service.goalWall.set(workspaceId, tree);
  saveGoalWall(Object.fromEntries(service.goalWall));
}

/**
 * 取当前调用的会话 id。
 *
 * @param exec - 工具执行上下文。
 * @returns 会话 id，或空串。
 */
function ownerIdOf(exec) {
  const id = exec?.agent?.id;
  return typeof id === 'string' ? id : '';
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
      + '然后：add 登记新计划（可批量）、remove 删除（可批量）、'
      + 'update 改某一条的正文（单条）、status 改某个执行目标的状态（单条）。'
      + '阶段目标若指定了负责人，只有该会话能往它下面加执行目标。'
      + '执行目标的五种状态是 todo（未开始）、doing（执行中）、done（已完成）、'
      + 'settled（已裁决）、closed（已关闭/作废）。'
      + '目标墙是给用户看的计划记录，不会自动派发任务，也不影响会话本身。',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'read', 'add', 'remove', 'update', 'status'],
          description: 'list 查看；add 新增；remove 删除；update 改正文（单条）；status 改状态（单条）。',
        },
        workspace: {
          type: 'string',
          description: '目标墙所属工作区的 id 或名称。省略时按当前会话的工作目录推断；'
            + '推断不出会报错并列出可选值。',
        },
        items: {
          type: 'array',
          description: '要处理的条目。list 时省略（列出全部工作区）或只给 workspace 列一个；'
            + 'add/remove 可给多条；update/status 必须且只能给一条。',
          items: {
            type: 'object',
            properties: {
              phase: {
                type: ['number', 'string'],
                description: '阶段定位：序号（从 1 开始，就是 list 里的 `1.`）或阶段 id。add 时省略表示新增一个阶段。',
              },
              task: {
                type: ['number', 'string'],
                description: '执行目标定位：阶段内序号（从 1 开始）或执行目标 id。'
                  + 'add 时省略表示新增阶段；给了表示往该阶段加执行目标。remove/update/status 用它指定具体执行目标。',
              },
              text: {
                type: 'string',
                description: '正文。add/update 必填；支持 Markdown（标题、列表、引用等）。',
              },
              status: {
                type: 'string',
                enum: ['todo', 'doing', 'done', 'settled', 'closed'],
                description: 'status 动作要设置的新状态。',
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
        const phase = findPhase(tree, target.phase);
        if (phase === undefined) throw new Error('找不到阶段 ' + String(target.phase));
        if (target.task === undefined) {
          return {
            action,
            workspace: workspaceId,
            text: '# ' + phase.text + '\n\n（本阶段执行目标：' + String(phase.tasks.length) + ' 个）',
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
      if ((action === 'update' || action === 'status') && items.length > 1) {
        throw new Error(action + ' 只能一次改一条：批量修改容易改错，请逐条调用。');
      }

      const tree = treeOf(service, workspaceId);
      let applied = 0;

      for (const [index, item] of items.entries()) {
        const label = '第 ' + String(index + 1) + ' 条';
        const text = typeof item?.text === 'string' ? item.text.trim() : '';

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
          const phase = item?.phase === undefined ? undefined : findPhase(tree, item.phase);
          if (item?.phase !== undefined && phase === undefined) {
            errors.push(label + '：找不到阶段 ' + String(item.phase));
            continue;
          }
          const now = Date.now();
          if (phase === undefined) {
            /* 没有指定阶段 → 新增一个阶段目标。 */
            tree.phases.push({
              id: 'p' + String(now) + String(index),
              text,
              tasks: [],
              createdAt: now,
              updatedAt: now,
            });
          } else {
            /*
             * 阶段指定了负责人时，只有该会话能往里加执行目标。
             *
             * 这是「以目标为主维度协作」的最小权限边界：负责人负责拆解自己的
             * 阶段，别的会话不该悄悄往里塞条目。没有负责人时保持宽口径。
             */
            const phaseOwner = typeof phase.ownerId === 'string' ? phase.ownerId : '';
            if (phaseOwner !== '' && phaseOwner !== ownerIdOf(exec)) {
              errors.push(label + '：阶段「' + phase.text.split('\n')[0]
                + '」的负责人是 ' + (phase.ownerLabel || phaseOwner) + '，当前会话无权追加执行目标');
              continue;
            }
            phase.tasks.push({
              id: 't' + String(now) + String(index),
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
          const phase = item?.phase === undefined ? undefined : findPhase(tree, item.phase);
          if (phase === undefined) {
            errors.push(label + '：找不到阶段 ' + String(item?.phase));
            continue;
          }
          if (item?.task === undefined) {
            tree.phases = tree.phases.filter((row) => row.id !== phase.id);
            applied += 1;
            continue;
          }
          const task = findTask(phase, item.task);
          if (task === undefined) {
            errors.push(label + '：找不到执行目标 ' + String(item.task));
            continue;
          }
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
          const phase = item?.phase === undefined ? undefined : findPhase(tree, item.phase);
          if (phase === undefined) {
            errors.push(label + '：找不到阶段 ' + String(item?.phase));
            continue;
          }
          if (item?.task === undefined) {
            phase.text = text;
            phase.updatedAt = Date.now();
            applied += 1;
            continue;
          }
          const task = findTask(phase, item.task);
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
          const phase = item?.phase === undefined ? undefined : findPhase(tree, item.phase);
          if (phase === undefined) {
            errors.push(label + '：找不到阶段 ' + String(item?.phase));
            continue;
          }
          const task = findTask(phase, item.task);
          if (task === undefined) {
            errors.push(label + '：找不到执行目标 ' + String(item.task));
            continue;
          }
          task.status = status;
          task.updatedAt = Date.now();
          applied += 1;
          continue;
        }

        errors.push(label + '：未知 action ' + action);
      }

      if (applied > 0) commitTree(service, workspaceId, tree);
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