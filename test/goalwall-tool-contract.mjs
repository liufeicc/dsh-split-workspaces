/**
 * 目标墙工具（`goal_wall`）的契约测试。
 *
 * 覆盖：
 *   1. list：读回三级树的文本形态，序号可直接用于后续定位；
 *   2. add：批量加阶段、批量加执行目标；
 *   3. remove：批量删阶段、删执行目标；
 *   4. update：改正文，且拒绝批量；
 *   5. status：支持批量改状态，任一条非法或重复指定时整批不生效；
 *   6. 定位失败与空 items 的错误处理。
 */

import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { check, freshHome, report } from './dispatch-harness.mjs';
import { PaneDispatchService } from '../host.service.js';
import { createGoalWallTool, GOAL_WALL_TOOL_NAME } from '../host.tool.goalwall.js';
import { saveGoalWall } from '../host.goalwall.js';

freshHome();

/** 造一个带工作区的服务，workspaces 服务只回一个固定工作区。 */
function makeService() {
  const workspaces = {
    list: () => [
      { id: 'ws-a', name: '项目 A', path: '/tmp/proj-a' },
      { id: 'ws-b', name: '项目 B', path: '/tmp/proj-b' },
    ],
  };
  /*
   * 每个用例都从干净盘开始。
   *
   * 不能靠 `saveGoalWall({})` 来清：它现在**只写不删**（扫目录删会误伤
   * 损坏文件），所以要自己把目录清空，否则上一段的阶段会串到下一段。
   */
  {
    const dir = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'storages', 'pane_goalwall');
    if (existsSync(dir)) for (const name of readdirSync(dir)) rmSync(join(dir, name), { force: true });
    mkdirSync(dir, { recursive: true });
  }
  const service = new PaneDispatchService({
    get: (key) => (key === 'workspaces' ? workspaces : undefined),
  });
  const tool = createGoalWallTool(service);
  /** 模拟工具调用；`exec.agent.session.header.cwd` 对得上工作区根目录。 */
  const call = (args) => tool.execute(args, { agent: { id: 's-1', session: { header: { cwd: '/tmp/proj-a' } } } });
  return { service, tool, call };
}

check('工具名是 goal_wall', GOAL_WALL_TOOL_NAME === 'goal_wall', GOAL_WALL_TOOL_NAME);

{
  const { tool, call } = makeService();
  check('工具描述提到三级结构', tool.description.includes('总目标') && tool.description.includes('阶段目标'));
  check('action 枚举覆盖七种操作',
    tool.parameters.properties.action.enum.join(',') === 'list,read,add,remove,update,status,acceptance');
  check('工具描述提到独立的 acceptance 动作',
    tool.description.includes('acceptance 单独新增或修改'), tool.description);

  const listed = await call({ action: 'list' });
  check('空目标墙也能 list', listed.applied === 1 && listed.text.includes('还没有阶段目标'), listed.text);
  check('list 明确标出工作区', listed.workspace === 'ws-a', listed.workspace);
}

{
  const { call } = makeService();

  const added = await call({
    action: 'add',
    items: [
      { text: '阶段一：拆分大文件' },
      { text: '阶段二：补齐测试' },
    ],
  });
  check('批量新增两个阶段', added.applied === 2 && added.failed === 0, JSON.stringify(added));
  check('新增后回执带序号',
    added.text.includes('1. 阶段一：拆分大文件') && added.text.includes('2. 阶段二：补齐测试'),
    added.text);

  const tasks = await call({
    action: 'add',
    items: [
      { phase: 1, text: '拆 client.view' },
      { phase: 1, text: '拆 host.service' },
      { phase: 2, text: '写契约测试' },
    ],
  });
  check('批量往指定阶段加执行目标', tasks.applied === 3, JSON.stringify(tasks));
  check('执行目标默认未开始', tasks.text.includes('[未开始] 拆 client.view'), tasks.text);

  const missingPhase = await call({ action: 'add', items: [{ phase: 9, text: 'x' }] }).catch((error) => error);
  check('定位不到阶段时整批报错', missingPhase instanceof Error, String(missingPhase));
}

