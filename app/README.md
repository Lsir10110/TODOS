# 便签 TODO · StickyTodo v0.3.1

桌面小窗待办：平时收成一小条贴在桌面角落，点一下展开；勾选完成即归档，不再留在列表里。
A 版玻璃 UI + **药丸条 / 圆钮 / 边缘条** 三种收起形态，可在设置或托盘里切换。
每条待办带**截止日期**（默认今天），输入框和行内都能改期。

实测效果（Electron 真实窗口截图，非设计稿）：[`../shots/preview.png`](../shots/preview.png)

## 跑起来

```powershell
cd app
npm.cmd install      # 首次（PowerShell 下 npm.ps1 可能被执行策略拦截，用 npm.cmd）
npm.cmd start
```

单测（纯 Node 测试 `shared/` 与 `main/store.js`，用 Node 自带的测试器，不用启动 Electron）：

```powershell
npm.cmd test             # = node --test "test/*.test.js"
npm.cmd run test:e2e     # 依次跑 Electron SMOKE / SELFTEST / UITEST（CI Windows 任务也会执行）
```

静态检查（ESLint 10，配置在 `eslint.config.js`；CI 会同时跑 lint、单测，并在 Windows 上跑 Electron 回归与 NSIS 打包冒烟）：

```powershell
npm.cmd run lint
```

打包：

```powershell
npm.cmd run dist:nsis      # 安装版（推荐）→ app/dist/sticky-todo-setup-<版本号>.exe
npm.cmd run dist:portable  # 绿色单文件 → app/dist/sticky-todo.exe（每次启动自解压，慢）
```

推送 `v*` tag 后，GitHub Actions 会自动构建安装包并创建 GitHub Release（含 SHA-256 校验文件）。

安装版从点击到窗口可见约 **0.6–1.5 s**；绿色单文件每次启动要先解出 ~106 MB，首次 10 s 以上。
`dist.js` 默认走 npmmirror 镜像，并把打包用的 Electron 指向 `node_modules/electron/dist`，
所以不会再去 GitHub 下那个 100MB 的 zip；想换目录可以
`node scripts/dist.js nsis --config.directories.output=dist-out`。

## 实机截图

都是应用窗口的真实渲染（`STICKY_SHOT` 用 Electron `capturePage` 截的，2× DPI）：

- [四形态对比](../shots/preview.png)
- [展开态](../shots/shot-expanded.png) · [设置面板](../shots/shot-settings.png)
- [药丸条](../shots/shot-pill.png) · [圆钮](../shots/shot-orb.png) · [边缘条](../shots/shot-rail.png)

## 交互一览

| 位置 | 操作 | 结果 |
| --- | --- | --- |
| 展开态头部 | 拖动 | 移动窗口（原生拖动） |
| 展开态头部 | 点 ⌄ | 收起成当前形态 |
| 输入框 | 回车 / 右侧 `↵` 按钮 | 添加；结尾写 `!!` 标为重要 |
| 输入框右侧日期胶囊 | 点击 | 选今天 / 明天 / 后天 / 自定义日期，决定新任务截止日 |
| 任务行日期胶囊 | 点击 | 改期（今天任务胶囊默认隐藏，悬停该行显示） |
| 任务行 | 点圆圈 | 打勾 → 行塌缩 → 归档（约 600ms，无弹窗） |
| 任务行 | 悬停点 × | 删除（立即生效，不进归档）；5 秒内可在提示条上点「撤销」或按 `Ctrl+Z` |
| 任务行 | 双击文字 | 行内修改；回车或点别处保存，`Esc` 取消。结尾写 `!!` 标重要，编辑框里会带出来，删掉即取消 |
| 归档面板 | 点「撤回」 | 回到列表顶部，截止日期保留；原日期已过则改为今天 |
| 药丸条 / 圆钮 | 拖动 | 移动；松手位置换算回展开位置 |
| 药丸条 / 圆钮 | 单击 | 展开 |
| 边缘条 | 悬停 | 12px → 36px 探头，显示"待办 N" |
| 边缘条 | 按住拖动 | 沿屏幕上下移动，跨过屏幕中线自动吸附到左/右边缘（上下留 16px 边距） |
| 边缘条 | 单击 | 展开 |
| 全局 | `Alt+Space` | 显示 / 隐藏；可在设置里点 kbd 重新录制（`Esc` 取消），被占用时提示并保留旧键 |
| 展开态 | `n` | 聚焦输入框 |
| 展开态 | `Esc` | 收起 |
| 展开态 | `Ctrl+Z` | 撤销最近一次删除（5 秒内有效；连删多条只记最后一条） |
| 托盘 | 右键 | 显隐 / 三种形态 / 设置 / 打开数据目录 / 退出 |
| 系统 | 开机自启 | 设置 →「窗口」开启；Windows 登录后静默进托盘，不抢焦点（打包后生效） |
| 系统 | 今天全部完成 | 今天到期的最后一条待办**勾掉**时弹一条系统通知（删除、导入或只剩未来任务都不弹），可在设置里关闭 |
| 系统 | 跨零点 | 自动刷新：输入框默认日期回到今天，列表和药丸条上的日期重算。每分钟整分检查一次，窗口重新可见或聚焦时也检查（休眠唤醒、从托盘唤出） |
| 系统 | 界面崩溃 | 渲染进程崩溃后自动重载并提示「界面刚才出错了，已自动恢复」，数据都在主进程不受影响；一分钟内最多重载 3 次，超过就先把窗口藏起来，之后每次从托盘 / 热键唤出再试一次 |

