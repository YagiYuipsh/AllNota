import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isWithinRoot } from './security.js';
import { atomicWriteJson } from './store.js';
import {
  assertBoundedInteger,
  assertEnum,
  assertNonEmptyString,
  assertPlainObject,
  assertStringArray,
  createValidationError,
  LIMITS,
  validateConfigurableDirectoryPath,
  validateGitRepoUrl,
  validateWorkspaceRelativeSubpath,
} from './validator.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_APP_ROOT = path.resolve(__dirname, '..', '..');

export const UNSORTED_BUCKET = '_unsorted';

const ALLOWED_LOCAL_CONFIG_KEYS = new Set([
  'machineName',
  'dataDir',
  'workspaceRoot',
  'academicRoot',
  'projectOverrides',
  'port',
  'logLevel',
]);

const ALLOWED_PROJECT_OVERRIDE_KEYS = new Set(['path', 'repoPath', 'notPresent']);
const PROJECT_ID_RE = /^[a-z0-9_-]+$/i;
const NEW_PROJECT_ID_RE = /^[a-z0-9][a-z0-9_-]{1,59}$/;
const ALLOWED_PROJECT_CREATE_KEYS = new Set([
  'id',
  'name',
  'domain',
  'status',
  'isPrivate',
  'relativePath',
  'repoRelativePath',
  'syncRepo',
  'syncPriority',
  'repoUrl',
  'docs',
]);
const ALLOWED_PROJECT_UPDATE_KEYS = new Set([
  'id',
  'projectId',
  'name',
  'domain',
  'status',
  'isPrivate',
  'allowPrivate',
  'relativePath',
  'repoRelativePath',
  'syncRepo',
  'syncPriority',
  'repoUrl',
  'docs',
]);

function normalizePathInput(rawPath) {
  if (typeof rawPath !== 'string') return '';
  return rawPath.trim().replace(/^"(.*)"$/, '$1').trim();
}

function pathsEqual(a, b) {
  const normA = path.resolve(a);
  const normB = path.resolve(b);
  return process.platform === 'win32'
    ? normA.toLowerCase() === normB.toLowerCase()
    : normA === normB;
}

function resolveConfiguredDataDir(appRoot, rawDataDir) {
  const cleaned = normalizePathInput(rawDataDir);
  if (!cleaned) {
    return path.resolve(appRoot, 'data');
  }
  return path.isAbsolute(cleaned) ? path.resolve(cleaned) : path.resolve(appRoot, cleaned);
}

function readLocalConfigRawFields(localConfigPath) {
  if (!fs.existsSync(localConfigPath)) {
    return { dataDir: '', workspaceRoot: '' };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(localConfigPath, 'utf8'));
    return {
      dataDir: normalizePathInput(parsed?.dataDir),
      workspaceRoot: normalizePathInput(parsed?.workspaceRoot),
    };
  } catch {
    return { dataDir: '', workspaceRoot: '' };
  }
}

function resolveConfiguredWorkspaceRoot(defaultWorkspaceRoot, rawWorkspaceRoot) {
  const cleaned = normalizePathInput(rawWorkspaceRoot);
  if (!cleaned) {
    return path.resolve(defaultWorkspaceRoot);
  }
  if (!path.isAbsolute(cleaned)) {
    return path.resolve(defaultWorkspaceRoot);
  }
  return path.resolve(cleaned);
}

function sanitizeProjectOverridesForRead(rawOverrides) {
  if (!rawOverrides || typeof rawOverrides !== 'object' || Array.isArray(rawOverrides)) {
    return {};
  }
  const clean = {};
  for (const [projectId, entry] of Object.entries(rawOverrides)) {
    if (!PROJECT_ID_RE.test(projectId) || !entry || typeof entry !== 'object' || Array.isArray(entry)) {
      continue;
    }
    const normalized = {};
    const customPath = normalizePathInput(entry.path);
    const customRepoPath = normalizePathInput(entry.repoPath);
    const notPresent = projectId !== 'allnota' && entry.notPresent === true;

    if (customPath) normalized.path = customPath;
    if (customRepoPath) normalized.repoPath = customRepoPath;
    if (notPresent) normalized.notPresent = true;

    if (Object.keys(normalized).length > 0) {
      clean[projectId] = normalized;
    }
  }
  return clean;
}

