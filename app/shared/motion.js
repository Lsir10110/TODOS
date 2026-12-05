// 动效参数与弹簧曲线：主进程（回退路径的窗口补间）和渲染层（MOTION2 页面内变形）共用，
// 两边的"展开 / 收起"才是同一条曲线（无依赖，CommonJS + window 双导出）。
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.TodoMotion = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* 数值兜底：非数字 / NaN 回默认值，越界截断 */
  function clampNumber(value, min, max, fallback) {
    const n = Number(value);
    if (!isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  }

  /* 回弹百分比 → 阻尼比（一阶超调量公式），0 回弹即临界阻尼 */
  function zetaFromBounce(percent) {
    const o = Math.max(0, Math.min(5, Number(percent) || 0)) / 100;
    if (o <= 0.0001) return 1;
    const ln = Math.log(1 / o);
    return Math.max(0.6, Math.min(1, ln / Math.sqrt(Math.PI * Math.PI + ln * ln)));
  }

  /* 当前动效参数：时长只线性缩放角频率，阻尼形状不变。
     k 是归一化时间（0 → 1 对应整段 dur），omega 按"每段 dur 走 c 弧度"折算，
     所以 dur 越长 omega 越小、同一条曲线在时间上被拉长 */
  function motionParams(settings, expand) {
    const s = settings || {};
    const dur = expand
      ? clampNumber(s.motionExpand, 240, 900, 460)
      : clampNumber(s.motionCollapse, 180, 700, 300);
    const zeta = expand ? zetaFromBounce(s.motionBounce) : 1;
    const omega = (expand ? 6.4 : 5.7) / (dur / 1000);
    return { dur, zeta, omega };
  }

  /* 二阶阻尼弹簧的归一化阶跃响应。k 是归一化时间；返回值夹在 0–1.008（允许不到 1% 的过冲） */
  function springValue(k, zeta, omega) {
    let e;
    if (zeta >= 0.999) {
      e = 1 - Math.exp(-omega * k) * (1 + omega * k);
    } else {
      const wd = omega * Math.sqrt(1 - zeta * zeta);
      const decay = Math.exp(-zeta * omega * k);
      e = 1 - decay * (Math.cos(wd * k) + (zeta * omega / wd) * Math.sin(wd * k));
    }
    return Math.max(0, Math.min(1.008, e));
  }

  return { clampNumber, zetaFromBounce, motionParams, springValue };
});