## 数据

- 位置：`%APPDATA%\StickyTodo\tasks.json`
- 原子写：先写 `.tmp` 再 rename；每日首次写入前备份 `backup-YYYY-MM-DD.json`，保留 7 天
- 落盘失败（最常见的是文件被杀毒软件、同步盘或编辑器占用）会自动重试：先隔 1 秒、再隔 3 秒，之后每 10 秒一次，直到成功。第一次失败不打扰；连续失败才提示一次，并在设置 →「数据」分区留一行说明，写成功后撤掉并提示「数据已保存」
- 退出时如果还有没写进去的改动，不会直接退出：弹出对话框，可以关掉占用文件的程序后点「重试」，或点「仍要退出」（丢掉自上次成功保存以来的改动）。直接关掉对话框等同于「重试」
- 读取时只要不能确定文件是坏的，就不会用空数据去盖它：
  - 文件不存在：按首次运行处理；
  - 被其它程序占用（杀毒扫描、同步盘）：每 150ms 重试一次，最多 5 次，读到就照常启动；
  - 一直读不了：以空白内容打开，但**本次运行只读、不落盘**；
  - JSON 确实损坏：另存为 `.corrupt-<时间戳>` 再从空数据启动，不覆盖现场。

  后两种情况启动时会弹一条较长的提示，并在设置 →「数据」分区留一行说明（含备份文件名）。
- 数据版本：当前 `version: 2`。v1 旧文件（无 `due`）读取时把待办截止日补为当天，再写回即升级；`archived` 的 `due` 允许为 `null`；文件版本比当前程序新（降级打开）时同样只读、不落盘并提示
- 导入 / 导出：设置 →「数据」→ `导出清单` / `导入清单`；导出是带 `kind: "todo-list"` 的 JSON（含待办 + 归档 + 导出时间 + `due`），导入按 id 去重合并，不会覆盖现有数据；v1 导出文件可直接导入，缺 `due` 的任务补为今天；导入的 `due` 与 `at` 原样带回，v2 导出再导入结果不变
- 路径记忆：导入/导出的文件对话框会回到上一次使用的目录（存在 `tasks.json` 的 `settings.lastDialogDir`）；目录被删除、移动或所在磁盘已拔出时自动丢弃记忆并回退到「文档」目录

导出格式：

```json
{
  "app": "sticky-todo",
  "kind": "todo-list",
  "version": 2,
  "exportedAt": "2026-11-29T12:00:00.000Z",
  "tasks":    [{ "id": "…", "text": "整理会议纪要", "p": 1, "due": "2026-11-29", "at": 1732700000000 }],
  "archived": [{ "id": "…", "text": "回复邮件", "p": 0, "due": null, "doneAt": 1732690000000 }]
}
```

导入兼容三种写法：上面这种完整导出、纯任务数组、或 `{ tasks, archived }`。缺字段会兜底补全，
文本去首尾空白并截到 200 字，重复 id 直接跳过——所以同一个文件导两次不会出现重复条目。
非法日期（如 `2026-02-31`）和缺失日期都会回退为今天。

导入前会先校验文件，这几种情况会拒绝并说明原因（合并规则在 `shared/tasks.js`，有单测）：

