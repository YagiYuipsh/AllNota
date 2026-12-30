# AllNota 功能开发记录（Dev Log）

> **作用**：为每次功能迭代/架构优化分配递增代号 `DEV-XXX`，与特性分支 `feat/DEV-XXX-<slug>` 及 Git Commit `[DEV-XXX]` 一一关联，配合 `--no-ff` 合并保留清晰的功能演进拓扑。
>
> *(注：故障排查与 Bug 修复使用 `TS-XXX` 代号，记录于 `docs/troubleshooting-log.md`。)*

---

## DEV-013 · 2026-12-31 · 公开仓库规范化打磨（AGPL-3.0 开源许可证、Windows Node 20 测试命令兼容与环境说明）

- **开发代号**：`DEV-013`
- **关联分支**：`feat/DEV-013-public-release-polish`
- **需求背景**：在将 `AllNota` 仓库公开前完成全量隐私与安全审计后，补齐开源许可证（`GNU AGPL-3.0`）、修复 Windows + Node 20 下 `npm test` 通配符未展开问题，并完善面向公开读者的运行环境说明与文档目录树统计。
- **核心改动**：
  1. `LICENSE` & `package.json`：新增标准 `GNU Affero General Public License v3.0`（`AGPL-3.0-only`）许可证全文，并在 `package.json` 补充 `license` 与 `repository` 元数据。
  2. `package.json`、`README.md` & `AGENTS.md`：将单测命令从依赖 Shell 通配展开的 `node --test tests/*.test.js` 统一改为跨平台原生目录扫描 `node --test tests`，解决 Windows `cmd.exe` / PowerShell + Node 20 下 `npm test` 找不到字面路径 `*.test.js` 的问题。
  3. `README.md` & `docs/architecture.md`：在 `README.md` 补充 Windows 10/11 + Node.js >= 20 + Git 运行环境要求与 AGPL-3.0 协议章节；在 `docs/architecture.md` 目录树中补充 `LICENSE` 并同步测试规模说明（13 个测试文件 / 42 个用例）。

---

## DEV-012 · 2026-12-27 · 跨 Agent 标准 Skill（`skills/allnota/SKILL.md`）、MCP 协议 `instructions` 与多 Agent 一键同步脚本

- **开发代号**：`DEV-012`
- **关联分支**：`feat/DEV-012-agent-skill-and-mcp-instructions`
- **需求背景**：AllNota MCP 工具在多数 Agent 中按需懒加载，跨项目新会话时 Agent 缺乏主动触发意识，且工具 Schema 无法完整传达交接篇幅边界、隐私项目二次确认、DDL 查重交互与 Git 只读边界等核心规约；同时用户本机与双机可能混用多个 Agent（Antigravity、Claude Code、Codex 等），需要同时在协议层与 Skill 层提供通用、可同步的使用指南。
- **核心改动**：
  1. `src/mcp-server.js`：导出 `MCP_SERVER_INSTRUCTIONS` 并在 `initialize` 握手响应的 `result.instructions` 中返回精简高密度使用契约，使任意支持 MCP 协议的 Agent 连接后自动获得核心边界提示。
  2. `skills/allnota/SKILL.md`：以开放标准 `SKILL.md` 格式在仓库内维护单一事实来源，涵盖高命中触发描述、核心红线、9 个 MCP 工具速查表、6 类高频场景 SOP 与错误码处理指南。
  3. `scripts/setup-skill.ps1` & `scripts/setup-mcp.ps1`：新增跨 Agent Skill 安装脚本（始终同步至 Antigravity `~/.gemini/config/skills/allnota/SKILL.md`，并自动探测本机已存在的 `~/.claude`、`~/.codex`、`~/.agents` 目录一并同步，支持 `-WhatIf` / `-Targets`）；`setup-mcp.ps1` 默认串联执行 Skill 同步（提供 `-SkipSkill` 开关），双机拉取代码后一条命令完成 MCP + Skill 部署。
  4. `src/doctor.js`、`README.md`、`docs/architecture.md` & `tests/mcp.test.js`：自检新增第 11 项 `skill_registration`（校验本机 Skill 是否安装且与仓库最新版本一致）；单测新增 MCP `initialize.instructions` 校验及 `SKILL.md` 与 9 个 MCP 工具名的自动一致性校验。

