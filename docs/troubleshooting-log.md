# AllNota 故障与排查记录（Troubleshooting Log）

> **作用**：记录开发与跨设备使用中遇到的真实故障、根因定位与修复方案，配合本机 `logs/*.jsonl`（运行态脱敏日志）与 `node src/doctor.js` 快速复盘。
>
> **编号与 Commit 关联规范（自 `TS-005` 起统一执行）**：
> 1. 每次故障排查分配递增编号 `TS-XXX`（新记录置顶）。
> 2. 提交修复代码时，Commit Message 必须带上编号后缀：`fix(<scope>): <summary> [TS-XXX]`，通过 `git log --grep="TS-XXX"` 即可在单次提交内实现代码与排查档案双向精确绑定。
> 3. 下一次提交时，可顺手将上一条的真实短 Commit Hash 回填至文档中。

---

## TS-005 · 2026-12-28 · 点击设置页「📂 选择...」目录按钮无弹窗可见，再次点击报 `409 PICKER_BUSY`

- **排查编号**：`TS-005`
- **关联分支**：`fix/TS-005-folder-picker-foreground`
- **现象**：在设置弹窗中点击 `workspaceRoot` 等字段的「📂 选择...」按钮后，屏幕上未见文件夹选择窗口弹出；再次点击时日志记录 `POST /api/pick-directory` 返回 `409 PICKER_BUSY`（“当前已有一个文件夹选择窗口处于打开状态”）。
- **排查过程**：
  1. 检查 `logs/web-20261228.jsonl`，确认首次 `POST /api/pick-directory` 持续挂起未返回，后续点击全部命中并发锁 `409 PICKER_BUSY`。
  2. 检查运行进程，发现 `server.js` 拉起的 `powershell.exe -NoProfile -NonInteractive -STA -EncodedCommand ...` 仍在运行。
  3. 通过 Win32 `EnumWindows` / `GetWindowLong` 枚举该子进程顶层窗口，发现对话框 `#32770` 实际已创建且 `Visible=True`，但：
     - Z-order 位于第 15 层，被浏览器等窗口完全遮挡；
     - 对话框与隐形 WinForms Owner 的 `WS_EX_TOPMOST` 均为 `False`；
     - 因 Owner 设置了 `ShowInTaskbar = false` 且 `Location = (-32000, -32000)`，对话框在任务栏完全隐身且坐标被夹紧贴死左上角 `(0, 0)`。
- **根本原因**：
  1. **后台无窗口进程的前台锁 + 隐形 Owner 副作用**：`server.js` 与 `powershell.exe` 均以 `windowsHide: true` 在后台运行，受 Windows Foreground Lock 限制；通过 `ShowInTaskbar = false` 的离屏 WinForms 窗口作为 `IFileOpenDialog.Show(ownerHwnd)` 父窗口时，`TopMost` 未传递到模态对话框且剥夺了任务栏按钮，导致窗口静默沉在浏览器后方无法被发现。
  2. **缺少已有弹窗唤醒兜底**：重复点击触发 `409 PICKER_BUSY` 时仅返回错误提示，未尝试将已打开的弹窗重新拉回前台。
- **修复方案**（`src/services/launcher.js`）：
  1. 移除离屏隐形 WinForms Owner，改为 `IFileOpenDialog.Show(IntPtr.Zero)`（及降级 `FolderBrowserDialog.ShowDialog()`），保留对话框天然的任务栏与 Alt+Tab 可见性。
  2. 在 `AllNotaNative.FolderPicker` 中通过同 STA 线程 Win32 `SetTimer` 在 `#32770` 对话框出现瞬间执行 `SetWindowPos(HWND_TOPMOST)` + 居中至点击前前台窗口所在显示器工作区 + `AttachThreadInput` / `BringWindowToTop` / `SetForegroundWindow`，突破后台进程前台锁。
  3. 在 `launcher.js` 中记录活跃目录选择子进程 `activePickerPid`，当重复点击命中 `409 PICKER_BUSY` 时异步触发 `ALLNOTA_PICKER_FOCUS_PID` 将已有弹窗恢复并重新置顶到前台；同时保持脚本静态精简（UTF-16LE Base64 长度约 20.9KB，远低于 Windows `CreateProcess` 32KB 命令行上限，避免 `ENAMETOOLONG`）。
  4. `tests/local-paths.test.js` 补充 `EncodedCommand` 长度护栏、`ALLNOTA_PICKER_FOCUS_PID` 真机编译校验与 `PICKER_BUSY` 自动唤醒单测；真机实测确认弹窗 `FG=True`、`TopMost=True`、`Owner=0` 且居中于屏幕。

---

## TS-004 · 2026-12-24 · 日志、文件名与同步提交时间默认输出 UTC 零时区（非北京时间 `+08:00`）

