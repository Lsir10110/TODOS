# 参考调研

对象：置顶悬浮待办小窗（小尺寸、展开/收起、勾选归档不出现在浮窗、清单导入导出、淡色玻璃），目标栈 Electron/Tauri。信息取自 README 与仓库元数据，读不到的标「未确认」。

## 一、开源项目

| 项目 | 技术栈 | 窗口行为 | UI 特征 |
| --- | --- | --- | --- |
| [trans-todo](https://github.com/Uranus1952/trans-todo)｜[图](https://github.com/Uranus1952/trans-todo/blob/main/docs/screenshot-light.png) | Electron 44+原生 ESM；Win32 Acrylic、DWM 圆角 | 无边框透明、拖拽+八向缩放、托盘、Alt+Space、4 种层级 | 玻璃 4 预设、浓度 8–96%、145° 渐变、噪点、鼠标高光 |
| [Floating-Task-List](https://github.com/Tujiu118/Floating-Task-List) | Electron+React 19+Tailwind+Framer Motion | 无边框、0–100% 透明、顶/底栏拖动 | 半透明滚动条、5 种文字色、极简 |
| [desk-todo](https://github.com/juipper/desk-todo) | Electron+原生 JS | 无边框置顶、Ctrl+Alt+T、托盘、记忆位置 | 透明圆角；收起 220×60＝进度环+下一件事 |
| [desktodo](https://github.com/mayuhao-213/desktodo) | Electron（仅描述） | 浮窗、截止日期 | 计数器型；2026-11 建库、仓库为空，细节未确认 |
| [floating-tasks](https://github.com/xiaoyu9455/floating-tasks)｜[图](https://github.com/xiaoyu9455/floating-tasks/blob/main/docs/images/collapsed-translucent-desktop.png) | C# .NET WinForms | 无边框置顶、透明度、拖边缩放、托盘、折叠 | 三栏展开、折叠单行、半透明卡片 |
| [floating-todo](https://github.com/Ryno666/floating-todo)｜[图](https://github.com/Ryno666/floating-todo/blob/main/docs/screenshots/compact.jpg) | 原生 macOS（系统框架，macOS 14+） | 浮于其他 App 上、拖标题/底角、菜单栏图标 | 毛玻璃开关、6 组配色、紧凑窗、逾期高亮 |
| [BlobTodo](https://github.com/hisourav4u/BlobTodo) | SwiftUI+SwiftData（macOS 14） | 浮动层级、无 Dock、Cmd+Shift+T、记忆位置 | 圆点↔列表弹性展开、Done 区、进度条 |
| [todopop](https://github.com/shakee93/todopop)｜[图](https://github.com/shakee93/todopop/blob/main/docs/screenshot.png) | SwiftUI MenuBarExtra | 菜单栏 popover、无 Dock | 徽标「✓3」、N of M、动画勾选框、vibrancy |
| [tidy-desktop](https://github.com/claudiabeltr/tidy-desktop) | Electron+HTML/CSS/JS | 每便签独立无边框置顶窗、拖顶栏/边角 | 像素风纸色、悬停左边缘出色板 |
| [carrot-notes](https://github.com/shakerbr/carrot-notes)｜[图](https://github.com/shakerbr/carrot-notes/blob/main/docs/screenshots/note-theme-carrot-orange.png) | Tauri 2+Rust+Tiptap | 每笔记独立窗、pin/always-on-top、托盘 | Markdown 落盘、每笔颜色字体、归档 |
| [uebersicht](https://github.com/felixhageloh/uebersicht) | macOS；widget＝单文件 JSX（React+Emotion） | 屏幕绝对定位、点击默认穿透 | 改文件热更、command+updateState |
| [rainmeter](https://github.com/rainmeter/rainmeter) | C++/GPLv2；皮肤＝INI+Lua | 置顶/桌面层、可拖、边缘吸附、点击穿透 | 皮肤声明式配置 |

**逐项借鉴**

- **trans-todo**：玻璃分两层——系统 Acrylic 的 alpha 由浓度滑杆 1:1 控，页面只留 5–15% 色膜，否则「雾上加雾」；常驻任务存 `doneDate`，用「等于今天」推导，免定时清零。
- **Floating-Task-List**：拖拽热区只放顶部/底部两条，中间列表不抢拖动；主题只换文字色不换背景，小窗不花。
- **desk-todo**：收起态＝进度环+下一件事；勾选后淡出进「已完成 N 项」可撤销；JSON 导入导出+每日备份，最贴近本项目。
- **desktodo**：空仓库，仅描述「quiet desktop todo counter」；唯一可借的是「收起态做纯计数器」这一定位。
- **floating-tasks**：折叠成一行且高度可拖（拉高显示更多）比胶囊更省位；隐藏到托盘后计时不中断。
- **floating-todo**：毛玻璃做成开关而非默认（性能/可读兜底）；6 组预设＝底色+主题色成对给，别让用户自己调脏。
- **BlobTodo**：圆点收起→弹性展开全列表，状态机同时驱动 SwiftUI 与窗口 frame 动画；完成滑入 Done 区；28 粒彩带对淡色系偏重，可减到 8–12。
- **todopop**：徽标「✓3」在 0 时隐藏数字；底部细进度条+「N of M done」；空态文案也算设计。
- **tidy-desktop**：色板默认隐藏，悬停左边缘才出现（滚轮翻页）——把设置收进边缘热区，不占常驻空间。
- **carrot-notes**：Tauri 下 per-note 独立窗+pin；托盘列 pinned/recent；导出即 `.md`，导入导出最省事。
- **uebersicht**：默认点击穿透，按交互快捷键才可点，是低干扰浮窗的正确默认；好过一上来就全窗可点。
- **rainmeter**：皮肤级声明 Position/Transparency/ClickThrough/Draggable/SnapEdges/KeepOnScreen/SavePosition+Layouts，正好是我们的窗口配置清单。

## 二、设计规律

1. **玻璃 2.0 参数化**：`blur(18px) saturate(160%) brightness(1.05)`；底色渐变 145°（左上亮→右下暗）；受光边 `inset 0 1px 0 rgba(255,255,255,.35)` + 下/右 1px 暗边；噪点用 SVG feTurbulence，3–5% 不透明、`mix-blend-mode: overlay`；鼠标跟随径向高光用 `screen`；`prefers-reduced-motion` 关高光，`prefers-reduced-transparency` 退回实色。
2. **淡色不脏**：固定一个色相，S 8–18%、L 92–96% 做底；文字用同色相 L≈30% 的深色而非 #333；投影带 15% 主题色而非纯黑；必须有 1px 受光边定边界，否则淡色会糊成一片。
3. **收起态**：按信息量排序 220×60 横条（进度环+下一件事）＞圆形 blob＞单行＞边缘细条；无论哪种都要留一个未完成数字，否则等于关掉。
4. **勾选归档节奏**：0–120ms 划勾，120–300ms 行高坍缩+淡出，300ms 后移出列表并让归档计数 +1；邻行 200ms spring 补位；彩带≤12 粒；不加确认弹窗。
5. **小尺寸排版**：正文 12–13px/行高 1.4，元信息 11px，行高 30–32px，左右 10–12px，8pt 网格；图标 16px、点击热区≥28px；一屏 5–7 条，超出滚动而非缩字。
6. **拖拽与热区**：`-webkit-app-region: drag` 只给标题条/空白区，控件全部 no-drag；边缘 6px 缩放、四角 16px；整卡双击折叠；收起后整体可拖；位置 clamp 进屏幕并吸附边缘。
7. **层级与穿透**：alwaysOnTop+skipTaskbar+不抢焦点；「跟随桌面显示」靠前台窗口判断，别信 Electron 透明窗的 WorkerW `SetParent`（会假成功）；提供「穿透/交互」开关，全局热键+托盘兜底。