function validateProjectOverrides(rawOverrides, { appRoot, workspaceRoot } = {}) {
  assertPlainObject(rawOverrides, 'projectOverrides');
  const entries = Object.entries(rawOverrides);
  if (entries.length > LIMITS.PROJECT_OVERRIDES_MAX_ENTRIES) {
    throw createValidationError(`projectOverrides 条目数超出限制（最多 ${LIMITS.PROJECT_OVERRIDES_MAX_ENTRIES} 条）`);
  }

  const next = {};
  for (const [projectId, rawEntry] of entries) {
    if (!PROJECT_ID_RE.test(projectId) || projectId.length > 80) {
      throw createValidationError(`projectOverrides 包含非法项目 ID: "${projectId}"`);
    }
    if (rawEntry === null || rawEntry === undefined) continue;
    assertPlainObject(rawEntry, `projectOverrides.${projectId}`);

    for (const key of Object.keys(rawEntry)) {
      if (!ALLOWED_PROJECT_OVERRIDE_KEYS.has(key)) {
        throw createValidationError(`projectOverrides.${projectId} 不支持未知字段: "${key}"`);
      }
    }

    if (rawEntry.notPresent !== undefined && typeof rawEntry.notPresent !== 'boolean') {
      throw createValidationError(`projectOverrides.${projectId}.notPresent 必须是布尔值`);
    }
    if (projectId === 'allnota' && rawEntry.notPresent === true) {
      throw createValidationError('AllNota 工作台自身不能标记为本机无此项目 (notPresent)');
    }

    const validatedPath = rawEntry.path !== undefined
      ? validateConfigurableDirectoryPath(rawEntry.path, `projectOverrides.${projectId}.path`, {
        appRoot,
        workspaceRoot,
        allowAppRoot: projectId === 'allnota',
      })
      : '';

    const validatedRepoPath = rawEntry.repoPath !== undefined
      ? validateConfigurableDirectoryPath(rawEntry.repoPath, `projectOverrides.${projectId}.repoPath`, {
        appRoot,
        workspaceRoot,
        allowAppRoot: projectId === 'allnota',
      })
      : '';

    const normalized = {};
    if (validatedPath) normalized.path = validatedPath;
    if (validatedRepoPath) normalized.repoPath = validatedRepoPath;
    if (rawEntry.notPresent === true) normalized.notPresent = true;

    if (Object.keys(normalized).length > 0) {
      next[projectId] = normalized;
    }
  }

  return next;
}

function applyDataDirToContext(ctx, resolvedDataDir) {
  const target = path.resolve(resolvedDataDir);
  ctx.dataDir = target;
  ctx.isExternalDataDir = !pathsEqual(target, ctx.defaultDataDir);
  ctx.projectsDataDir = path.join(target, 'projects');
  ctx.workspaceConfigPath = path.join(target, 'workspace.json');
  ctx.academicMetaPath = path.join(target, 'academic-meta.json');
  return ctx;
}

/**
 * 清洗设备名用于安全拼接文件名：仅保留 ASCII 字母、数字和短横线。
 */
export function sanitizeMachineName(rawName) {
  const candidate = typeof rawName === 'string' && rawName.trim() ? rawName.trim() : os.hostname();
  const cleaned = candidate.replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
  return cleaned || 'LocalPC';
}

function validateExplicitMachineName(rawName) {
  if (typeof rawName !== 'string') {
    throw createValidationError('machineName 必须是字符串');
  }
  if (rawName.includes('\0')) {
    throw createValidationError('machineName 包含非法空字节');
  }
  const trimmed = rawName.trim();
  if (!trimmed) {
    throw createValidationError('machineName 不能为空');
  }
  if (trimmed.length > LIMITS.MACHINE_NAME_MAX_LEN) {
    throw createValidationError(`machineName 长度超出限制（最多 ${LIMITS.MACHINE_NAME_MAX_LEN} 字符）`);
  }
  if (!/[A-Za-z0-9]/.test(trimmed)) {
    throw createValidationError('machineName 必须包含至少一个英文字母或数字（用于跨机同步文件名标识）');
  }
  return sanitizeMachineName(trimmed);
}

/**
 * 从 AllNota 目录向上查找工作区根目录（不写死盘符）。
 */
export function discoverWorkspaceRoot(appRoot) {
  let current = path.resolve(appRoot);
  for (let i = 0; i < 6; i += 1) {
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
    const hasAgents = fs.existsSync(path.join(current, 'AGENTS.md'));
    const hasProjects = fs.existsSync(path.join(current, 'projects'));
    if (hasAgents && hasProjects) {
      return current;
    }
  }
  // 兜底：若位于 projects/active/AllNota，向上三层
  return path.resolve(appRoot, '..', '..', '..');
}

export function ensureDataDirInitialized(ctx, { logger } = {}) {
  fs.mkdirSync(ctx.dataDir, { recursive: true });
  fs.mkdirSync(ctx.projectsDataDir, { recursive: true });

  const templateFiles = ['workspace.json', 'academic-meta.json'];
  const initialized = [];
  for (const filename of templateFiles) {
    const targetPath = path.join(ctx.dataDir, filename);
    if (fs.existsSync(targetPath)) continue;
    const templatePath = path.join(ctx.templateDataDir, filename);
    if (fs.existsSync(templatePath)) {
      fs.copyFileSync(templatePath, targetPath);
      initialized.push(filename);
    }
  }
  if (initialized.length > 0) {
    logger?.info('data_dir_initialized_from_template', { dataDir: ctx.dataDir, files: initialized });
  }
  return initialized;
}

