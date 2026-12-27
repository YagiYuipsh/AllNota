import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  isProjectMarkedNotPresent,
  loadLocalConfig,
  loadWorkspaceConfig,
  resolveRepoPath,
} from './config.js';
import { getRecordDir, readRecordsInDir } from './store.js';
import { formatBeijingISO } from './time.js';

const CACHE_TTL_MS = 30 * 1000;
const statusCache = new Map();
const inFlightScans = new Map();

export function clearGitStatusCache(repoId = null) {
  if (repoId) {
    statusCache.delete(repoId);
  } else {
    statusCache.clear();
  }
}

function runGitAsync(repoPath, args, { timeoutMs = 15000, logger, repoId, silentOnFailure = false } = {}) {
  const startMs = Date.now();
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      ['-C', repoPath, ...args],
      {
        encoding: 'utf8',
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        const durationMs = Date.now() - startMs;
        if (err) {
          const stderrShort = String(stderr || err.message || '').trim().split(/\r?\n/).slice(0, 4).join(' | ');
          if (silentOnFailure) {
            logger?.debug('git_probe_non_zero', { repoId, cmd: args[0], durationMs });
          } else {
            logger?.warn('git_cmd_failed', {
              repoId,
              cmd: args[0],
              code: err.code ?? null,
              durationMs,
              stderr: stderrShort,
            });
          }
          const wrapped = new Error(stderrShort || `git ${args[0]} 执行失败`);
          wrapped.code = 'GIT_CMD_FAILED';
          wrapped.stderr = String(stderr || '').trim();
          wrapped.stdout = String(stdout || '').trim();
          reject(wrapped);
          return;
        }
        logger?.debug('git_cmd_ok', { repoId, cmd: args[0], durationMs });
        resolve({ stdout: String(stdout || '').trim(), stderr: String(stderr || '').trim() });
      },
    );
  });
}

export function getManagedRepos(ctx, { includePaused = false } = {}) {
  const workspace = loadWorkspaceConfig(ctx);
  const { config: localConfig } = loadLocalConfig(ctx);
  const seenPaths = new Set();
  const managed = [];
  let pausedSkippedCount = 0;
  let notPresentSkippedCount = 0;

  const candidates = workspace.projects
    .filter((p) => p.syncRepo)
    .sort((a, b) => (a.syncPriority || 99) - (b.syncPriority || 99));

  for (const proj of candidates) {
    const isNotPresent = isProjectMarkedNotPresent(localConfig, proj.id);
    if (isNotPresent) {
      notPresentSkippedCount += 1;
      continue;
    }

    const isPaused = proj.status === 'paused';
    if (isPaused && !includePaused) {
      pausedSkippedCount += 1;
      continue;
    }
    const repoPath = resolveRepoPath(ctx, proj, localConfig);
    if (!repoPath) continue;
    const key = process.platform === 'win32' ? repoPath.toLowerCase() : repoPath;
    if (seenPaths.has(key)) continue;
    seenPaths.add(key);

    managed.push({
      id: proj.id,
      name: proj.name,
      domain: proj.domain,
      projectStatus: proj.status || 'active',
      isPaused,
      isPrivate: Boolean(proj.isPrivate),
      priority: proj.syncPriority || 99,
      isAllNotaSelf: proj.id === 'allnota',
      repoPath,
      repoUrl: proj.repoUrl || null,
    });
  }

  managed.pausedSkippedCount = pausedSkippedCount;
  managed.notPresentSkippedCount = notPresentSkippedCount;
  return managed;
}

function getLatestHandoffMeta(ctx, projectId) {
  const dir = getRecordDir(ctx, projectId, 'handoffs');
  const { records } = readRecordsInDir(dir);
  if (records.length === 0) return null;
  records.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  return records[0];
}

