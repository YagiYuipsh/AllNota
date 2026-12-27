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
import {
  assertNonEmptyString,
  assertOptionalString,
  assertPlainObject,
  createValidationError,
} from './validator.js';

const CACHE_TTL_MS = 30 * 1000;
const MAX_BATCH_PUSH_ITEMS = 50;
const SHORT_HASH_RE = /^[0-9a-f]{4,40}$/i;
const statusCache = new Map();
const inFlightScans = new Map();

export function clearGitStatusCache(repoId = null) {
  if (repoId) {
    statusCache.delete(repoId);
  } else {
    statusCache.clear();
  }
}

/**
 * 统一的仓库同步与批量推送先后次序规则：
 * 1. AllNota 工作台自身（id === 'allnota'）永远置顶 #1；
 * 2. 按 syncPriority（priority 1~99，默认 99）升序；
 * 3. 同优先级按项目 ID 字典序稳定兜底。
 */
export function compareRepoPushOrder(a, b) {
  const selfA = a.isAllNotaSelf || a.id === 'allnota' ? 0 : 1;
  const selfB = b.isAllNotaSelf || b.id === 'allnota' ? 0 : 1;
  if (selfA !== selfB) return selfA - selfB;

  const prioA = Number.isInteger(a.priority) ? a.priority : (Number.isInteger(a.syncPriority) ? a.syncPriority : 99);
  const prioB = Number.isInteger(b.priority) ? b.priority : (Number.isInteger(b.syncPriority) ? b.syncPriority : 99);
  if (prioA !== prioB) return prioA - prioB;

  return String(a.id || '').localeCompare(String(b.id || ''));
}

function summarizeGitOutput(raw, maxLines = 4, maxLen = 320) {
  const lines = String(raw || '')
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return '';
  const joined = lines.slice(0, maxLines).join(' | ');
  return joined.length > maxLen ? `${joined.slice(0, maxLen - 3)}...` : joined;
}

