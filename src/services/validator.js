import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isWithinRoot } from './security.js';

export const LIMITS = Object.freeze({
  HANDOFF_SUMMARY_MAX: 2000,
  HANDOFF_LIST_MAX_ITEMS: 30,
  HANDOFF_ITEM_MAX_LEN: 500,
  DEADLINE_TITLE_MAX: 200,
  DEADLINE_COURSE_MAX: 40,
  DEADLINE_NOTE_MAX: 2000,
  INBOX_TEXT_MAX: 1000,
  INBOX_TAGS_MAX_ITEMS: 15,
  INBOX_TAG_MAX_LEN: 40,
  COURSE_NOTE_MAX: 1000,
  COURSE_LINKS_MAX_ITEMS: 20,
  COURSE_LINK_LABEL_MAX: 80,
  COURSE_LINK_URL_MAX: 1000,
  CONFIG_PATH_MAX_LEN: 300,
  MACHINE_NAME_MAX_LEN: 64,
  PROJECT_OVERRIDES_MAX_ENTRIES: 100,
  PROJECT_ID_MAX_LEN: 60,
  PROJECT_NAME_MAX_LEN: 80,
  PROJECT_REL_PATH_MAX_LEN: 260,
  PROJECT_REPO_URL_MAX_LEN: 500,
  PROJECT_DOCS_MAX_ITEMS: 20,
  PROJECT_DOC_PATH_MAX_LEN: 200,
  MCP_MAX_LINE_BYTES: 256 * 1024,
});

export function createValidationError(message, code = 'INVALID_INPUT', extra = {}) {
  const err = new Error(message);
  err.code = code;
  err.status = 400;
  Object.assign(err, extra);
  return err;
}

export function assertPlainObject(value, label = '请求参数') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw createValidationError(`${label}必须是 JSON 对象`);
  }
  return value;
}

export function assertNonEmptyString(value, fieldName, maxLen) {
  if (typeof value !== 'string') {
    throw createValidationError(`${fieldName} 必须是字符串`);
  }
  if (value.includes('\0')) {
    throw createValidationError(`${fieldName} 包含非法空字节`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw createValidationError(`${fieldName} 不能为空`);
  }
  if (maxLen && trimmed.length > maxLen) {
    throw createValidationError(`${fieldName} 长度超出限制（最多 ${maxLen} 字符）`);
  }
  return trimmed;
}

export function assertOptionalString(value, fieldName, maxLen, { allowEmpty = true } = {}) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw createValidationError(`${fieldName} 必须是字符串`);
  }
  if (value.includes('\0')) {
    throw createValidationError(`${fieldName} 包含非法空字节`);
  }
  const trimmed = value.trim();
  if (!allowEmpty && !trimmed) {
    throw createValidationError(`${fieldName} 不能为空字符串`);
  }
  if (maxLen && trimmed.length > maxLen) {
    throw createValidationError(`${fieldName} 长度超出限制（最多 ${maxLen} 字符）`);
  }
  return trimmed;
}

export function assertStringArray(value, fieldName, { maxItems, maxItemLen } = {}) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw createValidationError(`${fieldName} 必须是字符串数组`);
  }
  if (maxItems && value.length > maxItems) {
    throw createValidationError(`${fieldName} 条目数超出限制（最多 ${maxItems} 条）`);
  }
  const cleaned = [];
  for (let i = 0; i < value.length; i += 1) {
    const item = value[i];
    if (typeof item !== 'string') {
      throw createValidationError(`${fieldName}[${i}] 必须是字符串`);
    }
    if (item.includes('\0')) {
      throw createValidationError(`${fieldName}[${i}] 包含非法空字节`);
    }
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (maxItemLen && trimmed.length > maxItemLen) {
      throw createValidationError(`${fieldName}[${i}] 长度超出限制（最多 ${maxItemLen} 字符）`);
    }
    cleaned.push(trimmed);
  }
  return cleaned;
}

export function assertEnum(value, fieldName, allowedValues) {
  if (!allowedValues.includes(value)) {
    throw createValidationError(
      `无效的 ${fieldName}: "${value}"。允许值为: [${allowedValues.join(', ')}]`,
    );
  }
  return value;
}

export function assertBoundedInteger(value, fieldName, { min = 0, max = 100 } = {}) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw createValidationError(`${fieldName} 必须是 ${min}~${max} 之间的整数`);
  }
  return value;
}