export function migrateDataDirIfEmpty(sourceDir, targetDir, { templateDataDir, logger } = {}) {
  const resolvedSource = path.resolve(sourceDir);
  const resolvedTarget = path.resolve(targetDir);

  fs.mkdirSync(resolvedTarget, { recursive: true });
  fs.mkdirSync(path.join(resolvedTarget, 'projects'), { recursive: true });

  // 若目标目录已有 workspace.json（例如另一台电脑通过 Google Drive 同步下来的已有数据），绝不覆盖！
  if (fs.existsSync(path.join(resolvedTarget, 'workspace.json'))) {
    if (!fs.existsSync(path.join(resolvedTarget, 'academic-meta.json')) && templateDataDir) {
      const tmplMeta = path.join(templateDataDir, 'academic-meta.json');
      if (fs.existsSync(tmplMeta)) {
        fs.copyFileSync(tmplMeta, path.join(resolvedTarget, 'academic-meta.json'));
      }
    }
    return {
      migrated: false,
      reusedExisting: true,
      reason: 'target_already_initialized',
      dataDir: resolvedTarget,
    };
  }

  // 目标目录为空且源目录有数据：自动复制现有工作台数据过去（保留源目录作安全备份）
  if (!pathsEqual(resolvedSource, resolvedTarget) && fs.existsSync(path.join(resolvedSource, 'workspace.json'))) {
    for (const file of ['workspace.json', 'academic-meta.json']) {
      const srcFile = path.join(resolvedSource, file);
      const dstFile = path.join(resolvedTarget, file);
      if (fs.existsSync(srcFile) && !fs.existsSync(dstFile)) {
        fs.copyFileSync(srcFile, dstFile);
      }
    }
    const srcProjects = path.join(resolvedSource, 'projects');
    const dstProjects = path.join(resolvedTarget, 'projects');
    if (fs.existsSync(srcProjects)) {
      fs.cpSync(srcProjects, dstProjects, { recursive: true, force: false, errorOnExist: false });
    }
    logger?.info('data_dir_migrated', { from: resolvedSource, to: resolvedTarget });
    return {
      migrated: true,
      reusedExisting: false,
      reason: 'migrated_existing_data',
      from: resolvedSource,
      dataDir: resolvedTarget,
    };
  }

  // 兜底：从模板初始化
  const initialized = [];
  if (templateDataDir) {
    for (const file of ['workspace.json', 'academic-meta.json']) {
      const tmpl = path.join(templateDataDir, file);
      const dst = path.join(resolvedTarget, file);
      if (fs.existsSync(tmpl) && !fs.existsSync(dst)) {
        fs.copyFileSync(tmpl, dst);
        initialized.push(file);
      }
    }
  }
  return {
    migrated: false,
    reusedExisting: false,
    reason: 'initialized_from_template',
    initialized,
    dataDir: resolvedTarget,
  };
}

export function createRuntimeContext(options = {}) {
  const appRoot = path.resolve(options.appRoot || DEFAULT_APP_ROOT);
  const defaultWorkspaceRoot = path.resolve(discoverWorkspaceRoot(appRoot));
  const defaultDataDir = path.resolve(appRoot, 'data');
  const templateDataDir = path.resolve(options.templateDataDir || path.join(appRoot, 'data.example'));
  const logsDir = path.resolve(options.logsDir || path.join(appRoot, 'logs'));
  const localConfigPath = path.resolve(options.localConfigPath || path.join(appRoot, 'machine.local.json'));

  const rawLocalFields = readLocalConfigRawFields(localConfigPath);
  const pinnedWorkspaceRoot = Boolean(options.workspaceRoot);
  const workspaceRoot = pinnedWorkspaceRoot
    ? path.resolve(options.workspaceRoot)
    : resolveConfiguredWorkspaceRoot(defaultWorkspaceRoot, rawLocalFields.workspaceRoot);

  const pinnedDataDir = Boolean(options.dataDir);
  const resolvedDataDir = pinnedDataDir
    ? path.resolve(options.dataDir)
    : resolveConfiguredDataDir(appRoot, rawLocalFields.dataDir);

  const ctx = {
    appRoot,
    workspaceRoot,
    defaultWorkspaceRoot,
    defaultDataDir,
    templateDataDir,
    logsDir,
    localConfigPath,
    _pinnedDataDir: pinnedDataDir,
    _pinnedWorkspaceRoot: pinnedWorkspaceRoot,
  };
  applyDataDirToContext(ctx, resolvedDataDir);

  if (options.autoInit !== false) {
    try {
      ensureDataDirInitialized(ctx);
    } catch {
      // 若外部盘符（如未挂载的 Google Drive）暂不可达，不阻塞启动，交由 doctor/API 清晰提示
    }
  }

  return ctx;
}

export function refreshRuntimeDataContext(ctx, { logger } = {}) {
  if (!ctx) return ctx;
  const rawLocalFields = readLocalConfigRawFields(ctx.localConfigPath);

  if (!ctx._pinnedWorkspaceRoot) {
    const nextWorkspaceRoot = resolveConfiguredWorkspaceRoot(ctx.defaultWorkspaceRoot, rawLocalFields.workspaceRoot);
    if (!pathsEqual(nextWorkspaceRoot, ctx.workspaceRoot)) {
      ctx.workspaceRoot = nextWorkspaceRoot;
      logger?.info('runtime_workspace_root_refreshed', { workspaceRoot: ctx.workspaceRoot });
    }
  }

  if (!ctx._pinnedDataDir) {
    const resolved = resolveConfiguredDataDir(ctx.appRoot, rawLocalFields.dataDir);
    if (!pathsEqual(resolved, ctx.dataDir)) {
      applyDataDirToContext(ctx, resolved);
      logger?.info('runtime_data_dir_refreshed', { dataDir: ctx.dataDir, isExternal: ctx.isExternalDataDir });
    }
    try {
      ensureDataDirInitialized(ctx, { logger });
    } catch {
      // 交给调用方在真实读写或自检时报错
    }
  }
  return ctx;
}

