/**
 * 卡片「说话」状态持久化的离线契约测试。
 *
 * 跑法：`node test/talkers-contract.mjs`
 */
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { loadTalkers, saveTalkers } from '../host.talkers.js';

const failures = [];
function check(label, condition, detail) {
  if (condition) {
    console.log('ok   ' + label);
    return;
  }
  failures.push(label);
  console.log('FAIL ' + label + (detail === undefined ? '' : ' — ' + detail));
}

process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'dsh-talkers-'));

check('状态文件不存在时默认全部闭嘴（空集合）', loadTalkers().length === 0);

check('保存时清洗空值和重复项', saveTalkers(['s-a', 's-b', 's-a', '', 42, ' s-c ']) === true);
check('读回顺序与清洗后一致',
  JSON.stringify(loadTalkers()) === JSON.stringify(['s-a', 's-b', 's-c']),
  JSON.stringify(loadTalkers()));

check('可以清空全部说话状态', saveTalkers([]) === true && loadTalkers().length === 0);

const bad = join(process.env.DSH_HOME, 'storages', 'pane_dispatch_talkers.json');
mkdirSync(join(process.env.DSH_HOME, 'storages'), { recursive: true });
writeFileSync(bad, JSON.stringify({ version: 999, ids: ['s-x'] }));
check('版本不匹配的旧文件按空集合处理', loadTalkers().length === 0);

if (failures.length > 0) {
  console.log('\n' + failures.length + ' check(s) failed');
  process.exit(1);
}
console.log('\nall checks passed');