export function runGitAsync(repoPath, args, { timeoutMs = 15000, logger, repoId, silentOnFailure = false } = {}) {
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
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          GCM_INTERACTIVE: 'never',
        },
      },
      (err, stdout, stderr) => {
        const durationMs = Date.now() - startMs;
        if (err) {
          const combinedRaw = String(stderr || stdout || err.message || '').trim();
          const stderrShort = summarizeGitOutput(combinedRaw) || `git ${args[0]} 执行失败`;
          if (silentOnFailure) {
            logger?.debug('git_probe_non_zero', { repoId, cmd: args[0], durationMs });
          } else {
            logger?.warn('git_cmd_failed', {
              repoId,
              cmd: args[0],
              code: err.code ?? null,
              killed: Boolean(err.killed),
              durationMs,
              stderr: stderrShort,
            });
          }
          const wrapped = new Error(stderrShort);
          wrapped.code = 'GIT_CMD_FAILED';
          wrapped.rawCode = err.code ?? null;
          wrapped.killed = Boolean(err.killed);
          wrapped.signal = err.signal || null;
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
    .map((p) => ({ ...p, isAllNotaSelf: p.id === 'allnota', priority: p.syncPriority || 99 }))
    .sort(compareRepoPushOrder);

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

  managed.sort(compareRepoPushOrder);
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

async function inspectSingleRepo(ctx, repo, { logger, runGitImpl = runGitAsync } = {}) {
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
    const branchRes = await runGitImpl(repo.repoPath, ['rev-parse', '--abbrev-ref', 'HEAD'], { logger, repoId: repo.id });
    const branch = branchRes.stdout || 'HEAD';
    const statusRes = await runGitImpl(repo.repoPath, ['status', '--porcelain'], { logger, repoId: repo.id });

    let headShort = null;
    let lastCommitAt = null;
    let lastCommitSubject = null;
    try {
      const headRes = await runGitImpl(repo.repoPath, ['rev-parse', '--short', 'HEAD'], { logger, repoId: repo.id });
      headShort = headRes.stdout || null;
      const logRes = await runGitImpl(repo.repoPath, ['log', '-1', '--format=%cI%x09%s'], { logger, repoId: repo.id });
      if (logRes.stdout) {
        const [iso, ...rest] = logRes.stdout.split('\t');
        lastCommitAt = iso || null;
        lastCommitSubject = rest.join('\t') || null;
      }
    } catch {
      // 尚未产生首个 commit 的空仓库
    }

    let hasUpstream = false;
    let upstream = null;
    let upstreamRemote = null;
    let upstreamMergeRef = null;
    let ahead = 0;
    let behind = 0;
    try {
      const upstreamNameRes = await runGitImpl(
        repo.repoPath,
        ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'],
        { logger, repoId: repo.id, silentOnFailure: true },
      );
      const countRes = await runGitImpl(
        repo.repoPath,
        ['rev-list', '--left-right', '--count', '@{u}...HEAD'],
        { logger, repoId: repo.id, silentOnFailure: true },
      );
      const [behindStr, aheadStr] = countRes.stdout.split(/\s+/);
      behind = Number.parseInt(behindStr, 10) || 0;
      ahead = Number.parseInt(aheadStr, 10) || 0;
      upstream = upstreamNameRes.stdout || null;
      hasUpstream = Boolean(upstream);

      if (branch && branch !== 'HEAD') {
        try {
          const remRes = await runGitImpl(
            repo.repoPath,
            ['config', '--get', `branch.${branch}.remote`],
            { logger, repoId: repo.id, silentOnFailure: true },
          );
          const mergeRes = await runGitImpl(
            repo.repoPath,
            ['config', '--get', `branch.${branch}.merge`],
            { logger, repoId: repo.id, silentOnFailure: true },
          );
          upstreamRemote = remRes.stdout || null;
          upstreamMergeRef = mergeRes.stdout || null;
        } catch {
          // 回退：若未从 config 读到则从 symbolic upstream 拆分
          if (upstream && upstream.includes('/')) {
            const slashIdx = upstream.indexOf('/');
            upstreamRemote = upstream.slice(0, slashIdx);
            upstreamMergeRef = `refs/heads/${upstream.slice(slashIdx + 1)}`;
          }
        }
      }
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
      branch,
      headShort,
      lastCommitAt,
      lastCommitSubject,
      hasUpstream,
      upstream,
      upstreamRemote,
      upstreamMergeRef,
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

function evaluatePushReadiness(liveStatus) {
  if (liveStatus.isPaused) {
    return {
      canPush: false,
      blockReason: 'paused_repo',
      blockMessage: '该仓库当前处于已暂停（免打扰）状态，请恢复活跃后再推送。',
    };
  }
  if (!liveStatus.available) {
    const reason = liveStatus.missingReason === 'dir_not_found'
      ? 'repo_dir_not_found'
      : liveStatus.missingReason === 'not_git_repo'
        ? 'not_git_repo'
        : 'repo_unavailable';
    return {
      canPush: false,
      blockReason: reason,
      blockMessage: liveStatus.error || '本机仓库目录不可用，无法执行推送。',
    };
  }
  if (!liveStatus.branch || liveStatus.branch === 'HEAD') {
    return {
      canPush: false,
      blockReason: 'detached_head',
      blockMessage: '当前处于游离 HEAD（未检出具体分支），已拦截推送。',
    };
  }
  if (!liveStatus.hasUpstream || !liveStatus.upstreamRemote || !liveStatus.upstreamMergeRef) {
    return {
      canPush: false,
      blockReason: 'no_upstream',
      blockMessage: '当前分支尚未绑定远端上游分支，请先在终端执行首次 git push -u。',
    };
  }
  if (liveStatus.behind > 0) {
    return {
      canPush: false,
      blockReason: 'behind_upstream',
      blockMessage: `本地分支落后于远端（↓ 待拉 ${liveStatus.behind}），请先执行 Pull (--ff-only) 合并远端更新。`,
    };
  }
  if (liveStatus.ahead <= 0 || !liveStatus.headShort) {
    return {
      canPush: false,
      blockReason: 'nothing_to_push',
      blockMessage: '当前分支没有待推送的已提交 Commit。',
    };
  }
  return {
    canPush: true,
    blockReason: null,
    blockMessage: null,
  };
}

function toPushPreviewItem(liveStatus, order) {
  const readiness = evaluatePushReadiness(liveStatus);
  return {
    order,
    repoId: liveStatus.id,
    name: liveStatus.name,
    domain: liveStatus.domain,
    priority: liveStatus.priority,
    isAllNotaSelf: Boolean(liveStatus.isAllNotaSelf),
    isPrivate: Boolean(liveStatus.isPrivate),
    repoPath: liveStatus.repoPath,
    repoUrl: liveStatus.repoUrl || null,
    branch: liveStatus.branch || null,
    upstream: liveStatus.upstream || null,
    ahead: liveStatus.ahead || 0,
    behind: liveStatus.behind || 0,
    headShort: liveStatus.headShort || null,
    lastCommitSubject: liveStatus.lastCommitSubject || '',
    lastCommitAt: liveStatus.lastCommitAt || null,
    dirtyCount: liveStatus.dirtyCount || 0,
    handoffStale: Boolean(liveStatus.handoffStale),
    canPush: readiness.canPush,
    blockReason: readiness.blockReason,
    blockMessage: readiness.blockMessage,
  };
}

/**
 * 将底层 Git push 子进程报错细分归因，用于返回清晰前端错误提示与结构化告警日志。
 */
export function classifyGitPushFailure(err) {
  const combined = `${err?.stderr || ''}\n${err?.stdout || ''}\n${err?.message || ''}`.trim();
  const detail = summarizeGitOutput(combined) || '未知 Git 推送错误';

  if (err?.killed || err?.rawCode === 'ETIMEDOUT' || /timed out|timeout/i.test(combined)) {
    return {
      reason: 'network_or_timeout',
      message: '连接远端仓库超时，请检查网络连接或代理配置后重试。',
      detail,
    };
  }

  if (/non-fast-forward|fetch first|\[rejected\]|Updates were rejected because the (remote contains work|tip of your current branch is behind)/i.test(combined)) {
    return {
      reason: 'non_fast_forward',
      message: '远端存在本地未拉取的新提交（已拒绝非快进推送），请先执行 Fetch / Pull。',
      detail,
    };
  }

  if (/pre-receive hook declined|remote rejected|protected branch|GH006/i.test(combined)) {
    return {
      reason: 'hook_declined',
      message: '远端服务端 Hook 或分支保护规则拒绝了本次推送，请打开目录在终端检查详情。',
      detail,
    };
  }

  if (/Authentication failed|Permission denied|could not read Username|terminal prompts disabled|Invalid username or token|publickey|403/i.test(combined)) {
    return {
      reason: 'auth_failed',
      message: 'Git 远端鉴权失败（后台已禁用交互式密码弹窗防卡死），请打开目录在终端检查 SSH 密钥或 HTTPS 凭据。',
      detail,
    };
  }

  if (/Could not resolve host|Failed to connect|Connection refused|Network is unreachable|unable to access/i.test(combined)) {
    return {
      reason: 'network_or_timeout',
      message: '无法连接远端 Git 服务器，请检查网络或远端地址配置。',
      detail,
    };
  }

  return {
    reason: 'git_push_failed',
    message: 'Git 推送命令执行失败，请查看错误摘要或打开本地目录在终端排查。',
    detail,
  };
}

/**
 * 获取单仓或多选批量推送的实时预览（强制重扫最新 Commit hash + message 与脏文件计数，按内部先后次序排列）。
 */
export async function getPushPreview(ctx, { repoId = null, allowPrivate = false } = {}, { logger, runGitImpl = runGitAsync } = {}) {
  if (repoId) {
    const cleanId = assertNonEmptyString(repoId, 'repoId', 80);
    const repo = findManagedRepoOrThrow(ctx, cleanId);
    if (repo.isPrivate && !allowPrivate) {
      const err = new Error('该仓库属于隐私域，请先开启左侧「隐私视图」后再查看最新提交并确认推送');
      err.code = 'PRIVATE_BLOCKED';
      err.status = 403;
      throw err;
    }
    const live = await inspectSingleRepo(ctx, repo, { logger, runGitImpl });
    statusCache.set(repo.id, { ts: Date.now(), data: live });
    const item = toPushPreviewItem(live, 1);
    logger?.info('git_push_preview_loaded', {
      mode: 'single',
      repoId: repo.id,
      canPush: item.canPush,
      blockReason: item.blockReason,
      ahead: item.ahead,
      dirtyCount: item.dirtyCount,
    });
    return {
      mode: 'single',
      items: [item],
      totalCandidates: 1,
      pushableCount: item.canPush ? 1 : 0,
      redactedPrivateAheadCount: 0,
    };
  }

  const managed = getManagedRepos(ctx, { includePaused: false });
  const inspected = await Promise.all(
    managed.map(async (repo) => {
      const live = await inspectSingleRepo(ctx, repo, { logger, runGitImpl });
      statusCache.set(repo.id, { ts: Date.now(), data: live });
      return live;
    }),
  );

  let redactedPrivateAheadCount = 0;
  const candidates = [];
  for (const live of inspected) {
    if (!live.available || !live.hasUpstream || (live.ahead || 0) <= 0) {
      continue;
    }
    if (live.isPrivate && !allowPrivate) {
      redactedPrivateAheadCount += 1;
      continue;
    }
    candidates.push(live);
  }

  candidates.sort(compareRepoPushOrder);
  const items = candidates.map((live, idx) => toPushPreviewItem(live, idx + 1));
  const pushableCount = items.filter((x) => x.canPush).length;

  logger?.info('git_push_preview_loaded', {
    mode: 'batch',
    candidateCount: items.length,
    pushableCount,
    redactedPrivateAheadCount,
  });

  return {
    mode: 'batch',
    items,
    totalCandidates: items.length,
    pushableCount,
    redactedPrivateAheadCount,
  };
}

function normalizePushRequestItems(params) {
  assertPlainObject(params, 'Git 推送参数');
  let rawList;
  if (params.items !== undefined) {
    if (!Array.isArray(params.items) || params.items.length === 0) {
      throw createValidationError('items 必须是非空数组');
    }
    if (params.items.length > MAX_BATCH_PUSH_ITEMS) {
      throw createValidationError(`单次批量推送仓库数量不能超过 ${MAX_BATCH_PUSH_ITEMS} 个`);
    }
    rawList = params.items;
  } else if (params.repoId !== undefined) {
    rawList = [{ repoId: params.repoId, expectedHead: params.expectedHead }];
  } else {
    throw createValidationError('必须提供 repoId 或非空 items 列表');
  }

  const deduped = new Map();
  for (let i = 0; i < rawList.length; i += 1) {
    const item = assertPlainObject(rawList[i], `items[${i}]`);
    const repoId = assertNonEmptyString(item.repoId, `items[${i}].repoId`, 80);
    const expectedHead = assertOptionalString(item.expectedHead, `items[${i}].expectedHead`, 40);
    if (expectedHead && !SHORT_HASH_RE.test(expectedHead)) {
      throw createValidationError(`items[${i}].expectedHead 不是合法的 Commit 哈希`);
    }
    if (!deduped.has(repoId)) {
      deduped.set(repoId, { repoId, expectedHead: expectedHead || null });
    }
  }
  return [...deduped.values()];
}

/**
 * 受控按序快进推送（单仓与多选批量统一入口）：
 * - 仅推送已提交到当前分支 HEAD 的 Commit（HEAD:<upstreamMergeRef>），绝不自动 add/commit 未提交脏文件，绝不使用 --force。
 * - 内部强制按 compareRepoPushOrder（AllNota 置顶 -> syncPriority -> id）排定先后次序后串行执行。
 * - 每个仓库的前置拒绝、乐观锁拦截、推送成功或命令失败均输出结构化日志并返回完整明细。
 */
export async function pushManagedRepos(ctx, params = {}, { logger, runGitImpl = runGitAsync } = {}) {
  const requestedItems = normalizePushRequestItems(params);
  if (params.allowPrivate !== undefined && typeof params.allowPrivate !== 'boolean') {
    throw createValidationError('allowPrivate 必须是布尔值');
  }
  const allowPrivate = params.allowPrivate === true;

  const resolvedEntries = requestedItems.map((reqItem) => {
    const repo = findManagedRepoOrThrow(ctx, reqItem.repoId);
    return {
      repo,
      expectedHead: reqItem.expectedHead,
    };
  });

  // 强制按内部先后次序重排，不受前端传入顺序影响
  resolvedEntries.sort((a, b) => compareRepoPushOrder(a.repo, b.repo));

  const total = resolvedEntries.length;
  const orderedRepoIds = resolvedEntries.map((e) => e.repo.id);
  const batchStartMs = Date.now();

  logger?.info('git_push_batch_started', {
    total,
    orderedRepoIds,
  });

  const results = [];

  for (let idx = 0; idx < resolvedEntries.length; idx += 1) {
    const order = idx + 1;
    const { repo, expectedHead } = resolvedEntries[idx];
    const repoStartMs = Date.now();

    logger?.info('git_push_repo_started', {
      repoId: repo.id,
      order,
      total,
      expectedHead,
    });

    if (repo.isPrivate && !allowPrivate) {
      const durationMs = Date.now() - repoStartMs;
      const message = '该仓库属于隐私域，请先开启「隐私视图」后再确认推送。';
      logger?.warn('git_push_rejected', {
        repoId: repo.id,
        order,
        reason: 'private_blocked',
        durationMs,
      });
      results.push({
        ok: false,
        order,
        repoId: repo.id,
        name: repo.name,
        repoPath: null,
        branch: null,
        upstream: null,
        headShort: null,
        lastCommitSubject: null,
        dirtyCount: 0,
        durationMs,
        reason: 'private_blocked',
        message,
        detail: null,
        status: null,
      });
      continue;
    }

    const live = await inspectSingleRepo(ctx, repo, { logger, runGitImpl });
    const readiness = evaluatePushReadiness(live);

    if (!readiness.canPush) {
      const durationMs = Date.now() - repoStartMs;
      statusCache.set(repo.id, { ts: Date.now(), data: live });
      logger?.warn('git_push_rejected', {
        repoId: repo.id,
        order,
        reason: readiness.blockReason,
        branch: live.branch || null,
        upstream: live.upstream || null,
        headShort: live.headShort || null,
        ahead: live.ahead || 0,
        behind: live.behind || 0,
        dirtyCount: live.dirtyCount || 0,
        durationMs,
      });
      results.push({
        ok: false,
        order,
        repoId: repo.id,
        name: repo.name,
        repoPath: repo.repoPath,
        branch: live.branch || null,
        upstream: live.upstream || null,
        headShort: live.headShort || null,
        lastCommitSubject: live.lastCommitSubject || '',
        dirtyCount: live.dirtyCount || 0,
        durationMs,
        reason: readiness.blockReason,
        message: readiness.blockMessage,
        detail: null,
        status: live,
      });
      continue;
    }

    if (expectedHead && live.headShort.toLowerCase() !== expectedHead.toLowerCase()) {
      const durationMs = Date.now() - repoStartMs;
      statusCache.set(repo.id, { ts: Date.now(), data: live });
      const message = `本地最新 Commit 已变更为 ${live.headShort}（确认时为 ${expectedHead}），为防止误推未确认提交已自动中止，请刷新重新确认。`;
      logger?.warn('git_push_rejected', {
        repoId: repo.id,
        order,
        reason: 'head_mismatch',
        expectedHead,
        actualHead: live.headShort,
        branch: live.branch,
        upstream: live.upstream,
        durationMs,
      });
      results.push({
        ok: false,
        order,
        repoId: repo.id,
        name: repo.name,
        repoPath: repo.repoPath,
        branch: live.branch,
        upstream: live.upstream,
        headShort: live.headShort,
        lastCommitSubject: live.lastCommitSubject || '',
        dirtyCount: live.dirtyCount || 0,
        durationMs,
        reason: 'head_mismatch',
        message,
        detail: `expected ${expectedHead}, actual ${live.headShort}`,
        status: live,
      });
      continue;
    }

    try {
      const pushRes = await runGitImpl(
        repo.repoPath,
        ['push', '--porcelain', live.upstreamRemote, `HEAD:${live.upstreamMergeRef}`],
        { timeoutMs: 30000, logger, repoId: repo.id },
      );
      clearGitStatusCache(repo.id);
      const afterStatus = await inspectSingleRepo(ctx, repo, { logger, runGitImpl });
      statusCache.set(repo.id, { ts: Date.now(), data: afterStatus });
      const durationMs = Date.now() - repoStartMs;

      logger?.info('git_push_ok', {
        repoId: repo.id,
        order,
        branch: live.branch,
        upstream: live.upstream,
        headShort: live.headShort,
        pushedCommits: live.ahead,
        dirtyCountIgnored: live.dirtyCount,
        durationMs,
      });

      results.push({
        ok: true,
        order,
        repoId: repo.id,
        name: repo.name,
        repoPath: repo.repoPath,
        branch: live.branch,
        upstream: live.upstream,
        headShort: live.headShort,
        lastCommitSubject: live.lastCommitSubject || '',
        pushedCommits: live.ahead,
        dirtyCount: live.dirtyCount || 0,
        durationMs,
        output: summarizeGitOutput(pushRes.stdout || pushRes.stderr, 3, 240),
        message: `已成功推送 ${live.ahead} 个已提交 Commit (${live.headShort}) 至 ${live.upstream}`,
        detail: null,
        status: afterStatus,
      });
    } catch (err) {
      clearGitStatusCache(repo.id);
      const afterStatus = await inspectSingleRepo(ctx, repo, { logger, runGitImpl });
      statusCache.set(repo.id, { ts: Date.now(), data: afterStatus });
      const durationMs = Date.now() - repoStartMs;
      const classified = classifyGitPushFailure(err);

      logger?.warn('git_push_failed', {
        repoId: repo.id,
        order,
        reason: classified.reason,
        branch: live.branch,
        upstream: live.upstream,
        headShort: live.headShort,
        dirtyCount: live.dirtyCount,
        durationMs,
        stderr: classified.detail,
      });

      results.push({
        ok: false,
        order,
        repoId: repo.id,
        name: repo.name,
        repoPath: repo.repoPath,
        branch: live.branch,
        upstream: live.upstream,
        headShort: live.headShort,
        lastCommitSubject: live.lastCommitSubject || '',
        dirtyCount: live.dirtyCount || 0,
        durationMs,
        reason: classified.reason,
        message: classified.message,
        detail: classified.detail,
        status: afterStatus,
      });
    }
  }

  const succeededCount = results.filter((r) => r.ok).length;
  const failedCount = results.length - succeededCount;
  const totalDurationMs = Date.now() - batchStartMs;

  if (failedCount > 0) {
    logger?.warn('git_push_batch_completed', {
      total,
      succeededCount,
      failedCount,
      failedRepoIds: results.filter((r) => !r.ok).map((r) => `${r.repoId}:${r.reason}`),
      durationMs: totalDurationMs,
    });
  } else {
    logger?.info('git_push_batch_completed', {
      total,
      succeededCount,
      failedCount: 0,
      durationMs: totalDurationMs,
    });
  }

  return {
    ok: failedCount === 0 && succeededCount > 0,
    total,
    succeededCount,
    failedCount,
    durationMs: totalDurationMs,
    results,
  };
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
