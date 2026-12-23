/**
 * 画布右侧「目标墙」的契约测试。
 *
 * 覆盖：
 *   1. 目标树的形状规范化（总目标 / 阶段 / 执行目标、状态枚举、空值丢弃）；
 *   2. 数量约束：阶段目标 ≤30、单阶段执行目标 ≤500、正文长度上限；
 *   3. 服务方法：readGoalWall / writeGoalWall / addGoalPhase / addGoalTask；
 *   4. 落盘与读回：删光目标后不留空记录。
 */

import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { check, freshHome, report } from './dispatch-harness.mjs';
import { PaneDispatchService } from '../host.service.js';
import {
  MAX_PHASES,
  MAX_TASKS_PER_PHASE,
  emptyGoalTree,
  loadGoalWall,
  normalizeGoalTree,
  removeGoalWall,
  saveGoalWall,
} from '../host.goalwall.js';

freshHome();

/** DSH 主目录（测试里由 freshHome 指到临时目录）。 */
function homedirOf() {
  return process.env.DSH_HOME ?? join(homedir(), '.dsh');
}

// ── 1. 形状规范化 ───────────────────────────────────────────────────────────

{
  const tree = normalizeGoalTree({
    total: { text: '  把插件做成产品级  ' },
    phases: [
      {
        id: 'p1',
        text: '拆分大文件',
        status: 'doing',
        tasks: [
          { id: 't1', text: '拆 client.view', status: 'done' },
          { id: 't2', text: '拆 host.service', status: 'doing' },
          { id: 't3', text: '   ', status: 'todo' },
          { id: 't4', text: '未知状态', status: 'weird' },
        ],
      },
      { id: 'p2', text: '' },
    ],
  });
  check('总目标去首尾空白', tree.total.text === '把插件做成产品级', tree.total.text);
  check('正文为空的阶段被丢弃', tree.phases.length === 1, String(tree.phases.length));
  check('正文为空的执行目标被丢弃', tree.phases[0].tasks.length === 3, String(tree.phases[0].tasks.length));
  check('阶段目标状态原样保留', tree.phases[0].status === 'doing', String(tree.phases[0].status));
  check('合法状态原样保留',
    tree.phases[0].tasks[0].status === 'done' && tree.phases[0].tasks[1].status === 'doing');
  check('未知状态退回未开始', tree.phases[0].tasks[2].status === 'todo', tree.phases[0].tasks[2].status);
  check('缺时间戳时补当前时间', Number.isFinite(tree.phases[0].createdAt) && tree.phases[0].createdAt > 0);
}

{
  const tree = normalizeGoalTree({
    phases: [
      { id: 'p1', text: '旧阶段' },
      { id: 'p2', text: '未知状态阶段', status: 'weird' },
    ],
  });
  check('旧阶段缺状态时补未开始', tree.phases[0].status === 'todo', String(tree.phases[0].status));
  check('阶段未知状态退回未开始', tree.phases[1].status === 'todo', String(tree.phases[1].status));
}

{
  const empty = normalizeGoalTree(undefined);
  check('空输入规范化成空树',
    empty.total.text === '' && Array.isArray(empty.phases) && empty.phases.length === 0,
    JSON.stringify(empty));
  const viaFactory = emptyGoalTree();
  check('emptyGoalTree 给出独立对象', viaFactory !== emptyGoalTree());
}

