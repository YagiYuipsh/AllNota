import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import { getAcademicOverview, listAcademicDirectory } from './services/academic-tree.js';
import {
  createProject,
  createRuntimeContext,
  getValidProjectIds,
  listProjectsWithLocalMeta,
  loadLocalConfig,
  loadWorkspaceConfig,
  refreshRuntimeDataContext,
  UNSORTED_BUCKET,
  updateProject,
  updateProjectStatus,
} from './services/config.js';
import { clearGitStatusCache, scanManagedRepos } from './services/git-scanner.js';
import { getHandoff, getOverview, saveHandoff } from './services/handoff-service.js';
import { createLogger, redirectConsoleToStderr } from './services/logger.js';
import {
  addDeadline,
  addInboxItem,
  listDeadlines,
  listInboxItems,
  updateDeadline,
  updateInboxItem,
} from './services/record-service.js';
import { LIMITS, validateAgainstSchema } from './services/validator.js';

const SERVER_INFO = {
  name: 'allnota',
  version: '0.1.0',
};

export const MCP_SERVER_INSTRUCTIONS = [
  'AllNota 是用户的个人多任务中枢工作台（跨会话/跨设备交接、DDL 雷达、Idea Inbox、学习资料目录、只读多仓 Git 同步状态与项目清单）。',
  '1. 何时主动调用：用户要求接手/延续跨会话或跨设备进度时先调 allnota_overview / allnota_get_handoff；收工或换设备前调 allnota_save_handoff；涉及截止日期、灵感、课程目录、项目增改或暂停提醒时调用对应 allnota_* 工具。',
  '2. Handoff 边界：allnota_save_handoff 仅写短期会话上下文（刚完成什么、关键决策、下一步 1~3 项、核心文件，总计 ≤15 行），不替代各项目仓库的 STATUS.md / PLAN.md。',
  '3. 隐私铁律：isPrivate=true 的隐私项目默认折叠；严禁在普通会话中传 includePrivate=true 或 allowPrivate=true，必须经用户明确确认进入隐私会话后才可展开或编辑。',
  '4. DDL 查重：study-courses 新增 DDL 必填 course；触发同名异日或标题包含软冲突时必须向用户确认是改期还是独立新建，禁止未经确认擅自传 force=true。',
  '5. Git 只读边界：MCP 仅提供只读 allnota_git_status（默认忽略 paused 项目）；任何 fetch / pull --ff-only / 受控 push 均引导用户在 Web 看板（http://127.0.0.1:4390）人工确认执行。',
].join('\n');

const SUPPORTED_PROTOCOL_VERSIONS = new Set([
  '2024-11-05',
  '2025-03-26',
  '2025-06-18',
  '2025-11-25',
]);

