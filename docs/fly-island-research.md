# Fly Island 调研 × 便签 TODO 技术路线评估

> 调研时间：2026-11-28 · 对象：[flyl1u/fly-island](https://github.com/flyl1u/fly-island) v3.4.4
> 结论先行版在文末「一页结论」，需要细节从第 2 节看起。

---

## 1. 我们现在的真实基线（先量化，再谈重写）

在本机（Windows 11，WebView2 158，Node 24，Electron 45）用同一份 v0.1.6 代码实测：

| 指标 | 数值 | 测法 |
|---|---|---|
| 便携版 `sticky-todo.exe` 启动到窗口可见 | **11,684 ms** | `Start-Process` 后轮询 `MainWindowHandle` |
| 解包版 `win-unpacked\便签TODO.exe` 启动到窗口可见 | **772 ms** | 同上 |
| 安装包体积 | 105.8 MB（便携单文件） | 文件大小 |
| 常驻内存（4 个 Electron 进程合计 Working Set） | **372.4 MB** | 启动 6 秒后采样 |
| 源码规模 | 2,595 行 / 6 个源文件 | main 1170、renderer app.js 712、style.css 488、index.html 225、preload 34、scripts 179 |

**关键判断：11.7 秒不是 Electron 的锅，是便携版的锅。** electron-builder 的 `portable` 目标每次启动都要把 ~106 MB 的 `app.asar` 解压到临时目录再拉起 Electron；同一份代码解包运行时只要 0.77 秒。也就是说：

- 用户感知的「启动慢」≈ 100% 来自分发方式，不是 UI 框架；
- 改成安装版（NSIS）或绿色解压目录，**今天就能把 11.7 s 降到 ~1 s**，不需要重写；
- 重写 Rust 真正能换来的是**体积（106 MB → ~12 MB）和内存（372 MB → 约 50–100 MB）**，启动只从「1 s」再优化到「0.x s」，边际收益很小。

这三点必须先说清楚，否则「重写 Rust」会把 90% 的收益花在 10% 的问题上。

---

## 2. Fly Island 是什么

| 项 | 内容 |
|---|---|
| 定位 | Windows 优先的「灵动岛」：待办、剪贴板、翻译、音乐/歌词、QQ/微信/邮件提醒、AI Agent 状态与额度、文件中转、截图 OCR |
| Stars / Forks | 1,089 / 95（2026-11-28） |
| 创建时间 | 2026-07-04（不到 5 个月做到这个体量） |
| 技术栈 | **Tauri 2 + Rust 2021 + React 19 + TypeScript + Vite 7** |
| 许可证 | **GPL-3.0**（[LICENSE](https://github.com/flyl1u/fly-island/blob/main/LICENSE)）——这是「能不能直接抄代码」的分水岭 |
| 安装包 | `fly-island_3.4.4_x64-setup.exe` **12,662,360 B（≈12.1 MB）**，另有 MSI |
| 内存 | README 宣称常驻约 **0.2%–0.5%**（其测试机 ~15 GB，约 30–75 MB） |
| 窗口模型 | 4 个窗口共用一个前端包，`?window=main/translation/settings/clipboard` 分发（[tauri.conf.json](https://github.com/flyl1u/fly-island/blob/main/src-tauri/tauri.conf.json)） |
| 代码组织 | Rust 侧 40+ 个领域模块 + 统一 `win32/` 安全封装；前端按 `windows/`（窗口编排）→`features/`（业务）→`components/lib/utils`（基础）分层 |

它不是一个小项目：Rust 侧依赖里同时有 `rusqlite`、`imap`、`reqwest`、`keyring`、`arboard`、`ort`（ONNX）、`window-vibrancy`、以及开了 50+ feature 的 `windows` crate。**直接 fork 会把一个 31 MB 仓库、几十个后台服务、GPL 义务一起接过来**，这跟我们要做的「一个 320×452 的便签」不是一个量级。

---

## 3. 值得借鉴的部分（按「能不能马上用」排序）

### 3.1 前端/动效：它把「丝滑」拆成了可执行的工程规则

这些规则**与 Tauri 无关，Electron 里可以原样照做**，出处是 [docs/design/island.md](https://github.com/flyl1u/fly-island/blob/main/docs/design/island.md)：

1. **只动外形，不重画内容**：展开/收起时每帧只改外壳宽、高、圆角；页面面板保持固定 `scale()`，缩放本身永远不做动画；变形期间临时给面板一个合成层，结束就撤。
2. **弹簧曲线**：宽高/圆角用 `linear()` 采样阻尼弹簧（展开 560 ms 带 0.8% 回弹，收起 380 ms 临界阻尼）；旧 WebView 回退到两条 `cubic-bezier`。
3. **文字不被缩放**：缩放烘进布局（按缩放后的 px 画），避免合成器把位图放大导致「先糊后清」。
4. **不做常驻 `will-change`**，只在约 640 ms 的变形窗口内提升合成层，动完撤销。
5. **内容晚到**：展开 120 ms 后内容才淡入（240 ms），6 px 位移用同一条弹簧。
6. **连续圆角**：`corner-shape: superellipse(1.6)` + 1.4R 的 `border-radius` 逼近苹果圆角，不支持时回退普通圆角；圆角做成 `--corner-xs…2xl` 一套 token（见其 `tokens.css`）。
7. **减少动态效果的例外**：外壳开合始终完整播放（很多用户关动画是为了性能，不是晕动症），其余动画才遵守 `prefers-reduced-motion`。

这些正好对应我们现在做的 `420ms cubic-bezier(.22,1,.36,1)` 外形过渡——方向是对的，但可以再补：变形期间别让列表重排/重绘、别给文字加 scale 过渡、把高光/噪点层在动画期间降级。

### 3.2 悬浮窗交互：贴边、露出、命中测试

Fly Island 的「贴顶」是完整的一套状态机（[island.md](https://github.com/flyl1u/fly-island/blob/main/docs/design/island.md)）：

- 贴顶/贴边三态：露边（10 px）/ 细线（72×5）/ 隐藏（热区 160×6），闲置自动贴边、悬停/新消息自动露出；
- 拖到离顶边 16 px 内吸附；离开顶边变成四角同半径的「浮起」胶囊；
- **命中测试在 Rust 里做**（`island/state.rs`、`passthrough.rs`），按连续圆角公式判断，热区外全部点击穿透；
- 悬停判断由原生端发 `island-hover-changed` 事件，不依赖网页 `mouseleave`（光标快速移出时网页事件不可靠）；
- 细线 → 岛屿是**同一个元素变形**，不是换一个东西再画一条线（这是它解决「动画生硬」的关键）。

我们的边缘条（12×132、可上下拖、跨中线换边）已经是同一类问题的简化版；可以借鉴的是：**热区与视觉分离**、**换边/吸附用同一份几何计算**、**悬停状态由主进程判定后发事件**（避免 CSS hover 丢事件）。

### 3.3 待办功能：可以直接抄产品思路，不用抄代码

[docs/design/todos.md](https://github.com/flyl1u/fly-island/blob/main/docs/design/todos.md) 里有几个我们 v1.1 值得做的点：

- **收起态优先级**：Agent 任务 → 歌词 → 待办，可拖动排序；待办只有「开始」后才占文字位，否则显示「剩余 N 个待办」；
- **轮换**：多任务各自计时，收起条按列表顺序轮换标题 + `mm:ss` 胶囊，宽度按最宽标题固定，不随秒数跳动；
- **番茄钟**：每项独立时长、结束前提醒（红字+声音，可关）、时间到保留未完成；
- **日期/已安排**：输入框旁日期按钮 → 未来任务进「已安排」，当天不显示；到期待办跨天并入；
- **每日 Markdown 双向同步**（默认关）：外部编辑文件 1.5 s 轮询、两次稳定采样、三方合并、冲突留两份副本——如果我们以后做「导入导出」，这是比 JSON 更实用的长期形态；
- **归档/复盘**：过去的待办从日历回看，未完成可「移到今天」。

### 3.4 工程规范：这部分比代码更值钱

- 文件行数硬上限：`.ts/.tsx` 400 行、`.css` 500 行、`.rs` 800 行，超了拆目录模块（`foo/mod.rs + service.rs + tests.rs`）；
- **IPC 边界**：`invoke/listen` 只出现在各 feature 的 `api.ts`，命令名/事件名集中成常量；组件不写字符串命令；
- **存储边界**：`localStorage`/文件读写只在 `storage.ts`，load 必须容错旧格式；
- **对外契约清单**（[contracts.md](https://github.com/flyl1u/fly-island/blob/main/docs/architecture/contracts.md)）：key、命令名、事件名、窗口 label、数据文件名都算契约，重构不得改；
- **搬迁与改行为分开提交**；每个可验证功能单元一提交；
- 回归页：`tests/regression/*.html` + 无头浏览器跑，界面改动必须过；
- 面板/设置页设计规范落到 `docs/design/<区域>.md`，改哪块只改哪份，减少并行冲突。

### 3.5 玻璃与圆角：它踩过的坑我们已经踩过一半

[island.md](https://github.com/flyl1u/fly-island/blob/main/docs/design/island.md) 的「质感」章节写得很直白：

- DWM 亚克力会把**整块矩形舞台**都模糊掉，窗口圆角之外照样是材质方角——这正是我们 v0.1.1 遇到的「四角黑边」，也是 Electron issue [#43075](https://github.com/electron/electron/issues/43075) 的结论；
- 透明窗上的 `backdrop-filter` 没有东西可模糊（背后是桌面，不是网页内容）；
- 它最终的做法是 **Desktop Duplication 实时抓屏 + 自己做模糊**（v3.2.6）：只把岛屿窗口从抓屏里排除，截图/录屏仍可见；身后有变化才更新，最多 30 fps；隐藏/贴边/全屏时暂停；岛屿变形时只裁切画面、不重绘。

这说明：**想要「真模糊 + 任意圆角」，Tauri 也不会自动解决**，要么接受 CSS 半透明白卡（我们现在的方案，四角干净），要么上 DXGI 抓屏模糊（工程量很大，且是 GPL 项目的核心复杂度之一）。重写 Rust 并不能绕过这个物理限制。

---

## 4. 能不能直接借 Fly Island 的框架？

**不能直接 fork / 复制代码，原因有三，前两条是硬约束：**

1. **GPL-3.0**：把它的代码合进我们的仓库，整个衍生作品都要按 GPL-3.0 分发（提供源码、保留许可、传染到分发物）。我们目前没有 LICENSE 文件、README 写的是「参考 MIT 项目、未复制代码」；一旦复制 GPL 代码，项目许可策略必须整体改成 GPL-3.0，这对一个桌面小工具是重大决定。
2. **体量不匹配**：它 31 MB 仓库、40+ Rust 模块、IMAP/SQLite/ONNX/COM 全都有；我们的需求只有窗口、清单、托盘、热键、导入导出。fork 进来删代码的成本，高于从零搭一个最小 Tauri 壳。
3. **前端栈不同**：它是 React 19 + TS + Vite；我们是零依赖原生 HTML/CSS/JS。直接搬组件会把构建链和依赖一起搬进来。

**可以合法借鉴的是「架构与配置」**（思想、目录结构、参数、踩坑记录不受版权保护；重新实现即可）：

- 窗口配置模板：`decorations:false`、`transparent:true`、`resizable:false`、`alwaysOnTop:true`、`skipTaskbar:true`、`visible:false`、`shadow:false`，显示前先画完第一帧（见其 `tauri.conf.json`）；
- Rust 侧组装方式：`lib.rs` 只做 `mod` + 插件 + `setup` + 托盘 + `collect_commands!`；每个领域模块用 `tauri_commands!` 自报命令；`unsafe` 只允许出现在 `win32/`；生产代码禁 `unwrap/expect`；
- 几何/命中测试放 Rust（`island/`），前端只拿状态、发意图；
- 托盘、单实例、更新、开机自启各用官方插件；登录项写 `HKCU\...\Run`；
- 前端按 `windows/ → features/ → components/lib/utils` 分层，feature 内自带 `api.ts/storage.ts/*.css`；
- 测试：`cargo test` + 前端 `node:test` + 回归 HTML 页 + 文件行数检查。

---

## 5. Rust 重写难度评估（对等迁移我们现在的 v0.1.6）

### 5.1 要迁移的东西

| 模块 | 现在（JS/Electron） | Tauri 侧对应 | 预估 |
|---|---|---|---|
| 窗口与四形态几何（展开/药丸/圆钮/边缘条、拖拽、railSide/railRatio、吸附与 clamp） | `main.js` 约 400 行 | Rust 窗口模块 + `set_bounds` 命令 | 1.5–2 天 |
| 存储（tasks.json、原子写、每日备份、损坏迁移、settings 合并） | 约 180 行 | Rust `store` 模块（serde + fs） | 0.5–1 天 |
| 托盘菜单、单实例、全局热键（录制/回滚/兜底） | 约 180 行 | 官方 tray / single-instance / global-shortcut 插件 + 少量 Rust | 1 天 |
| 开机自启（注册表 + `--autostart` 静默启动） | 约 80 行 | 官方 autostart 插件或 `win32/registry` | 0.5 天 |
| 导入/导出（dialog、JSON 清洗、目录记忆、去重合并） | 约 160 行 | dialog + fs 插件 + Rust 清洗 | 0.5–1 天 |
| 通知（全部完成提醒、AppUserModelID） | 约 60 行 | notification 插件 | 0.5 天 |
| IPC 契约（12 个通道 + 2 个事件） | preload 34 行 + main 部分 | `#[tauri::command]` + `emit` + 前端 `api.ts` | 1 天 |
| 前端适配（`window.api` → `invoke`，保留现有 HTML/CSS） | renderer 1,425 行 | 包一层 `api.ts`，逻辑基本不动 | 1–1.5 天 |
| 打包（NSIS 安装版 + 绿色版、图标、签名/更新可选） | `scripts/dist.js` | `tauri build` + NSIS 配置 | 1–2 天 |
| 回归与验收（四形态、拖拽、热键、导入导出、自启、通知） | SELFTEST 19 项 + UITEST | 对应 Rust 单测 + 前端测试 + 手工矩阵 | 2 天 |

**合计约 9.5–12.5 个工作日（≈2–3 周）**，前提是环境就绪、需求冻结、按现在的功能范围。这还不含：

- Rust 工具链安装与 CI（本机目前 **没有 rustc/cargo**，需要装 Rust + MSVC Build Tools，首次配置 1–2 小时，首次编译 5–10 分钟）；
- 两个 Windows 坑的重新解决：
  - **12 px 边缘条**：Windows 普通无边框窗最小宽度约 30 px，我们现在靠 `type:'toolbar'`（`WS_EX_TOOLWINDOW`）突破，Tauri 需要在 `win32/` 里自己加扩展样式；
  - **亚克力圆角**：如上，Tauri 同样裁不了 DWM 材质；要么继续 CSS 白卡，要么上 DXGI 抓屏。
- WebView2 差异回归（`backdrop-filter`、`corner-shape` 支持度、输入法、拖拽区域）。
- 生态变化：以后加功能要同时写 Rust + TS，迭代速度会比现在的纯 JS 慢。

### 5.2 收益

| 指标 | 现在（Electron，安装版后） | Tauri 重写后（预期） |
|---|---|---|
| 安装包 | ~106 MB | ~10–15 MB |
| 启动到窗口 | ~0.8–1.0 s | ~0.4–0.8 s（WebView2 冷启动，需实测） |
| 常驻内存 | ~372 MB（4 进程） | ~50–100 MB（WebView2 + 1 进程）**← 最大收益** |
| 托盘/热键/通知 | 已有，成熟 | 需要重做并回归 |
| 迭代速度 | 快（纯 JS） | 慢（Rust + TS 双栈） |
| 长期维护成本 | 低 | 高（但构建产物小、无 Node 运行时） |

### 5.3 结论

- **不建议现在整体重写**。用户抱怨的 11.7 s 用安装包一天内就能解决；重写换来的是体积/内存，不是启动。
- **建议先做一个 1–2 天的 Tauri 最小壳 PoC**（只做：透明无边框窗 + 四形态 setBounds + 托盘 + 读 tasks.json），在本机实测启动和内存，再决定要不要走 2–3 周的对等迁移。PoC 代码不进主线，放在 `spike/tauri-shell/`。
- 如果做，**按 Fly Island 的架构重新实现，不 fork**；GPL 代码一行都不复制，只借鉴配置与模块划分。

---

## 6. 三条路线对比

| | A. 保持 Electron，改分发（推荐先做） | B. Tauri 最小壳 PoC（1–2 天） | C. Tauri 完整重写 |
|---|---|---|---|
| 工期 | 0.5–1 天 | 1–2 天 | 2–3 周 |
| 启动 | 11.7 s → **~1 s** | 实测 | ~0.5–0.8 s |
| 体积 | 106 MB（安装版可 ~90 MB） | ~12 MB | ~12 MB |
| 内存 | 372 MB | 实测 | 50–100 MB |
| 风险 | 低（只改打包） | 低（可丢弃） | 中高（双栈、两个 Windows 坑、回归量大） |
| 适合 | 现在就要用户不觉得慢 | 验证「值不值得重写」 | 产品长期做大、内存/体积是硬指标 |

**推荐路径：A → B → 用 B 的数据决定要不要 C。**
A 是纯收益，先做；B 用两天买一个确定答案；C 只有在 B 证明内存/体积收益显著、且愿意承担双栈维护时才启动。

---

## 7. 如果选 A：今天就能做的 Electron 优化

> **已落地（v0.1.7）**：加入 NSIS 安装版并实测。安装后首次启动到窗口 **1,500 ms**，第二次 **564 ms**；同一份代码的便携版仍是 **11,684 ms**。安装包 122 MB（其中 Electron 运行时占大头），默认 per-user 安装、无需 UAC，卸载保留 `%APPDATA%\StickyTodo` 数据。

1. **加 NSIS 安装版**：`electron-builder --win nsis`，作为默认下载；便携版保留为「绿色版（启动慢）」或在 README 注明。
2. **启动路径**：`show:false` → `ready-to-show` 再显示；首帧前把主题写进 `body` class，避免白闪（Fly Island 的 `initializeDefaults` + 首帧同步主题是同款做法）。
3. **拖拽节流**：`win:drag-move` 目前每次 pointermove 都 `setBounds`，改为 rAF 合并；边缘条跨边只发一次 `win:rail-side`（已做）。
4. **动画期间降级**：给 `body.morphing` 加类，变形 420 ms 内关闭噪点/高光层的重绘、避免列表重排；文字不加 scale 过渡。
5. **收起条信息更新频率**：进度环/数字只在状态变化时写 DOM（现在已是 render 全量，但列表小，影响不大）。
6. **可选**：`app.commandLine.appendSwitch('disable-features','CalculateNativeWinOcclusion')` 之类只在你实测有收益时加，不要盲目堆。

预计收益：安装版启动 ~1 s；动画主观「更稳」；内存不变（Electron 架构决定）。

## 8. 如果选 C：迁移计划（按 Fly Island 的分层）

- **M0（0.5 天）**：装 Rust + MSVC Build Tools，跑通 `tauri dev` 空白窗；确认 WebView2 版本、透明窗、`skipTaskbar`、alwaysOnTop。
- **M1（2 天）**：Rust 窗口模块——四形态几何、clamp、保存/恢复、手拖、rail 拖动与换边；用单测覆盖几何纯函数。
- **M2（1.5 天）**：store（tasks.json、原子写、备份、迁移）+ IPC 契约；前端 `api.ts` 包一层，保持现有 HTML/CSS/JS 不变。
- **M3（1.5 天）**：托盘、单实例、热键录制、开机自启、通知。
- **M4（1 天）**：导入/导出（dialog + 清洗 + 目录记忆）、设置页开关联动。
- **M5（1.5 天）**：打包（NSIS + 绿色 zip）、图标、首帧显示、启动计时。
- **M6（2 天）**：回归矩阵（四形态/拖拽/热键/导入导出/自启/通知/多屏 DPI），对齐现有 SELFTEST 19 项。
- **验收指标**：安装版启动 ≤1.0 s、内存 ≤120 MB、安装包 ≤20 MB、现有 19 项自检 + 手工矩阵全过。

## 9. 一页结论

1. **启动慢的真因是便携版每次自解压 106 MB，不是 Electron。** 解包版实测 0.77 s；加 NSIS 安装版即可解决，0.5–1 天。
2. **Fly Island 值得学的是「前端动效工程 + 窗口状态机 + 待办产品设计 + 工程规范」，不是它的代码。** 它是 GPL-3.0、31 MB、40+ Rust 模块的重型项目，直接 fork 会带来许可传染和远超需求的复杂度。
3. **Tauri 重写能显著降体积/内存（106 MB→12 MB、372 MB→50–100 MB），但启动只会从 ~1 s 再降到 ~0.5–0.8 s**；对等迁移约 2–3 周，且要重新解决 12 px 窗口与亚克力圆角两个 Windows 坑。
4. **建议路线：先做 A（安装版），再用 1–2 天做 B（Tauri 最小壳 PoC）拿本机数据，最后由数据决定是否 C。** 无论选哪条，先把 Fly Island 的动效规则与待办设计借过来（不涉及 GPL 代码）。

---

## 附录：测量方法与参考链接

测量命令（本机，2026-11-28）：

```powershell
# 解包版启动到窗口可见
$p = Start-Process "D:\TODOS\app\dist\win-unpacked\便签TODO.exe" -PassThru
# 轮询 $p.MainWindowHandle -ne 0，记录 Stopwatch 毫秒数（实测 772 ms）
# 便携版：轮询子进程 便签TODO 的 MainWindowHandle（实测 11,684 ms）
# 内存：启动 6 s 后统计 Path 在 dist\win-unpacked 下的进程 WorkingSet64 之和（372.4 MB / 4 进程）
```

参考：

- [flyl1u/fly-island](https://github.com/flyl1u/fly-island) · [README](https://github.com/flyl1u/fly-island/blob/main/README.md)
- [tauri.conf.json](https://github.com/flyl1u/fly-island/blob/main/src-tauri/tauri.conf.json) · [Cargo.toml](https://github.com/flyl1u/fly-island/blob/main/src-tauri/Cargo.toml)
- [架构总览](https://github.com/flyl1u/fly-island/blob/main/docs/architecture/overview.md) · [前端规则](https://github.com/flyl1u/fly-island/blob/main/src/AGENTS.md) · [Rust 规则](https://github.com/flyl1u/fly-island/blob/main/src-tauri/AGENTS.md)
- [灵动岛设计规范](https://github.com/flyl1u/fly-island/blob/main/docs/design/island.md) · [待办设计](https://github.com/flyl1u/fly-island/blob/main/docs/design/todos.md)
- [v3.4.4 Release（12.1 MB 安装包）](https://github.com/flyl1u/fly-island/releases/tag/v3.4.4)
- Electron 圆角/亚克力问题：[electron#43075](https://github.com/electron/electron/issues/43075)