export function loadLocalConfig(ctx, { logger } = {}) {
  const defaults = {
    machineName: sanitizeMachineName(os.hostname()),
    dataDir: '',
    workspaceRoot: '',
    academicRoot: '',
    projectOverrides: {},
    port: 4390,
    logLevel: 'info',
  };

  if (!fs.existsSync(ctx.localConfigPath)) {
    logger?.warn('local_config_missing', { path: ctx.localConfigPath });
    return { config: defaults, exists: false, valid: true, error: null };
  }

  try {
    const raw = fs.readFileSync(ctx.localConfigPath, 'utf8');
    const parsed = JSON.parse(raw);
    const config = {
      machineName: sanitizeMachineName(parsed.machineName),
      dataDir: normalizePathInput(parsed.dataDir),
      workspaceRoot: normalizePathInput(parsed.workspaceRoot),
      academicRoot: normalizePathInput(parsed.academicRoot),
      projectOverrides: sanitizeProjectOverridesForRead(parsed.projectOverrides),
      port: Number.isInteger(parsed.port) && parsed.port >= 1024 && parsed.port <= 65535 ? parsed.port : 4390,
      logLevel: ['debug', 'info', 'warn', 'error'].includes(parsed.logLevel) ? parsed.logLevel : 'info',
    };
    return { config, exists: true, valid: true, error: null };
  } catch (err) {
    logger?.warn('local_config_invalid', { error: err });
    return { config: defaults, exists: true, valid: false, error: err.message };
  }
}

export function saveLocalConfig(ctx, patch = {}, { logger } = {}) {
  assertPlainObject(patch, '本机设置参数');
  for (const key of Object.keys(patch)) {
    if (!ALLOWED_LOCAL_CONFIG_KEYS.has(key)) {
      throw createValidationError(`本机设置不支持未知字段: "${key}"`);
    }
  }

  const current = loadLocalConfig(ctx, { logger }).config;

  const validatedMachineName = patch.machineName !== undefined
    ? validateExplicitMachineName(patch.machineName)
    : current.machineName;

  const nextWorkspaceRootRaw = patch.workspaceRoot !== undefined
    ? validateConfigurableDirectoryPath(patch.workspaceRoot, 'workspaceRoot', {
      appRoot: ctx.appRoot,
      allowWorkspaceRoot: true,
    })
    : current.workspaceRoot;

  const nextEffectiveWorkspaceRoot = ctx._pinnedWorkspaceRoot
    ? ctx.workspaceRoot
    : resolveConfiguredWorkspaceRoot(ctx.defaultWorkspaceRoot, nextWorkspaceRootRaw);

  const nextDataDirRaw = patch.dataDir !== undefined
    ? validateConfigurableDirectoryPath(patch.dataDir, 'dataDir', {
      appRoot: ctx.appRoot,
      workspaceRoot: nextEffectiveWorkspaceRoot,
      allowDefaultAppDataDir: true,
    })
    : current.dataDir;

  const nextAcademicRoot = patch.academicRoot !== undefined
    ? validateConfigurableDirectoryPath(patch.academicRoot, 'academicRoot', {
      appRoot: ctx.appRoot,
      workspaceRoot: nextEffectiveWorkspaceRoot,
      allowDefaultAppDataDir: false,
    })
    : current.academicRoot;

  const nextProjectOverrides = patch.projectOverrides !== undefined
    ? validateProjectOverrides(patch.projectOverrides, {
      appRoot: ctx.appRoot,
      workspaceRoot: nextEffectiveWorkspaceRoot,
    })
    : current.projectOverrides;

  const nextPort = patch.port !== undefined
    ? assertBoundedInteger(patch.port, 'port', { min: 1024, max: 65535 })
    : current.port;

  const nextLogLevel = patch.logLevel !== undefined
    ? assertEnum(patch.logLevel, 'logLevel', ['debug', 'info', 'warn', 'error'])
    : current.logLevel;

  const prevEffectiveDataDir = ctx.dataDir;
  const nextEffectiveDataDir = resolveConfiguredDataDir(ctx.appRoot, nextDataDirRaw);

  let migration = null;
  if (!ctx._pinnedDataDir && (patch.dataDir !== undefined || !fs.existsSync(path.join(nextEffectiveDataDir, 'workspace.json')))) {
    if (!pathsEqual(prevEffectiveDataDir, nextEffectiveDataDir) || !fs.existsSync(path.join(nextEffectiveDataDir, 'workspace.json'))) {
      // 先验证并初始化/迁移目标数据目录，若目标盘符不可写或不存在直接报错，避免写入坏配置
      migration = migrateDataDirIfEmpty(prevEffectiveDataDir, nextEffectiveDataDir, {
        templateDataDir: ctx.templateDataDir,
        logger,
      });
    }
  }

  const next = {
    machineName: validatedMachineName,
    dataDir: nextDataDirRaw,
    workspaceRoot: nextWorkspaceRootRaw,
    academicRoot: nextAcademicRoot,
    projectOverrides: nextProjectOverrides,
    port: nextPort,
    logLevel: nextLogLevel,
  };

  atomicWriteJson(ctx.localConfigPath, next, { logger });

  if (!ctx._pinnedWorkspaceRoot) {
    ctx.workspaceRoot = nextEffectiveWorkspaceRoot;
  }
  if (!ctx._pinnedDataDir) {
    applyDataDirToContext(ctx, nextEffectiveDataDir);
  }

  logger?.info('local_config_saved', {
    machineName: next.machineName,
    hasCustomDataDir: Boolean(next.dataDir),
    hasCustomWorkspaceRoot: Boolean(next.workspaceRoot),
    hasAcademicRoot: Boolean(next.academicRoot),
    projectOverridesCount: Object.keys(next.projectOverrides).length,
    port: next.port,
    logLevel: next.logLevel,
    migrated: Boolean(migration?.migrated),
  });
  return {
    ...next,
    effectiveWorkspaceRoot: ctx.workspaceRoot,
    effectiveDataDir: ctx.dataDir,
    isExternalDataDir: ctx.isExternalDataDir,
    migration,
  };
}