async function inspectSingleRepo(ctx, repo, { logger } = {}) {
  if (!fs.existsSync(repo.repoPath)) {
    return {
      ...repo,
      available: false,
      missingReason: 'dir_not_found',
      error: '本机尚未找到该目录（未克隆或路径不同）',
      scannedAt: formatBeijingISO(),
    };
  }
  if (!fs.existsSync(path.join(repo.repoPath, '.git'))) {
    return {
      ...repo,
      available: false,
      missingReason: 'not_git_repo',
      error: '目录存在，但不是独立的 Git 仓库',
      scannedAt: formatBeijingISO(),
    };
  }

  try {
    const branchRes = await runGitAsync(repo.repoPath, ['rev-parse', '--abbrev-ref', 'HEAD'], { logger, repoId: repo.id });
    const statusRes = await runGitAsync(repo.repoPath, ['status', '--porcelain'], { logger, repoId: repo.id });

    let headShort = null;
    let lastCommitAt = null;
    let lastCommitSubject = null;
    try {
      const headRes = await runGitAsync(repo.repoPath, ['rev-parse', '--short', 'HEAD'], { logger, repoId: repo.id });
      headShort = headRes.stdout || null;
      const logRes = await runGitAsync(repo.repoPath, ['log', '-1', '--format=%cI%x09%s'], { logger, repoId: repo.id });
      if (logRes.stdout) {
        const [iso, ...rest] = logRes.stdout.split('\t');
        lastCommitAt = iso || null;
        lastCommitSubject = rest.join('\t') || null;
      }
    } catch {
      // 尚未产生首个 commit 的空仓库
    }

    let hasUpstream = false;
    let ahead = 0;
    let behind = 0;
    try {
      const countRes = await runGitAsync(
        repo.repoPath,
        ['rev-list', '--left-right', '--count', '@{u}...HEAD'],
        { logger, repoId: repo.id, silentOnFailure: true },
      );
      const [behindStr, aheadStr] = countRes.stdout.split(/\s+/);
      behind = Number.parseInt(behindStr, 10) || 0;
      ahead = Number.parseInt(aheadStr, 10) || 0;
      hasUpstream = true;
    } catch {
      hasUpstream = false;
    }

    const statusLines = statusRes.stdout ? statusRes.stdout.split(/\r?\n/).filter(Boolean) : [];
    const dirtyCount = statusLines.length;
    const dirtyPreview = statusLines.slice(0, 8);
    // 工作台个人数据已与 Git 解耦，不再统计 data/ 脏文件
    const dirtyDataCount = 0;

    // 检测是否“有新提交未交接”：已暂停项目强制忽略该提醒
    const latestHandoff = getLatestHandoffMeta(ctx, repo.id);
    let handoffStale = false;
    if (!repo.isPaused && latestHandoff && headShort && latestHandoff.gitHead && latestHandoff.gitHead !== headShort) {
      if (!lastCommitAt || !latestHandoff.createdAt || Date.parse(lastCommitAt) > Date.parse(latestHandoff.createdAt)) {
        handoffStale = true;
      }
    }

    return {
      ...repo,
      available: true,
      branch: branchRes.stdout || 'HEAD',
      headShort,
      lastCommitAt,
      lastCommitSubject,
      hasUpstream,
      ahead,
      behind,
      dirtyCount,
      dirtyDataCount,
      dirtyPreview,
      handoffStale,
      lastHandoffAt: latestHandoff?.createdAt || null,
      scannedAt: formatBeijingISO(),
    };
  } catch (err) {
    return {
      ...repo,
      available: false,
      error: err.message,
      scannedAt: formatBeijingISO(),
    };
  }
}

