# v0.3.1 收尾与发布推进计划

- 状态：**已完成**（2026-12-25 制定并发布；P0–P4 完成，P3 中覆盖安装 / 卸载器等项按记录未实测）
- 基线：`f3fad5d`（`master`，工作树干净；GitHub / Gitee API 均确认远端 `master` 同为该提交，无需 pull）
- 发版结果：**v0.3.1 已于 2026-12-25 发布**，发版提交 `e83aa37`，annotated tag `v0.3.1`（`6365b28`）；GitHub Release：<https://github.com/Lsir10110/TODOS/releases/tag/v0.3.1>
- 目标版本：**v0.3.1**（补丁发版，内容限于 v0.3.0 之后已合入的 8 个提交，不夹带新功能）
- 相关记录：[截止日期方案](./plan-due-dates.md)、[发布升级冒烟](./release-smoke.md)
- 记录原则：只写实际验证过的结论；未验证的项目明确标注，不用推断代替证据

## 1. 基线现状结论（2026-12-25 制定计划时核对）

- v0.3.1 的代码修复已全部合入（`v0.3.0..f3fad5d`，8 个提交），未发现其它源码待办；**制定计划时**尚未发版，没有 `v0.3.1` tag / GitHub Release（同日已发布，见 P4）。
- `master` 与两个远端一致，CI（run #13）在 `f3fad5d` 上为 success；Release workflow 支持推送 `v*` tag 自动构建 Windows NSIS 并创建 Release。
- `npm.cmd run lint` 通过；纯 Node 单测 **31 项中 30 项通过、1 项失败**。失败项在 `app/test/tasks.test.js:39`，是测试自身把「昨天」写死成 `2026-12-20` 的日期脆性，自 2026-12-22 起必挂，属于发版阻塞项。
- 文档有四处停在旧状态：`README.md`「当前状态」、`app/README.md` 标题、`docs/plan-due-dates.md` 状态与「留到后续」表述、`docs/release-smoke.md` 仅有 0.2.3 → 0.3.0 记录。
- `README.md` 列出的后续方向（多语言、通知增强、原生玻璃实验、Tauri 调研）不是 v0.3.1 的交付内容，另列 backlog，不混入本次补丁发版。
- 已知待补验证：`docs/release-smoke.md` 记录「卸载器保留默认 AppData」尚未在干净环境实测。本轮不伪造该项结论，处理方式见 P3。

## 2. 范围

**做**

1. 固定日期敏感单测，拿到干净的单测 / lint / Electron 回归结果。
2. 版本号升到 `0.3.1`（`app/package.json`、`app/package-lock.json`）。
3. 同步状态文档与本计划执行记录。
4. 构建 NSIS 安装包，校验版本元数据、校验和，并尽量在隔离环境做打包产物与覆盖安装冒烟。
5. 本地提交、打 `v0.3.1` tag、推送到 Gitee / GitHub，核对自动 Release 的产物。

**不做**

- 不实现新功能（多语言、通知增强、原生玻璃、Tauri、Rust 重写等）。
- 不改数据格式（store 仍为 v2），不做代码签名 / 自动更新。
- 不改写 0.2.3 → 0.3.0 的历史冒烟记录；不覆盖用户真实数据或真实安装目录。

## 3. 分阶段计划

### P0 基线核对（2026-12-25，已完成）

- [x] 确认本地 HEAD / 分支 / 工作树，并用 GitHub、Gitee API 确认远端 `master` 一致。
- [x] 确认最新 Release 为 v0.3.0、无 v0.3.1 tag / release；确认 CI 在基线上为绿。
- [x] 复现单测失败（`tasks.test.js:39`，实际 `2026-12-24`、期望 `2026-12-20`），确认 lint 通过。
- [x] 核对版本与文档中的旧状态。

验收：基线提交、失败用例、发版范围三项都有明确证据。**已满足。**

### P1 修复日期敏感单测（2026-12-25，已完成）

- [x] `app/test/tasks.test.js:39` 把 `liftDue(yesterday, '2026-12-20')` 改为固定过去日期 `liftDue('2026-12-19', '2026-12-20') === '2026-12-20'`，保留「未来日期不移、非法 today 回退真实今天」的既有断言。
- [x] 运行 `npm.cmd run lint` 与单测；需 31/31 通过，且不修改运行时代码。
- 环境说明：本会话沙箱会拦截 `node --test` 子进程管道（`spawn EPERM`）；若 `npm.cmd test` 出现该报错，改用 `node --test --test-isolation=none "test/*.test.js"` 取得真实用例结果，并在记录中注明这是执行环境限制。

验收：lint 通过、单测 31/31；改动仅测试文件。

