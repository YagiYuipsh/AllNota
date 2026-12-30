# AllNota AGENTS.md

## Scope

本目录负责个人中枢工作台 `AllNota`（本地 Web 看板 + 内置 Stdio MCP Server），包含跨会话/跨设备交接记录、DDL 雷达、Idea Inbox、学习资料目录懒加载展开器与多仓 Git 同步中心。

## Required reading

- 项目概览与命令：`README.md`
- 系统架构与模块拓扑：`docs/architecture.md`
- 功能演进档案（`DEV-XXX`）：`docs/dev-log.md`
- 历史故障与排障档案（`TS-XXX`）：`docs/troubleshooting-log.md`

## Architecture & safety rules

- **代码与个人数据彻底解耦**：`data/` 已加入 `.gitignore` 不入 Git（仓库仅保留 `data.example/` 模板）；个人交接、DDL、Inbox 与项目状态通过 `machine.local.json` 的 `dataDir` 指向本机或 **Google Drive 桌面版同步目录**实现双机无感自动同步。
- **零外部依赖**：仅使用 Node.js（>= 20）原生模块（包括 `node:test` 单元测试），不引入第三方 `node_modules` 以保证双机零配置启动。
- **时区规范**：所有日志时间戳、按天日志文件名、记录文件名、JSON 时间字段及同步提交说明统一使用 `src/services/time.js` 输出东八区北京时间（`+08:00`），禁止裸调 `toISOString()` 或 `getUTC*()` 生成面向用户/日志的时间。
- **本地安全防线**：
  - HTTP 服务仅绑定 `127.0.0.1`；所有写操作/唤起接口必须经过 `Host`、`Origin` 与 `X-AllNota-Token` 校验；所有响应保持 `Cache-Control: no-store`。
  - 本地唤起坚持 Explorer-only：目录直接打开，文件一律强制走 `explorer.exe /select,` 高亮选中，严禁直接执行 `.exe`/`.bat`/`.lnk`；`.bat` 启动脚本必须保持纯 ASCII + CRLF，复杂逻辑放在 `src/launcher-cli.js`。
  - MCP 进程严禁向 `stdout` 输出任何非 JSON-RPC 文本（日志一律走 `logger.js` 与 `stderr`），且日志必须经过 `sanitizeMeta` 脱敏（禁止记录正文与 Token）。
- **同步白名单边界**：所有纳管代码仓（含 `AllNota` 自身）提供状态扫描、手动 `fetch`、安全 `pull --ff-only`，以及**仅限 Web 看板人工二次确认的已提交代码按序快进 `push`**（只推已 Commit 的 `HEAD`，不处理未提交脏文件且有脏数据时必须显著黄标提醒；严禁任何自动 `add/commit`、严禁 `--force` 强推、严禁向 MCP 暴露写 Git 工具）；个人数据（`dataDir`）由云盘（如 Google Drive）自动同步，绝不与代码混入同一 Git 提交。

## Branch, `DEV-XXX` / `TS-XXX` & merge workflow（强制执行）

所有针对 `AllNota` 代码/配置结构的开发与修复（日常只写 `data/` 的工作台数据同步除外），统一执行 **「代号登记 → 独立分支 → 关联提交 → `--no-ff` 合并回 `main`」** 流程：

1. **代号分类与建分支**：
   - **功能迭代 / 优化（`DEV-XXX`）**：在 `docs/dev-log.md` 顶部分配递增代号（如 `DEV-001`），切出分支 `feat/DEV-XXX-<short-slug>`。
   - **故障排查 / Bug 修复（`TS-XXX`）**：在 `docs/troubleshooting-log.md` 顶部分配递增代号（如 `TS-005`），记录现象、根因与方案，切出分支 `fix/TS-XXX-<short-slug>`（运行态排障同步检查 `logs/*.jsonl` 与 `node src/doctor.js`）。
   - **同代号已合并后的二次补充 / 修补**：若某代号已合并回 `main`，后续针对同一代号追加改动或补丁时，必须使用带轮次后缀的新分支名（如 `feat/DEV-007-r2-<short-slug>`、`fix/TS-005-r2-<short-slug>`）与首次分支明确区分，切勿复用首次同名分支，并在文档对应代号下同步补充说明。
2. **验证与关联 Commit**（先给出建议，经用户确认后执行提交）：
   - 运行 `node --test tests`（或 `npm test`）确认全部单测通过。
   - Commit Message 必须携带代号后缀：
     - 功能：`feat(<scope>): <summary> [DEV-XXX]`
     - 修复：`fix(<scope>): <summary> [TS-XXX]`
3. **`--no-ff` 合并回 `main` 并清理临时分支**：
   - 使用 `--no-ff` 合并以在 Git 历史中保留清晰的分支拓扑，合并完成后切回 `main`：
     ```powershell
     git checkout main
     git merge --no-ff <branch-name> -m "merge: <branch-name> [<DEV-XXX or TS-XXX>]"
     git branch -d <branch-name>
     ```
4. 若修改了服务端代码且后台 `127.0.0.1:4390` 正在运行，需平滑重启后台服务使新代码生效。