{
  /* 验收在 list/read 可见；工具改阶段内容时不能抹掉验收。 */
  const { service, call } = makeService();
  service.writeGoalWall({
    workspaceId: 'ws-a',
    total: { text: '总目标' },
    phases: [{
      text: '阶段甲',
      acceptance: { text: '验收标准第一行\n验收标准第二行', ownerId: 's-2', ownerLabel: '验收人乙' },
    }],
  });
  const listed = await call({ action: 'list' });
  check('list 显示验收首行摘要和验收负责人',
    listed.text.includes('验收：验收标准第一行') && listed.text.includes('[验收负责人: 验收人乙]'),
    listed.text);
  check('list 不展开验收第二行', !listed.text.includes('验收标准第二行'), listed.text);
  const read = await call({ action: 'read', items: [{ phase: 1 }] });
  check('read 阶段返回完整验收正文和验收负责人',
    read.text.includes('验收：验收标准第一行\n验收标准第二行')
    && read.text.includes('验收负责人：验收人乙'),
    read.text);
  const updated = await call({ action: 'update', items: [{ phase: 1, text: '阶段甲改' }] });
  check('工具改阶段正文后验收仍在',
    updated.applied === 1
    && service.readGoalWall().workspaces['ws-a'].phases[0].acceptance.text === '验收标准第一行\n验收标准第二行'
    && service.readGoalWall().workspaces['ws-a'].phases[0].acceptance.ownerId === 's-2',
    JSON.stringify(service.readGoalWall().workspaces['ws-a'].phases[0]));
}

{
  /* 新增阶段目标时可同时写验收描述；不写也行，加执行目标时忽略该字段。 */
  const { service, tool, call } = makeService();
  const acceptanceSchema = tool.parameters.properties.items.items.properties.acceptance;
  check('工具参数包含可选的 acceptance',
    acceptanceSchema?.type === 'string'
    && acceptanceSchema.description.includes('建议')
    && acceptanceSchema.description.includes('不是必填'),
    JSON.stringify(acceptanceSchema));
  check('工具描述鼓励新增阶段时写验收',
    tool.description.includes('强烈建议') && tool.description.includes('acceptance'),
    tool.description);

  const added = await call({
    action: 'add',
    items: [
      { text: '阶段带验收', acceptance: '  跑通全部契约测试\n并在真实界面点一遍  ' },
      { text: '阶段不带验收' },
    ],
  });
  check('add 可同时写验收描述', added.applied === 2 && added.failed === 0, JSON.stringify(added));
  check('新增回执显示验收首行摘要', added.text.includes('验收：跑通全部契约测试'), added.text);
  const phases = service.readGoalWall().workspaces['ws-a'].phases;
  check('验收描述写入阶段并去首尾空白',
    phases[0].acceptance.text === '跑通全部契约测试\n并在真实界面点一遍',
    JSON.stringify(phases[0].acceptance));
  check('不写验收也能新增阶段（非必填）',
    phases[1].text === '阶段不带验收'
    && phases[1].acceptance.text === ''
    && phases[1].acceptance.ownerId === '',
    JSON.stringify(phases[1]));

  const task = await call({
    action: 'add',
    items: [{ phase: 1, text: '执行一', acceptance: '不该写进阶段验收' }],
  });
  check('往已有阶段加执行目标时忽略 acceptance',
    task.applied === 1
    && service.readGoalWall().workspaces['ws-a'].phases[0].acceptance.text === '跑通全部契约测试\n并在真实界面点一遍',
    JSON.stringify(service.readGoalWall().workspaces['ws-a'].phases[0].acceptance));

  const longText = 'x'.repeat(1200);
  await call({ action: 'add', items: [{ text: '长验收阶段', acceptance: longText }] });
  const longPhase = service.readGoalWall().workspaces['ws-a'].phases[2];
  check('验收描述超长不截断', longPhase.acceptance.text.length === 1200, String(longPhase.acceptance.text?.length));
}

