# AllNota 系统架构与模块拓扑

> **定位**：个人多任务中枢工作台（零外部依赖 Node.js >= 20 原生实现）。  
> **核心设计哲学**：**人机同源**（本地 Web 看板与 Stdio MCP Server 共享同一套领域服务与数据目录）、**代码与数据彻底解耦**（代码走 Git，高频个人数据走外部云盘目录一记录一文件同步）、**零构建前端**（原生 ES Modules + 双主题 CSS 变量）与**纵深本地安全边界**。

---

## 1. 系统全景架构图（人机同源 & 双轨同步）

`AllNota` 通过四类本地进程入口接入，核心业务全部收拢至 `src/services/*`，底层存储严格划分为**本机私有配置**、**云盘同步个人数据**与**本机代码仓 / 学习资料目录**三大解耦区域：

```mermaid
flowchart TB
  subgraph Clients["交互终端与调用方"]
    Browser["浏览器 / 桌面 PWA (http://127.0.0.1:4390)"]
    Agent["AI Agent 客户端 (Stdio JSON-RPC 2.0)"]
    UserCLI["桌面启动与运维 (start.bat / PowerShell)"]
  end

  subgraph EntryProcesses["进程入口层 (零第三方依赖 Node.js >= 20)"]
    LauncherCLI["启动器 src/launcher-cli.js (探活防重 + 5s 非阻塞自更新 + 后台守护)"]
    WebServer["Web 服务 src/server.js (静态无缓存分发 + Session Token 注入 + REST API)"]
    McpServer["MCP 服务 src/mcp-server.js (9 个动态工具 + initialize.instructions + stdout 纯净通道)"]
    DoctorCLI["自检工具 src/doctor.js (11 项环境 / MCP / Skill / 数据完整性 / 端口 / 日志诊断)"]
  end

  subgraph CoreServices["共享核心服务层 (src/services/*)"]
    direction TB
    subgraph GuardLayer["基础底座与安全防线"]
      ConfigSvc["config.js (上下文热刷新 / 项目 CRUD / 路径映射)"]
      ValidatorSvc["validator.js (Schema 校验 / 严格公历日期 / 路径边界)"]
      SecuritySvc["security.js (Host / Origin / Token / realpath 防软链逃逸)"]
      StoreSvc["store.js (一记录一文件 / EPERM 退避原子写)"]
      InfraSvc["time.js (东八区 +08:00) & logger.js (JSONL 脱敏日志)"]
    end

    subgraph DomainLayer["领域业务服务"]
      HandoffSvc["handoff-service.js (全局总览 / 60s 幂等交接 / 隐私折叠)"]
      RecordSvc["record-service.js (DDL 精准名称查重 / Inbox 录入与跨项目转正)"]
      AcademicSvc["academic-tree.js (学期倒序 / 课程与模块两级按需懒加载)"]
      GitSvc["git-scanner.js & git-meta.js (30s 缓存扫描 / fetch / pull --ff-only / Web 受控按序 push)"]
      NativeLauncher["launcher.js (Explorer-only 安全定位 / IFileOpenDialog 目录选择)"]
    end
  end

  subgraph Storage["解耦存储与本机文件系统边界"]
    LocalMachine["本机专属层 (不入 Git / 不同步): machine.local.json + logs/*.jsonl"]
    CloudData["个人数据同步层 (dataDir -> Google Drive): workspace.json + academic-meta.json + projects/*"]
    LocalDisk["本机物理目录层: workspaceRoot + projectOverrides 自定义路径 + academicRoot"]
  end

  UserCLI --> LauncherCLI
  UserCLI --> DoctorCLI
  LauncherCLI -. "后台拉起 / 浏览器打开" .-> WebServer
  Browser <-->|"HTTP (Host + Origin + X-AllNota-Token)"| WebServer
  Agent <-->|"stdin / stdout (单行 <= 256KB)"| McpServer

  WebServer --> DomainLayer
  WebServer --> GuardLayer
  WebServer --> DoctorCLI
  McpServer --> DomainLayer
  McpServer --> GuardLayer
  DoctorCLI --> GuardLayer

  DomainLayer --> GuardLayer
  ConfigSvc <--> LocalMachine
  InfraSvc --> LocalMachine
  ConfigSvc <--> CloudData
  StoreSvc <--> CloudData
  AcademicSvc --> LocalDisk
  GitSvc <--> LocalDisk
  NativeLauncher --> LocalDisk
```

