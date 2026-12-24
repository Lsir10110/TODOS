# 发布升级冒烟

每次发版前在干净的 Windows 用户或虚机上跑一遍。目标是确认：新版能覆盖安装旧版，旧版 `tasks.json` 能被新版读回并迁移，安装/卸载不碰用户数据。

## 步骤

1. 安装上一版安装包，启动应用，创建 2 条待办（至少 1 条带截止日期）和 1 条归档；记下 `%APPDATA%\StickyTodo\tasks.json` 的内容。
2. 从托盘完全退出应用，在任务管理器确认没有 `便签TODO.exe`。
3. 安装新版安装包，确认安装完成且程序版本已变。
4. 启动新版，确认任务、归档、设置都在；`tasks.json` 的 `version` 升到当前版本，旧任务的 `due` 已补齐。
5. 卸载新版，确认 `%APPDATA%\StickyTodo\tasks.json` 仍在。

## 本次记录（2026-12-13）

- 0.2.3 → 0.3.0 覆盖安装：退出码 0，安装后文件版本 0.3.0。
- 用独立 `STICKY_DATA_DIR` 启动 0.3.0，读入 `version: 1` 的 store 后写回 `version: 2`，2 条任务保留，缺失的 `due` 补为当天。
- 测试前后真实 `%APPDATA%\StickyTodo` 的文件哈希一致，安装/卸载未触碰真实数据。
- 未在本机验证「卸载器保留默认 AppData」这一条，发版前在干净环境补一次。

## 本次记录（2026-12-25，v0.3.1 已发布）

- `npm.cmd run dist:nsis` 构建成功：`app/dist/sticky-todo-setup-0.3.1.exe`，122,040,437 字节，FileVersion / ProductVersion 均为 0.3.1（未签名）；SHA-256 `387b343a037542b9d5bc69d78c4d0b0f5edc7be2bf88bde2bc9e60686f2ea108`。解包后的 `dist/win-unpacked/resources/app.asar` 内版本为 0.3.1。
- 打包后的 `app/dist/win-unpacked/便签TODO.exe` 用独立 `STICKY_DATA_DIR` 跑 `STICKY_SMOKE=1`：空目录输出 `SMOKE_OK tasks=0 readOnly=false`，写出 `version: 2` 的 store。
- 同一打包程序读入无 BOM 的 `version: 1` store（2 条待办，其中 1 条缺 `due`；1 条归档）：输出 `SMOKE_OK tasks=2 readOnly=false`，写回 `version: 2`；缺失的 `due` 补为 `2026-12-25`，原有 `due` 2026-12-30 与归档日期 2026-12-01 保留，`theme=mint` / `glass=70` 保留，生成 `backup-2026-12-25.json`。
- 测试前后真实 `%APPDATA%\StickyTodo` 的三个文件哈希一致（`tasks.json` 仍为 version 2、0 条待办 / 3 条归档）。
- **未执行** 0.2.3 / 0.3.0 → 0.3.1 的真实覆盖安装与卸载器实测：本机已安装 v0.3.0（HKLM 卸载项、开始菜单快捷方式 `便签TODO.lnk`、`C:\Program Files\sticky-todo`），运行安装器会替换真实安装。`build.nsis.deleteAppDataOnUninstall=false` 只是配置证据，不等于卸载器实测；「卸载器保留默认 AppData」仍需在干净 Windows 用户/虚机或用户明确同意后补测。
- 发布核对（2026-12-25）：tag `v0.3.1` 指向发版提交 `e83aa37` 并推送到 Gitee / GitHub；GitHub Release workflow run `51632512949`（windows-installer）与 CI run `51632513123` 均成功。Release 资产 3 个：`sticky-todo-setup-0.3.1.exe` 122,040,491 字节，SHA-256 `3b0ce1c286754d746659c20c5cc33dea272298167c41cb28772b14b29bc981ea`；`sticky-todo-setup-0.3.1.exe.blockmap` 129,151 字节；`SHA256SUMS.txt` 95 字节。已下载 Release 资产核对：exe 的 FileVersion / ProductVersion 均为 0.3.1，实际 SHA-256 与 `SHA256SUMS.txt` 一致（也等于 GitHub API 的 asset digest）。CI 产出的 exe 是独立构建，字节数（122,040,491）与本地构建（122,040,437，SHA-256 `387b...`）不同；以 Release 资产及其 `SHA256SUMS.txt` 为准。本次只核对了已发布安装包的版本与校验和，**未用 Release 资产重新执行安装/卸载**。

## 注意

- 不要把测试安装目录放在代码工作区：文件扫描会锁住 `resources/app.asar`，NSIS 卸载旧版会报 `Failed to uninstall old application files. Please try running the installer again.: 2`。
- 从带 `ELECTRON_RUN_AS_NODE=1` 的终端启动已打包应用时，先清掉该变量，否则应用会以 Node 模式退出。
- 测试用的 `tasks.json` 仍建议用无 BOM 的 UTF-8；主存储和导入现在都能容忍 BOM，但旧版本看到 BOM 仍会当损坏文件。