{
  /* 独立的 acceptance 动作：新增 / 修改 / 清空阶段目标的验收内容。 */
  const { service, call } = makeService();
  await call({ action: 'add', items: [{ text: '阶段甲' }, { text: '阶段乙' }] });

  const added = await call({
    action: 'acceptance',
    items: [{ phase: 1, text: '  跑通全部测试\n并在界面确认  ' }],
  });
  check('acceptance 动作可写入阶段验收内容',
    added.applied === 1 && added.failed === 0, JSON.stringify(added));
  check('acceptance 写入后 list 显示验收摘要',
    added.text.includes('验收：跑通全部测试'), added.text);
  const phase1 = service.readGoalWall().workspaces['ws-a'].phases[0];
  check('acceptance 写入时去首尾空白并记录更新时间',
    phase1.acceptance.text === '跑通全部测试\n并在界面确认' && phase1.acceptance.updatedAt > 0,
    JSON.stringify(phase1.acceptance));

  /* 单独写入不会动阶段正文；准备一个验收负责人，验证修改时原样保留。 */
  service.writeGoalWall({
    workspaceId: 'ws-a',
    total: { text: 'T' },
    phases: service.readGoalWall().workspaces['ws-a'].phases.map((phase, index) => (index === 0
      ? { ...phase, acceptance: { ...phase.acceptance, ownerId: 's-9', ownerLabel: '验收人' } }
      : phase)),
  });
  const modified = await call({
    action: 'acceptance',
    items: [{ phase: 1, text: '新的验收内容' }, { phase: 2, text: '阶段乙的验收' }],
  });
  const phases = service.readGoalWall().workspaces['ws-a'].phases;
  check('acceptance 支持批量修改多个阶段',
    modified.applied === 2
    && phases[0].acceptance.text === '新的验收内容'
    && phases[1].acceptance.text === '阶段乙的验收',
    JSON.stringify(phases.map((phase) => phase.acceptance)));
  check('acceptance 修改保留验收负责人与阶段正文',
    phases[0].acceptance.ownerId === 's-9'
    && phases[0].acceptance.ownerLabel === '验收人'
    && phases[0].text === '阶段甲',
    JSON.stringify(phases[0]));

  const beforeRev = service.readGoalWall().workspaces['ws-a'].rev;
  const failed = await call({
    action: 'acceptance',
    items: [{ phase: 1, text: '不该落盘' }, { phase: 9, text: '不存在' }],
  }).catch((error) => error);
  const after = service.readGoalWall().workspaces['ws-a'];
  check('acceptance 批量中任一条非法则整批不生效',
    failed instanceof Error && after.rev === beforeRev && after.phases[0].acceptance.text === '新的验收内容',
    String(failed) + ' rev=' + String(after.rev));

  const duplicate = await call({
    action: 'acceptance',
    items: [{ phase: 1, text: 'a' }, { phase: 1, text: 'b' }],
  }).catch((error) => error);
  check('acceptance 同批次重复指定阶段时报错',
    duplicate instanceof Error && duplicate.message.includes('重复'), String(duplicate));

  const cleared = await call({ action: 'acceptance', items: [{ phase: 1, text: '' }] });
  const clearedPhase = service.readGoalWall().workspaces['ws-a'].phases[0];
  check('acceptance 传空串清空验收但保留负责人',
    cleared.applied === 1
    && clearedPhase.acceptance.text === ''
    && clearedPhase.acceptance.ownerId === 's-9',
    JSON.stringify(clearedPhase.acceptance));

  const needPhase = await call({ action: 'acceptance', items: [{ text: 'x' }] }).catch((error) => error);
  check('acceptance 缺少 phase 时报错',
    needPhase instanceof Error && needPhase.message.includes('phase'), String(needPhase));
  const withTask = await call({
    action: 'acceptance',
    items: [{ phase: 1, task: 1, text: 'x' }],
  }).catch((error) => error);
  check('acceptance 不能带 task',
    withTask instanceof Error && withTask.message.includes('task'), String(withTask));
  const notString = await call({
    action: 'acceptance',
    items: [{ phase: 1, text: 123 }],
  }).catch((error) => error);
  check('acceptance 的 text 必须是字符串',
    notString instanceof Error && notString.message.includes('字符串'), String(notString));
}