---

## DEV-011 · 2026-12-27 · 受控 Git 快进推送（单仓确认 + 多选勾选按序批量 Push + 脏数据强提醒与失败归因日志）

- **开发代号**：`DEV-011`
- **关联分支**：`feat/DEV-011-controlled-git-push`
- **需求背景**：双机协作退场（合盖出门）时，多个活跃代码仓存在已提交待推记录（`ahead > 0`），此前需逐个打开本地目录与终端手动执行 `git push`。需要在严格不提供自动 `commit`、不触碰未提交脏文件、不开放 `--force` 且不向 MCP 暴露写 Git 权限的前提下，在 Web 同步中心提供单卡片与多选勾选的受控按序推送能力。
- **核心改动**：
  1. `src/services/git-scanner.js`：
     - `inspectSingleRepo` 新增精确上游分支解析（`upstream`、`upstreamRemote`、`upstreamMergeRef`），所有 Git 子进程注入 `GIT_TERMINAL_PROMPT=0` 与 `GCM_INTERACTIVE=never` 防止后台无窗口凭据弹窗挂死。
     - 新增确定性先后次序比较器 `compareRepoPushOrder`（`AllNota` 自身置顶 → `syncPriority` 升序 → 项目 `id` 字典序），预览列表与批量推送执行均在后端强制按该次序串行推进。
     - 新增 `getPushPreview`（实时重扫待推仓库最新 Commit 短哈希 `headShort` 与 `lastCommitSubject`、未提交脏文件数 `dirtyCount` 与可推送状态）与 `pushManagedRepos`（仅推送已提交 `HEAD:<upstreamMergeRef>`，支持 `expectedHead` 乐观锁防误推新提交，内置 `classifyGitPushFailure` 细分 `non_fast_forward` / `auth_failed` / `hook_declined` / `network_or_timeout` / `head_mismatch` 等失败原因，并输出全链路结构化 JSONL 日志）。
  2. `src/server.js`：新增受 `Host` + `Origin` + `X-AllNota-Token` 保护的 `GET /api/git/outgoing` 与 `POST /api/git/push` 接口（`src/mcp-server.js` 保持只读不暴露 Push 工具）。
  3. `src/public/pages/sync/{index,push-modal}.js` & `src/public/pages/sync/sync.css`：新增单卡片 `⬆️ Push (N)` 确认框与顶栏 `📤 批量选择推送` 多选向导（勾选界面 → 按内部先后次序排列的确认卡片 → 执行结果回执）；各界面均展示最新 Commit `hash + message`（不含具体 diff），对 `dirtyCount > 0` 的仓库展示显著黄标提醒，并对推送失败展示详细原因、Git `stderr` 摘要与一键打开本地目录入口。
  4. `AGENTS.md`、`README.md`、`docs/architecture.md` & `tests/git-push.test.js`：同步更新白名单规范与架构图，新增覆盖先后次序、脏文件保留、乐观锁拦截、非快进/Hook 失败归因及 JSONL 日志落盘的专项单元测试。

---

## DEV-010 · 2026-12-27 · 项目全景架构文档与多维 Mermaid 架构图（`docs/architecture.md`）

- **开发代号**：`DEV-010`
- **关联分支**：`feat/DEV-010-project-architecture-doc`
- **需求背景**：随着 `DEV-001` 至 `DEV-009` 演进（外部云盘 `dataDir` 解耦、前端零构建模块化、统一运行时校验与防软链逃逸、本机路径覆写、项目增改 CRUD 与缺失目录优雅降级），需要在 `docs/` 下沉淀一份系统完整的架构图文档，直观呈现各层职责、数据拓扑与安全边界。
- **核心改动**：
  1. `docs/architecture.md`：新增系统架构与模块拓扑文档，包含系统全景架构图（人机同源与代码/数据双轨同步）、前端零构建 ESM 模块依赖图、后端 12 个 `src/services/*` 服务拓扑与职责表、数据解耦存储与四级本地路径解析流程图、HTTP/Explorer 安全防线时序图及 HTTP API / 9 个 MCP 工具全景对照表。
  2. `AGENTS.md` & `data.example/workspace.json`：在必读文档索引与 `allnota` 默认预览文档列表中补充 `docs/architecture.md`。