{
  /* 验收：每个阶段最多一个（对象），旧数据缺 acceptance 时补空验收。 */
  const tree = normalizeGoalTree({
    phases: [
      {
        id: 'p1',
        text: '阶段一',
        acceptance: { text: '  跑通全部测试  ', ownerId: ' s-2 ', ownerLabel: '验收负责人', updatedAt: 123 },
      },
      { id: 'p2', text: '阶段二' },
    ],
  });
  const first = tree.phases[0].acceptance;
  check('验收正文去首尾空白', first.text === '跑通全部测试', first.text);
  check('验收负责人原样保留',
    first.ownerId === 's-2' && first.ownerLabel === '验收负责人' && first.updatedAt === 123,
    JSON.stringify(first));
  check('旧阶段缺验收时补空验收',
    tree.phases[1].acceptance !== null
    && typeof tree.phases[1].acceptance === 'object'
    && tree.phases[1].acceptance.text === ''
    && tree.phases[1].acceptance.ownerId === '',
    JSON.stringify(tree.phases[1].acceptance));
  const longAcceptance = normalizeGoalTree({
    phases: [{ id: 'p3', text: '阶段三', acceptance: { text: 'x'.repeat(3000) } }],
  });
  check('验收正文不截断', longAcceptance.phases[0].acceptance.text.length === 3000,
    String(longAcceptance.phases[0].acceptance.text.length));
  check('空验收的更新时间保持 0',
    normalizeGoalTree({ phases: [{ id: 'p4', text: '阶段四' }] }).phases[0].acceptance.updatedAt === 0);
}

{
  /* 阶段负责人改成可多个：新数组格式、旧单负责人迁移、清理重复/空 id。 */
  const tree = normalizeGoalTree({
    phases: [
      {
        id: 'p1',
        text: '多负责人阶段',
        owners: [
          { id: ' s-1 ', label: '负责人甲' },
          { id: 's-2', label: '负责人乙' },
          { id: 's-1', label: '重复的甲' },
          { id: '', label: '没有 id' },
        ],
      },
      { id: 'p2', text: '旧单负责人阶段', ownerId: ' s-3 ', ownerLabel: '负责人丙' },
      { id: 'p3', text: '无负责人阶段' },
    ],
  });
  const owners1 = tree.phases[0].owners;
  check('阶段负责人数组按顺序保留多个并去重',
    owners1.length === 2
    && owners1[0].id === 's-1' && owners1[0].label === '负责人甲'
    && owners1[1].id === 's-2' && owners1[1].label === '负责人乙',
    JSON.stringify(owners1));
  check('旧单负责人数据迁移为单元素 owners 数组',
    tree.phases[1].owners.length === 1
    && tree.phases[1].owners[0].id === 's-3'
    && tree.phases[1].owners[0].label === '负责人丙'
    && tree.phases[1].ownerId === undefined,
    JSON.stringify(tree.phases[1]));
  check('没有负责人的阶段得到空 owners 数组',
    Array.isArray(tree.phases[2].owners) && tree.phases[2].owners.length === 0,
    JSON.stringify(tree.phases[2].owners));
  /* 验收负责人仍然只保留一个字段，不跟着改数组。 */
  const singleAcceptance = normalizeGoalTree({
    phases: [{ id: 'p4', text: '验收阶段', acceptance: { text: '验收', ownerId: 's-9', ownerLabel: '验收人' } }],
  });
  check('验收负责人仍然是单个字段',
    singleAcceptance.phases[0].acceptance.ownerId === 's-9'
    && singleAcceptance.phases[0].acceptance.ownerLabel === '验收人'
    && singleAcceptance.phases[0].acceptance.owners === undefined,
    JSON.stringify(singleAcceptance.phases[0].acceptance));
}

// ── 2. 数量约束 ─────────────────────────────────────────────────────────────

{
  const phases = [];
  for (let index = 0; index < MAX_PHASES + 5; index += 1) {
    phases.push({ id: 'p' + index, text: '阶段 ' + index, tasks: [] });
  }
  const tree = normalizeGoalTree({ phases });
  check('阶段目标超过上限时截断到 ' + MAX_PHASES, tree.phases.length === MAX_PHASES, String(tree.phases.length));
}

