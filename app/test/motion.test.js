'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { clampNumber, zetaFromBounce, motionParams, springValue } = require('../shared/motion');

test('clampNumber：非数字回默认值，越界截断', () => {
  assert.equal(clampNumber(100, 240, 900, 460), 240);
  assert.equal(clampNumber(2000, 240, 900, 460), 900);
  assert.equal(clampNumber('abc', 240, 900, 460), 460);
  assert.equal(clampNumber(undefined, 240, 900, 460), 460);
  assert.equal(clampNumber(520, 240, 900, 460), 520);
});

test('zetaFromBounce：0 回弹是临界阻尼，回弹越大阻尼越小', () => {
  assert.equal(zetaFromBounce(0), 1);
  assert.equal(zetaFromBounce(undefined), 1);
  assert.ok(zetaFromBounce(0.8) > 0.8 && zetaFromBounce(0.8) < 0.9);
  assert.ok(zetaFromBounce(0.5) > zetaFromBounce(1) && zetaFromBounce(1) > zetaFromBounce(2.5));
  assert.ok(zetaFromBounce(50) >= 0.6);            // 回弹被夹到 5% 以内，阻尼不会低于 0.6
});

test('motionParams：默认值与夹取范围；时长只缩放角频率，阻尼形状不变', () => {
  const exp = motionParams(null, true);
  assert.equal(exp.dur, 460);
  assert.equal(exp.zeta, zetaFromBounce(undefined));
  assert.ok(Math.abs(exp.omega - 6.4 / 0.46) < 1e-12);
  const col = motionParams({}, false);
  assert.deepEqual(col, { dur: 300, zeta: 1, omega: 5.7 / 0.3 });
  assert.equal(motionParams({ motionExpand: 100 }, true).dur, 240);
  assert.equal(motionParams({ motionExpand: 5000 }, true).dur, 900);
  assert.equal(motionParams({ motionCollapse: 10 }, false).dur, 180);
  assert.equal(motionParams({ motionCollapse: 5000 }, false).dur, 700);
  const fast = motionParams({ motionExpand: 240, motionBounce: 0.8 }, true);
  const slow = motionParams({ motionExpand: 900, motionBounce: 0.8 }, true);
  assert.equal(slow.zeta, fast.zeta);
  assert.ok(Math.abs(fast.omega * 240 - slow.omega * 900) < 1e-9);   // omega × dur 是常数
  assert.equal(motionParams({ motionBounce: 2.5 }, false).zeta, 1);  // 回弹只作用于展开
});

test('springValue：临界阻尼单调逼近 1，从不过冲', () => {
  const { zeta, omega } = motionParams(null, true);
  let prev = 0;
  for (let k = 0; k <= 1.0001; k += 0.02) {
    const e = springValue(k, zeta, omega);
    assert.ok(e >= prev - 1e-12 && e <= 1 && e >= 0);
    prev = e;
  }
  assert.equal(springValue(0, zeta, omega), 0);
  assert.ok(prev > 0.999);
});

test('springValue：有回弹时会过冲，但被夹在 1.008 以内，也不会小于 0', () => {
  const { zeta, omega } = motionParams({ motionBounce: 2.5 }, true);
  let peak = 0;
  let trough = 1;
  for (let k = 0; k <= 1.0001; k += 0.005) {
    const e = springValue(k, zeta, omega);
    peak = Math.max(peak, e);
    trough = Math.min(trough, e);
    assert.ok(e >= 0 && e <= 1.008);
  }
  assert.ok(peak > 1 && peak <= 1.008);
  assert.ok(trough < 1);                            // 过冲之后会回落
});

test('springValue：与抽公共模块之前的逐帧公式逐点一致', () => {
  const dur = 460;
  const zeta = 0.7;
  const omega = 6.4 / (dur / 1000);
  for (let k = 0; k <= 1.0001; k += 0.05) {
    const wd = omega * Math.sqrt(1 - zeta * zeta);
    const decay = Math.exp(-zeta * omega * k);
    const e = 1 - decay * (Math.cos(wd * k) + (zeta * omega / wd) * Math.sin(wd * k));
    assert.ok(Math.abs(springValue(k, zeta, omega) - Math.max(0, Math.min(1.008, e))) < 1e-12);
  }
});
