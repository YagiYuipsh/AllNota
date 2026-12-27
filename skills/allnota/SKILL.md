---
name: allnota
description: >-
  Use AllNota MCP tools to manage cross-session/cross-device handoffs, DDL deadlines,
  Idea Inbox, local Academic course directories, read-only multi-repo Git sync status,
  and workspace project registry. Trigger whenever the user asks to resume or hand off
  work across sessions/devices, check/add/update deadlines or ideas, inspect course
  materials, pause/resume or register projects, check managed repo status, or mentions AllNota.
---

# AllNota 个人工作台使用指南

AllNota 是用户的个人多任务中枢工作台（Web 看板 `http://127.0.0.1:4390` + 内置 Stdio MCP Server，个人数据经云盘在多设备间实时同步）。跨项目对话时，通过 `allnota_*` MCP 工具读写交接、DDL、灵感、课程目录与项目元数据。

---

## 1. 核心红线与边界（务必遵守）

1. **Handoff 与项目文档职责分离**：
   - `allnota_save_handoff` 仅记录**短期会话交接**（刚做完什么、关键决策、下一次直接接手的 1~3 步、涉及文件），总信息量控制在 **≤15 行**。
   - **绝不用 Handoff 替代**各代码仓自己的长期 `STATUS.md` / `PLAN.md`，也不要在日常交接时擅自修改其他项目文档。
2. **隐私项目严格隔离（`isPrivate: true`）**：
   - 默认调用**必须保持** `includePrivate: false` / `allowPrivate: false`。
   - **严禁**在普通开发或学习会话中展开、引用或暴露隐私域（如 `personal`）详情；只有用户**明确要求进入该隐私板块并确认**后，才可传 `includePrivate: true` 或 `allowPrivate: true`。
3. **`paused` 项目免打扰语义**：
   - 已暂停项目默认不出现在全局 DDL 提醒与 Git 状态巡检中；除非用户明确点名查询或要求包含暂停项目，否则保持 `includePaused: false`。
4. **Git 同步 MCP 侧只读**：
   - MCP 仅提供只读 `allnota_git_status`；严禁试图通过其他方式绕过工作台自动 `git push` 或替用户批量推送。
   - 当检测到有待拉取（`behind > 0`）或已提交待推送（`ahead > 0`）仓库时，提示用户在 AllNota Web 看板（`http://127.0.0.1:4390` → 同步中心）人工确认执行 `fetch` / `pull --ff-only` / 受控按序 `push`。
5. **时间与日期格式（东八区 `+08:00`）**：
   - 录入 DDL 的 `dueAt` 使用严格公历 `YYYY-MM-DD` 或 `YYYY-MM-DDTHH:mm:ss+08:00`（系统会拦截平年 `02-29` 等非法日期）。

---

## 2. MCP 工具速查表（共 9 个）

| 工具名 | 用途 | 关键参数 / 约束 |
| :--- | :--- | :--- |
| `allnota_overview` | 全局轻量总览（活跃项目、临近 DDL、未归类想法数、同步提示） | 可选 `domain`、`includePrivate`（默认 `false`）、`includePaused`（默认 `false`） |
| `allnota_get_handoff` | 读取指定项目最新交接记录（含可选历史条数） | 必填 `projectId`；可选 `historyLimit`（0~20）、`allowPrivate`（默认 `false`） |
| `allnota_save_handoff` | 追加保存新的短期交接（60s 内同内容自动幂等防抖） | 必填 `projectId`、`summary`；可选 `decisions`、`nextSteps`、`keyFiles` |
| `allnota_manage_deadlines` | 列出 / 新增 / 更新 DDL | `action`: `list \| add \| update`；`projectId="study-courses"` 时 `add` 必填 `course` |
| `allnota_manage_inbox` | 列出 / 随手记 / 更新或跨项目转正 Idea | `action`: `list \| add \| update`；默认归入 `_unsorted`；跨项目迁移传 `targetProjectId` |
| `allnota_academic_tree` | 两级懒加载浏览本机 `academicRoot` 学习目录 | 不传 `course` 看学期与课程胶囊；传 `semester` + `course` (+ `subPath`) 展开文件列表 |
| `allnota_git_status` | 查看纳管活跃代码仓只读同步状态（30s 缓存） | 可选 `forceRefresh`（本地重扫不联网）、`includePaused`（默认 `false`） |
| `allnota_set_project_status` | 切换项目 `active` / `paused` 免打扰状态 | 必填 `projectId`、`status`（`allnota` 自身不可设为 `paused`） |
| `allnota_manage_projects` | 列出 / 新增 / 编辑工作台项目清单（写入共享 `workspace.json`） | `action`: `list \| create \| update`；支持可选 `repoUrl`；编辑隐私项目须经确认传 `allowPrivate: true` |

---

## 3. 高频场景标准工作流（SOP）

### 场景 A：新会话开场 / 换设备接手任务
> 触发信号：用户说“继续上次的进度”、“看看我最近在忙什么”、“换到这台电脑接手 X 项目”。