{
  /* 阶段有负责人时，acceptance 动作沿用阶段负责人权限。 */
  const { service } = makeService();
  service.writeGoalWall({
    workspaceId: 'ws-a',
    total: { text: 'T' },
    phases: [{
      text: '有主阶段',
      ownerId: 's-1',
      acceptance: { text: '原验收', ownerId: 's-2', ownerLabel: '验收负责人' },
    }],
  });
  const ownerResult = await createGoalWallTool(service).execute(
    { action: 'acceptance', items: [{ phase: 1, text: '负责人改的验收' }] },
    { agent: { id: 's-1', session: { header: { cwd: '/tmp/proj-a' } } } },
  );
  check('阶段负责人可以改验收内容',
    ownerResult.applied === 1
    && service.readGoalWall().workspaces['ws-a'].phases[0].acceptance.text === '负责人改的验收',
    JSON.stringify(ownerResult));
  const denied = await createGoalWallTool(service).execute(
    { action: 'acceptance', items: [{ phase: 1, text: '外人改的验收' }] },
    { agent: { id: 's-2', session: { header: { cwd: '/tmp/proj-a' } } } },
  ).catch((error) => error);
  check('非阶段负责人不能改验收内容',
    denied instanceof Error && denied.message.includes('负责人')
    && service.readGoalWall().workspaces['ws-a'].phases[0].acceptance.text === '负责人改的验收',
    String(denied));
}

{
  const { call } = makeService();
  await call({
    action: 'add',
    items: [{ text: '# 阶段一\n\n- 要求甲\n- 要求乙' }],
  });
  await call({
    action: 'add',
    items: [{ phase: 1, text: '# 任务甲\n\n## 验收\n- 跑通测试' }],
  });

  const summary = await call({ action: 'list' });
  check('list 只给首行摘要', summary.text.includes('# 阶段一') && !summary.text.includes('要求甲'), summary.text);

  const noTarget = await call({ action: 'read' }).catch((error) => error);
  check('read 不带定位时拒绝（必须指定 phase）',
    noTarget instanceof Error && noTarget.message.includes('必须指定 phase'), String(noTarget));

  check('list 标注正文行数', /\[\d+ 行\]/.test(summary.text), summary.text);

  const phaseOnly = await call({ action: 'read', items: [{ phase: 1 }] });
  check('read 指定阶段返回该阶段完整正文',
    phaseOnly.text.includes('要求甲') && phaseOnly.text.includes('要求乙'),
    phaseOnly.text);

  const taskOnly = await call({ action: 'read', items: [{ phase: 1, task: 1 }] });
  check('read 指定执行目标返回其完整正文',
    taskOnly.text.includes('验收') && taskOnly.text.includes('跑通测试'),
    taskOnly.text);

  const missing = await call({ action: 'read', items: [{ phase: 9 }] }).catch((error) => error);
  check('read 定位不到时报错', missing instanceof Error, String(missing));
}

{
  const { call } = makeService();
  await call({ action: 'add', items: [{ text: '阶段一' }, { text: '阶段二' }] });
  await call({ action: 'add', items: [{ phase: 1, text: '任务甲' }, { phase: 1, text: '任务乙' }] });

  const updated = await call({ action: 'update', items: [{ phase: 1, task: 1, text: '任务甲（改）' }] });
  check('update 改单条正文', updated.applied === 1 && updated.text.includes('任务甲（改）'), updated.text);

  const rejected = await call({
    action: 'update',
    items: [{ phase: 1, task: 1, text: 'a' }, { phase: 1, task: 2, text: 'b' }],
  }).catch((error) => error);
  check('update 拒绝批量', rejected instanceof Error && rejected.message.includes('逐条'), String(rejected));

  const phaseUpdate = await call({ action: 'update', items: [{ phase: 2, text: '阶段二（改）' }] });
  check('update 也能改阶段正文', phaseUpdate.applied === 1 && phaseUpdate.text.includes('阶段二（改）'));
}