async function getRepoStatusCached(ctx, repo, { forceRefresh = false, logger } = {}) {
  const now = Date.now();
  if (!forceRefresh) {
    const cached = statusCache.get(repo.id);
    const sameTarget = cached
      && cached.data?.repoPath === repo.repoPath
      && cached.data?.repoUrl === repo.repoUrl
      && Boolean(cached.data?.isPaused) === Boolean(repo.isPaused);
    if (cached && sameTarget && now - cached.ts < CACHE_TTL_MS) {
      logger?.debug('git_status_cache_hit', { repoId: repo.id });
      return { ...cached.data, fromCache: true };
    }
  }

  if (inFlightScans.has(repo.id)) {
    return inFlightScans.get(repo.id);
  }

  const promise = inspectSingleRepo(ctx, repo, { logger })
    .then((data) => {
      statusCache.set(repo.id, { ts: Date.now(), data });
      return { ...data, fromCache: false };
    })
    .finally(() => {
      inFlightScans.delete(repo.id);
    });

  inFlightScans.set(repo.id, promise);
  return promise;
}

export async function scanManagedRepos(ctx, { forceRefresh = false, includePaused = false } = {}, { logger } = {}) {
  const managed = getManagedRepos(ctx, { includePaused });
  const pausedSkippedCount = managed.pausedSkippedCount || 0;
  const notPresentCount = managed.notPresentSkippedCount || 0;
  const repos = await Promise.all(
    managed.map((repo) => getRepoStatusCached(ctx, repo, { forceRefresh, logger })),
  );

  // 即使显式展开查看 paused 仓库，全局告警统计也严格只计入 active 仓库，保证暂停项目零打扰
  const activeRepos = repos.filter((r) => !r.isPaused);
  const summary = {
    total: activeRepos.length,
    pausedCount: includePaused ? repos.filter((r) => r.isPaused).length : pausedSkippedCount,
    notPresentCount,
    missingRepos: activeRepos.filter((r) => !r.available).length,
    dirtyRepos: activeRepos.filter((r) => r.available && r.dirtyCount > 0).length,
    aheadRepos: activeRepos.filter((r) => r.available && r.ahead > 0).length,
    behindRepos: activeRepos.filter((r) => r.available && r.behind > 0).length,
    staleHandoffRepos: activeRepos.filter((r) => r.available && r.handoffStale).length,
    allnotaDirtyData: repos.find((r) => r.isAllNotaSelf)?.dirtyDataCount || 0,
  };

  return { summary, repos };
}

function findManagedRepoOrThrow(ctx, repoId) {
  const managed = getManagedRepos(ctx, { includePaused: true });
  const found = managed.find((r) => r.id === repoId);
  if (!found) {
    const err = new Error(`仓库 "${repoId}" 不在纳管列表中`);
    err.code = 'INVALID_REPO_ID';
    throw err;
  }
  return found;
}

function assertManagedRepoAvailableOnDisk(repo) {
  if (!fs.existsSync(repo.repoPath)) {
    const err = new Error(`本机尚未找到仓库 "${repo.name}" 的目录（${repo.repoPath}），请先绑定本机路径或标记为本机无此项目`);
    err.code = 'REPO_DIR_NOT_FOUND';
    err.status = 400;
    throw err;
  }
  if (!fs.existsSync(path.join(repo.repoPath, '.git'))) {
    const err = new Error(`目录存在但不是独立的 Git 仓库: ${repo.repoPath}`);
    err.code = 'NOT_GIT_REPO';
    err.status = 400;
    throw err;
  }
}

export async function fetchManagedRepo(ctx, repoId, { logger } = {}) {
  const repo = findManagedRepoOrThrow(ctx, repoId);
  assertManagedRepoAvailableOnDisk(repo);
  await runGitAsync(repo.repoPath, ['fetch', '--prune'], { timeoutMs: 25000, logger, repoId: repo.id });
  clearGitStatusCache(repo.id);
  const status = await getRepoStatusCached(ctx, repo, { forceRefresh: true, logger });
  return { ok: true, repoId: repo.id, status };
}

