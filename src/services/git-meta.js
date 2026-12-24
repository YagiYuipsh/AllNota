import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

function runGitSync(repoPath, args, timeoutMs = 4000) {
  return execFileSync('git', ['-C', repoPath, ...args], {
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

export function getRepoHeadShort(repoPath) {
  if (!repoPath || !fs.existsSync(path.join(repoPath, '.git'))) {
    return null;
  }
  try {
    return runGitSync(repoPath, ['rev-parse', '--short', 'HEAD']) || null;
  } catch {
    return null;
  }
}

/**
 * 仅检查本地 Git 状态（绝不联网 fetch），同时返回当前工作台数据的存储模式（外部同步盘 vs 本机默认目录）。
 * 注意：个人数据目录 data/ 已与 Git 解耦，不再计入未提交数据文件告警。
 */
export function getAllNotaDataGitStatus(ctx) {
  const repoPath = ctx.appRoot;
  const storageMode = ctx.isExternalDataDir ? 'external' : 'local';
  const base = {
    storageMode,
    dataDir: ctx.dataDir,
    gitTracked: false,
    gitAvailable: false,
    branch: null,
    uncommittedDataFiles: 0,
    ahead: 0,
    behind: 0,
  };

  if (!fs.existsSync(path.join(repoPath, '.git'))) {
    return base;
  }

  try {
    const branch = runGitSync(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD']);

    let ahead = 0;
    let behind = 0;
    try {
      const counts = runGitSync(repoPath, ['rev-list', '--left-right', '--count', '@{u}...HEAD']);
      const [behindStr, aheadStr] = counts.split(/\s+/);
      behind = Number.parseInt(behindStr, 10) || 0;
      ahead = Number.parseInt(aheadStr, 10) || 0;
    } catch {
      // 未设置上游分支或尚未首次推送时忽略 ahead/behind
    }

    return { ...base, gitAvailable: true, branch, ahead, behind };
  } catch {
    return base;
  }
}