---

## DEV-009 · 2026-12-27 · 本机无目录时的优雅降级、卡片快捷绑定与 `git clone` 指引

- **开发代号**：`DEV-009`
- **关联分支**：`feat/DEV-009-missing-dir-graceful-ux`
- **需求背景**：在多设备协作场景下，当某项目尚未在当前电脑克隆、或已标记为「本机无此项目」时，概览卡片仍显示会触发 404 的文档预览按钮，且缺少一键绑定本机目录、一键标记无此项目与直接复制 `git clone <repoUrl>` 命令的快捷入口。
- **核心改动**：
  1. `src/services/git-scanner.js`：细化仓库不可用原因（区分 `dir_not_found` 与 `not_git_repo`），在 `summary` 增加 `missingRepos` 统计；`pullAllManagedReposFfOnly` 对缺失目录提前优雅返回 `missing_dir` 而不触发底层 Git 报错。
  2. `src/public/js/core/actions.js`：新增 `buildGitCloneCommand`、`quickBindProjectLocalPath`（直连系统目录选择器并热更新本机 `projectOverrides`）与 `quickMarkProjectNotPresent`（一键静默跳过本机扫描且不改共享 `workspace.json`）。
  3. `src/public/pages/overview/domains-grid.js` & `src/public/pages/overview/overview.css`：无本地目录时自动隐藏文档预览按钮避免 404；按 `localNotPresent` / 目录未找到状态展示温和的「☁️ 仅云端记录」「☁️ 本机未关联目录」徽章，提供「🔗 绑定本机目录」与「📋 复制 clone 命令」快捷入口（隐私折叠状态下严格不暴露路径与远端地址）。
  4. `src/public/pages/sync/index.js`、`src/public/js/modals/settings-modal.js` & `src/public/styles.css`：同步中心缺失目录卡片升级为温和提示并支持一键「🔗 绑定本机目录」「🚫 本机无此项目」「📋 复制 git clone」；设置弹窗支持 `focusProjectId` / `focusField` 自动滚动高亮定位。
  5. `tests/missing-dir-ux.test.js`：补充缺失目录细分状态、批量拉取优雅降级与前端降级交互回归单元测试。

---

## DEV-008 · 2026-12-27 · 项目新增与编辑管理（Web 看板、HTTP API 与 MCP 工具，支持可选 `repoUrl`）

- **开发代号**：`DEV-008`
- **关联分支**：`feat/DEV-008-project-crud`
- **需求背景**：此前新增或修改项目只能手工编辑 `dataDir/workspace.json`，无法在 Web 看板或 Agent 对话中直接登记新项目，也缺少 `repoUrl` 字段记录代码仓地址供跨设备同步参考。
- **核心改动**：
  1. `src/services/config.js` & `src/services/validator.js`：新增 `createProject`、`updateProject` 与 `listProjectsWithLocalMeta`，严格校验项目 ID、领域归属、相对路径防越界、安全 Git 远端地址 `repoUrl` 与文档列表，原子写回共享 `workspace.json`（由云盘自动同步至其他设备），同时保护 `allnota` 与 `study-courses` 的核心约束。
  2. `src/server.js`：新增 `POST /api/projects` 与 `PATCH /api/projects` 接口，变更后自动刷新 Git 扫描缓存。
  3. `src/mcp-server.js`：新增第 9 个 MCP 工具 `allnota_manage_projects`（支持 `list / create / update`，`list` 默认脱敏、`update` 编辑隐私项目强制要求 `allowPrivate: true`），新增项目后无需重启进程即可在所有工具的动态 `projectId` 枚举中即时生效。
  4. `src/public/js/modals/project-modal.js`、`src/public/pages/overview/{index,domains-grid}.js`、`src/services/git-scanner.js` & `src/public/pages/sync/index.js`：在领域全景栏新增「+ 新增项目」与卡片「✏️ 编辑」入口，支持通过系统文件夹选择窗口一键绑定本机绝对路径至 `machine.local.json`；同步中心自动透传展示 `repoUrl` 并支持一键复制克隆地址。
  5. `tests/projects-crud.test.js` & `tests/mcp.test.js`：新增项目增改、校验拦截、HTTP 接口与 MCP 端到端单元测试。

