import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  createRuntimeContext,
  getProjectPathMeta,
  loadLocalConfig,
  loadWorkspaceConfig,
  UNSORTED_BUCKET,
} from './services/config.js';
import { getAllNotaDataGitStatus } from './services/git-meta.js';
import { createLogger, readRecentLogAlerts } from './services/logger.js';
import { getRecordDir, readRecordsInDir } from './services/store.js';
import { formatBeijingISO } from './services/time.js';

function checkPortStatus(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        resolve({ inUse: true, message: `端口 ${port} 已被占用（若 Web 服务已启动属正常）` });
      } else {
        resolve({ inUse: false, error: err.message });
      }
    });
    server.once('listening', () => {
      server.close(() => resolve({ inUse: false, message: `端口 ${port} 空闲可用` }));
    });
    server.listen(port, '127.0.0.1');
  });
}

function checkMcpRegistration(ctx) {
  const mcpConfigPath = path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json');
  const expectedScript = path.resolve(ctx.appRoot, 'src', 'mcp-server.js');
  if (!fs.existsSync(mcpConfigPath)) {
    return {
      status: 'warn',
      message: `未找到全局 MCP 配置文件（${mcpConfigPath}），可运行 scripts/setup-mcp.ps1 注册`,
    };
  }
  try {
    const raw = fs.readFileSync(ctx.mcpConfigPath || mcpConfigPath, 'utf8').trim();
    if (!raw) {
      return {
        status: 'warn',
        message: 'mcp_config.json 当前为空，尚未注册 allnota，确认后可运行 scripts/setup-mcp.ps1 写入',
      };
    }
    const parsed = JSON.parse(raw);
    const entry = parsed?.mcpServers?.allnota;
    if (!entry) {
      return {
        status: 'warn',
        message: 'mcp_config.json 中尚未注册 allnota，确认后可运行 scripts/setup-mcp.ps1 写入',
      };
    }
    const argPath = Array.isArray(entry.args) ? entry.args[0] : '';
    const matchesCurrent = argPath && path.resolve(argPath).toLowerCase() === expectedScript.toLowerCase();
    return {
      status: matchesCurrent ? 'ok' : 'warn',
      message: matchesCurrent
        ? `已正确注册 allnota MCP -> ${expectedScript}`
        : `已注册 allnota MCP，但指向路径不一致：${argPath}（期望 ${expectedScript}）`,
    };
  } catch (err) {
    return { status: 'error', message: `mcp_config.json 解析失败：${err.message}` };
  }
}

function normalizeLineEndings(text) {
  return String(text || '').replace(/\r\n/g, '\n');
}

function checkSkillRegistration(ctx, options = {}) {
  const sourceSkill = path.resolve(ctx.appRoot, 'skills', 'allnota', 'SKILL.md');
  if (!fs.existsSync(sourceSkill)) {
    return {
      status: 'warn',
      message: `仓库缺少 Skill 源文件（${sourceSkill}）`,
    };
  }

  let sourceNormalized;
  try {
    sourceNormalized = normalizeLineEndings(fs.readFileSync(sourceSkill, 'utf8'));
  } catch (err) {
    return { status: 'error', message: `Skill 源文件读取失败：${err.message}` };
  }

  const customTarget = options.skillTargetPath || ctx.skillTargetPath;
  const primaryTarget = customTarget
    || path.join(os.homedir(), '.gemini', 'config', 'skills', 'allnota', 'SKILL.md');

  const extraCandidates = customTarget
    ? []
    : [
      { label: 'Claude', detectDir: path.join(os.homedir(), '.claude'), file: path.join(os.homedir(), '.claude', 'skills', 'allnota', 'SKILL.md') },
      { label: 'Codex', detectDir: path.join(os.homedir(), '.codex'), file: path.join(os.homedir(), '.codex', 'skills', 'allnota', 'SKILL.md') },
      { label: 'Agents', detectDir: path.join(os.homedir(), '.agents'), file: path.join(os.homedir(), '.agents', 'skills', 'allnota', 'SKILL.md') },
    ];

  if (!fs.existsSync(primaryTarget)) {
    return {
      status: 'warn',
      message: `尚未安装全局 AllNota Skill（${primaryTarget}），可运行 scripts/setup-skill.ps1 安装`,
    };
  }

  try {
    const installed = normalizeLineEndings(fs.readFileSync(primaryTarget, 'utf8'));
    if (installed !== sourceNormalized) {
      return {
        status: 'warn',
        message: `全局 AllNota Skill 与仓库版本不一致（${primaryTarget}），建议运行 scripts/setup-skill.ps1 同步更新`,
      };
    }
  } catch (err) {
    return { status: 'error', message: `全局 Skill 读取失败：${err.message}` };
  }

  const syncedExtras = [];
  const staleExtras = [];
  for (const item of extraCandidates) {
    if (!fs.existsSync(item.detectDir)) continue;
    if (!fs.existsSync(item.file)) {
      staleExtras.push(`${item.label}(未安装)`);
      continue;
    }
    try {
      const content = normalizeLineEndings(fs.readFileSync(item.file, 'utf8'));
      if (content === sourceNormalized) {
        syncedExtras.push(item.label);
      } else {
        staleExtras.push(`${item.label}(待更新)`);
      }
    } catch {
      staleExtras.push(`${item.label}(读取失败)`);
    }
  }

  const extraSummary = syncedExtras.length > 0 ? `；同步覆盖：${syncedExtras.join('/')}` : '';
  if (staleExtras.length > 0) {
    return {
      status: 'warn',
      message: `Antigravity Skill 已最新${extraSummary}；另有本机 Agent 待同步：${staleExtras.join('、')}（可运行 scripts/setup-skill.ps1）`,
    };
  }

  return {
    status: 'ok',
    message: `全局 AllNota Skill 已同步且为最新 -> ${primaryTarget}${extraSummary}`,
  };
}