- 超过 8 MB：按一条任务约 700 字节算够放一万多条，更大的不是清单文件；
- `version` 比当前程序新（例如用更新版本导出的文件）：降级导入会丢掉它不认识的字段，提示先升级再导；
- 不是合法的 JSON。文件头带 BOM（记事本保存的）、没写 `version` 的旧文件都照常能导。

数据形状：

```json
{
  "version": 2,
  "tasks":    [{ "id": "…", "text": "整理会议纪要", "p": 1, "due": "2026-11-29", "at": 1732700000000 }],
  "archived": [{ "id": "…", "text": "回复邮件",     "p": 0, "due": null, "doneAt": 1732690000000 }],
  "settings": { "mode": "pill", "theme": "mist", "glass": 88, "alwaysOnTop": true,
                "rememberPosition": true,
                "bounds": { "x": 1580, "y": 72 }, "collapsed": false }
}
```

## 三种收起形态

| 形态 | 尺寸 | 锚点 | 信息量 |
| --- | --- | --- | --- |
| 药丸条（默认） | 274×52 | 展开态左上角 | 进度环 + 剩余数 + 日期 |
| 圆钮 | 56×56 | 展开态右下角 | 环 + 大数字 |
| 边缘条 | 12×132（悬停 36） | 屏幕左/右缘，垂直位置可拖 | 竖条 + 悬停显示待办数 |

位置只保存一份"展开态矩形"，收起/悬停的矩形都由它推导；边缘条额外保存停靠侧
（`railSide`）与垂直比例（`railRatio`，0–1）。反过来拖收起态时再换算回去，
所以换形态、收起、重启都不会漂。

## 图标

- `assets/icon.ico`：exe / 快捷方式图标，内含 16/24/32/48/64/128/256 七个尺寸；≤32px 用的是简化版（去掉便签横线、加粗对勾），不是把 256 直接缩小。
- `assets/icon.png`：256px 版，托盘为空时的兜底。
- `assets/tray-32.png` / `tray-16.png`：托盘专用线稿（透明底、主题蓝），在浅色/深色任务栏都能看清。
- 重新生成：`node_modules/electron/dist/electron.exe scripts/make-icons.js`（改 `scripts/make-icons.js` 里的 SVG 即可）。

## 目录

```
app/
├─ main.js       窗口 / 手拖 / 托盘 / 热键 / IPC
├─ main/         store.js：本地存储（原子写 / 备份 / 重试 / 只读保护）与导入导出校验
├─ preload.js    contextBridge → window.api
├─ renderer/     index.html + style.css + app.js + theme-boot.js（首帧外观）
├─ shared/       主进程与渲染层共用的纯函数：dates.js 日期、tasks.js 任务形状与导入合并、
│                motion.js 弹簧曲线、geometry.js 窗口几何（CommonJS + window 双导出）
├─ test/         shared/ 与 main/store.js 的单测（node --test，不用启动 Electron）
├─ scripts/      dist.js 打包、make-icons.js 图标、verify-electron.js 集成回归入口
├─ dev/          hooks.js：开发自检钩子（下表的 SMOKE / SELFTEST / UITEST / SHOT 等）
├─ assets/       icon.png / icon.ico / tray-16/32.png
├─ eslint.config.js  ESLint flat config（Node / 浏览器两套 globals）
└─ package.json
```

## 已实现 / 未实现

已实现：透明置顶窗口、托盘、全局热键、单实例、三形态切换与几何推导、手拖收起态、
勾选归档动画、归档撤回、双击改任务文字、删除可撤销、主题色 4 套、外观（跟随系统 / 浅色 / 深色）、浓度滑杆、置顶/位置记忆开关、每日备份、
清单导入 / 导出（JSON v2，含截止日期，按 id 去重合并 + 目录记忆）、自定义多尺寸图标、
全局热键可录制、开机自启（打包后生效）、全部完成系统通知、
截止日期（输入框与行内日期胶囊、改期、v1 数据迁移）、
外壳弹簧动效（MOTION2：窗口不动、页面内外壳变形）+ 30px 连续圆角（`corner-shape`，不支持时回退普通圆角）、
设置 / 归档面板真模态（`inert` + `aria-modal` + 焦点还原）、系统「减少动态效果」下直接落终态、托盘切换收起形态复用 MOTION2、
深色主题（`html[data-appearance="dark"]` 覆盖令牌，原生菜单与 `prefers-color-scheme` 同步）、
归档列表按需渲染（关闭时不建 DOM，打开时前 50 条同步、其余按帧分批）。