---

## DEV-007 · 2026-12-26 · 本机专属工作区根目录与按项目路径映射（`machine.local.json`）

- **开发代号**：`DEV-007`
- **关联分支**：`feat/DEV-007-local-project-paths`、`feat/DEV-007-r2-path-picker`
- **需求背景**：多设备（如 PC 与 Desktop）间不仅项目父目录位置可能完全不同，部分项目也仅存在于其中一台设备。原实现所有普通项目强绑定自动推导的 `workspaceRoot + relativePath`，无法单机覆写目录路径，且缺失项目会在 Git 同步中心持续报红标；同时手工复制粘贴本地路径较为繁琐，需支持直接唤起系统目录选择窗口回填路径。
- **核心改动**：
  1. `src/services/config.js` & `src/services/validator.js`：`machine.local.json` 新增本机专属可选字段 `workspaceRoot`（覆盖默认工作区根目录）与 `projectOverrides`（按项目 ID 配置本机绝对 `path` / `repoPath` 或勾选 `notPresent: true` 标记本机无此项目）；`allnota` 自身默认解析至 `ctx.appRoot`。
  2. `src/services/security.js`、`src/services/launcher.js` & `src/server.js`：`resolveAndValidateAllowedPath` 支持安全纳入本机自定义项目路径作为受控根目录（`collectAllowedExtraRoots` 严格仅收集存在于 `workspace.json` 的合法项目覆写目录，并执行词法、软链/Junction 物理落点复核与 `.env`/`.git` 等敏感拦截）；`/api/bootstrap` 返回每个项目的路径来源与本机存在状态。
  3. `src/services/git-scanner.js` & `src/services/handoff-service.js`：Git 扫描、状态汇总、一键安全拉取与交接 `gitHead` 读取自动适配本机覆写路径，静默跳过 `notPresent: true` 项目，并在 30 秒缓存命中时自动比对 `repoPath` 与 `isPaused` 变更防旧缓存穿透。
  4. `src/public/js/modals/settings-modal.js`、`src/public/js/core/ui.js`、`src/services/launcher.js` & `src/server.js`（`r2` 补充）：新增 `POST /api/pick-directory`（基于 Windows 原生现代 `IFileOpenDialog` 目录选择器 + 环境变量零注入传参 + 单实例防重入锁），为「⚙ 设置」弹窗中 `dataDir`、`workspaceRoot`、`academicRoot` 及所有逐项目覆写路径输入框提供一键「📂 选择...」按钮自动填入所选目录。

---

## DEV-006 · 2026-12-25 · Linear 极客命令台 UI 视觉与侧边栏布局重构

- **开发代号**：`DEV-006`
- **关联分支**：`feat/DEV-006-linear-ui-redesign`
- **需求背景**：原顶部通栏导航在大屏下占用纵向空间较多，且整体蓝灰卡片视觉偏厚重；结合用户选定的 Linear Precision 极客命令台风格，升级为左侧常驻窄导航栏与高信息密度、极细边框的暗/亮双色视觉体系。
- **核心改动**：
  1. `src/public/index.html` & `src/public/styles.css`：将顶部栏重构为左侧常驻 232px 窄导航栏（移动端自动折叠回紧凑顶栏），引入 Linear 深空炭黑（`#0b0c0e`）/ 纸白（`#fafafa`）与冷紫蓝（Indigo `#6366f1`）双主题变量、1px 半透明细边框、`tabular-nums` 等宽数字与纤细滚动条。
  2. `src/public/js/core/theme.js`：同步更新 PWA `theme-color` 元信息为新主题底色。
  3. `src/public/pages/{overview,academic,sync,timeline}/*.css`：统一各子页面卡片、胶囊、列表行与代码预览区的间距、边框与悬停反馈，保持 100% 兼容现有交互与单测。

---

