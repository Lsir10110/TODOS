// 窗口几何：展开矩形、三种收起形态的尺寸与锚点，以及把矩形夹进工作区的算法。
// 主进程拿它定位真实窗口，渲染层拿它算 MOTION2 页面内变形的目标矩形，两边不会算得不一致
// （无依赖，CommonJS + window 双导出）。单位都是 DIP。
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.TodoGeometry = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const EXPANDED = { width: 320, height: 452 };
  const COLLAPSED = {
    pill: { width: 274, height: 52 },   // 药丸条（默认）
    orb:  { width: 56,  height: 56 },   // 圆钮
    rail: { width: 12,  height: 132 }   // 边缘条
  };
  const MODES = ['pill', 'orb', 'rail'];
  const RAIL_PEEK = 36;                 // 边缘条悬停"探头"宽度
  const RAIL_MARGIN = 16;               // 边缘条离屏幕上下边的安全距离

  /* 药丸 / 圆钮相对展开矩形的锚点（局部坐标）：药丸贴左上角，圆钮贴右下角。
     边缘条贴屏幕边缘，不在这里 */
  function shapeAnchor(mode) {
    if (mode === 'orb') {
      return { left: EXPANDED.width - COLLAPSED.orb.width, top: EXPANDED.height - COLLAPSED.orb.height, ...COLLAPSED.orb };
    }
    if (mode === 'pill') return { left: 0, top: 0, ...COLLAPSED.pill };
    return null;
  }

  /* 把矩形夹进工作区：越界的尺寸截到工作区大小，位置拉回边界内，结果取整 */
  function clampToWorkArea(b, wa) {
    const width = Math.min(b.width, wa.width);
    const height = Math.min(b.height, wa.height);
    const x = Math.min(Math.max(b.x, wa.x), wa.x + wa.width - width);
    const y = Math.min(Math.max(b.y, wa.y), wa.y + wa.height - height);
    return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
  }

  /* 边缘条贴工作区左 / 右缘，垂直位置由 ratio（0–1，条中心在工作区高度上的比例）决定 */
  function railRect(wa, side, ratio) {
    const r = COLLAPSED.rail;
    const t = Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0.5;
    return {
      x: railX(wa, side),
      y: railY(wa, wa.y + t * wa.height - r.height / 2),
      width: r.width,
      height: r.height
    };
  }

  /* 边缘条被拖到屏幕上的某一点时该停的位置：过了中线就换边，上下留 RAIL_MARGIN */
  function railDropRect(wa, px, py) {
    const r = COLLAPSED.rail;
    const side = px < wa.x + wa.width / 2 ? 'left' : 'right';
    const y = railY(wa, Math.round(py - r.height / 2));
    return {
      side,
      ratio: Math.max(0, Math.min(1, (y + r.height / 2 - wa.y) / wa.height)),
      x: railX(wa, side),
      y,
      width: r.width,
      height: r.height
    };
  }

  function railX(wa, side) {
    const r = COLLAPSED.rail;
    return Math.round(side === 'left' ? wa.x : wa.x + wa.width - r.width);
  }

  function railY(wa, wanted) {
    const r = COLLAPSED.rail;
    const minY = wa.y + RAIL_MARGIN;
    const maxY = wa.y + wa.height - r.height - RAIL_MARGIN;
    return Math.round(Math.min(Math.max(wanted, minY), maxY));
  }

  return { EXPANDED, COLLAPSED, MODES, RAIL_PEEK, RAIL_MARGIN, shapeAnchor, clampToWorkArea, railRect, railDropRect };
});