v0.3.1 补齐：主存储与导入兼容 UTF-8 BOM；无 `id` 导入按内容指纹生成稳定 id，并对归档做文件内去重；干净 v2 启动不再空写和空备份；逾期「选日期」气泡可交互，开关 / 色块 / 行操作补齐 ARIA，任务文字可用 Enter / F2 编辑；边缘条丢失 `pointerleave` 后自动缩回，`pointermove` 按帧合并，显示器变化后窗口回夹到工作区；主存储拆为 `main/store.js`，`npm run test:e2e` 已接入 CI。2026-12-25 已发布；验证范围与未验证项见[发布记录](../docs/plan-v0.3.1-release.md)。

安全与健壮性：渲染进程沙箱化（`sandbox` + `contextIsolation`，无 Node），IPC 只认主窗口的主框架；页面不许开新窗口、
导航到别处或嵌 `webview`，不向系统申请任何权限；渲染进程崩溃自动重载（见上表「界面崩溃」）；
`tasks.json` 读取区分不存在 / 被占用 / 损坏 / 更高版本，读不了时只读不落盘；落盘失败退避重试，退出前拦截确认。

未实现（留给后续）：多语言、真正能裁圆角的原生玻璃（见文档 §7.3 的调研记录）。

## 关于玻璃

- 只用 **CSS 半透明白卡**：透明窗口上的 `backdrop-filter` 取不到桌面内容，所以是"透色"而不是
  "模糊"，但圆角完全由页面控制，30px 连续圆角的四角是干净的。
- 曾实现过 Win11 原生亚克力（`setBackgroundMaterial('acrylic')`），实测能做真实模糊，但
  **材质由 DWM 铺满整个矩形窗口、不跟随 CSS 圆角裁切**，四角会露出直角色块；`setShape`、
  `DwmSetWindowAttribute(DWMWCP_ROUND)`、重设 window region 都裁不到材质。
  该功能已从代码中移除，作为后续实验项（调研记录见 [docs/design-v1.md](../docs/design-v1.md) §7.3）。

## 已知限制

- 玻璃是 CSS 贴片，不会模糊桌面；深色壁纸下建议把浓度调高（默认 88%）。
- 窗口用了 `type:'toolbar'`：这是为了绕开 Windows 对普通窗口约 30px 的最小宽度限制，
  让 12px 边缘条能真的做到 12px；代价是窗口不出现在任务栏和 Alt+Tab 里（浮窗场景正好，没有开关）。
- 全局热键支持录制，但只接受「修饰键 + 字母 / 数字 / F1–F24」；与系统/输入法硬冲突的组合会被拒绝并保留旧键。
- 开机自启只在打包后的 exe 里生效；便携版会把登录项指向原始 exe（`PORTABLE_EXECUTABLE_FILE`），而不是每次解压出来的临时副本。
- 系统通知受 Windows「通知 / 专注助手」设置影响；被系统静音时不会弹出，但归档逻辑不受影响。
- 界面卡死（渲染进程主线程被占住）没有提示：实测 Electron 45 在 Windows 上不派发 `unresponsive`（让页面卡 8 秒、40 秒都没有事件），
  所以没有做"没有响应"对话框。真遇到时托盘菜单仍可用（可退出），数据不受影响；崩溃（而非卡死）则会自动重载。
- 在 Git Bash / MSYS 终端里启动 electron 时，如果环境里还留着 `PWD=/d/...` 这种 Unix 路径，
  Electron 可能在 `requestSingleInstanceLock` 阶段原生崩溃（异常代码 `0x80000003`）。先
  `unset PWD`（PowerShell 里 `Remove-Item Env:PWD`）再启动即可；从资源管理器双击运行不受影响。
  这是开发终端的环境问题，不是应用逻辑。

## 关于动效（MOTION2）

早期版本每一帧都 `setBounds` 改窗口尺寸，Windows 要重新做 DWM 合成、WebContents 按新宽高重排，
收起时 rAF p95 会掉到 66–89ms。现在默认改成"书挡式"：

- 收起：窗口先保持 320×452，页面里把外壳从展开矩形缩到药丸 / 圆钮锚点，结束后一次性 `setBounds`；
- 展开：先把窗口一次性放大，再让页面里的外壳从锚点长出来；
- 面板固定成 320×452，由外壳 `overflow:hidden` 裁切，所以文字不会逐帧重排，只是被"卡片合上"盖住。