export function loadWorkspaceConfig(ctx) {
  let parsed;
  try {
    const raw = fs.readFileSync(ctx.workspaceConfigPath, 'utf8');
    parsed = JSON.parse(raw);
  } catch (err) {
    const wrapped = new Error(`workspace.json 读取或解析失败: ${err.message}`);
    wrapped.code = 'INVALID_WORKSPACE_CONFIG';
    throw wrapped;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const err = new Error('workspace.json 根节点必须是对象');
    err.code = 'INVALID_WORKSPACE_CONFIG';
    throw err;
  }

  const domains = Array.isArray(parsed.domains)
    ? parsed.domains.filter((d) => d && typeof d.id === 'string' && /^[a-z0-9_-]+$/i.test(d.id))
    : [];
  const projects = Array.isArray(parsed.projects)
    ? parsed.projects.filter((p) => p && typeof p.id === 'string' && /^[a-z0-9_-]+$/i.test(p.id))
    : [];
  return { schemaVersion: parsed.schemaVersion || 1, domains, projects };
}

export function getValidProjectIds(workspace) {
  return workspace.projects.map((p) => p.id);
}

export function findProject(workspace, projectId) {
  if (typeof projectId !== 'string') return null;
  return workspace.projects.find((p) => p.id === projectId) || null;
}

/**
 * 强校验 projectId：必须存在于 workspace.json（可选允许 _unsorted）。
 */
export function assertValidProjectId(workspace, projectId, { allowUnsorted = false } = {}) {
  if (allowUnsorted && projectId === UNSORTED_BUCKET) {
    return {
      id: UNSORTED_BUCKET,
      name: '未归类想法',
      domain: 'unsorted',
      status: 'active',
      isPrivate: false,
    };
  }
  const project = findProject(workspace, projectId);
  if (!project) {
    const validIds = getValidProjectIds(workspace);
    const listText = allowUnsorted ? [...validIds, UNSORTED_BUCKET].join(', ') : validIds.join(', ');
    const err = new Error(`无效的 projectId: "${projectId}"。合法 ID 为: [${listText}]`);
    err.code = 'INVALID_PROJECT_ID';
    err.validProjectIds = allowUnsorted ? [...validIds, UNSORTED_BUCKET] : validIds;
    throw err;
  }
  return project;
}

function resolveWorkspaceRelativePath(workspaceRoot, relPath, label) {
  if (typeof relPath !== 'string' || !relPath.trim()) return null;
  if (relPath.includes('\0')) {
    const err = new Error(`${label} 包含非法空字节`);
    err.code = 'PATH_FORBIDDEN';
    err.status = 403;
    throw err;
  }
  const resolved = path.resolve(workspaceRoot, relPath);
  if (!isWithinRoot(resolved, workspaceRoot)) {
    const err = new Error(`workspace.json 中的 ${label} 超出工作区根目录边界: ${relPath}`);
    err.code = 'PATH_FORBIDDEN';
    err.status = 403;
    throw err;
  }
  return resolved;
}

export function getProjectOverride(localConfig, projectId) {
  if (!localConfig || !localConfig.projectOverrides || typeof projectId !== 'string') return null;
  const entry = localConfig.projectOverrides[projectId];
  return entry && typeof entry === 'object' ? entry : null;
}

export function isProjectMarkedNotPresent(localConfig, projectId) {
  if (projectId === 'allnota') return false;
  return getProjectOverride(localConfig, projectId)?.notPresent === true;
}

export function resolveProjectPath(ctx, localConfig, project) {
  const override = getProjectOverride(localConfig, project.id);
  if (override?.notPresent === true && project.id !== 'allnota') {
    return null;
  }
  if (override?.path && path.isAbsolute(override.path)) {
    return path.resolve(override.path);
  }
  if (project.id === 'allnota') {
    return path.resolve(ctx.appRoot);
  }
  if (project.externalRootKey === 'academicRoot') {
    return localConfig?.academicRoot ? path.resolve(localConfig.academicRoot) : null;
  }
  if (project.relativePath) {
    return resolveWorkspaceRelativePath(ctx.workspaceRoot, project.relativePath, 'relativePath');
  }
  return null;
}

export function resolveRepoPath(ctx, project, localConfig = null) {
  if (!project.syncRepo) return null;
  const cfg = localConfig || loadLocalConfig(ctx).config;
  const override = getProjectOverride(cfg, project.id);
  if (override?.notPresent === true && project.id !== 'allnota') {
    return null;
  }
  if (override?.repoPath && path.isAbsolute(override.repoPath)) {
    return path.resolve(override.repoPath);
  }
  if (override?.path && path.isAbsolute(override.path)) {
    return path.resolve(override.path);
  }
  if (project.id === 'allnota') {
    return path.resolve(ctx.appRoot);
  }
  const rel = project.repoRelativePath || project.relativePath;
  return rel ? resolveWorkspaceRelativePath(ctx.workspaceRoot, rel, 'repoRelativePath') : null;
}