{
  const tasks = [];
  for (let index = 0; index < MAX_TASKS_PER_PHASE + 5; index += 1) {
    tasks.push({ id: 't' + index, text: '任务 ' + index, status: 'todo' });
  }
  const tree = normalizeGoalTree({ phases: [{ id: 'p', text: '阶段', tasks }] });
  check('单阶段执行目标超过上限时截断到 ' + MAX_TASKS_PER_PHASE,
    tree.phases[0].tasks.length === MAX_TASKS_PER_PHASE, String(tree.phases[0].tasks.length));
}

{
  const tree = normalizeGoalTree({
    total: { text: 'x'.repeat(2000) },
    phases: [{ id: 'p', text: 'y'.repeat(2000), tasks: [] }],
  });
  /* 正文不截断：长度完全由用户决定（截断曾经把长目标砍掉一半）。 */
  check('总目标正文不截断', tree.total.text.length === 2000, String(tree.total.text.length));
  check('阶段正文不截断', tree.phases[0].text.length === 2000, String(tree.phases[0].text.length));
}

// ── 3. 服务方法 ─────────────────────────────────────────────────────────────

{
  const service = new PaneDispatchService({});
  check('初始目标墙为空', Object.keys(service.readGoalWall().workspaces).length === 0);

  const written = service.writeGoalWall({
    workspaceId: 'ws-a',
    total: { text: '总目标 A' },
    phases: [{ id: 'p1', text: '阶段一', status: 'doing', tasks: [{ id: 't1', text: '执行一', status: 'doing' }] }],
  });
  check('写入目标树成功', written.ok === true && written.tree.total.text === '总目标 A', JSON.stringify(written));
  check('读回目标树', service.readGoalWall().workspaces['ws-a'].phases[0].tasks[0].status === 'doing');
  check('读回阶段目标状态', service.readGoalWall().workspaces['ws-a'].phases[0].status === 'doing');

  /*
   * 旧客户端不带阶段 status 整树覆盖时，不能把已有状态重置成「未开始」。
   * 这里模拟一次不带 status 的写入，验证按阶段 id 继承旧状态。
   */
  const oldClientWrite = service.writeGoalWall({
    workspaceId: 'ws-a',
    total: { text: '总目标 A' },
    phases: [{ id: 'p1', text: '阶段一', tasks: [{ id: 't1', text: '执行一', status: 'doing' }] }],
  });
  check('旧客户端整树写入保留阶段状态',
    oldClientWrite.ok === true && oldClientWrite.tree.phases[0].status === 'doing',
    JSON.stringify(oldClientWrite));

  const addedPhase = service.addGoalPhase({ workspaceId: 'ws-a', text: '阶段二' });
  check('追加阶段成功', addedPhase.ok === true && addedPhase.tree.phases.length === 2, JSON.stringify(addedPhase));
  check('追加阶段返回新阶段 id',
    typeof addedPhase.tree.phases[1].id === 'string' && addedPhase.tree.phases[1].id !== '');
  check('追加阶段默认未开始', addedPhase.tree.phases[1].status === 'todo', String(addedPhase.tree.phases[1].status));

  const phaseId = addedPhase.tree.phases[1].id;
  const addedTask = service.addGoalTask({ workspaceId: 'ws-a', phaseId, text: '执行二' });
  check('追加执行目标成功',
    addedTask.ok === true
    && addedTask.tree.phases[1].tasks.length === 1
    && addedTask.tree.phases[1].tasks[0].status === 'todo',
    JSON.stringify(addedTask));

  check('追加到不存在的阶段被拒绝',
    service.addGoalTask({ workspaceId: 'ws-a', phaseId: 'nope', text: 'x' }).ok === false);
  check('追加到不存在的工作区被拒绝',
    service.addGoalTask({ workspaceId: 'ws-zzz', phaseId, text: 'x' }).ok === false);
  check('空正文的阶段被拒绝',
    service.addGoalPhase({ workspaceId: 'ws-a', text: '   ' }).ok === false);
  check('缺 workspaceId 被拒绝', service.writeGoalWall({ total: { text: 'x' } }).ok === false);

  /* 写空树等于删除这个工作区的记录。 */
  service.writeGoalWall({ workspaceId: 'ws-a', total: { text: '' }, phases: [] });
  check('写空树后工作区记录消失', service.readGoalWall().workspaces['ws-a'] === undefined,
    JSON.stringify(service.readGoalWall().workspaces));
}