---

## 2. 前端零构建模块化架构（`src/public/`）

前端不依赖 Webpack / Vite 等任何打包构建工具，直接利用浏览器原生 **ES Modules** 与分层 CSS 变量（Linear 极客命令台风格，支持深空暗色 / 纸白亮色无闪烁切换），所有静态资源响应均强制 `Cache-Control: no-store`：

```mermaid
flowchart LR
  subgraph Shell["应用外壳与样式体系"]
    IndexHTML["index.html (防闪烁主题脚本 + Token Meta + 232px 侧边栏外壳)"]
    Styles["styles.css (全局语义变量) + pages/*/*.css (4 张视图独立样式)"]
    AppJS["js/app.js (顶层视图路由切换与顶栏事件绑定)"]
  end

  subgraph CoreJS["前端核心底座 (js/core/* & js/api.js)"]
    ApiJS["js/api.js (统一 fetch 封装 / 自动携带 Token / 北京时间格式化)"]
    StateJS["core/state.js (全局响应式状态与订阅通知总线)"]
    ActionsJS["core/actions.js (bootstrap / Git 状态刷新 / 快捷绑目录与复制 clone)"]
    ThemeJS["core/theme.js (暗亮双色持久化与多标签页 storage 同步)"]
    UiJS["core/ui.js (通用弹窗 / Escape 关闭 / Toast / Explorer 与目录选择器调用)"]
  end

  subgraph Pages["四大主视图目录 (pages/*)"]
    OverviewPage["pages/overview/ (index.js + ddl-panel.js + inbox-panel.js + domains-grid.js)"]
    AcademicPage["pages/academic/ (index.js + course-meta-modal.js)"]
    SyncPage["pages/sync/ (index.js + push-modal.js 多仓状态卡片 / 安全拉取 / 单仓与多选按序推送确认)"]
    TimelinePage["pages/timeline/ (index.js 跨项目历史交接时间轴)"]
  end

  subgraph Modals["跨视图共享弹窗 (js/modals/*)"]
    SettingsModal["settings-modal.js (本机标识 / dataDir 热迁移 / 逐项目路径覆写)"]
    ProjectModal["project-modal.js (新增与编辑项目 / repoUrl / 一键绑本机目录)"]
    HandoffModal["handoff-modal.js (查看历史交接与手动录入短期交接)"]
    DocModal["doc-preview-modal.js (项目常用 Markdown / 文本只读安全预览)"]
  end

  IndexHTML --> Styles
  IndexHTML --> AppJS
  AppJS --> CoreJS
  AppJS --> Pages
  AppJS --> SettingsModal

  Pages --> CoreJS
  Pages --> Modals
  Modals --> CoreJS
```

---

## 3. 后端核心服务层职责与依赖拓扑（`src/services/*`）

`src/server.js` 与 `src/mcp-server.js` 本身仅负责协议编解码、鉴权与路由分发，全部领域规则与安全不变量收敛在 12 个纯原生 ESM 服务模块中：

```mermaid
flowchart TD
  Server["src/server.js (HTTP)"] --> Handoff["handoff-service.js"]
  Server --> Record["record-service.js"]
  Server --> Academic["academic-tree.js"]
  Server --> GitScan["git-scanner.js"]
  Server --> Launcher["launcher.js"]
  Server --> Config["config.js"]
  Server --> Security["security.js"]

  MCP["src/mcp-server.js (Stdio)"] --> Handoff
  MCP --> Record
  MCP --> Academic
  MCP --> GitScan
  MCP --> Config
  MCP --> Validator["validator.js"]

  Handoff --> Config
  Handoff --> Record
  Handoff --> GitMeta["git-meta.js"]
  Handoff --> Store["store.js"]

  Record --> Config
  Record --> Store
  Record --> Validator

  Academic --> Config
  Academic --> Security
  Academic --> Store
  Academic --> Validator

  GitScan --> Config
  GitScan --> Store

  Launcher --> Security
  Launcher --> Validator

  Config --> Security
  Config --> Store
  Config --> Validator

  Store --> Time["time.js"]
  Logger["logger.js"] --> Time
```