export async function pullManagedRepoFfOnly(ctx, repoId, { logger } = {}) {
  const repo = findManagedRepoOrThrow(ctx, repoId);
  assertManagedRepoAvailableOnDisk(repo);
  try {
    const res = await runGitAsync(
      repo.repoPath,
      ['pull', '--ff-only'],
      { timeoutMs: 25000, logger, repoId: repo.id },
    );
    clearGitStatusCache(repo.id);
    const status = await getRepoStatusCached(ctx, repo, { forceRefresh: true, logger });
    logger?.info('git_pull_ff_ok', { repoId: repo.id });
    return { ok: true, repoId: repo.id, output: res.stdout, status };
  } catch (err) {
    clearGitStatusCache(repo.id);
    logger?.warn('git_pull_ff_rejected', { repoId: repo.id, error: err });
    return {
      ok: false,
      repoId: repo.id,
      reason: 'ff_only_failed',
      error: err.message,
      message: '无法快进合并（可能存在未提交冲突或本地与远端分叉），请打开资源管理器在终端手动检查。',
    };
  }
}

export async function pullAllManagedReposFfOnly(ctx, { logger } = {}) {
  // 批量开机拉取严格跳过所有 paused 与 notPresent 项目仓库，并对本机缺失目录优雅返回
  const managed = getManagedRepos(ctx, { includePaused: false });
  const results = [];
  for (const repo of managed) {
    if (!fs.existsSync(repo.repoPath)) {
      results.push({
        repoId: repo.id,
        name: repo.name,
        ok: false,
        action: 'missing_dir',
        error: '本机未找到该目录（可在同步中心绑定本机路径或标为本机无此项目）',
      });
      continue;
    }
    if (!fs.existsSync(path.join(repo.repoPath, '.git'))) {
      results.push({
        repoId: repo.id,
        name: repo.name,
        ok: false,
        action: 'not_git_repo',
        error: '目录存在但不是独立的 Git 仓库',
      });
      continue;
    }
    try {
      await runGitAsync(repo.repoPath, ['fetch', '--prune'], { timeoutMs: 20000, logger, repoId: repo.id });
      const current = await inspectSingleRepo(ctx, repo, { logger });
      if (!current.hasUpstream || current.behind === 0) {
        statusCache.set(repo.id, { ts: Date.now(), data: current });
        results.push({ repoId: repo.id, name: repo.name, ok: true, action: 'up_to_date' });
        continue;
      }
      const pullRes = await pullManagedRepoFfOnly(ctx, repo.id, { logger });
      results.push({ repoId: repo.id, name: repo.name, ...pullRes, action: pullRes.ok ? 'pulled' : 'failed' });
    } catch (err) {
      results.push({ repoId: repo.id, name: repo.name, ok: false, action: 'fetch_failed', error: err.message });
    }
  }
  return { results };
}

/**
 * 历史兼容入口：自 DEV-003 起工作台个人数据已与 Git 解耦（由外部同步盘或本地 dataDir 管理），
 * 不再通过 Git 提交 data/；拉取代码更新请直接走 pullManagedRepoFfOnly('allnota')。
 */
export async function syncAllNotaData(ctx, { mode = 'push' } = {}, { logger } = {}) {
  if (mode === 'pull') {
    return pullManagedRepoFfOnly(ctx, 'allnota', { logger });
  }
  logger?.info('allnota_data_git_sync_deprecated', { dataDir: ctx.dataDir, isExternal: ctx.isExternalDataDir });
  return {
    ok: false,
    mode,
    reason: 'data_decoupled_from_git',
    dataDir: ctx.dataDir,
    isExternalDataDir: ctx.isExternalDataDir,
    message: ctx.isExternalDataDir
      ? `个人数据已托管在外部同步目录（${ctx.dataDir}），由云盘自动同步，无需 Git 提交。`
      : '个人数据已与 Git 解耦（不再入库）；如需跨设备同步，请在「⚙ 设置」中将数据目录指向 Google Drive 同步文件夹。',
  };
}
