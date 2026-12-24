'use strict';

// 运行：npm test（node --test test/）。不用 Electron，纯 Node 跑 shared/ 里的纯函数。
const test = require('node:test');
const assert = require('node:assert/strict');
const Dates = require('../shared/dates');
const { toTask, toArchived, liftDue, mainTasks, overdueTasks, mergeImport } = require('../shared/tasks');

const today = Dates.todayStr();
const tomorrow = Dates.addDays(today, 1);
const yesterday = Dates.addDays(today, -1);

test('toTask：缺的日期补今天，非法日期也回今天，字段固定不多不少', () => {
  const t = toTask({ id: 'a', text: 'x' });
  assert.equal(t.due, today);
  assert.ok(Math.abs(t.at - Date.now()) < 5000);
  assert.equal(toTask({ id: 'b', text: 'x', due: '2026-02-31' }).due, today);
  assert.deepEqual(
    toTask({ id: 'c', text: 'x', p: 2, due: tomorrow, at: '123', extra: '被丢掉' }),
    { id: 'c', text: 'x', p: 1, due: tomorrow, at: 123 });
  assert.deepEqual(Object.keys(t).sort(), ['at', 'due', 'id', 'p', 'text']);
});

test('toArchived：归档保留原截止日，没有就留空；完成时间缺失用现在', () => {
  assert.deepEqual(
    toArchived({ id: 'a', text: 'x', p: 1, due: yesterday, doneAt: 456 }),
    { id: 'a', text: 'x', p: 1, due: yesterday, doneAt: 456 });
  assert.equal(toArchived({ id: 'b', text: 'x' }).due, null);
  assert.ok(Math.abs(toArchived({ id: 'c', text: 'x' }).doneAt - Date.now()) < 5000);
});

test('liftDue：原日期已过或没有就抬到今天，未来的保留', () => {
  assert.equal(liftDue(tomorrow), tomorrow);
  assert.equal(liftDue(today), today);
  assert.equal(liftDue(yesterday), today);
  assert.equal(liftDue(null), today);
  assert.equal(liftDue('不是日期'), today);
  // 冻结日期：撤销时按传入的"今天"抬，不偷用真实日期
  assert.equal(liftDue('2026-12-19', '2026-12-20'), '2026-12-20');
  assert.equal(liftDue('2026-12-22', '2026-12-20'), '2026-12-22');
  assert.equal(liftDue(null, '不是日期'), today);
});

test('mainTasks：只留今天及以后，按 due → 重要 → 创建时间排序，不改原数组', () => {
  const list = [
    { id: 'tomorrow', text: '明天', p: 0, due: tomorrow, at: 1 },
    { id: 'today-old', text: '今天早建', p: 0, due: today, at: 2 },
    { id: 'today-p', text: '今天重要', p: 1, due: today, at: 9 },
    { id: 'today-new', text: '今天晚建', p: 0, due: today, at: 8 },
    { id: 'past', text: '逾期', p: 1, due: yesterday, at: 0 }
  ];
  assert.deepEqual(mainTasks(list, today).map((t) => t.id), ['today-p', 'today-old', 'today-new', 'tomorrow']);
  assert.deepEqual(list.map((t) => t.id), ['tomorrow', 'today-old', 'today-p', 'today-new', 'past']);
});

test('overdueTasks：只留 due < today，拖得最久的排最前，同天按创建时间', () => {
  const list = [
    { id: 'yesterday-late', text: '昨天晚建', p: 0, due: yesterday, at: 9 },
    { id: 'old', text: '更早', p: 1, due: Dates.addDays(today, -3), at: 5 },
    { id: 'today', text: '今天', p: 0, due: today, at: 1 },
    { id: 'yesterday-early', text: '昨天早建', p: 1, due: yesterday, at: 2 }
  ];
  assert.deepEqual(overdueTasks(list, today).map((t) => t.id), ['old', 'yesterday-early', 'yesterday-late']);
});

test('mainTasks / overdueTasks：非法 due 不进任何清单，空输入不抛错', () => {
  const list = [{ id: 'bad', text: '坏日期', due: '2026-02-31' }, { id: 'none', text: '没有日期' }];
  assert.deepEqual(mainTasks(list, today), []);
  assert.deepEqual(overdueTasks(list, today), []);
  assert.deepEqual(mainTasks(null, today), []);
  assert.deepEqual(overdueTasks(undefined, today), []);
});

test('mergeImport：新增、按 id 去重、不改动原清单、再导入一次结果不变', () => {
  const tasks = [toTask({ id: 't1', text: '已有', due: tomorrow })];
  const archived = [toArchived({ id: 'a1', text: '已归档' })];
  const file = {
    tasks: [{ id: 't1', text: '同 id，不该覆盖', due: yesterday }, { id: 't2', text: '新任务', p: 1, due: tomorrow, at: 123 }],
    archived: [{ id: 'a1', text: '同 id' }, { id: 'a2', text: '新归档', due: yesterday, doneAt: 456 }]
  };
  const r = mergeImport(tasks, archived, file);
  assert.equal(r.added, 2);
  assert.deepEqual(r.tasks.map((t) => t.id), ['t1', 't2']);
  assert.deepEqual(r.tasks[0], tasks[0]);                      // 已有的那条原样不动
  assert.deepEqual(r.tasks[1], { id: 't2', text: '新任务', p: 1, due: tomorrow, at: 123 });
  assert.deepEqual(r.archived.map((a) => a.id), ['a1', 'a2']);
  assert.deepEqual(r.archived[1], { id: 'a2', text: '新归档', p: 0, due: yesterday, doneAt: 456 });
  // 传进来的清单没有被就地修改
  assert.deepEqual(tasks.map((t) => t.id), ['t1']);
  assert.deepEqual(archived.map((a) => a.id), ['a1']);
  // v2 导出再导入应当幂等
  const again = mergeImport(r.tasks, r.archived, file);
  assert.equal(again.added, 0);
  assert.deepEqual(again.tasks, r.tasks);
  assert.deepEqual(again.archived, r.archived);
});

test('mergeImport：文件里重复的 id 只算第一条；归档和待办各去各的重', () => {
  const r = mergeImport([], [], {
    tasks: [{ id: 'x', text: '第一条' }, { id: 'x', text: '第二条' }],
    archived: [{ id: 'x', text: '归档里的 x' }, { id: 'x', text: '重复' }]
  });
  assert.equal(r.added, 2);
  assert.deepEqual(r.tasks.map((t) => t.text), ['第一条']);
  assert.deepEqual(r.archived.map((a) => a.text), ['归档里的 x']);
});

test('mergeImport：没有文字的条目被跳过，形状不对的输入不会抛错', () => {
  assert.deepEqual(mergeImport([], [], null), { tasks: [], archived: [], added: 0 });
  // 文字的清洗（去空白、截 200 字）在主进程 sanitizeList 里做，这里只认"有没有字"
  const r = mergeImport(undefined, undefined, {
    tasks: [null, { id: 'e', text: '' }, { id: 'ok', text: '有效' }],
    archived: '不是数组'
  });
  assert.equal(r.added, 1);
  assert.deepEqual(r.tasks.map((t) => t.id), ['ok']);
});