| 模块路径 | 核心职责与关键设计约束 |
| :--- | :--- |
| `src/services/config.js` | 运行时上下文 `ctx` 构建与免重启热刷新（`refreshRuntimeDataContext`）；`dataDir` 空目录自动迁移/已有数据安全复用；项目清单 CRUD（`workspace.json`）与 `active / paused` 状态切换；本机路径覆写解析。 |
| `src/services/store.js` | 生成东八区防撞名记录 ID `YYYYMMDD-HHMMSS_<machine>_<6hex>`；`tmp + rename` 原子写入（带 `EPERM/EBUSY/EACCES` 最多 5 次指数退避重试，适配 Windows 云盘同步锁）；单文件损坏隔离容错读取（`corruptedFiles`）。 |
| `src/services/validator.js` | 零依赖 JSON Schema 子集运行时校验器（拦截未知字段与越界长度）；严格公历日期校验（拦截 `2026-02-29` 等 V8 自动进位假日期）；可配置目录系统路径黑名单与安全 Git URL 校验。 |
| `src/services/security.js` | HTTP `Host` 白名单（防 DNS Rebinding）、写请求 `Origin` + 常量时间 `X-AllNota-Token` 校验；受控根目录词法校验 + `fs.realpathSync` 物理路径二次复核（彻底阻断 Symlink / NTFS Junction 越界与 `.git` / `.env` / 私钥读取）。 |
| `src/services/handoff-service.js` | 全局聚合总览 `getOverview`；短期会话交接读写（60 秒同内容自动幂等防抖、自动快照当前仓库短 `gitHead`）；`isPrivate: true` 隐私域默认脱敏拦截。 |
| `src/services/record-service.js` | DDL 雷达（按 `projectId + course` 规范化标题查重：同名同日硬拦截、同名异日或互相包含软警告 + `ackDuplicate` 豁免开关）；Idea Inbox 随手记去重与跨目录安全迁移转正（先原子落盘目标文件再删源文件）。 |
| `src/services/academic-tree.js` | 学年学期语义倒序（如 `2627Fall > 2526Spring`）；第一层仅加载学期与课程模块胶囊，第二层按需懒加载指定子目录文件列表；课程快捷外链与备注持久化（`academic-meta.json`）。 |
| `src/services/git-scanner.js` | 纳管活跃代码仓并发扫描（30s TTL 内存缓存 + `inFlightScans` 并发合并）；自动识别“有新提交未交接（`handoffStale`）”；手动 `fetch --prune`、安全快进 `pull --ff-only` 与仅限 Web 人工确认的按序快进 `push`（`AllNota 置顶 → syncPriority → id`，仅推已提交 `HEAD` + `expectedHead` 乐观锁 + 脏数据提醒 + 失败归因与日志）；自动静默跳过 `paused` 与 `notPresent` 项目，对缺失目录优雅降级。 |
| `src/services/git-meta.js` | 轻量同步读取单个仓库当前分支、短 `HEAD` 提交哈希与 ahead/behind 计数（供交接快照与自检使用）。 |
| `src/services/launcher.js` | 本地资源管理器安全唤起（目录直接打开，所有文件强制走 `explorer.exe /select,` 高亮定位，绝不直接执行任何程序）；Windows 原生 `IFileOpenDialog` 文件夹选择器（纯静态 Base64 脚本 + 环境变量传参 + 单实例防重入锁）。 |
| `src/services/time.js` | 全局唯一东八区北京时间（`+08:00`）格式化出口（ISO 时间戳、按天日志日期戳、记录文件名时间戳），杜绝裸调 `toISOString()`。 |
| `src/services/logger.js` | 按进程类型（`web` / `mcp` / `launcher` / `doctor`）按天滚动写入 `logs/<proc>-YYYY-MM-DD.jsonl`（默认保留 14 天）；强制执行 `sanitizeMeta` 脱敏（正文、摘要、下一步、Token 仅记录长度不落盘）；MCP 模式重定向 `console.*` 至 `stderr`。 |