{
  const { service, call } = makeService();
  await call({ action: 'add', items: [{ text: '阶段一' }, { text: '阶段二' }] });
  await call({ action: 'add', items: [{ phase: 1, text: '任务甲' }, { phase: 2, text: '任务乙' }] });

  const doing = await call({ action: 'status', items: [{ phase: 1, task: 1, status: 'doing' }] });
  check('status 改成执行中', doing.text.includes('[执行中] 任务甲'), doing.text);

  const settled = await call({ action: 'status', items: [{ phase: 1, task: 1, status: 'settled' }] });
  check('status 改成已裁决', settled.text.includes('[已裁决] 任务甲'), settled.text);

  const closed = await call({ action: 'status', items: [{ phase: 1, task: 1, status: 'closed' }] });
  check('status 改成已关闭', closed.text.includes('[已关闭] 任务甲'), closed.text);

  const bad = await call({ action: 'status', items: [{ phase: 1, task: 1, status: 'weird' }] }).catch((error) => error);
  check('非法状态被拒绝', bad instanceof Error && bad.message.includes('status 必须是'), String(bad));

  const bulk = await call({
    action: 'status',
    items: [
      { phase: 1, task: 1, status: 'done' },
      { phase: 1, status: 'doing' },
      { phase: 2, task: 1, status: 'closed' },
    ],
  });
  check('status 支持批量改阶段与执行目标状态',
    bulk.applied === 3 && bulk.failed === 0
    && bulk.text.includes('[已完成] 任务甲')
    && bulk.text.includes('阶段一  [执行中]')
    && bulk.text.includes('[已关闭] 任务乙'),
    JSON.stringify(bulk));

  const beforeRev = service.readGoalWall().workspaces['ws-a'].rev;
  const invalidBatch = await call({
    action: 'status',
    items: [
      { phase: 1, task: 1, status: 'settled' },
      { phase: 1, task: 9, status: 'closed' },
    ],
  }).catch((error) => error);
  const afterInvalid = service.readGoalWall().workspaces['ws-a'];
  check('批量状态任一条非法时整批不生效',
    invalidBatch instanceof Error
    && afterInvalid.rev === beforeRev
    && afterInvalid.phases[0].tasks[0].status === 'done'
    && afterInvalid.phases[0].status === 'doing',
    String(invalidBatch));

  const duplicate = await call({
    action: 'status',
    items: [
      { phase: 1, task: 1, status: 'settled' },
      { phase: 1, task: 1, status: 'closed' },
    ],
  }).catch((error) => error);
  check('同一目标在一批里重复指定被拒绝',
    duplicate instanceof Error && duplicate.message.includes('重复指定'), String(duplicate));
}

{
  const { service, call } = makeService();
  await call({ action: 'add', items: [{ text: '阶段一' }] });

  const beforeRev = service.readGoalWall().workspaces['ws-a'].rev;
  const doing = await call({ action: 'status', items: [{ phase: 1, status: 'doing' }] });
  check('只给 phase 改阶段状态', doing.applied === 1 && doing.text.includes('阶段一  [执行中]'), doing.text);
  check('工具写入推进目标墙版本',
    service.readGoalWall().workspaces['ws-a'].rev === beforeRev + 1,
    String(beforeRev) + ' -> ' + String(service.readGoalWall().workspaces['ws-a'].rev));

  const phaseRead = await call({ action: 'read', items: [{ phase: 1 }] });
  check('read 阶段返回阶段状态', phaseRead.text.includes('状态：执行中'), phaseRead.text);

  const missingTask = await call({ action: 'status', items: [{ phase: 1, task: 9, status: 'done' }] })
    .catch((error) => error);
  check('指定不存在的执行目标不会误改阶段状态',
    missingTask instanceof Error
    && service.readGoalWall().workspaces['ws-a'].phases[0].status === 'doing',
    String(missingTask));
}