export function parseStrictQueryInt(rawValue, fieldName, { defaultValue, min = 0, max = 100 } = {}) {
  if (rawValue === null || rawValue === undefined || rawValue === '') {
    return defaultValue;
  }
  if (!/^-?\d+$/.test(String(rawValue).trim())) {
    throw createValidationError(`查询参数 ${fieldName} 必须是整数`);
  }
  const parsed = Number.parseInt(String(rawValue).trim(), 10);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw createValidationError(`查询参数 ${fieldName} 必须在 ${min}~${max} 之间`);
  }
  return parsed;
}

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function getDaysInMonth(year, month) {
  const days = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return days[month - 1] || 0;
}

const STRICT_ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|([+-])(\d{2}):(\d{2}))?)?$/;

/**
 * 严格校验公历日期与 ISO-8601 时间字符串，彻底拦截 2026-02-29 / 2026-04-31 等 V8 自动进位假日期。
 */
export function parseStrictDueAt(rawDueAt) {
  if (typeof rawDueAt !== 'string') return null;
  const trimmed = rawDueAt.trim();
  if (!trimmed) return null;

  const match = trimmed.match(STRICT_ISO_DATE_RE);
  if (!match) return null;

  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);

  if (year < 1970 || year > 2100) return null;
  if (month < 1 || month > 12) return null;
  const maxDay = getDaysInMonth(year, month);
  if (day < 1 || day > maxDay) return null;

  const dateKey = `${match[1]}-${match[2]}-${match[3]}`;
  const hasTime = match[4] !== undefined;

  if (!hasTime) {
    const sortMs = Date.parse(`${dateKey}T23:59:59.999+08:00`);
    return { normalized: dateKey, dateKey, sortMs };
  }

  const hour = Number.parseInt(match[4], 10);
  const minute = Number.parseInt(match[5], 10);
  const second = match[6] !== undefined ? Number.parseInt(match[6], 10) : 0;
  if (hour > 23 || minute > 59 || second > 59) return null;

  if (match[9]) {
    const offH = Number.parseInt(match[10], 10);
    const offM = Number.parseInt(match[11], 10);
    if (offH > 23 || offM > 59) return null;
  }

  const hasExplicitZone = Boolean(match[8]);
  const isoForParse = hasExplicitZone ? trimmed : `${trimmed}+08:00`;
  const sortMs = Date.parse(isoForParse);
  if (Number.isNaN(sortMs)) return null;

  return {
    normalized: trimmed,
    dateKey,
    sortMs,
  };
}

function pathsSame(a, b) {
  if (!a || !b) return false;
  const normA = path.resolve(a);
  const normB = path.resolve(b);
  return process.platform === 'win32'
    ? normA.toLowerCase() === normB.toLowerCase()
    : normA === normB;
}

/**
 * 校验本机配置目录（dataDir / academicRoot）：
 * - 非空时必须为绝对路径，禁止控制字符与 Windows 非法通配字符
 * - 严禁指向磁盘根目录、系统目录、用户主目录本身或 AllNota 代码目录内部（dataDir 允许默认 appRoot/data）
 * - 若路径在磁盘上已存在，必须是文件夹而非普通文件
 */