export function getProjectPathMeta(ctx, localConfig, project) {
  const override = getProjectOverride(localConfig, project.id);
  const localNotPresent = isProjectMarkedNotPresent(localConfig, project.id);
  const resolvedPath = resolveProjectPath(ctx, localConfig, project);
  const resolvedRepoPath = resolveRepoPath(ctx, project, localConfig);

  let pathSource = 'none';
  if (localNotPresent) {
    pathSource = 'not_present';
  } else if (override?.path && path.isAbsolute(override.path)) {
    pathSource = 'override';
  } else if (project.id === 'allnota') {
    pathSource = 'appRoot';
  } else if (project.externalRootKey === 'academicRoot') {
    pathSource = resolvedPath ? 'academicRoot' : 'none';
  } else if (resolvedPath) {
    pathSource = 'workspace';
  }

  return {
    resolvedPath,
    resolvedRepoPath,
    pathSource,
    localNotPresent,
    pathExists: resolvedPath ? fs.existsSync(resolvedPath) : false,
    repoExists: resolvedRepoPath ? fs.existsSync(resolvedRepoPath) : false,
  };
}

/**
 * 收集本机受控的额外安全根目录（供 security.js / launcher.js / server.js 放行自定义路径的项目目录与仓库目录）。
 * 最小权限约束：仅纳入当前 workspace.json 中真实存在的合法项目且未标记 notPresent 的覆写目录，忽略废弃/未知项目 ID。
 */
export function collectAllowedExtraRoots(ctx, localConfig) {
  const roots = [];
  const seen = new Set();
  const pushRoot = (p) => {
    if (typeof p !== 'string' || !p.trim() || !path.isAbsolute(p)) return;
    const resolved = path.resolve(p);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) return;
    seen.add(key);
    roots.push(resolved);
  };

  if (ctx?.appRoot) {
    pushRoot(ctx.appRoot);
  }

  let validProjectIds = null;
  if (ctx?.workspaceConfigPath && fs.existsSync(ctx.workspaceConfigPath)) {
    try {
      const ws = loadWorkspaceConfig(ctx);
      validProjectIds = new Set(ws.projects.map((p) => p.id));
    } catch {
      validProjectIds = new Set();
    }
  }

  const overrides = localConfig?.projectOverrides;
  if (overrides && typeof overrides === 'object') {
    for (const [projectId, entry] of Object.entries(overrides)) {
      if (!entry || typeof entry !== 'object') continue;
      if (validProjectIds && !validProjectIds.has(projectId)) continue;
      if (projectId !== 'allnota' && entry.notPresent === true) continue;
      if (entry.path) pushRoot(entry.path);
      if (entry.repoPath) pushRoot(entry.repoPath);
    }
  }
  return roots;
}

/**
 * 切换项目状态（active / paused）并持久化到 data/workspace.json。
 * 这里的 status 是工作台层面的“提醒与同步开关”，与项目文件夹物理路径无关。
 */
export function updateProjectStatus(ctx, params, { logger } = {}) {
  assertPlainObject(params, '项目状态参数');
  const { projectId, status } = params;
  const normalized = status === 'pause' ? 'paused' : status;
  if (normalized !== 'active' && normalized !== 'paused') {
    throw createValidationError('status 仅支持 active 或 paused');
  }

  const raw = JSON.parse(fs.readFileSync(ctx.workspaceConfigPath, 'utf8'));
  const projects = Array.isArray(raw.projects) ? raw.projects : [];
  const target = projects.find((p) => p.id === projectId);
  if (!target) {
    const validIds = projects.map((p) => p.id);
    const err = new Error(`无效的 projectId: "${projectId}"。合法 ID 为: [${validIds.join(', ')}]`);
    err.code = 'INVALID_PROJECT_ID';
    err.validProjectIds = validIds;
    throw err;
  }

  if (target.id === 'allnota' && normalized === 'paused') {
    throw createValidationError('AllNota 工作台自身必须保持 active，以确保工作台数据同步正常');
  }

  const previousStatus = target.status || 'active';
  target.status = normalized;

  atomicWriteJson(ctx.workspaceConfigPath, raw, { logger });

  logger?.info('project_status_updated', {
    projectId: target.id,
    previousStatus,
    status: normalized,
  });

  return {
    projectId: target.id,
    name: target.name,
    previousStatus,
    status: normalized,
  };
}

function validateProjectDocs(rawDocs) {
  if (rawDocs === undefined) return undefined;
  const arr = assertStringArray(rawDocs, 'docs', {
    maxItems: LIMITS.PROJECT_DOCS_MAX_ITEMS,
    maxItemLen: LIMITS.PROJECT_DOC_PATH_MAX_LEN,
  });
  const deduped = [];
  const seen = new Set();
  for (const doc of arr) {
    const clean = validateWorkspaceRelativeSubpath(doc, 'docs', LIMITS.PROJECT_DOC_PATH_MAX_LEN);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(clean);
  }
  return deduped;
}

function readRawWorkspaceForWrite(ctx) {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(ctx.workspaceConfigPath, 'utf8'));
  } catch (err) {
    const wrapped = new Error(`workspace.json 读取或解析失败: ${err.message}`);
    wrapped.code = 'INVALID_WORKSPACE_CONFIG';
    throw wrapped;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    const err = new Error('workspace.json 根节点必须是对象');
    err.code = 'INVALID_WORKSPACE_CONFIG';
    throw err;
  }
  if (!Array.isArray(raw.domains)) raw.domains = [];
  if (!Array.isArray(raw.projects)) raw.projects = [];
  return raw;
}