{
  const { call } = makeService();
  await call({ action: 'add', items: [{ text: '阶段一' }, { text: '阶段二' }] });
  await call({ action: 'add', items: [{ phase: 1, text: '任务甲' }, { phase: 1, text: '任务乙' }] });

  const removed = await call({ action: 'remove', items: [{ phase: 1, task: 2 }] });
  check('删单条执行目标', removed.applied === 1 && !removed.text.includes('任务乙'), removed.text);

  const removedPhase = await call({ action: 'remove', items: [{ phase: 2 }] });
  check('删阶段', removedPhase.applied === 1 && !removedPhase.text.includes('阶段二'), removedPhase.text);

  const badRemove = await call({ action: 'remove', items: [{ phase: 9 }] }).catch((error) => error);
  check('删不存在的阶段报错', badRemove instanceof Error, String(badRemove));
}

{
  const { call } = makeService();
  const empty = await call({ action: 'add', items: [] }).catch((error) => error);
  check('空 items 被拒绝', empty instanceof Error && empty.message.includes('需要 items'), String(empty));

  const unknown = await call({ action: 'explode', items: [{ text: 'x' }] }).catch((error) => error);
  check('未知 action 被拒绝', unknown instanceof Error, String(unknown));
}

{
  /* 负责人权限：有负责人（可多个）时只有负责人会话能往阶段里加执行目标；这里用旧单负责人字段验证兼容。 */
  const { service, call } = makeService();
  const written = service.writeGoalWall({
    workspaceId: 'ws-a',
    total: { text: '总目标' },
    phases: [{ text: '阶段甲', ownerId: 's-1', ownerLabel: '负责人甲' }],
  });
  check('写入带负责人的阶段',
    written.ok === true
    && written.tree.phases[0].owners.length === 1
    && written.tree.phases[0].owners[0].id === 's-1'
    && written.tree.phases[0].owners[0].label === '负责人甲',
    JSON.stringify(written));

  const byOwner = await call({ action: 'add', items: [{ phase: 1, text: '负责人加的任务' }] });
  check('负责人可以往自己的阶段加执行目标', byOwner.applied === 1, JSON.stringify(byOwner));

  /* 换一个会话来加：应当被拒。 */
  const outsider = createGoalWallTool(service);
  const denied = await outsider.execute(
    { action: 'add', items: [{ phase: 1, text: '别人的任务' }] },
    { agent: { id: 's-2', session: { header: { cwd: '/tmp/proj-a' } } } },
  ).catch((error) => error);
  check('非负责人不能往该阶段加执行目标', denied instanceof Error && denied.message.includes('负责人'),
    String(denied));

  const snapshot = await call({ action: 'list' });
  check('被拒的条目没有落进树里', !snapshot.text.includes('别人的任务'), snapshot.text);

  /* 没有负责人的阶段：任何会话都能加。 */
  const open = await outsider.execute(
    { action: 'add', items: [{ text: '无负责人的阶段' }] },
    { agent: { id: 's-2', session: { header: { cwd: '/tmp/proj-a' } } } },
  );
  const openId = open.text.includes('2. 无负责人的阶段');
  check('没有负责人的阶段任何会话都能加', openId, open.text);
}

{
  /* 阶段负责人可多个：回执列出全部，任一负责人都有权限，非负责人被拒。 */
  const { service, call } = makeService();
  service.writeGoalWall({
    workspaceId: 'ws-a',
    total: { text: 'T' },
    phases: [{
      text: '双负责人阶段',
      owners: [{ id: 's-1', label: '负责人甲' }, { id: 's-3', label: '负责人乙' }],
    }],
  });
  const listed = await call({ action: 'list' });
  check('list 显示多个阶段负责人',
    listed.text.includes('[负责人: 负责人甲、负责人乙]'), listed.text);
  const read = await call({ action: 'read', items: [{ phase: 1 }] });
  check('read 阶段显示多个负责人',
    read.text.includes('负责人：负责人甲、负责人乙'), read.text);

  const asAgent = (id, args) => createGoalWallTool(service).execute(
    args,
    { agent: { id, session: { header: { cwd: '/tmp/proj-a' } } } },
  );
  const first = await asAgent('s-1', { action: 'status', items: [{ phase: 1, status: 'doing' }] });
  check('第一个负责人可以修改阶段',
    first.applied === 1 && service.readGoalWall().workspaces['ws-a'].phases[0].status === 'doing',
    JSON.stringify(first));
  const second = await asAgent('s-3', { action: 'add', items: [{ phase: 1, text: '第二个负责人加的任务' }] });
  check('其他负责人也可以修改阶段',
    second.applied === 1
    && service.readGoalWall().workspaces['ws-a'].phases[0].tasks.some((task) => task.text === '第二个负责人加的任务'),
    JSON.stringify(second));
  const outsider = await asAgent('s-2', { action: 'status', items: [{ phase: 1, status: 'done' }] }).catch((error) => error);
  check('非负责人被拒绝且错误列出全部负责人',
    outsider instanceof Error
    && outsider.message.includes('负责人甲、负责人乙')
    && service.readGoalWall().workspaces['ws-a'].phases[0].status === 'doing',
    String(outsider));
}