export function validateConfigurableDirectoryPath(rawPath, fieldName, {
  appRoot,
  workspaceRoot,
  allowDefaultAppDataDir = false,
  allowWorkspaceRoot = false,
  allowAppRoot = false,
} = {}) {
  if (rawPath === undefined || rawPath === null) return undefined;
  if (typeof rawPath !== 'string') {
    throw createValidationError(`${fieldName} 必须是路径字符串`);
  }
  if (rawPath.includes('\0')) {
    throw createValidationError(`${fieldName} 包含非法空字节`);
  }

  const cleaned = rawPath.trim().replace(/^"(.*)"$/, '$1').trim();
  if (!cleaned) return '';

  if (cleaned.length > LIMITS.CONFIG_PATH_MAX_LEN) {
    throw createValidationError(`${fieldName} 路径过长（最多 ${LIMITS.CONFIG_PATH_MAX_LEN} 字符）`);
  }

  // 剥离盘符前缀后检查 Windows 非法路径字符
  const withoutDrive = process.platform === 'win32' ? cleaned.replace(/^[A-Za-z]:/, '') : cleaned;
  if (/[<>|?*\x00-\x1f]/.test(withoutDrive)) {
    throw createValidationError(`${fieldName} 包含非法路径字符`);
  }

  const isValidAbs = process.platform === 'win32'
    ? /^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/.test(cleaned)
    : path.isAbsolute(cleaned);
  if (!isValidAbs) {
    throw createValidationError(`${fieldName} 必须填写完整的绝对路径（例如 G:\\AllNota-Data 或 D:\\Study）`);
  }

  const resolved = path.resolve(cleaned);
  const parsedRoot = path.parse(resolved).root;
  if (pathsSame(resolved, parsedRoot)) {
    throw createValidationError(`${fieldName} 不能直接设为磁盘根目录 (${parsedRoot})，请指定专用子文件夹`);
  }

  if (pathsSame(resolved, os.homedir()) || pathsSame(resolved, os.tmpdir())) {
    throw createValidationError(`${fieldName} 不能直接设为用户主目录或系统临时根目录，请指定专用子文件夹`);
  }

  const protectedSystemRoots = [
    process.env.SystemRoot,
    process.env.WINDIR,
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'],
    process.env.ProgramData,
  ].filter(Boolean);

  for (const sysRoot of protectedSystemRoots) {
    if (isWithinRoot(resolved, sysRoot)) {
      throw createValidationError(`${fieldName} 禁止指向操作系统或程序安装受保护目录`);
    }
  }

  if (appRoot) {
    const defaultDataDir = path.resolve(appRoot, 'data');
    const isDefaultData = allowDefaultAppDataDir && pathsSame(resolved, defaultDataDir);
    const isSelfAppRoot = allowAppRoot && pathsSame(resolved, appRoot);
    if (!isDefaultData && !isSelfAppRoot && isWithinRoot(resolved, appRoot)) {
      throw createValidationError(`${fieldName} 禁止指向 AllNota 代码仓库目录内部`);
    }
  }

  if (!allowWorkspaceRoot && workspaceRoot && pathsSame(resolved, workspaceRoot)) {
    throw createValidationError(`${fieldName} 不能直接设为整个多项目工作区根目录`);
  }

  if (fs.existsSync(resolved)) {
    const stat = fs.statSync(resolved);
    if (!stat.isDirectory()) {
      throw createValidationError(`${fieldName} 指向的路径已存在但不是文件夹: ${resolved}`);
    }
  }

  return cleaned;
}

const SCP_GIT_URL_RE = /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[A-Za-z0-9._/@~-]+$/;

/**
 * 校验工作区相对子路径（用于 workspace.json 的 relativePath / repoRelativePath / docs）：
 * - 禁止绝对路径、盘符、UNC、控制字符及 .. 越界段
 * - 统一转换为 POSIX 斜杠 `/` 便于双机共享
 */
export function validateWorkspaceRelativeSubpath(raw, fieldName, maxLen = LIMITS.PROJECT_REL_PATH_MAX_LEN) {
  if (raw === undefined) return undefined;
  if (raw === null) return '';
  if (typeof raw !== 'string') {
    throw createValidationError(`${fieldName} 必须是字符串`);
  }
  if (raw.includes('\0')) {
    throw createValidationError(`${fieldName} 包含非法空字节`);
  }
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.length > maxLen) {
    throw createValidationError(`${fieldName} 长度超出限制（最多 ${maxLen} 字符）`);
  }
  if (/[<>|?*\x00-\x1f]/.test(trimmed)) {
    throw createValidationError(`${fieldName} 包含非法路径字符`);
  }
  if (/^[A-Za-z]:/.test(trimmed) || trimmed.startsWith('/') || trimmed.startsWith('\\')) {
    throw createValidationError(`${fieldName} 必须是相对路径，不能以盘符或斜杠开头`);
  }
  const normalized = trimmed.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\/+|\/+$/g, '');
  if (!normalized) return '';
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      throw createValidationError(`${fieldName} 禁止包含 "." 或 ".." 越界路径段`);
    }
  }
  return normalized;
}

/**
 * 校验可选 Git 仓库远端地址（仅允许 http/https/ssh URL 或标准 git@host:owner/repo.git，禁止空白与 Shell 注入字符）。
 */