{
  /* 验收：写入、旧客户端覆盖时继承、显式传空可清空。 */
  const service = new PaneDispatchService({});
  const written = service.writeGoalWall({
    workspaceId: 'ws-accept',
    total: { text: '总目标' },
    phases: [{
      id: 'p1',
      text: '阶段一',
      acceptance: { text: '跑通全部单测', ownerId: 's-9', ownerLabel: '验收负责人' },
    }],
  });
  check('写入验收成功',
    written.ok === true
    && written.tree.phases[0].acceptance.text === '跑通全部单测'
    && written.tree.phases[0].acceptance.ownerId === 's-9',
    JSON.stringify(written));
  check('读回验收',
    service.readGoalWall().workspaces['ws-accept'].phases[0].acceptance.text === '跑通全部单测');

  /* 旧客户端整树覆盖时不带 acceptance，必须按阶段 id 继承，不能抹掉验收。 */
  const oldClientWrite = service.writeGoalWall({
    workspaceId: 'ws-accept',
    total: { text: '总目标改' },
    phases: [{ id: 'p1', text: '阶段一改' }],
  });
  check('旧客户端整树写入保留验收',
    oldClientWrite.ok === true
    && oldClientWrite.tree.phases[0].acceptance.text === '跑通全部单测'
    && oldClientWrite.tree.phases[0].acceptance.ownerId === 's-9',
    JSON.stringify(oldClientWrite.tree.phases[0]));

  const cleared = service.writeGoalWall({
    workspaceId: 'ws-accept',
    total: { text: '总目标改' },
    phases: [{
      id: 'p1',
      text: '阶段一改',
      acceptance: { text: '', ownerId: 's-9', ownerLabel: '验收负责人' },
    }],
  });
  check('显式传空验收可以清空正文但保留负责人',
    cleared.ok === true
    && cleared.tree.phases[0].acceptance.text === ''
    && cleared.tree.phases[0].acceptance.ownerId === 's-9',
    JSON.stringify(cleared.tree.phases[0].acceptance));

  const added = service.addGoalPhase({ workspaceId: 'ws-accept', text: '阶段二' });
  check('新增阶段默认带空验收',
    added.ok === true
    && added.tree.phases[1].acceptance.text === ''
    && added.tree.phases[1].acceptance.ownerId === '',
    JSON.stringify(added.tree.phases[1]?.acceptance));

  const acceptedPhase = service.addGoalPhase({
    workspaceId: 'ws-accept',
    text: '阶段三',
    acceptance: '  验收阶段三  ',
  });
  check('addGoalPhase 可同时写验收描述',
    acceptedPhase.ok === true
    && acceptedPhase.tree.phases[2].acceptance.text === '验收阶段三'
    && acceptedPhase.tree.phases[2].acceptance.updatedAt > 0,
    JSON.stringify(acceptedPhase.tree.phases[2]?.acceptance));
}