---

## 4. 数据解耦存储拓扑与多设备路径解析

### 4.1 代码仓、本机配置与云盘数据目录边界

```mermaid
flowchart LR
  subgraph RepoDir["AllNota 代码仓 (Git 追踪)"]
    SrcCode["src/* & scripts/* & tests/*"]
    TemplateData["data.example/ (workspace.json + academic-meta.json 初始模板)"]
  end

  subgraph MachineLocal["本机私有层 (.gitignore 忽略)"]
    LocalCfg["machine.local.json (machineName / dataDir / workspaceRoot / academicRoot / projectOverrides)"]
    LocalLogs["logs/*.jsonl (14 天滚动脱敏运行日志)"]
  end

  subgraph SyncedDataDir["工作台数据目录 dataDir (推荐指向 Google Drive 离线可用目录)"]
    WsJson["workspace.json (共享领域定义 + 项目元数据清单 + active/paused 状态 + repoUrl)"]
    AcadJson["academic-meta.json (忽略目录正则 + 课程外链与备注)"]
    ProjRecords["projects/<projectId>/{handoffs,deadlines,inbox}/YYYYMMDD-HHMMSS_<machine>_<6hex>.json"]
    UnsortedInbox["projects/_unsorted/inbox/YYYYMMDD-HHMMSS_<machine>_<6hex>.json"]
  end

  TemplateData -. "首次启动或空目录自动初始化" .-> SyncedDataDir
  LocalCfg -- "dataDir 指针 (支持网页免重启热切换与自动迁移)" --> SyncedDataDir
```

- **为什么采用「一记录一文件」？**  
  跨设备（如台式机 `DesktopPC` 与笔记本 `LaptopPC`）通过 Google Drive 等云盘同步时，若把所有交接或 DDL 塞进同一个大 JSON 数组，双机离线并发写入极易产生云盘冲突副本或行级合并损坏。拆分为 `YYYYMMDD-HHMMSS_<machine>_<6hex>.json` 独立不可变小文件后，双机各自新增记录零冲突，即便极端情况下单文件损坏也会被 `readRecordsInDir` 自动隔离到 `corruptedFiles`，绝不拖垮工作台。

### 4.2 多设备项目本地路径四级解析优先级（`resolveProjectPath`）

不同电脑的磁盘盘符、工作区父目录往往不同，甚至部分项目仅克隆在其中一台设备上。`config.js` 按以下优先级动态解析每个项目的本机落点：

```mermaid
flowchart TD
  Start(["输入: project (来自共享 workspace.json) + machine.local.json"]) --> CheckNP{"1. projectOverrides[id].notPresent === true ? (且 id !== 'allnota')"}
  CheckNP -- "是" --> RetNP["返回 null (pathSource = 'not_present', 同步中心与告警彻底静默)"]
  CheckNP -- "否" --> CheckOv{"2. projectOverrides[id].path 配置了本机绝对路径?"}
  CheckOv -- "是" --> RetOv["返回该本机覆写路径 (pathSource = 'override')"]
  CheckOv -- "否" --> CheckSpecial{"3. 是否内置特殊根项目?"}
  CheckSpecial -- "id === 'allnota'" --> RetApp["返回当前 AllNota 运行目录 ctx.appRoot (pathSource = 'appRoot')"]
  CheckSpecial -- "externalRootKey === 'academicRoot'" --> RetAcad["返回本机 academicRoot 或 null (pathSource = 'academicRoot')"]
  CheckSpecial -- "普通项目" --> CheckRel{"4. workspace.json 是否定义了 relativePath?"}
  CheckRel -- "是" --> RetWs["返回 ctx.workspaceRoot + relativePath (防越界校验, pathSource = 'workspace')"]
  CheckRel -- "否" --> RetNone["返回 null (pathSource = 'none', 纯云端记录模式)"]
```

