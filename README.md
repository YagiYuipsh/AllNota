# AllNota

> 个人多任务中枢工作台（零依赖 Node.js Web + 内置 Stdio MCP Server）。
>
> **代码与数据彻底解耦**：个人交接、DDL、Inbox 等高频变动数据不再入 Git（仓库仅保留 `data.example/` 模板），而是通过 `machine.local.json` 中的 `dataDir` 指向 **Google Drive 桌面版同步文件夹**实现双机实时无感同步。

## 核心能力

- **人机同源**：Web 看板（默认 `http://127.0.0.1:4390`，支持白天/黑夜模式切换与一键安装为 PWA）与内置 Stdio MCP Server（9 个工具 + `initialize.instructions` 协议内嵌契约 + 跨 Agent 标准 `skills/allnota/SKILL.md`）共用同一套 `src/services/*` 与同一个 `dataDir`。
- **一记录一文件 + 云盘友好原子写入**：`<dataDir>/projects/<projectId>/{handoffs,deadlines,inbox}/` 与 `_unsorted/inbox/` 下每条记录独立存为北京时间 `YYYYMMDD-HHMMSS_<machine>_<6hex>.json`（东八区 `+08:00`），附带 `EPERM/EBUSY` 指数退避重试，天然防云盘文件锁与双机撞名冲突。
- **隐私布尔隔离**：`isPrivate: true` 的个人板块默认在 MCP 与网页折叠隐藏；只有明确确认进入隐私会话后才展开详情。
- **项目 `active / paused` 免打扰开关**：设为 `paused` 后自动静默该项目的 Git 提醒、一键拉取与全局 DDL 提醒（与文件夹物理位置无关）。
- **DDL 精准名称查重 + 重复布尔开关**：同项目/课程同名同日硬拦截；同名异日或标题包含弹出确认小窗（支持一键改期或勾选 `ackDuplicate`）。
- **学习目录按层懒加载**：按 `学期（倒序）→ 课程 → 模块胶囊` 展开本机 `Academic` 目录，点击文件强制走 `explorer.exe /select,` 安全高亮定位，绝不直接执行脚本/程序。
- **两地代码仓同步中心**：对 `AllNota` 及其他纳管活跃代码仓提供 30s 缓存状态扫描、手动 `fetch`、安全 `pull --ff-only`、受控快进 `push`（单卡片确认 + 多选勾选按固定优先级串行推送已提交 Commit，含脏数据显著黄标提醒与失败归因回执，不对 MCP 暴露）、“有新提交未交接”黄标提醒与一键打开资源管理器。

## 文档边界约定

- **AllNota Handoff**：短期会话交接上下文（刚做完什么、关键决策、下一步，≤15 行）。
- **各项目 `STATUS.md` / `PLAN.md`**：长期项目架构与阶段里程碑（日常交接不改写其他项目仓库）。

## 运行环境要求

- **操作系统**：Windows 10 / 11（`start.bat`、`explorer.exe /select,` 安全定位、原生 `IFileOpenDialog` 目录选择器及 `scripts/*.ps1` 部署脚本均面向 Windows 原生环境）
- **Node.js**：`>= 20.0.0`（100% 原生模块实现，无需 `npm install` 安装任何第三方依赖）
- **Git**：已加入系统 `PATH`（供多仓状态扫描、安全快进拉取与受控推送调用）
- **跨设备同步（可选）**：Google Drive 桌面版（或其他支持本地离线文件夹挂载的云盘，用于同步 `dataDir`）

## 快速命令（零 `npm install`）

```powershell
# 1. 双击 start.bat 或命令行启动 Web 工作台（自动防重复启动）
.\start.bat
# 或直接在前台运行：
node src/server.js

# 2. 运行自检（排查路径、Node 版本、MCP 配置、数据目录可写性、端口）
node src/doctor.js

# 3. 运行全套零依赖单元测试（或直接运行 npm test）
node --test tests

# 4. 将本机 AllNota MCP 注册到 ~/.gemini/config/mcp_config.json，并同步跨 Agent Skill
powershell -ExecutionPolicy Bypass -File scripts/setup-mcp.ps1

# 5. 仅同步跨 Agent Skill（默认同步 Antigravity，并自动探测本机已有的 Claude Code / Codex / .agents 目录）
powershell -ExecutionPolicy Bypass -File scripts/setup-skill.ps1
```

## Google Drive 双机同步配置指南

### 第一台电脑（例如台式机 `DesktopPC`）

1. 在 Google Drive 桌面版的「我的云端硬盘」根目录新建一个专用纯英文文件夹，推荐命名为 `AllNota-Data`（例如 `G:\我的云端硬盘\AllNota-Data` 或 `G:\My Drive\AllNota-Data`）。
2. 在资源管理器中右键该 `AllNota-Data` 文件夹 → **离线访问 → 可离线使用（Available offline）**，确保断网也能毫秒级本地读写。
3. 打开 AllNota 网页 → 点击右上角 **「⚙ 设置」**：
   - `本机标识名`：`DesktopPC`
   - `工作台数据目录 (dataDir)`：填入刚才建好的文件夹路径（如 `G:\我的云端硬盘\AllNota-Data`）
   - 点击 **保存本机配置** —— AllNota 检测到目标目录为空，会**自动把当前本地 `data/` 里已有的数据迁移进去**并立即热切换，无需重启。

### 第二台电脑（例如笔记本 `LaptopPC`）

1. 安装并登录同一个 Google 账号的 Google Drive 桌面版，等云端出现 `AllNota-Data` 文件夹后，同样右键勾选 **离线访问 → 可离线使用（Available offline）**。
2. 拉取本代码仓库（确保已安装 Node.js >= 20），运行 `scripts/setup-mcp.ps1` 注册全局 MCP。
3. 双击 `start.bat` 启动工作台 → 点击右上角 **「⚙ 设置」**：
   - `本机标识名`：填 `LaptopPC`（注意与第一台不同，方便区分交接来源）
   - `工作台数据目录 (dataDir)`：填入这台电脑上对应的 `AllNota-Data` 路径（盘符或“我的云端硬盘 / My Drive”中英文名称按这台电脑实际情况填）
   - `学习资料根目录 (academicRoot)`：填这台电脑的学习资料根目录路径
   - 点击 **保存本机配置** —— AllNota 检测到目录里已有同步下来的 `workspace.json`，会**直接接入复用，绝不覆盖已有数据**。

## 开源协议

本项目采用 [GNU Affero General Public License v3.0 (AGPL-3.0)](./LICENSE) 协议开源。
