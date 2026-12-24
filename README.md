# 便签 TODO · StickyTodo

桌面角落的待办小条：平时收成一个药丸 / 圆钮 / 边缘条，点一下展开；勾选完成即归档，不再占列表。
Electron + 原生 HTML/CSS/JS，无框架、无网络请求，数据只落在本地。

[![CI](https://github.com/Lsir10110/TODOS/actions/workflows/ci.yml/badge.svg)](https://github.com/Lsir10110/TODOS/actions/workflows/ci.yml)

![四种形态](shots/preview.png)

## 快速开始

**用安装版（推荐）**：从 [GitHub Releases](https://github.com/Lsir10110/TODOS/releases) 下载 `sticky-todo-setup-<版本号>.exe`（或本地 `npm.cmd run dist:nsis` 后从 `app/dist/` 取），装完从开始菜单启动；
启动到窗口约 **0.6–1.5 s**。绿色版 `sticky-todo.exe` 也能用，但它是自解压单文件，
**每次启动都要先解出 ~106 MB**，首次启动 10 s 以上——慢是分发方式造成的，不是应用本身。

```powershell
cd app
npm.cmd install         # 首次（PowerShell 下 npm.ps1 可能被执行策略拦截）
npm.cmd start           # 开发运行
npm.cmd run dist:nsis   # 打安装包 → app/dist/sticky-todo-setup-<版本号>.exe
npm.cmd run dist:portable  # 打绿色单文件 → app/dist/sticky-todo.exe（启动慢）
```

## 发布

推送 `v*` tag 会触发 `.github/workflows/release.yml`：在 Windows runner 上跑 lint / 单测、构建 NSIS 安装包，并把 `.exe`、`.blockmap` 和 `SHA256SUMS.txt` 上传到 GitHub Release。工作流也支持手动运行并填写已有 tag，用来补发历史版本。

GitHub Actions 不能写 Gitee，Gitee 侧仍需手动 `git push origin <tag>`。

发版前的覆盖安装/升级检查见 [docs/release-smoke.md](docs/release-smoke.md)。

详细交互、数据格式、调试开关见 [app/README.md](app/README.md)。

## 仓库结构

```
app/             Electron 应用（main.js / preload.js / renderer/）
.github/         GitHub Actions：ESLint + 单测 + Windows 打包 / Release
designs/         早期四套设计原型（a-glass / b-paper / c-capsule / d-rail / v1.html）
index.html       设计对比页：四方案 iframe 预览 + 对比表 + 设计规律
docs/            design-v1.md：v1 方案；fly-island-research.md：Fly Island 调研与 Rust 重写评估
research/        references.md：同类开源项目调研与设计规律
shots/           实机截图与预览合成脚本（poster.html / poster.js）
```

## 设计脉络

1. 调研 12 个同类开源项目，归纳"玻璃 2.0 / 淡色不脏 / 归档节奏 / 收起态信息量"等规律 → `research/references.md`
2. 出四套可交互原型并对比（根目录 `index.html`）
3. 选定 A 版 UI，把 A / C / D 三种收起形态做成可切换设置 → `designs/v1.html`、`docs/design-v1.md`
4. 落成 Electron v1，实机截图见 `shots/`，打包产物为免安装 exe

## 当前状态

- 已完成：透明置顶窗、三形态收起/展开与位置换算、边缘条上下拖动/跨中线换边、边缘条探头有主进程光标兜底（丢 `pointerleave` 也会自动缩回）、勾选归档动画、归档撤回、托盘、全局热键（可录制、冲突回滚）、主题/浓度、外观（跟随系统 / 浅色 / 深色）、原子写 + 每日备份、清单导入/导出（JSON v2，按 id 去重合并、记住上次目录）、截止日期（输入框/行内日期胶囊、改期、v1 迁移）、任务文字可双击编辑、删除可撤销、落盘失败自动重试与退出保护、开机自启（静默进托盘）、全部完成提醒、多尺寸图标与托盘线稿、设置/归档面板真模态（inert + ARIA + 焦点还原）、尊重系统「减少动态效果」、托盘切换收起形态与 MOTION2 同步、归档列表按需渲染（打开时前 50 条同步、其余按帧分批）、主清单按截止日期排序、逾期派生视图与独立面板、逾期一键重新安排（今天/明天/选日期）、「今天到期」全部完成通知口径、撤回按冻结日期验收。
- v0.3.1（2026-12-25 已发布）：修复主存储 / 导入 BOM 兼容、逾期「选日期」气泡可交互、无 id 导入幂等、干净启动不空写、键盘可达性、`pointermove` 合帧与边缘条丢事件自动缩回；主存储拆为独立模块并接入 Electron 回归 CI。验证范围与未验证项见[发布记录](docs/plan-v0.3.1-release.md)。
- 发布：v0.3.0 与 v0.3.1 均已完成（v0.3.0：M1 数据层、M2 日期交互、M3 排序/逾期视图、M4 重新安排/撤回/通知口径、M5 截图/文档/打包与 tag，见 [docs/plan-due-dates.md](docs/plan-due-dates.md)；v0.3.1：2026-12-25 发布，见 [v0.3.1 Release](https://github.com/Lsir10110/TODOS/releases/tag/v0.3.1) 与 [docs/plan-v0.3.1-release.md](docs/plan-v0.3.1-release.md)）。安装包从 [GitHub Releases](https://github.com/Lsir10110/TODOS/releases) 下载，本地构建输出在 `app/dist/`（不入库）；CI（ESLint + 单测 + Electron 回归 + Windows 打包）与 tag 自动 Release 已接入。
- 玻璃：纯 CSS 半透明白卡（30px 连续圆角干净）。原生亚克力曾实现，但 Windows 材质不随圆角裁切、四角露直角，已从代码移除，调研结论留在 `docs/design-v1.md` §7.3 作为后续实验项。
- 后续：多语言、通知增强、原生玻璃实验（详见 `docs/fly-island-research.md`）。

## 参考与许可

本项目以 [MIT](LICENSE) 协议开源。

实现思路参考了 [juipper/desk-todo](https://github.com/juipper/desk-todo)（MIT）与
[Onederz/trans-todo](https://github.com/Onederz/trans-todo)（MIT）；两项目均未直接复制代码。
图标由 `app/scripts/make-icons.js` 生成，不再使用第三方占位图。