export function validateGitRepoUrl(raw, fieldName = 'repoUrl') {
  if (raw === undefined) return undefined;
  if (raw === null) return '';
  if (typeof raw !== 'string') {
    throw createValidationError(`${fieldName} 必须是字符串`);
  }
  if (raw.includes('\0')) {
    throw createValidationError(`${fieldName} 包含非法空字节`);
  }
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.length > LIMITS.PROJECT_REPO_URL_MAX_LEN) {
    throw createValidationError(`${fieldName} 长度超出限制（最多 ${LIMITS.PROJECT_REPO_URL_MAX_LEN} 字符）`);
  }
  if (/[\s`$;|&><"'\x00-\x1f]/.test(trimmed)) {
    throw createValidationError(`${fieldName} 包含空白或非法特殊字符`);
  }
  if (SCP_GIT_URL_RE.test(trimmed)) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (!['https:', 'http:', 'ssh:'].includes(parsed.protocol) || !parsed.hostname) {
      throw new Error('unsupported protocol');
    }
    return trimmed;
  } catch {
    throw createValidationError(
      `${fieldName} 必须是合法的 Git 地址（支持 https://...、ssh://... 或 git@host:owner/repo.git）`,
    );
  }
}

function checkSchemaValueType(value, propSchema, fieldName) {
  const expectedType = propSchema.type;
  if (!expectedType) return;

  if (expectedType === 'string') {
    if (typeof value !== 'string') {
      throw createValidationError(`参数 "${fieldName}" 必须是字符串`);
    }
    if (value.includes('\0')) {
      throw createValidationError(`参数 "${fieldName}" 包含非法空字节`);
    }
    if (propSchema.maxLength !== undefined && value.length > propSchema.maxLength) {
      throw createValidationError(`参数 "${fieldName}" 超出最大长度 ${propSchema.maxLength}`);
    }
  } else if (expectedType === 'boolean') {
    if (typeof value !== 'boolean') {
      throw createValidationError(`参数 "${fieldName}" 必须是布尔值 (true/false)`);
    }
  } else if (expectedType === 'integer') {
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      throw createValidationError(`参数 "${fieldName}" 必须是整数`);
    }
    if (propSchema.minimum !== undefined && value < propSchema.minimum) {
      throw createValidationError(`参数 "${fieldName}" 不能小于 ${propSchema.minimum}`);
    }
    if (propSchema.maximum !== undefined && value > propSchema.maximum) {
      throw createValidationError(`参数 "${fieldName}" 不能大于 ${propSchema.maximum}`);
    }
  } else if (expectedType === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw createValidationError(`参数 "${fieldName}" 必须是有效数字`);
    }
  } else if (expectedType === 'array') {
    if (!Array.isArray(value)) {
      throw createValidationError(`参数 "${fieldName}" 必须是数组`);
    }
    if (propSchema.maxItems !== undefined && value.length > propSchema.maxItems) {
      throw createValidationError(`参数 "${fieldName}" 数组长度不能超过 ${propSchema.maxItems}`);
    }
    if (propSchema.items) {
      for (let i = 0; i < value.length; i += 1) {
        checkSchemaValueType(value[i], propSchema.items, `${fieldName}[${i}]`);
      }
    }
  } else if (expectedType === 'object') {
    assertPlainObject(value, `参数 "${fieldName}"`);
  }
}

/**
 * 零依赖 JSON Schema 子集运行时校验器（供 MCP tools/call 与接口层统一阻断未知字段、错类型与非法枚举）。
 */
export function validateAgainstSchema(rawArgs, schema, { toolName = 'tool' } = {}) {
  const args = rawArgs === undefined || rawArgs === null ? {} : rawArgs;
  assertPlainObject(args, `${toolName} 参数`);

  if (!schema || schema.type !== 'object') return args;
  const properties = schema.properties || {};

  if (schema.additionalProperties === false) {
    for (const key of Object.keys(args)) {
      if (!Object.prototype.hasOwnProperty.call(properties, key)) {
        throw createValidationError(
          `工具 ${toolName} 不支持未知参数 "${key}"。允许参数为: [${Object.keys(properties).join(', ')}]`,
        );
      }
    }
  }

  if (Array.isArray(schema.required)) {
    for (const reqKey of schema.required) {
      if (args[reqKey] === undefined || args[reqKey] === null) {
        throw createValidationError(`工具 ${toolName} 缺少必填参数 "${reqKey}"`);
      }
    }
  }

  for (const [key, value] of Object.entries(args)) {
    if (value === undefined) continue;
    const propSchema = properties[key];
    if (!propSchema) continue;

    checkSchemaValueType(value, propSchema, key);

    // projectId / targetProjectId 交由业务层 assertValidProjectId 抛出带 validProjectIds 的专用错误码
    if (Array.isArray(propSchema.enum) && key !== 'projectId' && key !== 'targetProjectId') {
      assertEnum(value, key, propSchema.enum);
    }
  }

  return args;
}