/**
 * 新增项目并原子写回共享 workspace.json（由云盘自动同步到其他设备）。
 */
export function createProject(ctx, params, { logger } = {}) {
  assertPlainObject(params, '新增项目参数');
  for (const key of Object.keys(params)) {
    if (!ALLOWED_PROJECT_CREATE_KEYS.has(key)) {
      throw createValidationError(`新增项目不支持未知字段: "${key}"`);
    }
  }

  const raw = readRawWorkspaceForWrite(ctx);
  const validDomains = raw.domains.map((d) => d.id).filter(Boolean);

  const id = assertNonEmptyString(params.id, 'id', LIMITS.PROJECT_ID_MAX_LEN).toLowerCase();
  if (!NEW_PROJECT_ID_RE.test(id)) {
    throw createValidationError('项目 ID 仅允许小写字母、数字、短横线或下划线（长度 2~60，且以字母或数字开头）');
  }
  if (id === UNSORTED_BUCKET || id.startsWith('_')) {
    throw createValidationError(`项目 ID "${id}" 为系统保留名称`);
  }
  if (raw.projects.some((p) => String(p.id).toLowerCase() === id)) {
    throw createValidationError(`项目 ID "${id}" 已存在`, 'DUPLICATE_PROJECT_ID');
  }

  const name = assertNonEmptyString(params.name, 'name', LIMITS.PROJECT_NAME_MAX_LEN);
  const domain = assertEnum(params.domain, 'domain', validDomains);

  const status = params.status !== undefined
    ? assertEnum(params.status, 'status', ['active', 'paused'])
    : 'active';

  if (params.isPrivate !== undefined && typeof params.isPrivate !== 'boolean') {
    throw createValidationError('isPrivate 必须是布尔值');
  }
  const isPrivate = params.isPrivate === true;

  if (params.syncRepo !== undefined && typeof params.syncRepo !== 'boolean') {
    throw createValidationError('syncRepo 必须是布尔值');
  }
  const syncRepo = params.syncRepo === true;

  const relativePath = validateWorkspaceRelativeSubpath(params.relativePath, 'relativePath') || '';
  const repoRelativePath = validateWorkspaceRelativeSubpath(params.repoRelativePath, 'repoRelativePath') || '';
  const repoUrl = validateGitRepoUrl(params.repoUrl, 'repoUrl') || '';
  const docs = validateProjectDocs(params.docs) ?? [];

  let syncPriority;
  if (params.syncPriority !== undefined) {
    syncPriority = assertBoundedInteger(params.syncPriority, 'syncPriority', { min: 1, max: 99 });
  } else if (syncRepo) {
    const maxPrio = raw.projects.reduce((max, p) => (Number.isInteger(p.syncPriority) ? Math.max(max, p.syncPriority) : max), 1);
    syncPriority = Math.min(99, maxPrio + 1);
  }

  const entry = {
    id,
    name,
    domain,
    status,
    isPrivate,
    ...(relativePath ? { relativePath } : {}),
    ...(repoRelativePath ? { repoRelativePath } : {}),
    syncRepo,
    ...(syncPriority !== undefined ? { syncPriority } : {}),
    ...(repoUrl ? { repoUrl } : {}),
    docs,
    links: [],
  };

  raw.projects.push(entry);
  atomicWriteJson(ctx.workspaceConfigPath, raw, { logger });

  logger?.info('project_created', {
    projectId: entry.id,
    domain: entry.domain,
    syncRepo: entry.syncRepo,
    hasRepoUrl: Boolean(entry.repoUrl),
    isPrivate: entry.isPrivate,
  });

  return entry;
}

/**
 * 编辑已有项目元数据并原子写回共享 workspace.json（保持 allnota 与 study-courses 核心不变量）。
 */