结果：`git diff --numstat` 仅 `app/test/tasks.test.js` 1 行改动；`npm.cmd run lint` 退出码 0；`node --test --test-isolation=none "test/*.test.js"` 输出 `tests 31 / pass 31 / fail 0`，退出码 0。**通过。**

### P2 版本与文档同步（2026-12-25，已完成）

- [x] `app/package.json:4`、`app/package-lock.json` 顶层与 `packages[""].version` 改为 `0.3.1`。
- [x] `README.md`「当前状态」写清 v0.3.1 修复内容与真实发布状态（推送前写待发布/验证完成，确认发布后再写已发布）。
- [x] `app/README.md` 标题版本改为 v0.3.1；若正文有版本相关说明一并核对。
- [x] `docs/plan-due-dates.md`：更新状态行；把「边缘条 peek 粘滞兜底、main.js 拆分与 CI 自检留到后续」改为已落地；补一条 v0.3.1 收尾/发布记录并链接本计划。
- [x] 本计划逐阶段勾选并写执行记录；`docs/release-smoke.md` 只追加实际完成的验证。

验收：仓库内过时版本引用清零；文档中的发布状态与事实一致。

结果：版本号与「待发布」状态已同步；顺带把 `README.md` 中两处过时的本地构建目录 `app/release/` 改为实际输出目录 `app/dist/`（与 `.github/workflows/release.yml` 一致）。其余 `0.3.0` 文本均为历史记录或设计海报，不改写。

### P3 回归、打包与隔离冒烟（2026-12-25，本机可执行部分完成；覆盖安装 / 卸载实测未执行）

- [x] 重新运行 lint 与单测（版本号改动后）。
- [x] 运行 Electron 回归：SMOKE / SELFTEST / UITEST 全部通过；使用临时 `STICKY_DATA_DIR`，不碰真实 `%APPDATA%\StickyTodo`。
  - 若 `npm.cmd run test:e2e` 同样被沙箱管道限制，则用同参数直接启动 Electron 并把输出落到临时文件，逐项核对 `SMOKE_OK`、`SELFTEST_OK`、`UITEST_PASS` 与退出码；必要时再申请更宽权限重跑官方入口。
  - 记录测试前后真实 `%APPDATA%\StickyTodo` 的文件哈希（若目录存在）。
- [x] `npm.cmd run dist:nsis` 构建；确认输出 `sticky-todo-setup-0.3.1.exe` 存在、体积合理、文件版本为 0.3.1，计算 SHA-256。
- [x] 用打包后的可执行文件 + 隔离 `STICKY_DATA_DIR` 复核 SMOKE（可行时加 SELFTEST/UITEST）。
- [x] 覆盖安装冒烟：经检查本机已存在真实安装 **便签TODO 0.3.0**（HKLM 卸载项、开始菜单快捷方式 `便签TODO.lnk`、`C:\Program Files\sticky-todo`），执行安装/卸载会替换真实安装；按本计划前置条件**不执行**，记为未验证。
- [x] 评估「卸载器保留默认 AppData」：本轮**未实测**；`app/package.json` 中 `build.nsis.deleteAppDataOnUninstall=false` 只是配置证据。需在干净 Windows 用户/虚机，或用户明确同意升级本机安装后补测；本轮不写成已验证。

验收：lint / 单测 / Electron 回归全绿；安装包存在且元数据、哈希已记录；每项冒烟要么有实测记录，要么明确标注未验证及原因。

结果：

