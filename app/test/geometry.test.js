'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../shared/geometry');

const wa = { x: 0, y: 0, width: 1440, height: 900 };

test('常量：三种收起形态都装得进展开矩形', () => {
  assert.deepEqual(G.MODES, ['pill', 'orb', 'rail']);
  for (const m of G.MODES) {
    const c = G.COLLAPSED[m];
    assert.ok(c.width <= G.EXPANDED.width && c.height <= G.EXPANDED.height, m);
  }
});

test('shapeAnchor：药丸贴左上角，圆钮贴右下角，边缘条没有锚点', () => {
  assert.deepEqual(G.shapeAnchor('pill'), { left: 0, top: 0, width: 274, height: 52 });
  assert.deepEqual(G.shapeAnchor('orb'), { left: 264, top: 396, width: 56, height: 56 });
  assert.equal(G.shapeAnchor('rail'), null);
  assert.equal(G.shapeAnchor('nope'), null);
});

test('clampToWorkArea：位置拉回边界内，越界的尺寸截到工作区大小，结果取整', () => {
  assert.deepEqual(G.clampToWorkArea({ x: -50, y: -50, width: 320, height: 452 }, wa), { x: 0, y: 0, width: 320, height: 452 });
  assert.deepEqual(G.clampToWorkArea({ x: 2000, y: 1000, width: 320, height: 452 }, wa), { x: 1120, y: 448, width: 320, height: 452 });
  assert.deepEqual(G.clampToWorkArea({ x: 10.4, y: 20.6, width: 320, height: 452 }, wa), { x: 10, y: 21, width: 320, height: 452 });
  // 副屏带偏移的工作区
  const wa2 = { x: 1440, y: 100, width: 1920, height: 1000 };
  assert.deepEqual(G.clampToWorkArea({ x: 0, y: 0, width: 320, height: 452 }, wa2), { x: 1440, y: 100, width: 320, height: 452 });
  // 矩形比工作区还大：尺寸被截小
  assert.deepEqual(G.clampToWorkArea({ x: 5, y: 5, width: 4000, height: 2000 }, wa), { x: 0, y: 0, width: 1440, height: 900 });
});

test('railRect：贴左右缘，按比例定位并留出上下边距', () => {
  const h = G.COLLAPSED.rail.height;
  assert.deepEqual(G.railRect(wa, 'right', 0.5), { x: 1428, y: Math.round(450 - h / 2), width: 12, height: h });
  assert.equal(G.railRect(wa, 'left', 0.5).x, 0);
  assert.equal(G.railRect(wa, 'right', 0).y, G.RAIL_MARGIN);                 // ratio 被夹到 0–1，上下留边距
  assert.equal(G.railRect(wa, 'right', 1).y, wa.height - h - G.RAIL_MARGIN);
  assert.equal(G.railRect(wa, 'right', 5).y, wa.height - h - G.RAIL_MARGIN);
  assert.equal(G.railRect(wa, 'left', NaN).y, G.railRect(wa, 'left', 0.5).y);
  assert.equal(G.railRect(wa, '随便写的', 0.5).x, 1428);                       // 不是 left 就当 right
});

test('railDropRect：过了中线就换边，垂直位置按拖放点算并夹进边距', () => {
  const h = G.COLLAPSED.rail.height;
  const left = G.railDropRect(wa, 40, 240);
  assert.equal(left.side, 'left');
  assert.equal(left.x, 0);
  assert.equal(left.y, Math.round(240 - h / 2));
  assert.ok(Math.abs(left.ratio - (240 / wa.height)) < 1e-9);
  assert.equal(G.railDropRect(wa, wa.width - 40, 240).side, 'right');
  assert.equal(G.railDropRect(wa, wa.width - 40, 240).x, 1428);
  // 拖出上下边：停在边距上
  assert.equal(G.railDropRect(wa, 40, -500).y, G.RAIL_MARGIN);
  assert.equal(G.railDropRect(wa, 40, 5000).y, wa.height - h - G.RAIL_MARGIN);
  // 拖放的结果再用 railRect 还原，位置一致
  const again = G.railRect(wa, left.side, left.ratio);
  assert.equal(again.x, left.x);
  assert.ok(Math.abs(again.y - left.y) <= 1);
});
