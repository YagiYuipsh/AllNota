import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const SENSITIVE_BASENAME_PATTERNS = [
  /^\.env(\..+)?$/i,
  /^machine\.local\.json$/i,
  /^id_(rsa|ed25519|ecdsa|dsa)(\.pub)?$/i,
  /\.(pem|key|pfx|p12)$/i,
];

const BLOCKED_PATH_SEGMENTS = new Set(['.git', 'logs']);

export function generateSessionToken() {
  return crypto.randomBytes(24).toString('hex');
}

export function isAllowedHost(hostHeader, port) {
  if (typeof hostHeader !== 'string' || !hostHeader.trim()) return false;
  const h = hostHeader.trim().toLowerCase();
  return h === `127.0.0.1:${port}` || h === `localhost:${port}` || h === `[::1]:${port}`;
}

export function isAllowedOrigin(originHeader, port) {
  if (typeof originHeader !== 'string' || !originHeader.trim()) return false;
  const o = originHeader.trim().toLowerCase();
  return o === `http://127.0.0.1:${port}` || o === `http://localhost:${port}` || o === `http://[::1]:${port}`;
}

export function verifyTokenConstantTime(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const bufA = Buffer.from(provided, 'utf8');
  const bufB = Buffer.from(expected, 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * 校验本地 HTTP 请求：
 * 1. 所有请求必须通过 Host 白名单（防 DNS Rebinding）
 * 2. 所有写/唤起操作必须校验同源 Origin + X-AllNota-Token（防跨站请求 CSRF）
 */
export function verifyHttpRequest(req, { port, sessionToken, logger }) {
  const host = req.headers?.host || '';
  if (!isAllowedHost(host, port)) {
    logger?.warn('security_host_rejected', { host, method: req.method, url: req.url });
    return { ok: false, status: 403, error: '非法 Host 请求头，已拒绝访问' };
  }

  const method = (req.method || 'GET').toUpperCase();
  if (MUTATING_METHODS.has(method)) {
    const origin = req.headers?.origin || '';
    if (!isAllowedOrigin(origin, port)) {
      logger?.warn('security_origin_rejected', { origin, method, url: req.url });
      return { ok: false, status: 403, error: '非法 Origin 来源，已拒绝跨站写操作' };
    }

    const token = req.headers?.['x-allnota-token'] || '';
    if (!verifyTokenConstantTime(String(token), sessionToken)) {
      logger?.warn('security_token_rejected', { method, url: req.url });
      return { ok: false, status: 403, error: '会话 Token 无效或已过期，请刷新页面后重试' };
    }
  }

  return { ok: true };
}

export function isWithinRoot(resolvedPath, rootPath) {
  const isWin = process.platform === 'win32';
  const normTarget = isWin ? path.resolve(resolvedPath).toLowerCase() : path.resolve(resolvedPath);
  const normRoot = isWin ? path.resolve(rootPath).toLowerCase() : path.resolve(rootPath);
  if (normTarget === normRoot) return true;
  const prefix = normRoot.endsWith(path.sep) ? normRoot : `${normRoot}${path.sep}`;
  return normTarget.startsWith(prefix);
}

/**
 * 沿最近存在的祖先目录解析物理真实路径（fs.realpathSync），防止软链接（Symlink）或目录联接（NTFS Junction）越界逃逸。
 */
export function resolveExistingRealPath(targetPath) {
  let current = path.resolve(targetPath);
  const tail = [];
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) {
      return path.resolve(targetPath);
    }
    tail.unshift(path.basename(current));
    current = parent;
  }
  const realBase = fs.realpathSync(current);
  return tail.length > 0 ? path.join(realBase, ...tail) : realBase;
}

function assertNoBlockedSegmentsOrSensitiveFile(targetPath, rootPath, logger) {
  const relativeToRoot = path.relative(rootPath, targetPath);
  const segments = relativeToRoot.split(/[\\/]+/).filter(Boolean);
  for (const seg of segments) {
    if (BLOCKED_PATH_SEGMENTS.has(seg.toLowerCase())) {
      logger?.warn('security_path_blocked_segment', { segment: seg });
      const err = new Error(`禁止访问受保护目录: ${seg}`);
      err.code = 'PATH_FORBIDDEN';
      throw err;
    }
  }

  const base = path.basename(targetPath);
  if (SENSITIVE_BASENAME_PATTERNS.some((re) => re.test(base))) {
    logger?.warn('security_path_blocked_file', { basename: base });
    const err = new Error(`禁止访问敏感文件: ${base}`);
    err.code = 'PATH_FORBIDDEN';
    throw err;
  }
}

/**
 * 严格校验目标路径是否位于允许的根目录下（工作区根目录、本机 academicRoot、数据目录 dataDir 或本机自定义项目路径 extraRoots），
 * 同时校验词法路径与 realpathSync 物理落点，拦截软链逃逸以及 .git / .env / 私钥 / machine.local.json / logs 等敏感路径。
 */
export function resolveAndValidateAllowedPath(targetPath, {
  workspaceRoot,
  academicRoot,
  dataDir,
  extraRoots = [],
  logger,
} = {}) {
  if (typeof targetPath !== 'string' || !targetPath.trim()) {
    const err = new Error('路径参数不能为空');
    err.code = 'INVALID_PATH';
    throw err;
  }

  if (targetPath.includes('\0')) {
    const err = new Error('路径包含非法空字节');
    err.code = 'PATH_FORBIDDEN';
    throw err;
  }

  const resolved = path.resolve(targetPath);
  const allowedRoots = [];
  if (workspaceRoot) allowedRoots.push(path.resolve(workspaceRoot));
  if (academicRoot && academicRoot.trim()) allowedRoots.push(path.resolve(academicRoot));
  if (dataDir && dataDir.trim()) allowedRoots.push(path.resolve(dataDir));
  if (Array.isArray(extraRoots)) {
    for (const extra of extraRoots) {
      if (typeof extra === 'string' && extra.trim() && path.isAbsolute(extra)) {
        allowedRoots.push(path.resolve(extra));
      }
    }
  }

  const matchedRoot = allowedRoots.find((root) => isWithinRoot(resolved, root));
  if (!matchedRoot) {
    logger?.warn('security_path_outside_roots', { targetPath: resolved });
    const err = new Error('目标路径超出工作区、学习资料、数据目录或本机配置项目允许范围');
    err.code = 'PATH_FORBIDDEN';
    throw err;
  }

  // 1. 词法路径段与敏感文件名检查
  assertNoBlockedSegmentsOrSensitiveFile(resolved, matchedRoot, logger);

  // 2. 物理真实路径（Symlink / NTFS Junction）越界与敏感目标二次复核
  const realTarget = resolveExistingRealPath(resolved);
  const realAllowedRoots = allowedRoots.map((root) => resolveExistingRealPath(root));
  const matchedRealRoot = realAllowedRoots.find((realRoot) => isWithinRoot(realTarget, realRoot));
  if (!matchedRealRoot) {
    logger?.warn('security_symlink_escape_blocked', { lexicalPath: resolved, realPath: realTarget });
    const err = new Error('目标路径通过符号链接或目录联接越出允许范围');
    err.code = 'PATH_FORBIDDEN';
    throw err;
  }

  assertNoBlockedSegmentsOrSensitiveFile(realTarget, matchedRealRoot, logger);

  return resolved;
}
