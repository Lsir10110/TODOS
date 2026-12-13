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

## 注意

- 不要把测试安装目录放在代码工作区：文件扫描会锁住 `resources/app.asar`，NSIS 卸载旧版会报 `Failed to uninstall old application files. Please try running the installer again.: 2`。
- 从带 `ELECTRON_RUN_AS_NODE=1` 的终端启动已打包应用时，先清掉该变量，否则应用会以 Node 模式退出。
- 测试用的 `tasks.json` 用无 BOM 的 UTF-8；带 BOM 会被当成损坏文件，备份成 `tasks.json.corrupt-*` 后以空列表启动。