export function updateProject(ctx, params, { logger } = {}) {
  assertPlainObject(params, '编辑项目参数');
  for (const key of Object.keys(params)) {
    if (!ALLOWED_PROJECT_UPDATE_KEYS.has(key)) {
      throw createValidationError(`编辑项目不支持未知字段: "${key}"`);
    }
  }

  const targetId = params.projectId ?? params.id;
  if (typeof targetId !== 'string' || !targetId.trim()) {
    throw createValidationError('缺少必填参数 projectId');
  }

  const raw = readRawWorkspaceForWrite(ctx);
  const validDomains = raw.domains.map((d) => d.id).filter(Boolean);
  const target = raw.projects.find((p) => p.id === targetId);
  if (!target) {
    const validIds = raw.projects.map((p) => p.id);
    const err = new Error(`无效的 projectId: "${targetId}"。合法 ID 为: [${validIds.join(', ')}]`);
    err.code = 'INVALID_PROJECT_ID';
    err.validProjectIds = validIds;
    throw err;
  }

  if (params.allowPrivate !== undefined && typeof params.allowPrivate !== 'boolean') {
    throw createValidationError('allowPrivate 必须是布尔值');
  }
  if (target.isPrivate && params.allowPrivate !== true) {
    const err = new Error('该项目属于隐私域（isPrivate: true），请先开启隐私视图或显式传 allowPrivate: true 后再编辑');
    err.code = 'PRIVATE_BLOCKED';
    err.status = 403;
    throw err;
  }

  const isAcademicEntry = target.id === 'study-courses' || target.externalRootKey === 'academicRoot';

  if (params.name !== undefined) {
    target.name = assertNonEmptyString(params.name, 'name', LIMITS.PROJECT_NAME_MAX_LEN);
  }
  if (params.domain !== undefined) {
    target.domain = assertEnum(params.domain, 'domain', validDomains);
  }
  if (params.status !== undefined) {
    const nextStatus = assertEnum(params.status, 'status', ['active', 'paused']);
    if (target.id === 'allnota' && nextStatus === 'paused') {
      throw createValidationError('AllNota 工作台自身必须保持 active，以确保工作台数据同步正常');
    }
    target.status = nextStatus;
  }
  if (params.isPrivate !== undefined) {
    if (typeof params.isPrivate !== 'boolean') {
      throw createValidationError('isPrivate 必须是布尔值');
    }
    if (target.id === 'allnota' && params.isPrivate === true) {
      throw createValidationError('AllNota 工作台自身不能设为隐私项目');
    }
    if (isAcademicEntry && params.isPrivate === true) {
      throw createValidationError('课程学习入口（study-courses）需保持非隐私状态，以确保全局课程 DDL 雷达正常工作');
    }
    target.isPrivate = params.isPrivate;
  }
  if (params.syncRepo !== undefined) {
    if (typeof params.syncRepo !== 'boolean') {
      throw createValidationError('syncRepo 必须是布尔值');
    }
    if (target.id === 'allnota' && params.syncRepo === false) {
      throw createValidationError('AllNota 工作台自身必须保持 syncRepo=true');
    }
    if (isAcademicEntry && params.syncRepo === true) {
      throw createValidationError('课程学习入口（study-courses）绑定本机 academicRoot，不能设为 Git 同步代码仓');
    }
    target.syncRepo = params.syncRepo;
  }
  if (params.syncPriority !== undefined) {
    target.syncPriority = assertBoundedInteger(params.syncPriority, 'syncPriority', { min: 1, max: 99 });
  }
  if (params.relativePath !== undefined) {
    const nextRel = validateWorkspaceRelativeSubpath(params.relativePath, 'relativePath');
    if (isAcademicEntry && nextRel) {
      throw createValidationError('课程学习入口（study-courses）由本机 academicRoot 驱动，不支持设置工作区 relativePath');
    }
    if (nextRel) {
      target.relativePath = nextRel;
    } else {
      delete target.relativePath;
    }
  }
  if (params.repoRelativePath !== undefined) {
    const nextRepoRel = validateWorkspaceRelativeSubpath(params.repoRelativePath, 'repoRelativePath');
    if (isAcademicEntry && nextRepoRel) {
      throw createValidationError('课程学习入口（study-courses）不支持设置工作区 repoRelativePath');
    }
    if (nextRepoRel) {
      target.repoRelativePath = nextRepoRel;
    } else {
      delete target.repoRelativePath;
    }
  }
  if (params.repoUrl !== undefined) {
    const nextUrl = validateGitRepoUrl(params.repoUrl, 'repoUrl');
    if (nextUrl) {
      target.repoUrl = nextUrl;
    } else {
      delete target.repoUrl;
    }
  }
  if (params.docs !== undefined) {
    target.docs = validateProjectDocs(params.docs);
  }

  atomicWriteJson(ctx.workspaceConfigPath, raw, { logger });

  logger?.info('project_updated', {
    projectId: target.id,
    domain: target.domain,
    status: target.status,
    syncRepo: Boolean(target.syncRepo),
    hasRepoUrl: Boolean(target.repoUrl),
  });

  return target;
}

/**
 * 列出项目元数据及本机路径解析状态（隐私项目未授权时不暴露敏感路径、文档与远端地址）。
 */
export function listProjectsWithLocalMeta(ctx, params = {}, { logger } = {}) {
  assertPlainObject(params, '项目列表参数');
  const workspace = loadWorkspaceConfig(ctx);
  const { config: localConfig } = loadLocalConfig(ctx, { logger });
  const includePrivate = params.includePrivate === true;
  const includePaused = params.includePaused !== false;
  const domainFilter = typeof params.domain === 'string' && params.domain.trim()
    ? params.domain.trim()
    : null;

  if (domainFilter) {
    assertEnum(domainFilter, 'domain', workspace.domains.map((d) => d.id));
  }

  const projects = workspace.projects
    .filter((p) => (!domainFilter || p.domain === domainFilter) && (includePaused || p.status !== 'paused'))
    .map((p) => {
      const redacted = Boolean(p.isPrivate) && !includePrivate;
      const meta = getProjectPathMeta(ctx, localConfig, p);
      if (redacted) {
        return {
          id: p.id,
          name: p.name,
          domain: p.domain,
          status: p.status || 'active',
          isPrivate: true,
          privateRedacted: true,
          syncRepo: Boolean(p.syncRepo),
          localNotPresent: meta.localNotPresent,
          pathExists: meta.pathExists,
        };
      }
      return {
        id: p.id,
        name: p.name,
        domain: p.domain,
        status: p.status || 'active',
        isPrivate: Boolean(p.isPrivate),
        privateRedacted: false,
        relativePath: p.relativePath || null,
        repoRelativePath: p.repoRelativePath || null,
        syncRepo: Boolean(p.syncRepo),
        syncPriority: p.syncPriority ?? null,
        repoUrl: p.repoUrl || null,
        docs: Array.isArray(p.docs) ? p.docs : [],
        ...meta,
      };
    });

  return {
    domains: workspace.domains,
    projects,
    workspaceRoot: ctx.workspaceRoot,
  };
}
