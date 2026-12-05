'use strict';

/*
 * 首帧外观：主进程在加载页面前已经定了 nativeTheme，把有效值放在 query 里。
 * 这里在样式表之前把 data-appearance 挂到 <html> 上，深色启动时不会先闪一下浅色。
 * 真正的设置状态仍以 app.js 的 boot() 为准。
 */
(function () {
  try {
    const value = new URLSearchParams(location.search).get('appearance');
    if (value === 'dark' || value === 'light') {
      document.documentElement.dataset.appearance = value;
    }
  } catch (_) { /* ignore */ }
})();
