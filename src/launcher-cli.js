import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntimeContext, loadLocalConfig } from './services/config.js';
import { createLogger } from './services/logger.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function isServerAlive(url) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1000);
    const res = await fetch(`${url}/api/ping`, { signal: controller.signal });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

function tryNonBlockingGitPull(appRoot, timeoutMs = 5000) {
  const startMs = Date.now();
  return new Promise((resolve) => {
    execFile(
      'git',
      ['-C', appRoot, 'pull', '--rebase', '--autostash'],
      { timeout: timeoutMs, windowsHide: true },
      (err, _stdout, stderr) => {
        resolve({
          ok: !err,
          durationMs: Date.now() - startMs,
          error: err ? String(stderr || err.message || '').trim().slice(0, 200) : null,
        });
      },
    );
  });
}

function openBrowserUrl(port) {
  const safePort = Number.parseInt(String(port), 10);
  if (!Number.isInteger(safePort) || safePort < 1024 || safePort > 65535) return;
  const safeUrl = `http://127.0.0.1:${safePort}`;
  execFile('cmd.exe', ['/c', 'start', '', safeUrl], { windowsHide: true }, () => {});
}

export async function launchWorkbench({ noOpen = false, skipPull = false } = {}) {
  const ctx = createRuntimeContext();
  const { config: localConfig } = loadLocalConfig(ctx);
  const logger = createLogger({
    logsDir: ctx.logsDir,
    processType: 'launcher',
    level: process.env.ALLNOTA_LOG_LEVEL || localConfig.logLevel,
  });

  const port = localConfig.port || 4390;
  const baseUrl = `http://127.0.0.1:${port}`;

  logger.info('launcher_invoked', { port, noOpen, skipPull });

  if (await isServerAlive(baseUrl)) {
    logger.info('launcher_already_running', { url: baseUrl });
    console.log(`[AllNota] 服务已在后台运行: ${baseUrl}`);
    if (!noOpen) openBrowserUrl(port);
    return { startedNew: false, url: baseUrl };
  }

  if (!skipPull) {
    console.log('[AllNota] 正在快速检查 AllNota 远端更新（最多等待 5 秒，离线自动跳过）...');
    const pullRes = await tryNonBlockingGitPull(ctx.appRoot, 5000);
    if (pullRes.ok) {
      logger.info('launcher_git_pull_ok', { durationMs: pullRes.durationMs });
    } else {
      logger.warn('launcher_git_pull_skipped', { durationMs: pullRes.durationMs, reason: pullRes.error });
    }
  }

  console.log(`[AllNota] 正在后台静默启动 Web 服务 (${baseUrl})...`);
  fs.mkdirSync(ctx.logsDir, { recursive: true });
  const bootErrPath = path.join(ctx.logsDir, 'server-boot.log');
  const errFd = fs.openSync(bootErrPath, 'a');

  const serverScript = path.join(ctx.appRoot, 'src', 'server.js');
  let child;
  try {
    child = spawn(process.execPath, [serverScript], {
      cwd: ctx.appRoot,
      detached: true,
      stdio: ['ignore', 'ignore', errFd],
      windowsHide: true,
    });
    child.unref();
  } finally {
    fs.closeSync(errFd);
  }

  logger.info('launcher_server_spawned', { childPid: child.pid, port });

  for (let i = 0; i < 25; i += 1) {
    await sleep(150);
    if (await isServerAlive(baseUrl)) {
      logger.info('launcher_server_ready', { url: baseUrl, childPid: child.pid, attempts: i + 1 });
      console.log(`[AllNota] 启动成功: ${baseUrl}`);
      if (!noOpen) openBrowserUrl(port);
      return { startedNew: true, url: baseUrl, pid: child.pid };
    }
  }

  let bootStderrTail = '';
  try {
    if (fs.existsSync(bootErrPath)) {
      bootStderrTail = fs.readFileSync(bootErrPath, 'utf8').trim().slice(-400);
    }
  } catch {
    // ignore
  }
  logger.error('launcher_boot_timeout', { url: baseUrl, childPid: child.pid, bootStderrTail });
  throw new Error(`等待本地服务就绪超时 (${baseUrl})，请运行 node src/doctor.js 或查看 logs/ 排查。`);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const noOpen = process.argv.includes('--no-open');
  const skipPull = process.argv.includes('--skip-pull');
  try {
    await launchWorkbench({ noOpen, skipPull });
    process.exit(0);
  } catch (err) {
    console.error(`[AllNota ERROR] ${err.message}`);
    process.exit(1);
  }
}
