import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runDoctor } from './doctor.js';
import { getAcademicOverview, listAcademicDirectory, saveCourseMeta } from './services/academic-tree.js';
import {
  assertValidProjectId,
  collectAllowedExtraRoots,
  createProject,
  createRuntimeContext,
  getProjectPathMeta,
  loadLocalConfig,
  loadWorkspaceConfig,
  refreshRuntimeDataContext,
  resolveProjectPath,
  saveLocalConfig,
  updateProject,
  updateProjectStatus,
} from './services/config.js';
import {
  clearGitStatusCache,
  fetchManagedRepo,
  getPushPreview,
  pullAllManagedReposFfOnly,
  pullManagedRepoFfOnly,
  pushManagedRepos,
  scanManagedRepos,
  syncAllNotaData,
} from './services/git-scanner.js';
import { getHandoff, getOverview, saveHandoff } from './services/handoff-service.js';
import { openInExplorer, pickDirectoryDialog } from './services/launcher.js';
import { createLogger } from './services/logger.js';
import {
  addDeadline,
  addInboxItem,
  findSuspectedDeadlineDuplicates,
  listDeadlines,
  listInboxItems,
  updateDeadline,
  updateInboxItem,
} from './services/record-service.js';
import {
  generateSessionToken,
  isWithinRoot,
  resolveAndValidateAllowedPath,
  resolveExistingRealPath,
  verifyHttpRequest,
} from './services/security.js';
import { getRecordDir, readRecordsInDir, stripInternalFields } from './services/store.js';
import { formatBeijingISO } from './services/time.js';
import {
  assertNonEmptyString,
  createValidationError,
  parseStrictQueryInt,
} from './services/validator.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const MAX_BODY_BYTES = 256 * 1024;
const MAX_DOC_PREVIEW_BYTES = 120 * 1024;

function setSecurityHeaders(res, { noStore = true } = {}) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (noStore) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
  }
}

