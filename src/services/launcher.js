import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { resolveAndValidateAllowedPath } from './security.js';

function defaultExecExplorer(args) {
  return new Promise((resolve, reject) => {
    execFile('explorer.exe', args, { windowsHide: false }, (err) => {
      // Windows explorer.exe 即使正常打开文件夹也经常返回退出码 1；
      // 仅当出现 ENOENT / EINVAL / EACCES 等字符串系统错误码时才视为启动失败。
      if (err && typeof err.code === 'string') {
        reject(err);
        return;
      }
      resolve();
    });
  });
}

/**
 * 极简安全唤起（Explorer-only）：
 * - 目录：直接打开该文件夹
 * - 文件（或显式传 select=true）：强制使用 /select, 高亮定位该文件，绝不直接运行 .exe/.bat/.lnk！
 */
export async function openInExplorer(targetPath, {
  select = false,
  workspaceRoot,
  academicRoot,
  dataDir,
  extraRoots = [],
  logger,
  execImpl = defaultExecExplorer,
} = {}) {
  const resolved = resolveAndValidateAllowedPath(targetPath, {
    workspaceRoot,
    academicRoot,
    dataDir,
    extraRoots,
    logger,
  });

  if (!fs.existsSync(resolved)) {
    const err = new Error(`目标路径不存在: ${resolved}`);
    err.code = 'NOT_FOUND';
    throw err;
  }

  const stat = fs.statSync(resolved);
  const shouldSelect = stat.isFile() || select === true;
  const args = shouldSelect ? [`/select,${resolved}`] : [resolved];

  try {
    await execImpl(args);
    logger?.info('explorer_opened', {
      mode: shouldSelect ? 'select' : 'folder',
      isFile: stat.isFile(),
    });
    return {
      opened: true,
      mode: shouldSelect ? 'select' : 'folder',
      path: resolved,
    };
  } catch (err) {
    logger?.error('explorer_open_failed', { error: err });
    throw err;
  }
}