{
  /* 阶段负责人多选：整树写入、旧客户端兼容继承、旧单负责人覆盖、清空。 */
  const service = new PaneDispatchService({});
  const written = service.writeGoalWall({
    workspaceId: 'ws-owners',
    total: { text: '总目标' },
    phases: [{
      id: 'p1',
      text: '阶段一',
      owners: [{ id: 's-1', label: '负责人甲' }, { id: 's-2', label: '负责人乙' }],
    }],
  });
  check('写入多个阶段负责人',
    written.ok === true
    && written.tree.phases[0].owners.length === 2
    && written.tree.phases[0].owners[0].id === 's-1'
    && written.tree.phases[0].owners[1].id === 's-2',
    JSON.stringify(written.tree.phases[0]));

  const inherited = service.writeGoalWall({
    workspaceId: 'ws-owners',
    total: { text: '总目标改' },
    phases: [{ id: 'p1', text: '阶段一改' }],
  });
  check('旧客户端整树写入不带负责人时继承多个负责人',
    inherited.ok === true
    && inherited.tree.phases[0].owners.length === 2
    && inherited.tree.phases[0].owners[0].id === 's-1'
    && inherited.tree.phases[0].owners[1].id === 's-2',
    JSON.stringify(inherited.tree.phases[0].owners));

  const legacyWrite = service.writeGoalWall({
    workspaceId: 'ws-owners',
    total: { text: '总目标改' },
    phases: [{ id: 'p1', text: '阶段一改', ownerId: 's-3', ownerLabel: '负责人丙' }],
  });
  check('旧客户端显式写单个负责人时覆盖为单元素数组',
    legacyWrite.ok === true
    && legacyWrite.tree.phases[0].owners.length === 1
    && legacyWrite.tree.phases[0].owners[0].id === 's-3'
    && legacyWrite.tree.phases[0].owners[0].label === '负责人丙',
    JSON.stringify(legacyWrite.tree.phases[0].owners));

  const clearedOwners = service.writeGoalWall({
    workspaceId: 'ws-owners',
    total: { text: '总目标改' },
    phases: [{ id: 'p1', text: '阶段一改', owners: [] }],
  });
  check('显式传空 owners 数组可以清空负责人',
    clearedOwners.ok === true && clearedOwners.tree.phases[0].owners.length === 0,
    JSON.stringify(clearedOwners.tree.phases[0].owners));
}

// ── 4. 落盘与读回 ───────────────────────────────────────────────────────────

{
  saveGoalWall({
    'ws-file': {
      total: { text: '落盘总目标' },
      phases: [{
        id: 'p9',
        text: '落盘阶段',
        status: 'settled',
        owners: [{ id: 's-4', label: '负责人丁' }, { id: 's-5', label: '负责人戊' }],
        acceptance: { text: '落盘验收', ownerId: 's-9', ownerLabel: '验收负责人' },
        tasks: [{ id: 't9', text: '落盘任务', status: 'done' }],
      }],
    },
  });
  const loaded = loadGoalWall();
  check('落盘后能读回总目标', loaded['ws-file']?.total?.text === '落盘总目标', JSON.stringify(loaded));
  check('落盘后能读回执行目标状态',
    loaded['ws-file']?.phases?.[0]?.tasks?.[0]?.status === 'done');
  check('落盘后能读回阶段目标状态',
    loaded['ws-file']?.phases?.[0]?.status === 'settled');
  check('落盘后能读回验收正文与负责人',
    loaded['ws-file']?.phases?.[0]?.acceptance?.text === '落盘验收'
    && loaded['ws-file']?.phases?.[0]?.acceptance?.ownerId === 's-9'
    && loaded['ws-file']?.phases?.[0]?.acceptance?.ownerLabel === '验收负责人');
  check('落盘后能读回多个阶段负责人',
    loaded['ws-file']?.phases?.[0]?.owners?.length === 2
    && loaded['ws-file']?.phases?.[0]?.owners?.[0]?.id === 's-4'
    && loaded['ws-file']?.phases?.[0]?.owners?.[1]?.id === 's-5',
    JSON.stringify(loaded['ws-file']?.phases?.[0]?.owners));

  saveGoalWall({ 'ws-empty': { total: { text: '' }, phases: [] } });
  check('空树不写进文件', loadGoalWall()['ws-empty'] === undefined);
}

