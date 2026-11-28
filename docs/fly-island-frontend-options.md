# Fly Island 前端参考 → 5 个可选方案

> 调研对象：[flyl1u/fly-island](https://github.com/flyl1u/fly-island) v3.4.4（GPL-3.0）
> 本文只记录**做法**，没有复制任何代码。参考页面：[可交互方案板 `designs/ref-frontend.html`](../designs/ref-frontend.html)，
> 静态截图：[`shots/ref-frontend.png`](../shots/ref-frontend.png)。
> 日期：2026-11-28

## 0. 一句话

Fly Island 的前端优势不在"用了什么库"，而在**动效只动外壳、收起态信息有优先级、圆角/文字有一套 token、贴边交互由原生兜底**。
把这四件事拆开，分别对应下面 A–D；E 是顺带发现的列表信息做法，属于产品增强。

## 1. 参考来源（建议先读这三份）

| 文档 | 看什么 | 链接 |
|---|---|---|
| 灵动岛设计规范 | 动效时长/弹簧、连续圆角、贴边三态、命中测试、玻璃实现 | [docs/design/island.md](https://github.com/flyl1u/fly-island/blob/main/docs/design/island.md) |
| 待办设计 | 收起态优先级、轮换、日期/已安排、每日 Markdown 同步 | [docs/design/todos.md](https://github.com/flyl1u/fly-island/blob/main/docs/design/todos.md) |
| 设计系统 | 颜色派生、三种质感、浅色/深色适配 | [DESIGN.md](https://github.com/flyl1u/fly-island/blob/main/DESIGN.md) |

另外值得扫一眼的工程约束（不是视觉，但决定改起来顺不顺）：
[`src/AGENTS.md`](https://github.com/flyl1u/fly-island/blob/main/src/AGENTS.md)、
[`docs/architecture/contracts.md`](https://github.com/flyl1u/fly-island/blob/main/docs/architecture/contracts.md)。

## 2. 五个方案

### A. 动效：外壳变形 + 内容晚到（推荐先做）

**Fly Island 做法**：展开/收起时每帧只改外壳的宽、高、圆角；内容区保持固定 `scale()`，缩放本身不做动画；变形约 640ms 内临时提升合成层，结束撤销；内容在变形 120ms 后才淡入（240ms）。

**套到我们身上**：

- 现在：整窗 420ms `cubic-bezier` 同步缩，列表文字跟着窗口一起被压缩/放大，快速收起时字会"糊一下"。
- 改法：`body.morphing` 时给 `.panel` 固定布局尺寸（或 `transform: scale` 反算），外壳宽高/圆角用弹簧曲线；内容 `opacity` 先 0，展开 120ms 后淡入。
- 弹簧用 CSS `linear()` 采样（Electron 140 支持），旧内核回退两条 `cubic-bezier`。
- 收起态（药丸/圆钮/边缘条）本来就是另一个 DOM，不需要参与缩放；重点是把"展开 ⇄ 药丸"这段做顺。

**涉及文件**：`app/renderer/style.css`（过渡曲线、`body.morphing` 降级规则）、`app/renderer/app.js`（加 class 的时序）、`app/main.js`（`STICKY_ANIMATE` 调试开关已有）。

**成本 / 风险**：0.5–1 天；低风险，建议做成设置项 A/B 对比。**推荐指数：★★★★★**

**验收**：录屏 0.25× 慢放，变形期间文字不缩放、不重排；收起 380ms / 展开 560ms 内完成；`prefers-reduced-motion` 下改为 180ms 淡入淡出。

---

### B. 收起态：药丸条轮换"下一件事"

**Fly Island 做法**：收起条按优先级轮换（Agent → 歌词 → 待办），每项独立计时；待办轮换时宽度按最长标题固定，秒数变化不抖。

**套到我们身上**：

- 现在药丸条固定显示"今天还有 N 件事 / 日期 / 已完成 M"。
- 改成：左侧进度环 + 剩余数不变；主文案每 3.2s 在未完成事项间轮换（按"重要 → 创建时间"排序），副文案显示"重要 · 今天"之类的元信息。
- 悬停药丸、展开面板、正在拖拽时暂停轮换；`prefers-reduced-motion` 下不轮换。

**涉及文件**：`app/renderer/app.js`（轮换计时器、暂停条件）、`app/renderer/index.html`（药丸条结构微调）、`style.css`（固定宽度、切换淡入）。

**成本 / 风险**：约 0.5 天；数据已有。风险是"轮换抢注意力"，所以必须可暂停、可关（设置项「收起条轮换」默认开）。

**推荐指数：★★★★☆**

**验收**：5 条待办时药丸每 3.2s 换一条，宽度不抖；点击展开后计时器停止；关闭开关后恢复静态文案。

---

### C. 视觉 token：连续圆角 + 四级文字色

**Fly Island 做法**：`corner-shape: superellipse(1.6)` + 1.4R 半径逼近连续圆角，不支持时回退普通圆角；圆角做 `--corner-xs…2xl` 一套 token；文字按 4 级明度分 token。

**套到我们身上**：

- 卡片圆角 22px → 1.4R ≈ 30px，并加 `corner-shape: superellipse(1.6)`；药丸/圆钮/边缘条各自按比例给连续圆角。
- 现有 `--ink / --ink-2 / --ink-3` 补一个 `--ink-4`（占位、图标、禁用），所有手写 rgba 灰统一收口。
- 顺带把字号/行高/间距收成 6–8 个 token（现在散在 CSS 各处）。

**涉及文件**：`app/renderer/style.css`（tokens + 圆角）、`renderer/index.html`（个别内联样式）。

**成本 / 风险**：0.5–1 天；`corner-shape` 在 Electron 140 已支持，但要在本机实测截图；回退逻辑必须保留。改完要重截所有 `shots/shot-*.png`。

**推荐指数：★★★★☆**

**验收**：2× 截图放大四角，曲率连续、无"折点"；不支持的内核回退普通圆角不报错；全局搜索 `rgba(43,51,70` 只剩 token 定义处。

---

### D. 贴边交互：热区与视觉分离

**Fly Island 做法**：视觉只留 12px 细条，命中测试在 Rust 里按连续圆角做，热区外点击穿透；悬停由主进程发 `island-hover-changed`，不依赖网页 `mouseleave`；贴边三态（露边/细线/隐藏热区）。

**套到我们身上**：

- 视觉仍 12×132；但左右两侧各留一块 160×132 的不可见热区（现在只有 12px 宽窗口 + 36px peek，鼠标稍偏就丢 hover）。
- peek 的触发从纯 DOM hover 改成"主进程轮询鼠标位置（或 `screen.getCursorScreenPoint()`）→ 命中则发 `win:peek`"，网页 hover 只做兜底。
- 顺带把"贴边自动隐藏"做成可选：一段时间无操作缩成 12px，鼠标进入热区再恢复 36px。

**涉及文件**：`app/main.js`（光标轮询/命中、peek 事件、可选 auto-hide）、`app/renderer/app.js`（peek 状态机）。

**成本 / 风险**：0.5–1 天；要处理多屏 DPI、快速划过误触发、全屏应用遮挡。**建议在 A/C 之后做**，因为它是"手感"而不是"观感"。

**推荐指数：★★★☆☆**

**验收**：鼠标从屏幕边缘外侧缓慢进入细条 20px 内即探头；快速划过不闪；多屏不同缩放比例下位置正确。

---

### E. 顺带：列表行信息升级（产品增强）

**Fly Island 做法**：待办行把"今天/已安排/番茄钟/重要"做成行内胶囊，操作只在 hover 出现，静态列表保持安静。

**套到我们身上**：

- `重要` 从 `!!` 后缀改成橙色描边小胶囊；行尾加日期 chip（今天/明天/周三/已安排）；hover 出现编辑/延后/删除。
- 需要数据字段：`due`（日期）、`priority`（重要）；输入解析：`明天 10:00 交周报` 之类的自然语言先不做，只做按钮选日期。

**涉及文件**：`app/main.js`（schema 迁移、cleanText）、`renderer/app.js`（行渲染、日期选择器）、`style.css`。

**成本 / 风险**：1–1.5 天；属于产品功能，不是纯视觉；会动数据格式，需要迁移（老数据默认 `due: null`）。

**推荐指数：★★★☆☆（看你要不要做日期）**

---

## 3. 对比与建议

| 方案 | 改什么 | 工期 | 风险 | 观感/手感收益 | 推荐顺序 |
|---|---|---|---|---|---|
| A 动效外壳化 | 过渡曲线 + 内容时序 | 0.5–1 天 | 低 | 手感最明显 | 1 |
| C 连续圆角 + token | 全局样式 | 0.5–1 天 | 低 | 静态观感最明显 | 2 |
| B 收起条轮换 | 收起态文案逻辑 | 0.5 天 | 中低 | 信息密度更高 | 3 |
| D 贴边热区 | 主进程命中/peek | 0.5–1 天 | 中 | 桌面融合感 | 4 |
| E 行信息升级 | 数据 + 列表 UI | 1–1.5 天 | 中 | 日常效率 | 可选 |

**建议路线**：

1. **先做 A + C**（1–2 天）：同一个版本里改，重截一次图，用户能立刻感到"更顺、更整"；
2. 看反馈再决定 **B**（喜欢收起态更"活"）或 **D**（喜欢更贴桌面）；
3. **E** 等你要做"日期/已安排"时再一起做，避免为了 pill 胶囊先改数据格式。

**不建议照搬的**：

- 它的 Desktop Duplication 实时玻璃（v3.2.6）：效果最好，但要 DXGI 抓屏 + 排除自身窗口 + 30fps 管理，工程量远超收益，且 Electron 下同样能做但没必要；
- 它的四窗口/40+ 模块架构：我们只有 6 个源文件，分层收益 < 迁移成本；
- 它的 GPL 代码：一行都不要复制（包括 `corner-shape` 的 CSS 片段，重写即可）。

## 4. 交付物

- 可交互方案板：`designs/ref-frontend.html`（浏览器打开，A 区可点"播放收起"，B 区自动轮换，D 区可悬停）；
- 静态总览：`shots/ref-frontend.png`（本文顶部引用）；
- 抓图脚本：`shots/ref-shot.js`（复用 Electron，无新依赖）。

下一步等你拍板：选 A、A+C、A+C+B 还是全做；确定后我按选项拆 commit 实现。