export async function runDoctor(options = {}) {
  const ctx = createRuntimeContext(options);
  const checks = [];

  // 1. Node 版本
  const major = Number.parseInt(process.versions.node.split('.')[0], 10);
  checks.push({
    name: 'node_version',
    status: major >= 20 ? 'ok' : 'error',
    message: `Node.js ${process.version}${major >= 20 ? '' : '（需要 >= 20.0.0）'}`,
  });

  // 2. 工作区根目录
  const localRes = loadLocalConfig(ctx);
  const wsModeLabel = localRes.config.workspaceRoot ? '本机自定义' : '自动推导';
  const wsExists = fs.existsSync(ctx.workspaceRoot);
  const agentsExists = fs.existsSync(path.join(ctx.workspaceRoot, 'AGENTS.md'));
  checks.push({
    name: 'workspace_root',
    status: wsExists && (agentsExists || Boolean(localRes.config.workspaceRoot)) ? 'ok' : 'warn',
    message: `${ctx.workspaceRoot} [${wsModeLabel}]${!wsExists ? '（目录不存在）' : agentsExists ? '（已识别 AGENTS.md）' : ''}`,
  });

  // 3. machine.local.json
  const overrideCount = Object.keys(localRes.config.projectOverrides || {}).length;
  checks.push({
    name: 'local_config',
    status: localRes.exists && localRes.valid ? 'ok' : 'warn',
    message: !localRes.exists
      ? `缺少 machine.local.json（将使用默认设备名 ${localRes.config.machineName}）`
      : localRes.valid
        ? `machineName=${localRes.config.machineName}, dataDir=${ctx.isExternalDataDir ? 'external' : 'local'}, projectOverrides=${overrideCount}, port=${localRes.config.port}, logLevel=${localRes.config.logLevel}`
        : `machine.local.json 格式错误：${localRes.error}`,
  });

  // 4. academicRoot
  const academicRoot = localRes.config.academicRoot;
  checks.push({
    name: 'academic_root',
    status: academicRoot && fs.existsSync(academicRoot) ? 'ok' : 'warn',
    message: !academicRoot
      ? '未配置 academicRoot'
      : fs.existsSync(academicRoot)
        ? `存在：${academicRoot}`
        : `路径不存在：${academicRoot}`,
  });

  // 5. workspace.json + 损坏数据扫描
  let workspace = null;
  let corruptedFiles = [];
  try {
    workspace = loadWorkspaceConfig(ctx);
    checks.push({
      name: 'workspace_config',
      status: 'ok',
      message: `已加载 ${workspace.projects.length} 个合法项目 ID`,
    });

    const missingOverrides = [];
    let notPresentTotal = 0;
    for (const proj of workspace.projects) {
      const meta = getProjectPathMeta(ctx, localRes.config, proj);
      if (meta.localNotPresent) {
        notPresentTotal += 1;
      } else if (meta.pathSource === 'override' && !meta.pathExists) {
        missingOverrides.push(`${proj.id} (${meta.resolvedPath})`);
      }
    }
    checks.push({
      name: 'project_paths',
      status: missingOverrides.length === 0 ? 'ok' : 'warn',
      message: missingOverrides.length > 0
        ? `本机自定义路径不存在：${missingOverrides.join(', ')}`
        : `本机覆写 ${overrideCount} 项（其中标记本机无此项目 ${notPresentTotal} 项）`,
    });

    const buckets = [...workspace.projects.map((p) => p.id), UNSORTED_BUCKET];
    for (const bucket of buckets) {
      for (const type of ['handoffs', 'deadlines', 'inbox']) {
        const res = readRecordsInDir(getRecordDir(ctx, bucket, type), { baseDir: ctx.dataDir });
        corruptedFiles.push(...res.corruptedFiles);
      }
    }
    checks.push({
      name: 'data_integrity',
      status: corruptedFiles.length === 0 ? 'ok' : 'error',
      message: corruptedFiles.length === 0
        ? '所有数据记录 JSON 解析正常'
        : `发现 ${corruptedFiles.length} 个损坏记录：${corruptedFiles.map((f) => f.path).join(', ')}`,
    });
  } catch (err) {
    checks.push({
      name: 'workspace_config',
      status: 'error',
      message: `workspace.json 读取失败：${err.message}`,
    });
  }

  // 6. dataDir 可写性检查
  const dataModeLabel = ctx.isExternalDataDir ? '外部同步目录' : '本机默认目录（不入 Git）';
  try {
    fs.mkdirSync(ctx.dataDir, { recursive: true });
    const probe = path.join(ctx.dataDir, `.doctor-probe-${process.pid}.tmp`);
    fs.writeFileSync(probe, 'ok', 'utf8');
    fs.unlinkSync(probe);
    checks.push({
      name: 'data_writable',
      status: 'ok',
      message: `可读写 [${dataModeLabel}]：${ctx.dataDir}`,
    });
  } catch (err) {
    checks.push({
      name: 'data_writable',
      status: 'error',
      message: `数据目录不可写 [${dataModeLabel}]（${ctx.dataDir}）：${err.message}`,
    });
  }

  // 7. Git 可用性与 AllNota 代码仓状态（个人数据已与 Git 解耦）
  try {
    const gitVersion = execFileSync('git', ['--version'], { encoding: 'utf8', windowsHide: true }).trim();
    const gitStatus = getAllNotaDataGitStatus(ctx);
    checks.push({
      name: 'git_status',
      status: gitStatus.ahead > 0 ? 'warn' : 'ok',
      message: `${gitVersion} | 分支 ${gitStatus.branch || '未知'} | 代码仓 ahead ${gitStatus.ahead} / behind ${gitStatus.behind}（个人数据已与 Git 解耦）`,
    });
  } catch (err) {
    checks.push({ name: 'git_status', status: 'error', message: `git 不可用：${err.message}` });
  }

  // 8. 端口状态
  const portCheck = await checkPortStatus(localRes.config.port);
  checks.push({
    name: 'web_port',
    status: portCheck.error ? 'error' : 'ok',
    message: portCheck.error || portCheck.message,
  });

  // 9. MCP 全局注册检查（只读）
  const mcpCheck = checkMcpRegistration(ctx);
  checks.push({ name: 'mcp_registration', ...mcpCheck });

  // 10. 全局 Skill 同步检查（只读）
  const skillCheck = checkSkillRegistration(ctx, options);
  checks.push({ name: 'skill_registration', ...skillCheck });

  // 11. 最近日志告警
  const recentAlerts = readRecentLogAlerts(ctx.logsDir, 20);
  checks.push({
    name: 'recent_log_alerts',
    status: recentAlerts.length > 0 ? 'warn' : 'ok',
    message: recentAlerts.length === 0 ? '最近无 warn/error 日志' : `最近共有 ${recentAlerts.length} 条 warn/error 日志`,
  });

  const hasError = checks.some((c) => c.status === 'error');
  const hasWarn = checks.some((c) => c.status === 'warn');

  return {
    overall: hasError ? 'error' : hasWarn ? 'warn' : 'ok',
    timestamp: formatBeijingISO(),
    checks,
    corruptedFiles,
    recentAlerts,
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const ctx = createRuntimeContext();
  const localRes = loadLocalConfig(ctx);
  const logger = createLogger({
    logsDir: ctx.logsDir,
    processType: 'doctor',
    level: localRes.config.logLevel,
  });
  const report = await runDoctor();
  const nonOk = report.checks.filter((c) => c.status !== 'ok').map((c) => `${c.name}:${c.status}`);
  logger.info('doctor_executed', { overall: report.overall, nonOk });

  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const icon = { ok: '[OK]  ', warn: '[WARN]', error: '[ERR] ' };
    console.log(`=== AllNota Doctor (${report.overall.toUpperCase()}) ===`);
    for (const c of report.checks) {
      console.log(`${icon[c.status] || '[?]   '} ${c.name.padEnd(20)} ${c.message}`);
    }
  }
  process.exit(report.overall === 'error' ? 1 : 0);
}