## DEV-005 · 2026-12-25 · 统一运行时输入校验、严格公历日期、配置目录边界与软链越界防护

- **开发代号**：`DEV-005`
- **关联分支**：`feat/DEV-005-input-validation-hardening`
- **需求背景**：审计发现本机配置目录（`dataDir` / `academicRoot`）缺乏危险系统路径拦截、`resolveAndValidateAllowedPath` 仅校验词法路径未防软链/Junction 越界、`extractDateKey` 会放行 `2026-02-29` 等 V8 自动进位假日期、MCP `executeTool` 未执行运行时 Schema 校验，且更新接口与字段长度约束不完整。
- **核心改动**：
  1. `src/services/validator.js`：新增零依赖通用校验器，覆盖 JSON Schema 子集运行时校验（拦截未知字段、错误类型、越界数值与非法枚举）、严格公历日期/ISO-8601 解析（拦截平年 2 月 29 日与大小月越界）、统一字段/数组长度上限与本机绝对目录安全边界校验。
  2. `src/services/security.js` & `src/server.js`：`resolveAndValidateAllowedPath` 与文档预览新增 `fs.realpathSync` 物理路径二次复核，彻底阻断软链接/目录联接（NTFS Junction）跨目录或跨项目越界读取及敏感文件绕过；文档预览新增二进制文件拦截与严格整数查询参数解析。
  3. `src/services/{config,record-service,handoff-service,academic-tree}.js` & `src/mcp-server.js`：消除 `config.js` 与 `store.js` 重复原子写代码；校验 `workspace.json` 中 `relativePath` 越界；补齐 `updateDeadline` / `updateInboxItem` 的非空与防重不变量；课程外链非法 URL 改为显式报错而非静默丢弃；MCP 全量工具启用运行时 Schema 校验与 256KB 单行帧上限。
  4. `tests/validation.test.js`：新增输入合法性与软链/Junction 安全边界专项单元测试。

---

## DEV-004 · 2026-12-25 · 前端零构建按页面目录模块化拆分（`pages/*` + `js/core` + `js/modals`）

- **开发代号**：`DEV-004`
- **关联分支**：`feat/DEV-004-frontend-modularization`
- **需求背景**：原 `src/public/js/app.js`（1,259 行）与 `src/public/styles.css`（928 行）将 4 个页面、6 个弹窗及全局状态耦合在单文件中，不利于按页面独立维护。在不引入任何第三方打包依赖的前提下，基于浏览器原生 ES Modules 将各页面拆分到独立文件夹。
- **核心改动**：
  1. `src/public/pages/{overview,academic,sync,timeline}/`：四个主视图各自拥有独立文件夹，内聚各自的 HTML 模板挂载、专属样式表（`*.css`）与面板子模块（如 `ddl-panel.js`、`inbox-panel.js`、`domains-grid.js`、`course-meta-modal.js`）。
  2. `src/public/js/core/{state,theme,ui,actions}.js` & `src/public/js/modals/*`：抽离轻量状态订阅总线、主题控制、通用弹窗/Toast（新增 `Escape` 快捷键关闭弹窗）以及跨视图共享弹窗（设置、交接、文档预览）。
  3. `src/public/index.html`、`src/public/styles.css` & `src/public/js/app.js`：入口精简为顶栏外壳与 ~65 行路由调度器；根 `styles.css` 保留黑夜/白天主题变量与通用原子组件样式。
  4. `tests/frontend.test.js`：新增前端样式表与原生 ES Module 依赖图递归完整性测试，自动校验所有相对 `import` 链路无 404。

---

## DEV-003 · 2026-12-25 · 工作台数据 `data/` 与 Git 解耦，支持外部同步目录（Google Drive）