---

## 5. 安全防线与关键请求生命周期

### 5.1 本地 Web 写操作与本地资源唤起安全时序

```mermaid
sequenceDiagram
  autonumber
  participant Browser as 浏览器 (127.0.0.1:4390)
  participant Server as src/server.js
  participant Sec as security.js & validator.js
  participant Svc as 领域服务 / launcher.js
  participant OS as 文件系统 / explorer.exe

  Browser->>Server: GET / (首次打开工作台)
  Server-->>Browser: 注入单次进程随机 sessionToken 至 meta 标签 (Cache-Control: no-store)

  Browser->>Server: POST /api/open-explorer (携带 Host, Origin, X-AllNota-Token)
  Server->>Sec: verifyHttpRequest(req)
  Note over Sec: 1. 校验 Host 白名单 (127.0.0.1 / localhost:port)
  Note over Sec: 2. 写请求强制同源 Origin + 常量时间 X-AllNota-Token 校验
  Sec-->>Server: 鉴权通过

  Server->>Svc: openInExplorer(targetPath, allowedRoots)
  Svc->>Sec: resolveAndValidateAllowedPath(targetPath)
  Note over Sec: 1. 词法路径位于受控根目录内，拦截 .git / logs / .env / 私钥
  Note over Sec: 2. fs.realpathSync 二次复核物理落点，阻断软链与 Junction 逃逸
  Sec-->>Svc: 返回安全的物理受控路径

  Svc->>OS: 目录直接打开；文件一律强制 explorer.exe /select,<path> 高亮定位
  OS-->>Svc: 资源管理器窗口唤起（绝不直接执行 .exe / .bat / .lnk）
  Svc-->>Server: { opened: true, mode: "select" | "folder" }
  Server-->>Browser: 200 JSON 响应 (脱敏记录 http_api_request 日志)
```

### 5.2 核心状态隔离矩阵（`isPrivate` 与 `paused`）

| 项目属性开关 | 默认行为（未显式开启时） | 显式开启 / 解除方式 |
| :--- | :--- | :--- |
| **隐私域隔离** (`isPrivate: true`) | Web 看板与 MCP `allnota_overview` / `list` 默认隐藏标题摘要、DDL、Inbox、本地路径与 `repoUrl`；`getHandoff`、文档预览与编辑隐私项目直接拦截。 | Web 右上角点击「隐私视图」弹窗确认；MCP 经用户明确授权后传 `includePrivate: true` 或 `allowPrivate: true`。 |
| **免打扰开关** (`status: "paused"`) | 与项目物理文件夹位置解耦；设为 `paused` 后自动从全局临近 DDL 列表、Git 同步中心扫描告警、一键批量 `pull --ff-only` 及“新提交未交接”黄标中静默排除。 | Web 项目卡片或同步中心一键恢复 `active`；MCP 调用 `allnota_set_project_status`（注：`allnota` 自身受保护常驻 `active`）。 |

---

## 6. 接口全景对照速查表（HTTP API & MCP Tools）

Web 端与 Agent MCP 端能力一一对应，读写同一份 `dataDir` 实时互见：