function sendJson(res, status, payload) {
  setSecurityHeaders(res, { noStore: true });
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('请求体超出 256KB 限制'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(Object.assign(new Error('JSON 请求体必须是对象'), { status: 400 }));
          return;
        }
        resolve(parsed);
      } catch {
        reject(Object.assign(new Error('无效的 JSON 请求体'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function collectHandoffTimeline(ctx, { includePrivate = false, limit = 40 }, { logger } = {}) {
  const workspace = loadWorkspaceConfig(ctx);
  const all = [];
  const corruptedFiles = [];

  for (const project of workspace.projects) {
    if (project.isPrivate && !includePrivate) continue;
    const res = readRecordsInDir(getRecordDir(ctx, project.id, 'handoffs'), { logger, baseDir: ctx.dataDir });
    corruptedFiles.push(...res.corruptedFiles);
    for (const r of res.records) {
      all.push({
        ...stripInternalFields(r),
        projectName: project.name,
        domain: project.domain,
        isPrivate: Boolean(project.isPrivate),
      });
    }
  }

  all.sort((a, b) => (Date.parse(b.createdAt || '') || 0) - (Date.parse(a.createdAt || '') || 0));
  return { items: all.slice(0, limit), total: all.length, corruptedFiles };
}

function readProjectDocPreview(ctx, { projectId, docPath, allowPrivate = false }, { logger } = {}) {
  const workspace = loadWorkspaceConfig(ctx);
  const project = assertValidProjectId(workspace, projectId);
  if (project.isPrivate && !allowPrivate) {
    const err = new Error('该项目属于隐私域，请先开启右上角「隐私视图」后再预览文档');
    err.code = 'PRIVATE_BLOCKED';
    err.status = 403;
    throw err;
  }

  const { config: localConfig } = loadLocalConfig(ctx, { logger });
  const projectDir = resolveProjectPath(ctx, localConfig, project);
  if (!projectDir) {
    const err = new Error('该项目未绑定本地目录');
    err.status = 404;
    throw err;
  }

  if (typeof docPath === 'string' && docPath.includes('\0')) {
    const err = new Error('文档路径包含非法空字节');
    err.code = 'PATH_FORBIDDEN';
    err.status = 403;
    throw err;
  }

  const cleanDoc = typeof docPath === 'string' && docPath.trim() ? docPath.trim() : (project.docs?.[0] || 'README.md');
  if (cleanDoc.length > 260) {
    throw createValidationError('doc 路径参数过长');
  }
  if (cleanDoc.includes('..')) {
    const err = new Error('禁止越界文档路径');
    err.code = 'PATH_FORBIDDEN';
    err.status = 403;
    throw err;
  }

  const resolvedDoc = resolveAndValidateAllowedPath(path.join(projectDir, cleanDoc), {
    workspaceRoot: ctx.workspaceRoot,
    academicRoot: localConfig.academicRoot,
    extraRoots: collectAllowedExtraRoots(ctx, localConfig),
    logger,
  });

  // 同时检查词法路径与物理真实路径严格位于当前项目目录内部（防软链接跨项目越界读取隐私项目文档）
  if (!isWithinRoot(resolvedDoc, projectDir) || !isWithinRoot(resolveExistingRealPath(resolvedDoc), resolveExistingRealPath(projectDir))) {
    const err = new Error('文档路径超出当前项目目录');
    err.code = 'PATH_FORBIDDEN';
    err.status = 403;
    throw err;
  }

  if (!fs.existsSync(resolvedDoc) || !fs.statSync(resolvedDoc).isFile()) {
    const err = new Error(`文档不存在: ${cleanDoc}`);
    err.status = 404;
    throw err;
  }

  const stat = fs.statSync(resolvedDoc);
  const fd = fs.openSync(resolvedDoc, 'r');
  try {
    const bytesToRead = Math.min(stat.size, MAX_DOC_PREVIEW_BYTES);
    const buffer = Buffer.alloc(bytesToRead);
    fs.readSync(fd, buffer, 0, bytesToRead, 0);
    if (buffer.includes(0)) {
      throw createValidationError('不支持在线预览二进制文件，请在资源管理器中定位打开', 'UNSUPPORTED_BINARY_DOC');
    }
    return {
      projectId: project.id,
      projectName: project.name,
      docPath: cleanDoc,
      fullPath: resolvedDoc,
      truncated: stat.size > MAX_DOC_PREVIEW_BYTES,
      sizeBytes: stat.size,
      mtime: formatBeijingISO(stat.mtime),
      content: buffer.toString('utf8'),
    };
  } finally {
    fs.closeSync(fd);
  }
}

export function createAppServer(options = {}) {
  const ctx = createRuntimeContext(options);
  const initialLocal = loadLocalConfig(ctx);
  const logger = options.logger || createLogger({
    logsDir: ctx.logsDir,
    processType: 'web',
    level: process.env.ALLNOTA_LOG_LEVEL || initialLocal.config.logLevel,
  });
  const sessionToken = options.sessionToken || generateSessionToken();
  const execExplorerImpl = options.execExplorerImpl;
  const pickDirectoryImpl = options.pickDirectoryImpl;

  let boundPort = options.port ?? initialLocal.config.port;

  const server = http.createServer(async (req, res) => {
    const startMs = Date.now();
    const activePort = server.address()?.port || boundPort;

    const sec = verifyHttpRequest(req, { port: activePort, sessionToken, logger });
    if (!sec.ok) {
      sendJson(res, sec.status, { error: sec.error, code: 'SECURITY_REJECTED' });
      return;
    }

    const urlObj = new URL(req.url || '/', `http://127.0.0.1:${activePort}`);
    const pathname = urlObj.pathname;
    const method = (req.method || 'GET').toUpperCase();

    // 静态页面与前端资源
    if (method === 'GET' && !pathname.startsWith('/api/')) {
      try {
        if (pathname === '/' || pathname === '/index.html') {
          const indexPath = path.join(PUBLIC_DIR, 'index.html');
          const html = fs.readFileSync(indexPath, 'utf8').replaceAll('{{ALLNOTA_SESSION_TOKEN}}', sessionToken);
          setSecurityHeaders(res, { noStore: true });
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(html);
          return;
        }

        const relAsset = pathname.replace(/^\/+/, '');
        const resolvedAsset = path.resolve(PUBLIC_DIR, relAsset);
        const pubPrefix = `${path.resolve(PUBLIC_DIR)}${path.sep}`;
        if (!resolvedAsset.startsWith(pubPrefix) || !fs.existsSync(resolvedAsset) || !fs.statSync(resolvedAsset).isFile()) {
          sendJson(res, 404, { error: '静态资源不存在' });
          return;
        }

        const ext = path.extname(resolvedAsset).toLowerCase();
        const mime = MIME_TYPES[ext] || 'application/octet-stream';
        const data = fs.readFileSync(resolvedAsset);
        // 所有脚本、样式、PWA 清单一律 no-store，保证改代码或重启后永不卡旧缓存
        setSecurityHeaders(res, { noStore: true });
        res.writeHead(200, { 'Content-Type': mime });
        res.end(data);
        return;
      } catch (err) {
        logger.error('static_serve_error', { path: pathname, error: err });
        sendJson(res, 500, { error: '读取静态资源失败' });
        return;
      }
    }

    // API 路由处理
    let statusCode = 200;
    try {
      if (method === 'GET' && pathname === '/api/ping') {
        sendJson(res, 200, { ok: true, app: 'allnota', pid: process.pid });
        return;
      }

      if (method === 'GET' && pathname === '/api/bootstrap') {
        refreshRuntimeDataContext(ctx, { logger });
        const includePrivate = urlObj.searchParams.get('includePrivate') === 'true';
        const localRes = loadLocalConfig(ctx, { logger });
        const workspace = loadWorkspaceConfig(ctx);
        const overview = getOverview(ctx, { includePrivate, includePaused: true }, { logger });
        const deadlinesRes = listDeadlines(ctx, { status: 'all', includePrivate, includePaused: false }, { logger });
        const inboxRes = listInboxItems(ctx, { status: 'open', includePrivate }, { logger });
        const suspectedDuplicates = findSuspectedDeadlineDuplicates(deadlinesRes.deadlines);

        const enrichedProjects = workspace.projects.map((p) => {
          const pathMeta = getProjectPathMeta(ctx, localRes.config, p);
          return {
            ...p,
            ...pathMeta,
          };
        });

        sendJson(res, 200, {
          machine: {
            ...localRes.config,
            workspaceRootConfigured: localRes.config.workspaceRoot,
            workspaceRoot: ctx.workspaceRoot,
            defaultWorkspaceRoot: ctx.defaultWorkspaceRoot,
            effectiveDataDir: ctx.dataDir,
            defaultDataDir: ctx.defaultDataDir,
            isExternalDataDir: ctx.isExternalDataDir,
            configExists: localRes.exists,
          },
          workspace: {
            domains: workspace.domains,
            projects: enrichedProjects,
          },
          overview,
          deadlines: deadlinesRes.deadlines,
          suspectedDuplicates,
          inbox: inboxRes.items,
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/projects') {
        const body = await readJsonBody(req);
        const created = createProject(ctx, body, { logger });
        clearGitStatusCache();
        sendJson(res, 200, { ok: true, project: created });
        return;
      }

      if (method === 'PATCH' && pathname === '/api/projects') {
        const body = await readJsonBody(req);
        const updated = updateProject(ctx, body, { logger });
        clearGitStatusCache(updated.id);
        sendJson(res, 200, { ok: true, project: updated });
        return;
      }

      if (method === 'PATCH' && pathname === '/api/projects/status') {
        const body = await readJsonBody(req);
        const updated = updateProjectStatus(ctx, body, { logger });
        clearGitStatusCache(updated.projectId);
        sendJson(res, 200, { ok: true, project: updated });
        return;
      }

      if (method === 'GET' && pathname === '/api/handoffs') {
        const projectId = urlObj.searchParams.get('projectId') || '';
        const allowPrivate = urlObj.searchParams.get('allowPrivate') === 'true';
        const historyLimit = parseStrictQueryInt(
          urlObj.searchParams.get('historyLimit'),
          'historyLimit',
          { defaultValue: 10, min: 0, max: 50 },
        );
        const data = getHandoff(ctx, { projectId, allowPrivate, historyLimit }, { logger });
        sendJson(res, 200, data);
        return;
      }

      if (method === 'GET' && pathname === '/api/handoffs/timeline') {
        const includePrivate = urlObj.searchParams.get('includePrivate') === 'true';
        const limit = parseStrictQueryInt(
          urlObj.searchParams.get('limit'),
          'limit',
          { defaultValue: 40, min: 1, max: 100 },
        );
        const data = collectHandoffTimeline(ctx, { includePrivate, limit }, { logger });
        sendJson(res, 200, data);
        return;
      }

      if (method === 'POST' && pathname === '/api/handoffs') {
        const body = await readJsonBody(req);
        const data = saveHandoff(ctx, body, { logger });
        sendJson(res, 200, data);
        return;
      }

      if (method === 'GET' && pathname === '/api/deadlines') {
        const includePrivate = urlObj.searchParams.get('includePrivate') === 'true';
        const status = urlObj.searchParams.get('status') || 'todo';
        const projectId = urlObj.searchParams.get('projectId') || undefined;
        const course = urlObj.searchParams.get('course') || undefined;
        const domain = urlObj.searchParams.get('domain') || undefined;
        const data = listDeadlines(ctx, { includePrivate, status, projectId, course, domain }, { logger });
        sendJson(res, 200, {
          ...data,
          suspectedDuplicates: findSuspectedDeadlineDuplicates(data.deadlines),
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/deadlines') {
        const body = await readJsonBody(req);
        const data = addDeadline(ctx, body, { logger });
        sendJson(res, 200, data);
        return;
      }

      if (method === 'PATCH' && pathname === '/api/deadlines') {
        const body = await readJsonBody(req);
        const data = updateDeadline(ctx, body, { logger });
        sendJson(res, 200, data);
        return;
      }

      if (method === 'GET' && pathname === '/api/inbox') {
        const includePrivate = urlObj.searchParams.get('includePrivate') === 'true';
        const status = urlObj.searchParams.get('status') || 'open';
        const projectId = urlObj.searchParams.get('projectId') || undefined;
        const domain = urlObj.searchParams.get('domain') || undefined;
        const data = listInboxItems(ctx, { includePrivate, status, projectId, domain }, { logger });
        sendJson(res, 200, data);
        return;
      }

      if (method === 'POST' && pathname === '/api/inbox') {
        const body = await readJsonBody(req);
        const data = addInboxItem(ctx, body, { logger });
        sendJson(res, 200, data);
        return;
      }

      if (method === 'PATCH' && pathname === '/api/inbox') {
        const body = await readJsonBody(req);
        const data = updateInboxItem(ctx, body, { logger });
        sendJson(res, 200, data);
        return;
      }

      if (method === 'GET' && pathname === '/api/academic') {
        const semester = urlObj.searchParams.get('semester') || undefined;
        const showHidden = urlObj.searchParams.get('showHidden') === 'true';
        const data = getAcademicOverview(ctx, { semester, showHidden }, { logger });
        sendJson(res, 200, data);
        return;
      }

      if (method === 'GET' && pathname === '/api/academic/dir') {
        const semester = urlObj.searchParams.get('semester') || '';
        const course = urlObj.searchParams.get('course') || '';
        const subPath = urlObj.searchParams.get('subPath') || '';
        const showHidden = urlObj.searchParams.get('showHidden') === 'true';
        const data = listAcademicDirectory(ctx, { semester, course, subPath, showHidden }, { logger });
        sendJson(res, 200, data);
        return;
      }

      if (method === 'POST' && pathname === '/api/academic/course-meta') {
        const body = await readJsonBody(req);
        const data = saveCourseMeta(ctx, body, { logger });
        sendJson(res, 200, { ok: true, meta: data });
        return;
      }

      if (method === 'GET' && pathname === '/api/git/status') {
        const forceRefresh = urlObj.searchParams.get('force') === '1' || urlObj.searchParams.get('force') === 'true';
        const includePaused = urlObj.searchParams.get('includePaused') === 'true';
        const data = await scanManagedRepos(ctx, { forceRefresh, includePaused }, { logger });
        sendJson(res, 200, data);
        return;
      }

      if (method === 'POST' && pathname === '/api/git/fetch') {
        const body = await readJsonBody(req);
        const repoId = assertNonEmptyString(body.repoId, 'repoId', 80);
        const data = await fetchManagedRepo(ctx, repoId, { logger });
        sendJson(res, 200, data);
        return;
      }

      if (method === 'POST' && pathname === '/api/git/pull') {
        const body = await readJsonBody(req);
        if (body.all !== undefined && typeof body.all !== 'boolean') {
          throw createValidationError('all 必须是布尔值');
        }
        if (body.all === true) {
          const data = await pullAllManagedReposFfOnly(ctx, { logger });
          sendJson(res, 200, data);
          return;
        }
        const repoId = assertNonEmptyString(body.repoId, 'repoId', 80);
        const data = await pullManagedRepoFfOnly(ctx, repoId, { logger });
        sendJson(res, 200, data);
        return;
      }

      if (method === 'GET' && pathname === '/api/git/outgoing') {
        const repoId = urlObj.searchParams.get('repoId') || null;
        const allowPrivate = urlObj.searchParams.get('allowPrivate') === 'true';
        const data = await getPushPreview(ctx, { repoId, allowPrivate }, { logger });
        sendJson(res, 200, data);
        return;
      }

      if (method === 'POST' && pathname === '/api/git/push') {
        const body = await readJsonBody(req);
        const data = await pushManagedRepos(ctx, body, { logger });
        sendJson(res, 200, data);
        return;
      }

      if (method === 'POST' && pathname === '/api/git/sync-allnota-data') {
        const body = await readJsonBody(req);
        const mode = body.mode === 'pull' ? 'pull' : 'push';
        const data = await syncAllNotaData(ctx, { mode }, { logger });
        sendJson(res, 200, data);
        return;
      }

      if (method === 'GET' && pathname === '/api/docs/preview') {
        const projectId = urlObj.searchParams.get('projectId') || '';
        const docPath = urlObj.searchParams.get('doc') || '';
        const allowPrivate = urlObj.searchParams.get('allowPrivate') === 'true';
        const data = readProjectDocPreview(ctx, { projectId, docPath, allowPrivate }, { logger });
        sendJson(res, 200, data);
        return;
      }

      if (method === 'POST' && pathname === '/api/open-explorer') {
        const body = await readJsonBody(req);
        if (body.select !== undefined && typeof body.select !== 'boolean') {
          throw createValidationError('select 必须是布尔值');
        }
        if (body.openDataDir !== undefined && typeof body.openDataDir !== 'boolean') {
          throw createValidationError('openDataDir 必须是布尔值');
        }
        const { config: localConfig } = loadLocalConfig(ctx, { logger });
        let targetPath = body.path;
        if (body.openDataDir === true) {
          targetPath = ctx.dataDir;
        } else if (!targetPath && body.projectId) {
          const workspace = loadWorkspaceConfig(ctx);
          const proj = assertValidProjectId(workspace, body.projectId);
          targetPath = resolveProjectPath(ctx, localConfig, proj);
          if (!targetPath) {
            throw createValidationError(`项目 "${proj.name}" 尚未配置本地目录`);
          }
        }
        if (typeof targetPath !== 'string' || !targetPath.trim()) {
          throw createValidationError('必须提供有效的 path、projectId 或 openDataDir: true');
        }
        const data = await openInExplorer(targetPath, {
          select: body.select === true,
          workspaceRoot: ctx.workspaceRoot,
          academicRoot: localConfig.academicRoot,
          dataDir: ctx.dataDir,
          extraRoots: collectAllowedExtraRoots(ctx, localConfig),
          logger,
          ...(execExplorerImpl ? { execImpl: execExplorerImpl } : {}),
        });
        sendJson(res, 200, data);
        return;
      }

      if (method === 'POST' && pathname === '/api/pick-directory') {
        const body = await readJsonBody(req);
        const data = await pickDirectoryDialog({
          title: body.title,
          initialDir: body.initialDir,
          logger,
          ...(pickDirectoryImpl ? { pickerImpl: pickDirectoryImpl } : {}),
        });
        sendJson(res, 200, data);
        return;
      }

      if (method === 'POST' && pathname === '/api/settings/local') {
        const body = await readJsonBody(req);
        const saved = saveLocalConfig(ctx, body, { logger });
        clearGitStatusCache();
        sendJson(res, 200, { ok: true, machine: saved, migration: saved.migration || null });
        return;
      }

      if (method === 'GET' && pathname === '/api/health') {
        const report = await runDoctor(options);
        sendJson(res, 200, report);
        return;
      }

      statusCode = 404;
      sendJson(res, 404, { error: `未知接口: ${method} ${pathname}` });
    } catch (err) {
      statusCode = err.status || (err.code === 'PATH_FORBIDDEN' || err.code === 'PRIVATE_BLOCKED' ? 403 : err.code === 'NOT_FOUND' ? 404 : 400);
      logger.warn('http_api_error', {
        method,
        path: pathname,
        status: statusCode,
        code: err.code || 'ERROR',
        error: err,
      });
      sendJson(res, statusCode, {
        error: err.message || '请求处理失败',
        code: err.code || 'ERROR',
      });
    } finally {
      logger.info('http_api_request', {
        method,
        path: pathname,
        status: statusCode,
        durationMs: Date.now() - startMs,
      });
    }
  });

  return {
    server,
    ctx,
    logger,
    sessionToken,
    listen(port = boundPort) {
      boundPort = port;
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          const actualPort = server.address().port;
          boundPort = actualPort;
          logger.info('web_server_started', {
            url: `http://127.0.0.1:${actualPort}`,
            nodeVersion: process.version,
            workspaceRoot: ctx.workspaceRoot,
          });
          resolve({ port: actualPort, url: `http://127.0.0.1:${actualPort}` });
        });
      });
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const app = createAppServer();
  process.on('uncaughtException', (err) => {
    app.logger.error('web_uncaught_exception', { error: err });
  });
  process.on('unhandledRejection', (reason) => {
    app.logger.error('web_unhandled_rejection', { error: reason instanceof Error ? reason : new Error(String(reason)) });
  });

  const info = await app.listen();
  console.log(`[AllNota] Web 工作台已启动: ${info.url}（仅限本机 127.0.0.1 访问）`);
}