- 版本号改动后 `npm.cmd run lint` 退出码 0（`sticky-todo@0.3.1`）；`node --test --test-isolation=none "test/*.test.js"` 为 `tests 31 / pass 31 / fail 0`。
- 受限沙箱下官方 `npm.cmd run test:e2e` 在启动 Electron 前报 `spawn EPERM`，直接启动测试进程返回 `0x80000003`；获得完整权限后改跑官方入口。**首轮全量** smoke 通过后 selftest 输出 `SELFTEST_FAIL`，当时命令只保留了末 45 行，未留下具体失败项；随后 **14 次 selftest 连续通过（每次 53/53 PASS）**，其中 **3 次官方全量** `SMOKE_OK` + `SELFTEST_OK` + `UITEST_PASS` 退出码均为 0，该 `SELFTEST_FAIL` 未能复现，保留为未解释的偶发观察，不隐瞒也不据此宣称根因已修复。
- 真实 `%APPDATA%\StickyTodo` 在全部回归前后三个文件哈希一致（`tasks.json` 仍为 version 2、0 条待办 / 3 条归档，SHA-256 `5D79B720A3CA1EB477EBC65B62B21E5F2A9D686B1CD2B385479D1EC4845DB5B3`）；测试后无仓库路径的 Electron 残留进程。
- 构建退出码 0（65.3 s）：`app/dist/sticky-todo-setup-0.3.1.exe`，122,040,437 字节（约 116.4 MiB），FileVersion / ProductVersion 均为 `0.3.1`，未签名；SHA-256 `387b343a037542b9d5bc69d78c4d0b0f5edc7be2bf88bde2bc9e60686f2ea108`（与本地 `app/dist/SHA256SUMS.txt` 一致）。`dist/win-unpacked/便签TODO.exe` 文件版本 `0.3.1`，`resources/app.asar` 内 `package.json` 版本 `0.3.1`，含 `\dev\hooks.js` 与 `\main\store.js`。
- 打包后的 `dist/win-unpacked/便签TODO.exe` + 独立 `STICKY_DATA_DIR`：空目录启动输出 `SMOKE_OK tasks=0 readOnly=false` 并写出 v2 store；再以无 BOM 的 `version: 1` 夹具（2 条待办，其中 1 条缺 `due`；1 条归档）启动，输出 `SMOKE_OK tasks=2 readOnly=false`，写回 `version: 2`，缺失的 `due` 补为 `2026-12-25`，原有 `due` `2026-12-30` 与归档日期 `2026-12-01` 保留，设置 `theme=mint / glass=70` 保留，并生成 `backup-2026-12-25.json`。明细见 `docs/release-smoke.md`。
- 未在本机运行 0.3.1 安装器 / 卸载器（原因见上），也未运行打包版 SELFTEST / UITEST（避免触发打包态开机自启注册表写入）；这两项不在本轮已实测范围内。

### P4 提交、打 tag 与发布（2026-12-25，已完成）

- [x] 审阅 `git diff`，确认无测试产物、临时文件、真实用户数据入库。
- [x] 提交：测试修复单独一个提交；版本号、文档、本计划一个发版准备提交（可按实际拆得更细）。
- [x] 打 annotated tag `v0.3.1`；推送 `master` 与 tag 到 `origin`（Gitee）和 `github`；只做快进推送，不 force。
- [x] 网络：首次 GitHub 走仓库原配置的代理 `127.0.0.1:7897` 连接失败；改用本机当前系统代理 `127.0.0.1:17890`（仅改仓库本地配置）后推送成功，未绕过凭据。
- [x] 推送后核对 GitHub Actions Release run 与 Release 资产（exe、blockmap、SHA256SUMS.txt），确认版本为 0.3.1、tag 指向发版提交。
- [x] 发布确认后，把结果写回本计划与相关文档（新建一个文档提交并推送到两远端）；工作树保持干净。

验收：两远端 `master` 一致并包含记录提交；`v0.3.1` tag 与 Release 存在且资产齐全；CI 成功；或阻塞原因如实记录。

执行结果：