实测（2× DPI）：收起 rAF p50≈11.1ms / p95≈11.2ms，展开 p95≈22ms。三种收起形态（药丸 / 圆钮 / 边缘条）都走这条路径；边缘条展开时窗口先瞬时贴到屏幕边缘，外壳再从 12×132 长成卡片，收起同理（若窗口离边缘太远则淡出后瞬时跳位），不再逐帧改窗口尺寸。设 `STICKY_MOTION2=0` 可整体回退。

**动效可调**：设置 →「动效」里有展开时长（240–900ms）、收起时长（180–700ms）与展开回弹（0–2.5%）。时长只缩放弹簧速度、不改阻尼形状；回弹 0% 即临界阻尼。改完下一次展开/收起生效，同时作用于书挡式与回退路径。
代价：动画那 300–460ms 里，窗口里暂时空出来的透明区域会挡住桌面点击（已知取舍）。

## 开发辅助开关

下表除 `STICKY_DATA_DIR` 外都实现在 `dev/hooks.js`：主进程启动时发现带了其中任一变量才把它装上，平时不参与运行。
这个文件刻意留在安装包里（`package.json` 的 `files` 含 `dev/`），打包后的程序也能跑同一套回归。
`STICKY_SHOT`、`STICKY_MOTIONSTRIP`、`STICKY_DESK` 需要用截图演示数据（`shots/demo/tasks.json` 放进 `STICKY_DATA_DIR`），空清单截不出日期胶囊。

| 变量 | 作用 |
| --- | --- |
| `STICKY_SMOKE=1` | 启动 2.5s 后自动退出并打印数据状态（任务数、是否只读、异常提示），回归启动链路 |
| `STICKY_SELFTEST=1` | 走渲染层真实 IPC，自检三形态几何、命中测试、保存落盘、v2 迁移、导入清洗、BOM 读取、启动写回判定、无 id 导入幂等、数据文件读取分支、只读保护、通知口径（今天到期 >0→0）、撤回日期、落盘失败重试、IPC 只认主窗口、导航拦截、导入文件校验、托盘 MOTION2 收放、托盘隐藏回退、减少动态效果、外观设置清洗、逾期派生与排序（53 项） |
| `STICKY_UITEST=1` | 打开设置页并用真实鼠标事件点「返回」；回归设置 / 归档面板的 inert、ARIA、焦点还原、热键录制、动效设置、回车按钮、日期胶囊、勾选链路（连点 / 勾后删除 / 重绘不复活）、撤回保留日期、导入合并、行内编辑、删除撤销、跨零点自愈、归档懒渲染、逾期入口→改到今天→回主清单、逾期「选日期」气泡可交互、撤回按冻结日期验收与落盘失败提示 |
| `STICKY_CRASHTEST=1` | 强制崩掉渲染进程，验证自动重载（`hidden`：窗口藏着时；`loop`：连崩 4 次，验证停手藏窗、唤出再试） |
| `STICKY_SHOT=目录` | 截展开态、日期气泡、三种收起态与设置页 PNG 后退出（截图会铺渐变底，避免透明 PNG 四角发黑） |
| `STICKY_DESK=文件.png` | 截一张含桌面 DWM 合成的窗口图后退出 |
| `STICKY_DATA_DIR=目录` | 数据目录改道，避免污染真实数据 |
| `STICKY_MOTION2=0` | 关闭书挡式动效，回退旧的主进程逐帧 `setBounds` |
| `STICKY_M2_SLOW=4` | 按倍数放慢 MOTION2 动画与内容淡出，逐帧截图用 |
| `STICKY_MOTIONSTRIP=目录` | MOTION2 收起/展开各抓若干帧到该目录后退出 |
| `STICKY_ANIMATE=0` | 关闭旧路径的窗口弹簧补间（MOTION2 不受影响） |
| `STICKY_AUTOTEST=1` | 仅打包后：写一次开机登录项、读回、撤销，验证注册链路后退出 |
| `STICKY_PERF=1` | 打印每次 setBounds 耗时、rAF 帧间隔（p50/p95/max）与 DPI 缩放 |
| `STICKY_MOTIONTEST=1` | 配合 PERF：启动后自动收起/展开各一次再退出，用于对比动效 |

## 参考与许可

- 窗口骨架、存储与托盘的实现思路来自 [juipper/desk-todo](https://github.com/juipper/desk-todo)（MIT）。
- 图标由 `scripts/make-icons.js` 从内联 SVG 生成（`icon.ico` 多尺寸 + `icon.png` + `tray-*.png`），不依赖外部素材。
