'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Dates = require('../shared/dates');

test('isValidDate：只认真实存在的 YYYY-MM-DD', () => {
  assert.equal(Dates.isValidDate('2026-12-05'), true);
  assert.equal(Dates.isValidDate('2028-02-29'), true);       // 闰年
  assert.equal(Dates.isValidDate('2026-02-29'), false);
  assert.equal(Dates.isValidDate('2026-02-31'), false);
  assert.equal(Dates.isValidDate('2026-13-01'), false);
  assert.equal(Dates.isValidDate('2026-2-3'), false);
  assert.equal(Dates.isValidDate(20261205), false);
  assert.equal(Dates.isValidDate(null), false);
});

test('cleanDue：合法的原样返回，非法的回退；fallback 为 null 表示允许为空', () => {
  const today = Dates.todayStr();
  assert.equal(Dates.cleanDue('2026-12-05', today), '2026-12-05');
  assert.equal(Dates.cleanDue('2026-02-31', today), today);
  assert.equal(Dates.cleanDue(undefined, '2026-01-01'), '2026-01-01');
  assert.equal(Dates.cleanDue(undefined, null), null);
  assert.equal(Dates.cleanDue('x', '也不合法'), today);      // 连 fallback 都不合法就用今天
});

test('addDays / diffDays：按自然日跨月、跨年', () => {
  assert.equal(Dates.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(Dates.addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(Dates.addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(Dates.addDays('2026-11-30', 2), '2026-12-02');
  assert.equal(Dates.diffDays('2026-12-05', '2026-12-05'), 0);
  assert.equal(Dates.diffDays('2026-12-31', '2027-01-02'), 2);
  assert.equal(Dates.diffDays('2027-01-02', '2026-12-31'), -2);
});

test('todayStr / dateStr：本地日期，两位补零', () => {
  assert.equal(Dates.todayStr(new Date(2026, 11, 5, 23, 59)), '2026-12-05');
  assert.equal(Dates.todayStr(new Date(2026, 0, 3, 0, 0)), '2026-01-03');
  assert.match(Dates.todayStr(), /^\d{4}-\d{2}-\d{2}$/);
});