- **排查编号**：`TS-004`
- **关联 Commit**：初始发布版
- **现象**：查看 `logs/*.jsonl` 时发现每行 `"ts"` 显示形如 `2026-12-24T13:41:55.049Z`，比实际北京时间（`21:41`）慢 8 小时。
- **全库排查发现的 5 处影响点**：
  1. `src/services/logger.js`：日志文件名按本机时间切天，但行内 `ts` 用 `Date.prototype.toISOString()` 强制输出 UTC `Z`，不仅阅读反直觉，且在北京时间 `00:00~07:59` 会出现“文件名是今天、行内日期还是昨天”的跨零点错位。
  2. `src/services/git-scanner.js`：`syncAllNotaData` 生成 Git commit 信息时直接执行了 `new Date().toISOString().slice(0, 16)` 且截掉了 `Z`，导致提交说明里的时间比北京时间慢 8 小时（与 `scripts/sync-data.ps1` 本地时间不一致）。
  3. `src/services/store.js`：`generateRecordId()` 使用 `getUTC*` 生成文件名（小时数慢 8 小时）。
  4. `handoff-service.js` / `record-service.js` / `academic-tree.js` / `server.js` / `doctor.js`：所有 `createdAt`、`updatedAt`、`scannedAt`、`mtime`、`timestamp` 字段均使用 `.toISOString()` 输出 UTC。
  5. `src/public/js/api.js`：DDL 倒计时 `new Date(`${dateKey}T23:59:59`)` 未显式附带 `+08:00` 偏移。
- **修复方案**：
  1. 新增零依赖时间工具 `src/services/time.js`，基于固定 `UTC+8` 偏移统一输出标准 ISO-8601 东八区格式（如 `2026-12-24T22:04:15.123+08:00`，既保持 `Date.parse()` 无损解析，也不受单机系统时区配置偏差影响）。
  2. 日志按天分片、数据记录文件名（`YYYYMMDD-HHmmss_<machine>_<6hex>.json`）、`data/` 同步 commit 说明以及前端显示/DDL 截止计算全部显式锁定 `Asia/Shanghai`（`+08:00`）。

---

## TS-003 · 2026-12-24 · `start.bat` 双击闪退未自动拉起 Web 服务

- **排查编号**：`TS-003`
- **关联 Commit**：初始发布版
- **现象**：双击 `start.bat` 后未自动启动 `127.0.0.1:4390` 本地服务，且 `logs/` 下没有产生任何 `web-*.jsonl` 或启动报错日志。
- **排查过程**：
  1. 检查 `logs/` 仅见 `mcp-*.jsonl`（MCP 进程已正常拉起），确认 `src/server.js` 从未进入初始化阶段。
  2. 在 `cmd.exe` 下单步执行 `start.bat` 中的 `for /f (...)` 语句，复现退出码 `1`。
- **根本原因**：
  1. **Windows 批处理括号闭合语法冲突**：原 `start.bat` 在 `for /f "usebackq delims=" %%P in (\`node -e "...JSON.parse(...)..."\`)` 中内嵌了包含右括号 `)` 的 JS 代码，`cmd.exe` 解析器将第一个 `)` 误判为 `for /f (...)` 块的闭合括号，直接语法报错退出。
  2. **编码与无日志盲区**：`.bat` 中混入 UTF-8 中文在默认 GBK（CP936）代码页下存在换行粘连风险；且启动器未接入 `logger.js`，导致批处理闪退时 `logs/` 无迹可寻。
- **修复方案**：
  1. 将端口探测、5 秒超时非阻塞 `git pull`、后台无窗口静默守护拉起（`detached + windowsHide`）及浏览器唤起逻辑全部移入纯 Node 脚本 `src/launcher-cli.js`。
  2. `start.bat` 精简为 6 行纯 ASCII（CRLF 换行）脚本，彻底规避 `cmd.exe` 语法与编码陷阱。
  3. `src/launcher-cli.js` 与 `src/doctor.js` 均接入 `logs/` JSONL 日志（`launcher-YYYYMMDD.jsonl`、`doctor-YYYYMMDD.jsonl`），并将 `server.js` 启动期 `stderr` 重定向到 `logs/server-boot.log`，超时时自动截取尾部错误写入日志。

---

## TS-002 · 2026-12-24 · 本地未绑定上游分支触发误报 `warn` 日志

- **排查编号**：`TS-002`
- **关联 Commit**：初始发布版
- **现象**：某纳管仓库处于尚未 `push -u` 绑定远端上游的本地特性分支，导致 `git rev-list --left-right --count @{u}...HEAD` 返回退出码 `128`，在 `logs/web-*.jsonl` 中产生了一条 `git_cmd_failed` 的 `warn` 记录。
- **修复方案**：在 `src/services/git-scanner.js` 中对“探测是否存在上游分支”及 `git diff --cached --quiet` 这类预期可能非 0 退出的探测命令开启 `silentOnFailure: true`（降为 `debug` 级），保证 `warn/error` 日志零噪音。

---

## TS-001 · 2026-12-24 · 首次自检发现空 `mcp_config.json` 解析报错与 `4310` 端口占用

- **排查编号**：`TS-001`
- **关联 Commit**：初始发布版
- **现象**：首次运行 `node src/doctor.js` 与 `scripts/setup-mcp.ps1 -WhatIf` 时报 `Unexpected end of JSON input` / `InvokeMethodOnNull`，同时提示默认端口 `4310` 已被本机其他进程占用。
- **根本原因**：本机 `~/.gemini/config/mcp_config.json` 虽存在但为 `0` 字节空文件，`JSON.parse("")` 与 `$Raw.Trim()` 未做空内容判空。
- **修复方案**：
  1. `src/doctor.js` 与 `scripts/setup-mcp.ps1` 增加空文件判空分支，空文件视作尚未注册并安全初始化为对象。
  2. 默认端口由 `4310` 调整为空闲的 `4390`。