export function buildToolDefinitions(ctx) {
  const workspace = loadWorkspaceConfig(ctx);
  const projectIds = getValidProjectIds(workspace);
  const inboxProjectIds = [...projectIds, UNSORTED_BUCKET];
  const domainIds = workspace.domains.map((d) => d.id);

  return [
    {
      name: 'allnota_overview',
      description:
        '获取 AllNota 工作台全局轻量索引（各项目状态、更新时间、非隐私短标题、临近 DDL、未归类想法数及 AllNota 本地未同步提示）。默认 includePrivate=false，严禁在非隐私任务中展开 personal 域。',
      inputSchema: {
        type: 'object',
        properties: {
          domain: {
            type: 'string',
            enum: domainIds,
            description: '可选：按领域过滤（来自 workspace.json 中定义的 domain ID）',
          },
          includePrivate: {
            type: 'boolean',
            default: false,
            description: '是否展开 isPrivate=true 的隐私板块标题与 DDL；必须经用户明确确认后才可设为 true',
          },
          includePaused: {
            type: 'boolean',
            default: false,
            description: '是否包含已设为 paused（免打扰/忽略同步与提醒）的项目详情，默认 false',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'allnota_get_handoff',
      description:
        '读取指定项目的最新跨设备交接记录（上次做到哪、关键决策、下一步及核心文件）。隐私项目必须经用户确认后传 allowPrivate=true 才能展开。',
      inputSchema: {
        type: 'object',
        properties: {
          projectId: {
            type: 'string',
            enum: projectIds,
            description: '合法项目 ID（来自 workspace.json）',
          },
          allowPrivate: {
            type: 'boolean',
            default: false,
            description: '仅在用户确认当前会话进入该隐私板块后设为 true',
          },
          historyLimit: {
            type: 'integer',
            minimum: 0,
            maximum: 20,
            default: 0,
            description: '可选：额外返回最近几条历史交接记录',
          },
        },
        required: ['projectId'],
        additionalProperties: false,
      },
    },
    {
      name: 'allnota_save_handoff',
      description:
        '保存一条新的短期会话交接记录（只追加独立时间戳文件，60 秒内同内容自动幂等防抖）。不修改各项目仓库的 STATUS.md。',
      inputSchema: {
        type: 'object',
        properties: {
          projectId: {
            type: 'string',
            enum: projectIds,
            description: '合法项目 ID',
          },
          summary: {
            type: 'string',
            maxLength: LIMITS.HANDOFF_SUMMARY_MAX,
            description: '本次对话刚完成的核心成果（简明扼要）',
          },
          decisions: {
            type: 'array',
            maxItems: LIMITS.HANDOFF_LIST_MAX_ITEMS,
            items: { type: 'string', maxLength: LIMITS.HANDOFF_ITEM_MAX_LEN },
            description: '本次拍板的关键决策或避坑点',
          },
          nextSteps: {
            type: 'array',
            maxItems: LIMITS.HANDOFF_LIST_MAX_ITEMS,
            items: { type: 'string', maxLength: LIMITS.HANDOFF_ITEM_MAX_LEN },
            description: '下一次开工/换设备直接接手的 1~3 个具体下一步',
          },
          keyFiles: {
            type: 'array',
            maxItems: LIMITS.HANDOFF_LIST_MAX_ITEMS,
            items: { type: 'string', maxLength: LIMITS.HANDOFF_ITEM_MAX_LEN },
            description: '核心涉及的相对文件路径',
          },
        },
        required: ['projectId', 'summary'],
        additionalProperties: false,
      },
    },
    {
      name: 'allnota_manage_inbox',
      description: '管理 Idea Inbox 想法池：支持列出（list）、随手记（add，带去重）以及更新状态/归档/转正到指定项目（update）。',
      inputSchema: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['list', 'add', 'update'],
            description: '操作类型',
          },
          projectId: {
            type: 'string',
            enum: inboxProjectIds,
            description: '目标项目 ID（add/update 默认为 _unsorted）',
          },
          domain: {
            type: 'string',
            enum: domainIds,
            description: '仅 list：按领域过滤',
          },
          status: {
            type: 'string',
            enum: ['open', 'promoted', 'archived', 'all'],
            description: 'list 过滤状态（默认 open）或 update 新状态',
          },
          includePrivate: {
            type: 'boolean',
            default: false,
            description: '仅 list：是否包含隐私项目下的想法',
          },
          id: {
            type: 'string',
            maxLength: 120,
            description: '仅 update：要修改的想法记录 ID',
          },
          text: {
            type: 'string',
            maxLength: LIMITS.INBOX_TEXT_MAX,
            description: 'add 必填 / update 可选：想法内容',
          },
          tags: {
            type: 'array',
            maxItems: LIMITS.INBOX_TAGS_MAX_ITEMS,
            items: { type: 'string', maxLength: LIMITS.INBOX_TAG_MAX_LEN },
            description: '可选标签列表',
          },
          targetProjectId: {
            type: 'string',
            enum: inboxProjectIds,
            description: '仅 update：将想法从当前目录迁移/转正到目标项目目录',
          },
        },
        required: ['action'],
        additionalProperties: false,
      },
    },
    {
      name: 'allnota_manage_deadlines',
      description:
        '管理 DDL 雷达：支持列出（list）、新增（add，按项目+课程精准名称查重，study-courses 必填 course）与更新/标完成（update）。',
      inputSchema: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['list', 'add', 'update'],
            description: '操作类型',
          },
          projectId: {
            type: 'string',
            enum: projectIds,
            description: 'add/update 必填；list 可选过滤',
          },
          domain: {
            type: 'string',
            enum: domainIds,
            description: '仅 list：按领域过滤',
          },
          course: {
            type: 'string',
            maxLength: LIMITS.DEADLINE_COURSE_MAX,
            description: '课程代码（如 CS101）；当 projectId=study-courses 时 add 必填',
          },
          status: {
            type: 'string',
            enum: ['todo', 'done', 'cancelled', 'all'],
            description: 'list 过滤状态（默认 todo）或 update 新状态',
          },
          includePrivate: {
            type: 'boolean',
            default: false,
            description: '仅 list：是否包含隐私板块 DDL（注意：study-courses 默认非隐私）',
          },
          includePaused: {
            type: 'boolean',
            default: false,
            description: '仅 list：是否包含已设为 paused 项目的 DDL，默认 false（忽略已暂停项目提醒）',
          },
          id: {
            type: 'string',
            maxLength: 120,
            description: '仅 update：要修改的 DDL 记录 ID',
          },
          title: {
            type: 'string',
            maxLength: LIMITS.DEADLINE_TITLE_MAX,
            description: 'add 必填 / update 可选：DDL 标题',
          },
          dueAt: {
            type: 'string',
            maxLength: 64,
            description: 'add 必填 / update 可选：ISO 日期或时间（如 2026-12-28 或 2026-12-28T23:59:00+08:00）',
          },
          note: {
            type: 'string',
            maxLength: LIMITS.DEADLINE_NOTE_MAX,
            description: '可选备注',
          },
          ackDuplicate: {
            type: 'boolean',
            description: '可选：标记确认非重复（豁免重名提醒横幅）',
          },
          force: {
            type: 'boolean',
            default: false,
            description: '仅 add：当触发同名不同日或标题包含软警告时，经用户确认后传 true 放行',
          },
        },
        required: ['action'],
        additionalProperties: false,
      },
    },
    {
      name: 'allnota_academic_tree',
      description:
        '按层懒加载读取本机学习资料目录（academicRoot）：不传 course 时返回学期列表与选中学期下的课程及一级模块胶囊；传入 semester + course (+ subPath) 时展开该层文件列表。',
      inputSchema: {
        type: 'object',
        properties: {
          semester: {
            type: 'string',
            maxLength: 80,
            description: '可选：学期名（如 2627Fall），不传默认选中最新学期',
          },
          course: {
            type: 'string',
            maxLength: 120,
            description: '可选：课程目录名（如 CS101），传入后读取该课程或子模块文件列表',
          },
          subPath: {
            type: 'string',
            maxLength: 260,
            description: '可选：课程下的子目录路径（如 Lec 或 pa）',
          },
          showHidden: {
            type: 'boolean',
            default: false,
            description: '是否显示 tmp / __pycache__ 等默认过滤的临时目录',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'allnota_git_status',
      description:
        '查看纳管活跃 Git 仓库的只读同步状态（默认自动忽略 status=paused 的项目仓库，不汇报其未提交/未推送改动）。',
      inputSchema: {
        type: 'object',
        properties: {
          forceRefresh: {
            type: 'boolean',
            default: false,
            description: '是否跳过 30 秒缓存强制重扫本地状态（不会触发联网 fetch）',
          },
          includePaused: {
            type: 'boolean',
            default: false,
            description: '是否把已设为 paused 的项目仓库也一并列出查看，默认 false（彻底忽略）',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'allnota_set_project_status',
      description:
        '切换工作台项目的 active / paused 状态（与文件夹物理路径无关；设为 paused 后将全面忽略该项目的未提交/未同步提醒、一键拉取与全局 DDL 提醒）。',
      inputSchema: {
        type: 'object',
        properties: {
          projectId: {
            type: 'string',
            enum: projectIds.filter((id) => id !== 'allnota'),
            description: '要切换状态的项目 ID（allnota 自身固定保持 active）',
          },
          status: {
            type: 'string',
            enum: ['active', 'paused'],
            description: '目标状态：active（开启提醒与同步）或 paused（暂停提醒与同步）',
          },
        },
        required: ['projectId', 'status'],
        additionalProperties: false,
      },
    },
    {
      name: 'allnota_manage_projects',
      description:
        '管理工作台项目清单（写入共享 workspace.json 并经云盘同步至所有设备）：支持列出项目及本机路径状态（list）、新增项目（create）与编辑项目元数据（update，支持可选 repoUrl）。',
      inputSchema: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['list', 'create', 'update'],
            description: '操作类型',
          },
          id: {
            type: 'string',
            maxLength: LIMITS.PROJECT_ID_MAX_LEN,
            description: 'create 必填：新项目唯一 ID（小写字母/数字/短横线/下划线）；update 也可替代 projectId',
          },
          projectId: {
            type: 'string',
            enum: projectIds,
            description: 'update 必填（或传 id）：要编辑的已有项目 ID',
          },
          name: {
            type: 'string',
            maxLength: LIMITS.PROJECT_NAME_MAX_LEN,
            description: 'create 必填 / update 可选：项目显示名称',
          },
          domain: {
            type: 'string',
            enum: domainIds,
            description: 'create 必填 / list、update 可选：所属领域 ID',
          },
          status: {
            type: 'string',
            enum: ['active', 'paused'],
            description: '可选：项目状态（create 默认 active）',
          },
          isPrivate: {
            type: 'boolean',
            description: '可选：是否属于隐私域（默认 false）',
          },
          relativePath: {
            type: 'string',
            maxLength: LIMITS.PROJECT_REL_PATH_MAX_LEN,
            description: '可选：相对于 workspaceRoot 的共享相对路径（如 projects/active/my-app），留空表示仅按本机映射或纯云端记录',
          },
          repoRelativePath: {
            type: 'string',
            maxLength: LIMITS.PROJECT_REL_PATH_MAX_LEN,
            description: '可选：当 Git 仓库位于项目上级目录时的仓库相对路径',
          },
          syncRepo: {
            type: 'boolean',
            description: '可选：是否纳入两地 Git 同步中心（默认 false）',
          },
          syncPriority: {
            type: 'integer',
            minimum: 1,
            maximum: 99,
            description: '可选：同步中心排序权重（1~99，数字越小越靠前）',
          },
          repoUrl: {
            type: 'string',
            maxLength: LIMITS.PROJECT_REPO_URL_MAX_LEN,
            description: '可选：Git 远端地址（支持 https://...、ssh://... 或 git@host:owner/repo.git），便于跨机克隆参考',
          },
          docs: {
            type: 'array',
            maxItems: LIMITS.PROJECT_DOCS_MAX_ITEMS,
            items: { type: 'string', maxLength: LIMITS.PROJECT_DOC_PATH_MAX_LEN },
            description: '可选：常用预览文档相对路径列表（如 ["AGENTS.md", "README.md"]）',
          },
          allowPrivate: {
            type: 'boolean',
            default: false,
            description: '仅 update：编辑 isPrivate=true 的隐私项目时，必须经用户确认后传 true',
          },
          includePrivate: {
            type: 'boolean',
            default: false,
            description: '仅 list：是否展开隐私项目的路径、文档与远端地址详情',
          },
          includePaused: {
            type: 'boolean',
            default: true,
            description: '仅 list：是否包含 paused 项目（默认 true）',
          },
        },
        required: ['action'],
        additionalProperties: false,
      },
    },
  ];
}

async function executeTool(ctx, name, args, logger) {
  if (typeof name !== 'string' || !name.trim()) {
    throw Object.assign(new Error('工具名称不能为空'), { code: 'INVALID_INPUT' });
  }
  const toolDef = buildToolDefinitions(ctx).find((t) => t.name === name);
  if (!toolDef) {
    throw Object.assign(new Error(`未知工具: ${name}`), { code: 'UNKNOWN_TOOL' });
  }

  const input = validateAgainstSchema(args, toolDef.inputSchema, { toolName: name });

  switch (name) {
    case 'allnota_overview':
      return getOverview(ctx, input, { logger });
    case 'allnota_get_handoff':
      return getHandoff(ctx, input, { logger });
    case 'allnota_save_handoff':
      return saveHandoff(ctx, input, { logger });
    case 'allnota_manage_inbox': {
      if (input.action === 'list') return listInboxItems(ctx, input, { logger });
      if (input.action === 'add') return addInboxItem(ctx, input, { logger });
      if (input.action === 'update') return updateInboxItem(ctx, input, { logger });
      throw Object.assign(new Error(`未知 inbox action: ${input.action}`), { code: 'INVALID_INPUT' });
    }
    case 'allnota_manage_deadlines': {
      if (input.action === 'list') return listDeadlines(ctx, input, { logger });
      if (input.action === 'add') return addDeadline(ctx, input, { logger });
      if (input.action === 'update') return updateDeadline(ctx, input, { logger });
      throw Object.assign(new Error(`未知 deadlines action: ${input.action}`), { code: 'INVALID_INPUT' });
    }
    case 'allnota_academic_tree': {
      if (input.course) {
        return listAcademicDirectory(ctx, input, { logger });
      }
      return getAcademicOverview(ctx, input, { logger });
    }
    case 'allnota_git_status':
      return await scanManagedRepos(
        ctx,
        { forceRefresh: input.forceRefresh === true, includePaused: input.includePaused === true },
        { logger },
      );
    case 'allnota_set_project_status': {
      const updated = updateProjectStatus(ctx, input, { logger });
      clearGitStatusCache(updated.projectId);
      return updated;
    }
    case 'allnota_manage_projects': {
      const { action, ...rest } = input;
      if (action === 'list') {
        return listProjectsWithLocalMeta(
          ctx,
          {
            domain: rest.domain,
            includePrivate: rest.includePrivate === true,
            includePaused: rest.includePaused !== false,
          },
          { logger },
        );
      }
      if (action === 'create') {
        const created = createProject(ctx, rest, { logger });
        clearGitStatusCache();
        return { ok: true, project: created };
      }
      if (action === 'update') {
        const updated = updateProject(ctx, rest, { logger });
        clearGitStatusCache(updated.id);
        return { ok: true, project: updated };
      }
      throw Object.assign(new Error(`未知 projects action: ${action}`), { code: 'INVALID_INPUT' });
    }
    default:
      throw Object.assign(new Error(`未知工具: ${name}`), { code: 'UNKNOWN_TOOL' });
  }
}

export function createMcpHandler(ctx, { logger } = {}) {
  return async function handleMessage(msg) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0') {
      return {
        jsonrpc: '2.0',
        id: msg?.id ?? null,
        error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request' },
      };
    }

    const { id, method, params } = msg;
    const isNotification = id === undefined;

    if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
      return null;
    }

    if (method === 'ping') {
      return isNotification ? null : { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'initialize') {
      const requested = params?.protocolVersion;
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requested) ? requested : '2025-03-26';
      logger?.info('mcp_initialize', { requestedVersion: requested, protocolVersion });
      return isNotification ? null : {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions: MCP_SERVER_INSTRUCTIONS,
        },
      };
    }

    if (method === 'tools/list') {
      refreshRuntimeDataContext(ctx, { logger });
      const tools = buildToolDefinitions(ctx);
      logger?.debug('mcp_tools_list', { count: tools.length });
      return isNotification ? null : { jsonrpc: '2.0', id, result: { tools } };
    }

    if (method === 'tools/call') {
      refreshRuntimeDataContext(ctx, { logger });
      const toolName = params?.name;
      const toolArgs = params?.arguments ?? {};
      const startMs = Date.now();

      try {
        const result = await executeTool(ctx, toolName, toolArgs, logger);
        logger?.info('mcp_tool_call', {
          tool: toolName,
          projectId: toolArgs?.projectId || null,
          action: toolArgs?.action || null,
          ok: true,
          durationMs: Date.now() - startMs,
        });
        return isNotification ? null : {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
            isError: false,
          },
        };
      } catch (err) {
        logger?.warn('mcp_tool_error', {
          tool: toolName,
          projectId: toolArgs?.projectId || null,
          action: toolArgs?.action || null,
          code: err.code || 'INTERNAL_ERROR',
          durationMs: Date.now() - startMs,
          error: err,
        });
        return isNotification ? null : {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{
              type: 'text',
              text: JSON.stringify({
                error: err.message,
                code: err.code || 'INTERNAL_ERROR',
                ...(err.validProjectIds ? { validProjectIds: err.validProjectIds } : {}),
              }, null, 2),
            }],
            isError: true,
          },
        };
      }
    }

    if (isNotification) return null;
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  };
}