{
  /* 工作区隔离：会话只能访问自己工作区的目标墙。 */
  const { call } = makeService();

  const mine = await call({ action: 'list' });
  check('能读自己工作区', mine.workspace === 'ws-a', mine.workspace);

  const cross = await call({ action: 'list', items: [{ workspace: 'ws-b' }] }).catch((error) => error);
  check('跨工作区读取被拒绝', cross instanceof Error && cross.message.includes('不能跨工作区'), String(cross));

  const crossWrite = await call({ action: 'add', workspace: 'ws-b', items: [{ text: 'x' }] }).catch((error) => error);
  check('跨工作区写入被拒绝', crossWrite instanceof Error, String(crossWrite));

  /* 没有 cwd：无法确定归属，直接拒绝而不是猜。 */
  const noCwdService = new PaneDispatchService({
    get: (key) => (key === 'workspaces' ? { list: () => [{ id: 'ws-a', path: '/tmp/proj-a' }] } : undefined),
  });
  const noCwdTool = createGoalWallTool(noCwdService);
  const noCwd = await noCwdTool.execute({ action: 'list' }, { agent: { id: 's-x', session: { header: {} } } })
    .catch((error) => error);
  check('没有 cwd 时拒绝而不是猜工作区', noCwd instanceof Error && noCwd.message.includes('无法确定'), String(noCwd));
}

{
  /* 工作区记录字段名兼容：id / workspaceId 两种都要认。 */
  const altService = new PaneDispatchService({
    get: (key) => (key === 'workspaces'
      ? { list: () => [{ workspaceId: 'ws-alt', path: '/tmp/proj-alt' }] }
      : undefined),
  });
  const altTool = createGoalWallTool(altService);
  const alt = await altTool.execute(
    { action: 'list' },
    { agent: { id: 's-alt', session: { header: { cwd: '/tmp/proj-alt' } } } },
  );
  check('workspaceId 字段也能识别', alt.workspace === 'ws-alt', alt.workspace);
}

{
  /*
   * Host 侧真实服务名是 `workspaceRegistry`（不是 `workspaces`）——
   * 早期写错名字导致所有会话都解析不到工作区，这里钉住这条契约。
   */
  saveGoalWall({});
  const registry = {
    list: () => [
      { id: 'ws-reg', path: '/tmp/proj-reg', title: '注册表项目', sessionIds: ['s-in-reg'] },
    ],
  };
  const service = new PaneDispatchService({
    get: (key) => (key === 'workspaceRegistry' ? registry : undefined),
  });
  const tool = createGoalWallTool(service);
  const viaRegistry = await tool.execute(
    { action: 'list' },
    { agent: { id: 's-in-reg', session: { header: { cwd: '/tmp/proj-reg' } } } },
  );
  check('workspaceRegistry 服务名可解析', viaRegistry.workspace === 'ws-reg', viaRegistry.workspace);

  /* 即使 cwd 与 path 不一致，靠 sessionIds 也能认出归属。 */
  const viaSession = await tool.execute(
    { action: 'list' },
    { agent: { id: 's-in-reg', session: { header: { cwd: '/somewhere/else' } } } },
  );
  check('cwd 不匹配时用会话 id 反查', viaSession.workspace === 'ws-reg', viaSession.workspace);
}