- **开发代号**：`DEV-003`
- **关联分支**：`feat/DEV-003-external-datadir-sync`
- **需求背景**：交接记录、DDL、Inbox 与项目 `paused` 状态日常频繁变动，纳入代码仓 Git 追踪会污染提交历史并需要手动推送；改为通过 `machine.local.json` 的 `dataDir` 指向 Google Drive 桌面版同步文件夹实现双机无感自动同步，代码仓仅保留 `data.example/` 模板。
- **核心改动**：
  1. `.gitignore` & `data.example/`：将 `data/` 移出 Git 追踪并加入 `.gitignore`，新增 `data.example/{workspace,academic-meta}.json` 作为新设备自动初始化模板。
  2. `src/services/config.js`：`machine.local.json` 新增 `dataDir` 字段；`createRuntimeContext` 自动解析并按需从模板初始化数据目录；新增热切换与智能迁移（目标目录为空时自动迁移已有本地数据，目标目录已有 `workspace.json` 时直接复用不覆盖），且 `saveLocalConfig` / `updateProjectStatus` 补齐 `EPERM/EBUSY` 原子写重试以适配云盘锁。
  3. `src/services/security.js`、`src/services/launcher.js` & `src/server.js`：将 `dataDir` 纳入资源管理器打开白名单；支持在设置弹窗保存 `dataDir` 后免重启热生效；`mcp-server.js` 同步感知最新 `dataDir`。
  4. `src/services/git-meta.js`、`src/services/git-scanner.js`、`src/doctor.js`、`src/public/*`、`scripts/sync-data.ps1`：顶部栏与同步中心全面切换为外部数据目录/云盘状态提示，`AllNota` 回归纯粹代码仓，自检清晰输出数据存储模式与可写性。

---

## DEV-002 · 2026-12-25 · 工作台白天/黑夜主题切换（浅色/深色模式持久化）

- **开发代号**：`DEV-002`
- **关联分支**：`feat/DEV-002-theme-toggle`
- **需求背景**：在白天或明亮环境下查看 AllNota 看板时，纯深色背景易反光，需要支持一键在白天（浅色）与黑夜（深色）模式之间切换并自动记忆本机偏好。
- **核心改动**：
  1. `src/public/styles.css`：将顶部栏、徽章、告警条、分段控件、弹窗、Toast 与代码预览等所有硬编码颜色全面收敛为语义 CSS 变量，并新增 `:root[data-theme="light"]` 高对比度白天配色与 `color-scheme` 适配（原生日期选择器/下拉框同步切换）。
  2. `src/public/index.html`：在 `<head>` 首屏渲染前注入防闪烁（no-FOWT）主题初始化脚本与动态 `theme-color` meta；在顶部右侧操作栏新增「🌙 黑夜模式 / ☀️ 白天模式」切换按钮。
  3. `src/public/js/app.js`：新增主题状态管理、`localStorage`（`allnota-theme`）持久化、多标签页 `storage` 实时同步，并清理弹窗中残留的深色内联色值。
  4. `tests/server.test.js`：补充首页主题初始化脚本、切换按钮与浅色 CSS 变量校验用例。

---

## DEV-001 · 2026-12-25 · 项目 `active / paused` 免打扰状态开关（静默同步、拉取与提醒）

- **开发代号**：`DEV-001`
- **关联分支**：`feat/DEV-001-project-pause-mute`
- **需求背景**：`active / paused` 不应绑定项目的物理文件夹位置，而应作为工作台层面的“提醒与同步忽略开关”（即使项目位于 `projects/active/` 下，设为 `paused` 后有未提交或未同步改动也不再提示或拉取）。
- **核心改动**：
  1. `src/services/config.js` & `workspace.json`：新增 `updateProjectStatus` 原子持久化状态切换（保护 `allnota` 自身固定为 `active`）。
  2. `src/services/git-scanner.js`：默认跳过 `paused` 项目仓库的状态扫描与 `pullAllManagedReposFfOnly` 批量拉取；即使显式展开查看暂停仓，全局待同步告警统计与“有新提交未交接”黄标也严格忽略暂停仓。
  3. `src/services/handoff-service.js` & `src/services/record-service.js`：全局 DDL 雷达与 `allnota_overview` 默认静默 `paused` 项目的待办提醒。
  4. `src/server.js`、`src/public/*` & `src/mcp-server.js`：新增 `PATCH /api/projects/status`、卡片一键 `⏸ 设为暂停` / `▶ 恢复活跃` 按钮、暂停卡片虚线弱化与隐藏开关，以及 MCP 工具 `allnota_set_project_status`（共 8 个 MCP 工具）。