1. 若不确定项目 ID 或需要全局视角，先调 `allnota_overview()` 获取活跃项目清单、临近 DDL 与最近更新时间。
2. 确定目标 `projectId` 后，调 `allnota_get_handoff({ projectId })` 读取最新交接（如上下文不足可传 `historyLimit: 3`）。
3. 若该项目的交接记录或总览提示“有新提交未交接”或需确认本地分支同步态，按需调 `allnota_git_status()` 核对只读状态。
4. 用简明要点向用户复述“上次进展 + 关键决策 + 建议下一步”，直接进入干活。

### 场景 B：阶段收工 / 准备切换设备
> 触发信号：用户说“今天先到这”、“存一下交接”、“我要换笔记本继续了”、“帮我记一下进度”。

1. 确认目标 `projectId`（如尚未纳管，先征得同意后通过 `allnota_manage_projects(action="create")` 登记）。
2. 调用 `allnota_save_handoff`，字段精炼直奔主题：
   - `summary`：1~2 句话总结本次刚完成的结果（含关键 Commit / PR / 测试结论）。
   - `decisions`：本次拍板的关键设计决策或已避开的坑（数组，每条简短）。
   - `nextSteps`：下次打开直接能执行的 1~3 个具体动作。
   - `keyFiles`：核心涉及的相对路径（最多 3~6 个）。
3. 交接保存成功后，如本次在本地有已提交待推送的 Commit，顺带提醒用户可在 AllNota Web 看板同步中心按序推送。

### 场景 C：管理 DDL（含查重冲突处理）
> 触发信号：用户说“记一个截止日期 / 作业 / 报告 DDL”、“看看最近有什么 DDL”、“把某 DDL 标完成 / 改期”。

1. **查看**：调用 `allnota_manage_deadlines({ action: "list" })`（可按 `domain`、`projectId`、`status` 过滤）。
2. **新增**：
   - 先识别所属 `projectId`。若为课程作业/考试，使用 `projectId: "study-courses"` 且**必须填写规范课程号 `course`**（如 `CS101`，不确定时可先用 `allnota_academic_tree` 核对本学期课程目录名）。
   - 调用 `allnota_manage_deadlines({ action: "add", projectId, course?, title, dueAt, note? })`。
3. **遇到查重拦截时**：
   - **同名同日硬拦截**：告知用户已存在相同 DDL，询问是否需要更新备注/时间或直接跳过。
   - **同名异日或标题包含软警告**：向用户展示冲突的已有记录，询问是“**给已有记录改期**（调 `action: "update"`）”还是“**确认为独立新任务**（用户确认后再带 `force: true` 与 `ackDuplicate: true` 提交）”，绝不未经确认擅自传 `force: true`。
4. **标完成或改期**：先 `list` 获取精确 `id` 与 `projectId`，再调 `action: "update"` 修改 `status: "done"` 或新 `dueAt`。

### 场景 D：随手记与整理 Idea Inbox
> 触发信号：用户说“先记个想法”、“记到 inbox”、“把这条想法转正到 X 项目 / 归档”。

1. **随手记**：若归属明确传对应 `projectId`，否则省略或传 `projectId: "_unsorted"`，调用 `allnota_manage_inbox({ action: "add", text, projectId?, tags? })`。
2. **整理 / 转正**：先 `list` 查出 `id` 与原 `projectId`，再调 `allnota_manage_inbox({ action: "update", id, projectId, targetProjectId, status: "promoted" })` 安全迁移到目标项目。

### 场景 E：查找本机学习资料目录
> 触发信号：用户说“看看这学期有哪些课”、“找一下某课程的课件 / 实验目录”。

1. 第一步：不传 `course`，调用 `allnota_academic_tree({ semester? })` 获取最新（或指定）学期的课程列表及一级模块胶囊（如 `Lec`、`Lab`、`HW`）。
2. 第二步：定位具体课程和子目录后，调用 `allnota_academic_tree({ semester, course, subPath? })` 展开该层文件清单（仅按需展开，避免无意义全盘遍历）。

### 场景 F：项目纳管与状态切换
> 触发信号：用户说“把新项目加进 AllNota”、“暂停/恢复某项目的提醒”、“看看哪些仓没推”。

1. **查代码仓同步状态**：调 `allnota_git_status()`；只汇报状态与提醒，不执行写 Git 操作。
2. **暂停 / 恢复项目**：调 `allnota_set_project_status({ projectId, status: "paused" | "active" })`。
3. **新增 / 编辑项目**：先调 `allnota_manage_projects({ action: "list" })` 查看现有域与项目结构，再调 `create` 或 `update`（建议顺带记录 `repoUrl` 与常用 `docs` 列表，方便跨设备参考）。

---

## 4. 常见错误码速查

- `INVALID_PROJECT_ID`：传入了未在 `workspace.json` 注册的 ID；检查返回体中的 `validProjectIds` 或调用 `allnota_manage_projects({ action: "list" })` 核对。
- `PRIVATE_ACCESS_DENIED`：目标属于隐私项目；先向用户确认是否要在当前会话展开隐私内容，获同意后再补传 `allowPrivate: true` / `includePrivate: true`。
- 查重错误 / 软冲突：切勿静默绕过，将已存在的冲突条目展示给用户由其决定改期或 `force: true` 放行。