- 提交：`753e353` `test: 固定 liftDue 的日期断言`（仅 `app/test/tasks.test.js` 1 行）；`e83aa37` `chore(release): 准备 v0.3.1 并记录验证结果`（7 个文件：版本号、README / app README / plan-due-dates / release-smoke、本计划）。提交前 `git status` 无构建产物、临时文件或真实用户数据。
- Tag：annotated `v0.3.1`，tag object `6365b28df4376c5292e2e153e78ced4c2b972697`，message `v0.3.1 稳定性与可访问性修复`，剥离后指向 `e83aa37e9ff9e2cf664328880d81799c26c635bf`。
- 推送（2026-12-25 01:15 左右）：`github`（GitHub）与 `origin`（Gitee）的 `master` 均为 `e83aa37`，`v0.3.1` tag object 均为 `6365b28`，均为快进推送、无 force。首次 `git ls-remote` 发现仓库本地配置 `http.https://github.com.proxy=http://127.0.0.1:7897` 不通（GitHub API 仍可读且指向 `f3fad5d`）；本机系统代理为 `127.0.0.1:17890`（mihomo 在运行），把仓库本地同名配置改为 `17890` 后 `ls-remote`、dry-run 与正式推送均成功。未修改用户的全局 git 配置，未绕过凭据。
- GitHub Actions：Release run [51632512949](https://github.com/Lsir10110/TODOS/actions/runs/51632512949)（windows-installer，`e83aa37` / `v0.3.1`）**success**，lint、单测、Electron 回归、NSIS 构建、校验和与发布 Release 步骤全部 success；CI run [51632513123](https://github.com/Lsir10110/TODOS/actions/runs/51632513123)（lint-and-test + package-windows）**success**。Release 创建时间 2026-12-25 01:15:03、发布时间 01:18:13（Asia/Shanghai），非 draft、非 prerelease。
- Release 资产（3 个，状态均为 uploaded）：`sticky-todo-setup-0.3.1.exe` 122,040,491 字节，SHA-256 `3b0ce1c286754d746659c20c5cc33dea272298167c41cb28772b14b29bc981ea`；`sticky-todo-setup-0.3.1.exe.blockmap` 129,151 字节，SHA-256 `68c08a753265d0521f5de6436997f52c11256fe911bc27554424b1c2035c4b17`；`SHA256SUMS.txt` 95 字节（SHA-256 `8ba7977358c2ce40644455ebc6c80b32317d2239b2c335d3a7c18da7fe087524`）。已下载三个资产核对：远端 exe 的 FileVersion / ProductVersion 均为 `0.3.1`，实际 SHA-256 与 `SHA256SUMS.txt` 一致（也等于 GitHub API 的 asset digest）。
- CI 产出的 exe 与本地独立构建的哈希 / 字节数不同（本地 122,040,437 字节、`387b343a...`；Release 122,040,491 字节、`3b0ce1c2...`），属两次独立构建；v0.3.1 发布资产以 Release 及其 `SHA256SUMS.txt` 为准。
- 已知未验证项：本机未执行 0.2.3 / 0.3.0 → v0.3.1 真实覆盖安装与卸载器实测（原因见 P3），也未用 Release 资产重新运行安装器；该遗留项已如实写在 README、本计划与 `release-smoke.md`，不宣称已验证，后续需在干净环境或经用户同意后补测。
- 文档回写：README、app README、plan-due-dates、release-smoke 与本计划已更新为已发布；记录作为单独文档提交推送两远端，最终工作树干净。

## 4. 风险与回滚

- **测试改动风险**：仅改测试输入，不改 `liftDue` 逻辑；如断言失败，恢复原测试并重新分析语义，不带病发版。
- **数据风险**：存储 schema 不变；所有回归/冒烟用独立 `STICKY_DATA_DIR`。安装测试避开代码工作区和真实 AppData。
- **桌面干扰**：Electron 回归会短暂弹窗；逐项串行执行，结束后确认无残留测试进程。
- **环境限制**：沙箱管道限制属于本会话执行环境问题，不是产品缺陷；最终以官方入口或等价的直接启动证据为准并注明。
- **远端发布风险**：tag 推送会触发真实 Release。构建失败时先定位；尚未形成 Release 的 tag 可在确认后删除重打，已发布 Release 不擅自覆盖。推送失败不伪造发布状态。
- **未验证项风险**：本轮因本机已有真实安装，覆盖安装与卸载保留 AppData 未实测；已按已知未验证项如实记录在 README、本计划与 `release-smoke.md`，不宣称已验证，后续需在干净环境补测。

## 5. 验收清单

- [x] 单测 31/31、lint 通过
- [x] Electron SMOKE / SELFTEST / UITEST 通过
- [x] NSIS 安装包构建成功且元数据 / SHA-256 已记录
- [x] 隔离冒烟结果已记录（未做的标明原因）
- [x] 版本号与文档状态一致
- [x] 发版提交与 `v0.3.1` tag 已推送两远端
- [x] GitHub Release 资产核对完成
- [x] 两远端 `master` 一致，工作树干净

## 6. 执行记录

- 2026-12-25 00:57：创建本计划，P0 完成；P1 修复 `app/test/tasks.test.js:39`，lint 与单测 31/31 通过；升级版本号并同步 README / app README / `plan-due-dates.md`。
- 2026-12-25 00:59–01:01：受限沙箱下官方 e2e 报 `spawn EPERM`，直接启动 Electron 返回 `0x80000003`；取得完整权限后运行官方入口，首轮出现一次未复现的 `SELFTEST_FAIL`（仅保留末 45 行，失败项未知）。
- 2026-12-25 01:02–01:07：连续 14 次 selftest（53/53）与 3 次官方全量通过；核对真实 AppData 哈希前后一致、无仓库 Electron 残留进程。
- 2026-12-25 01:08–01:11：NSIS 构建成功并校验版本 / 哈希 / asar；打包版空数据启动与 v1→v2 迁移冒烟通过；因本机已有真实 0.3.0 安装，未执行覆盖安装 / 卸载实测，已记入 `release-smoke.md`。
- 2026-12-25 01:15–01:18：提交 `753e353`（测试修复）、`e83aa37`（发版准备）；打 annotated tag `v0.3.1`（`6365b28` → `e83aa37`）并推送到 GitHub / Gitee；Release run 51632512949 与 CI run 51632513123 均成功；核对 Release 3 个资产并下载校验（exe 版本 0.3.1、SHA-256 与 `SHA256SUMS.txt` 一致）。
- 2026-12-25 01:20：README / app README / `plan-due-dates.md` / `release-smoke.md` 与本计划更新为已发布；新建文档记录提交并推送两远端，v0.3.1 收尾完成。