function startStdioServer() {
  const ctx = createRuntimeContext();
  const { config: localConfig } = loadLocalConfig(ctx);
  const logger = createLogger({
    logsDir: ctx.logsDir,
    processType: 'mcp',
    level: process.env.ALLNOTA_LOG_LEVEL || localConfig.logLevel,
    mirrorToStderr: true,
  });

  // 关键保护：启动第一时刻重定向 console.*，绝不让调试日志污染 stdout 协议通道
  redirectConsoleToStderr(logger);

  process.on('uncaughtException', (err) => {
    logger.error('mcp_uncaught_exception', { error: err });
  });
  process.on('unhandledRejection', (reason) => {
    logger.error('mcp_unhandled_rejection', { error: reason instanceof Error ? reason : new Error(String(reason)) });
  });

  logger.info('mcp_started', {
    nodeVersion: process.version,
    workspaceRoot: ctx.workspaceRoot,
    machineName: localConfig.machineName,
  });

  const handleMessage = createMcpHandler(ctx, { logger });
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

  // 串行队列处理请求，确保异步工具响应顺序稳定
  let queue = Promise.resolve();
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    const lineBytes = Buffer.byteLength(trimmed, 'utf8');
    if (lineBytes > LIMITS.MCP_MAX_LINE_BYTES) {
      logger.warn('mcp_payload_too_large', { lineBytes });
      process.stdout.write(`${JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Request payload exceeds 256KB limit' },
      })}\n`);
      return;
    }

    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      logger.error('mcp_parse_error', { error: err, lineLength: trimmed.length });
      process.stdout.write(`${JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' },
      })}\n`);
      return;
    }

    queue = queue.then(async () => {
      const response = await handleMessage(parsed);
      if (response) {
        process.stdout.write(`${JSON.stringify(response)}\n`);
      }
    }).catch((err) => {
      logger.error('mcp_dispatch_error', { error: err });
    });
  });

  rl.on('close', () => {
    queue.finally(() => {
      logger.info('mcp_stopped', { reason: 'stdin_closed' });
      process.exit(0);
    });
  });
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  startStdioServer();
}