| 业务域 | Web HTTP API (`src/server.js`) | Stdio MCP Tool (`src/mcp-server.js`) | 底层核心服务 |
| :--- | :--- | :--- | :--- |
| **全局启动与总览** | `GET /api/ping`<br/>`GET /api/bootstrap`<br/>`GET /api/health` | `allnota_overview` | `handoff-service.js`<br/>`config.js`<br/>`doctor.js` |
| **项目清单与状态** | `POST /api/projects`<br/>`PATCH /api/projects`<br/>`PATCH /api/projects/status` | `allnota_manage_projects` (`list` / `create` / `update`)<br/>`allnota_set_project_status` | `config.js` |
| **跨会话交接记录** | `GET /api/handoffs`<br/>`GET /api/handoffs/timeline`<br/>`POST /api/handoffs` | `allnota_get_handoff`<br/>`allnota_save_handoff` | `handoff-service.js` |
| **DDL 雷达** | `GET /api/deadlines`<br/>`POST /api/deadlines`<br/>`PATCH /api/deadlines` | `allnota_manage_deadlines` (`list` / `add` / `update`) | `record-service.js` |
| **Idea Inbox 想法池** | `GET /api/inbox`<br/>`POST /api/inbox`<br/>`PATCH /api/inbox` | `allnota_manage_inbox` (`list` / `add` / `update`) | `record-service.js` |
| **学习资料目录树** | `GET /api/academic`<br/>`GET /api/academic/dir`<br/>`POST /api/academic/course-meta` | `allnota_academic_tree` | `academic-tree.js` |
| **多仓 Git 同步中心** | `GET /api/git/status`<br/>`POST /api/git/fetch`<br/>`POST /api/git/pull`<br/>`GET /api/git/outgoing`<br/>`POST /api/git/push` *(仅限 Web 二次确认)*<br/>`POST /api/git/sync-allnota-data` (兼容提示) | `allnota_git_status` *(MCP 侧严格只读扫描，不暴露 push)* | `git-scanner.js`<br/>`git-meta.js` |
| **本机配置与交互** | `GET /api/docs/preview`<br/>`POST /api/open-explorer`<br/>`POST /api/pick-directory`<br/>`POST /api/settings/local` | *(仅限本机浏览器受控操作，不对 MCP 暴露系统唤起)* | `server.js`<br/>`launcher.js`<br/>`config.js` |

---

## 7. 代码仓库目录结构速览

```text
AllNota/
├── LICENSE                       # GNU AGPL v3.0 开源许可证
├── AGENTS.md                     # 项目架构红线与 DEV-XXX / TS-XXX 强制开发规范
├── README.md                     # 快速上手命令与 Google Drive 双机同步指南
├── start.bat                     # 纯 ASCII + CRLF Windows 双击启动入口
├── machine.local.example.json    # 本机专属配置示例模板（真实 machine.local.json 不入 Git）
├── data.example/                 # 新设备或空 dataDir 自动初始化模板
│   ├── workspace.json            # 默认领域与示例项目清单
│   └── academic-meta.json        # 默认课程忽略目录正则与外链结构
├── docs/
│   ├── architecture.md           # 系统架构图、模块拓扑、数据解耦与安全边界文档（本文档）
│   ├── dev-log.md                # 功能迭代演进档案（DEV-001 ~ DEV-013+）
│   └── troubleshooting-log.md    # 历史故障排查与修复档案（TS-XXX）
├── skills/
│   └── allnota/SKILL.md          # 跨 Agent 标准使用手册与工作流（单一事实来源，兼容 Antigravity/Claude/Codex 等）
├── scripts/
│   ├── setup-mcp.ps1             # 一键注册本机 AllNota Stdio MCP 并联动同步跨 Agent Skill
│   ├── setup-skill.ps1           # 将 skills/allnota/SKILL.md 同步至本机 Antigravity 及已探测的其他 Agent 目录
│   └── sync-data.ps1             # 数据解耦后的兼容指引与代码仓状态检查脚本
├── src/
│   ├── launcher-cli.js           # 进程探活、5s 非阻塞代码拉取、后台静默拉起 server.js
│   ├── server.js                 # 本地 127.0.0.1 HTTP 服务、静态无缓存分发与 REST API
│   ├── mcp-server.js             # 内置 Stdio JSON-RPC 2.0 MCP Server（9 个动态工具 + initialize.instructions）
│   ├── doctor.js                 # 11 项运行环境、路径映射、MCP/Skill 同步、JSON 完整性与日志告警自检
│   ├── services/                 # 12 个零外部依赖核心服务模块（人机共用）
│   └── public/                   # 零构建模块化前端（index.html + 原生 ESM + 分层双主题 CSS）
│       ├── js/                   # app.js 路由、api.js、core/* 核心状态与动作、modals/* 共享弹窗
│       └── pages/                # overview / academic / sync / timeline 四大独立视图目录
└── tests/                        # 基于 node:test 的全套零依赖单元与端到端回归测试（13 个测试文件 / 42 个用例）
```