{
  /* 存储按工作区分文件：一个工作区一个文件，互不影响。 */
  const dir = join(homedirOf(), 'storages', 'pane_goalwall');
  saveGoalWall({
    'ws-one': { total: { text: '一' }, phases: [] },
    'ws-two': { total: { text: '二' }, phases: [] },
  });
  check('两个工作区各自一个文件',
    existsSync(join(dir, 'ws-one.json')) && existsSync(join(dir, 'ws-two.json')),
    String(existsSync(join(dir, 'ws-one.json'))) + '/' + String(existsSync(join(dir, 'ws-two.json'))));
  check('不再写旧版单文件', !existsSync(join(homedirOf(), 'storages', 'pane_goalwall.json')));

  const loaded = loadGoalWall();
  check('从分文件读回两个工作区',
    loaded['ws-one']?.total?.text === '一' && loaded['ws-two']?.total?.text === '二',
    JSON.stringify(Object.keys(loaded)));

  /*
   * 写入不再扫目录删多余文件：那会把「解析失败的损坏文件」和「别人的备份」
   * 一起误删。改为显式 `removeGoalWall` 精确删除。
   */
  saveGoalWall({ 'ws-two': { total: { text: '二' }, phases: [] } });
  check('saveGoalWall 不误删未参与写入的工作区', existsSync(join(dir, 'ws-one.json')));

  /* 目录里放一个损坏文件，任何一次保存都不能把它带走。 */
  const corrupt = join(dir, 'ws-broken.json');
  writeFileSync(corrupt, '{ not json', 'utf8');
  saveGoalWall({ 'ws-two': { total: { text: '二改' }, phases: [] } });
  check('损坏文件不会被顺带删除', existsSync(corrupt));

  removeGoalWall('ws-one');
  check('removeGoalWall 精确删除指定工作区', !existsSync(join(dir, 'ws-one.json')));
  check('另一个工作区文件保留', existsSync(join(dir, 'ws-two.json')));
  rmSync(corrupt, { force: true });
}

{
  /* 旧版单文件迁移：读到 legacy 后拆分成多个文件并改名留档。 */
  const storages = join(homedirOf(), 'storages');
  const legacy = join(storages, 'pane_goalwall.json');
  mkdirSync(storages, { recursive: true });
  writeFileSync(legacy, JSON.stringify({
    version: 1,
    workspaces: {
      'ws-old-a': { total: { text: '旧 A' }, phases: [] },
      'ws-old-b': { total: { text: '旧 B' }, phases: [] },
    },
  }), 'utf8');

  const migrated = loadGoalWall();
  check('旧格式被拆分读回',
    migrated['ws-old-a']?.total?.text === '旧 A' && migrated['ws-old-b']?.total?.text === '旧 B',
    JSON.stringify(Object.keys(migrated)));
  check('旧文件已改名留档', !existsSync(legacy));
  check('拆分后的新文件存在',
    existsSync(join(storages, 'pane_goalwall', 'ws-old-a.json')));
}

{
  /*
   * 正文长度不受限：早期版本用 `slice(0, 500)` 截断，用户存一段长文本再打开
   * 发现只剩一半。这里把「写进去什么就能读回什么」钉成契约。
   */
  const long = 'x'.repeat(5000);
  const markdown = [
    '# 长目标',
    '',
    '这一行用来确认多行内容也完整保留。',
    '- 要点一',
    '- 要点二',
    '',
    long,
  ].join('\n');

  saveGoalWall({
    'ws-long': {
      total: { text: markdown },
      phases: [{ id: 'p1', text: long, tasks: [{ id: 't1', text: long, status: 'todo' }] }],
    },
  });

  const back = loadGoalWall()['ws-long'];
  check('超长总目标完整读回', back?.total?.text === markdown, String(back?.total?.text?.length));
  check('超长阶段目标完整读回', back?.phases?.[0]?.text === long, String(back?.phases?.[0]?.text?.length));
  check('超长执行目标完整读回', back?.phases?.[0]?.tasks?.[0]?.text === long, String(back?.phases?.[0]?.tasks?.[0]?.text?.length));
  check('多行 Markdown 不被压平', back?.total?.text?.includes('\n- 要点二') === true);
}

report();