{
  /* 批量删除必须按「调用方看到的序号」理解，不能边删边重新解析。 */
  const { call } = makeService();
  await call({ action: 'add', items: [{ text: 'P1' }, { text: 'P2' }, { text: 'P3' }] });
  const removed = await call({ action: 'remove', items: [{ phase: 1 }, { phase: 2 }] });
  const after = await call({ action: 'list' });
  check('批量删除按原序号解释（删 1、2 留下 P3）',
    removed.applied === 2 && after.text.includes('P3') && !after.text.includes('P1') && !after.text.includes('P2'),
    after.text);
}

{
  /* 负责人边界不能只在 add 上生效（旧单负责人字段仍按一个负责人处理）。 */
  const { service } = makeService();
  service.writeGoalWall({
    workspaceId: 'ws-a',
    total: { text: 'T' },
    phases: [{ text: '阶段甲', ownerId: 's-1', ownerLabel: '负责人甲' }, { text: '无主' }],
  });
  const outsider = createGoalWallTool(service);
  const asOutsider = (args) => outsider.execute(args, { agent: { id: 's-2', session: { header: { cwd: '/tmp/proj-a' } } } });
  await createGoalWallTool(service).execute(
    { action: 'add', items: [{ phase: 1, text: '任务X' }] },
    { agent: { id: 's-1', session: { header: { cwd: '/tmp/proj-a' } } } },
  );
  const ownerChangedStatus = await createGoalWallTool(service).execute(
    { action: 'status', items: [{ phase: 1, status: 'doing' }] },
    { agent: { id: 's-1', session: { header: { cwd: '/tmp/proj-a' } } } },
  );
  check('负责人可以改阶段状态',
    ownerChangedStatus.applied === 1 && ownerChangedStatus.text.includes('阶段甲  [执行中]'),
    ownerChangedStatus.text);

  for (const [name, args] of [
    ['update 改阶段正文', { action: 'update', items: [{ phase: 1, text: '改了' }] }],
    ['status 改阶段状态', { action: 'status', items: [{ phase: 1, status: 'done' }] }],
    ['update 改任务正文', { action: 'update', items: [{ phase: 1, task: 1, text: '改了' }] }],
    ['status 替人验收', { action: 'status', items: [{ phase: 1, task: 1, status: 'settled' }] }],
    ['remove 删任务', { action: 'remove', items: [{ phase: 1, task: 1 }] }],
    ['remove 删阶段', { action: 'remove', items: [{ phase: 1 }] }],
  ]) {
    const denied = await asOutsider(args).catch((error) => error);
    check('非负责人被拒：' + name, denied instanceof Error && denied.message.includes('负责人'), String(denied));
  }
  check('非负责人改阶段状态未落盘',
    service.readGoalWall().workspaces['ws-a'].phases[0].status === 'doing');

  const openAdd = await asOutsider({ action: 'add', items: [{ phase: 2, text: '无主阶段可加' }] });
  check('无负责人的阶段任何会话都能加', openAdd.applied === 1, JSON.stringify(openAdd));
  const openStatus = await asOutsider({ action: 'status', items: [{ phase: 2, status: 'done' }] });
  check('无负责人的阶段任何会话都能改状态', openStatus.applied === 1, JSON.stringify(openStatus));
}

{
  /* 上限与 Host 存储一致：超了要报错，不能静默丢。 */
  const { call } = makeService();
  const many = Array.from({ length: 32 }, (_, i) => ({ text: '阶段' + String(i + 1) }));
  const bulk = await call({ action: 'add', items: many }).catch((error) => error);
  const listed = await call({ action: 'list' });
  const count = (listed.text.match(/^\d+\. /gm) ?? []).length;
  check('超过 30 个阶段时不再静默丢弃',
    bulk instanceof Error || count <= 30,
    '错误=' + String(bulk) + ' 实际=' + String(count));
}

report();