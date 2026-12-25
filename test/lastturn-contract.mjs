/**
 * 悬停预览「完整最新问答」提取逻辑的离线契约测试。
 *
 * 跑法：`node test/lastturn-contract.mjs`
 */
import { contentText, extractLatestTurn } from '../host.lastturn.js';

const failures = [];
function check(label, condition, detail) {
  if (condition) {
    console.log('ok   ' + label);
    return;
  }
  failures.push(label);
  console.log('FAIL ' + label + (detail === undefined ? '' : ' — ' + detail));
}

const text = (value) => [{ type: 'text', text: value }];

check('只拼接文本块并保留换行',
  contentText([{ type: 'text', text: '第一行' }, { type: 'image', url: 'x' }, { type: 'text', text: '第二行' }]) === '第一行\n第二行');

const events = [
  { type: 'turn/start', data: { turn: 1 } },
  { type: 'user/message', data: { source: { kind: 'user' }, content: text('第一问') } },
  { type: 'assistant/message', data: { message: { content: text('第一答') } } },
  { type: 'turn/start', data: { turn: 2 } },
  { type: 'user/message', data: { source: { kind: 'user' }, content: text('最新问题完整内容') } },
  { type: 'assistant/message', data: { message: { content: [{ type: 'tool-call' }] } } },
  { type: 'assistant/message', data: { message: { content: text('最新回答完整内容，不截断。') } } },
  { type: 'assistant/message', data: { message: { content: text('工具调用后的最终回答。') } } },
];
const latest = extractLatestTurn(events);
check('提取最近一轮的完整问题、回答和轮次号',
  latest.prompt === '最新问题完整内容'
    && latest.response === '工具调用后的最终回答。'
    && latest.turn === 2,
  JSON.stringify(latest));

const noAnswer = extractLatestTurn([
  { type: 'turn/start', data: { turn: 3 } },
  { type: 'user/message', data: { source: { kind: 'user' }, content: text('还在运行') } },
]);
check('新一轮还没有回答时，回答为空（客户端显示正在回答）',
  noAnswer.prompt === '还在运行' && noAnswer.response === '' && noAnswer.turn === 3,
  JSON.stringify(noAnswer));

check('非用户来源的 user/message 不当作问题',
  extractLatestTurn([
    { type: 'user/message', data: { source: { kind: 'goal' }, content: text('goal 文本') } },
  ]).prompt === '');

if (failures.length > 0) {
  console.log('\n' + failures.length + ' check(s) failed');
  process.exit(1);
}
console.log('\nall checks passed');
