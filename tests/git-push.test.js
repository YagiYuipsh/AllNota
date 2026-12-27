import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildToolDefinitions } from '../src/mcp-server.js';
import { createAppServer } from '../src/server.js';
import { createRuntimeContext } from '../src/services/config.js';
import {
  classifyGitPushFailure,
  clearGitStatusCache,
  getPushPreview,
  pushManagedRepos,
  runGitAsync,
} from '../src/services/git-scanner.js';
import { createLogger } from '../src/services/logger.js';

function gitSync(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function initPairedBareAndWorkRepo(baseDir, name, initialBranch = 'main') {
  const bareDir = path.join(baseDir, 'remotes', `${name}.git`);
  const workDir = path.join(baseDir, 'work', name);
  fs.mkdirSync(bareDir, { recursive: true });
  fs.mkdirSync(workDir, { recursive: true });

  gitSync(bareDir, ['init', '--bare']);
  gitSync(bareDir, ['symbolic-ref', 'HEAD', `refs/heads/${initialBranch}`]);
  gitSync(workDir, ['init']);
  gitSync(workDir, [' checkout', '-b', initialBranch].map((s) => s.trim()));
  gitSync(workDir, ['config', 'user.email', 'test@allnota.local']);
  gitSync(workDir, ['config', 'user.name', 'AllNota Test']);
  gitSync(workDir, ['remote', 'add', 'origin', bareDir]);

  fs.writeFileSync(path.join(workDir, 'README.md'), `# ${name}\n`, 'utf8');
  gitSync(workDir, ['add', 'README.md']);
  gitSync(workDir, ['commit', '-m', `chore: initial commit for ${name}`]);
  gitSync(workDir, ['push', '-u', 'origin', initialBranch]);

  return { bareDir, workDir };
}

function addLocalCommit(workDir, filename, content, message) {
  fs.writeFileSync(path.join(workDir, filename), content, 'utf8');
  gitSync(workDir, ['add', filename]);
  gitSync(workDir, ['commit', '-m', message]);
  return gitSync(workDir, ['rev-parse', '--short', 'HEAD']);
}

function readAllJsonlLogs(logsDir) {
  if (!fs.existsSync(logsDir)) return [];
  const entries = [];
  for (const file of fs.readdirSync(logsDir).filter((f) => f.endsWith('.jsonl'))) {
    const lines = fs.readFileSync(path.join(logsDir, file), 'utf8').split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
      entries.push(JSON.parse(line));
    }
  }
  return entries;
}

test('DEV-011: Push preview & batch push enforce deterministic execution order, leave dirty files untouched, hide private repos by default, and write structured logs', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'allnota-push-'));
  try {
    const allnotaPair = initPairedBareAndWorkRepo(tmp, 'allnota');
    const alphaPair = initPairedBareAndWorkRepo(tmp, 'alpha-service');
    const webPair = initPairedBareAndWorkRepo(tmp, 'demo-web');
    const privPair = initPairedBareAndWorkRepo(tmp, 'private-vault');

    const dataDir = path.join(tmp, 'data');
    const logsDir = path.join(tmp, 'logs');
    fs.mkdirSync(dataDir, { recursive: true });

    const workspace = {
      schemaVersion: 1,
      domains: [
        { id: 'projects', label: '开发项目' },
        { id: 'personal', label: '个人隐私' },
      ],
      projects: [
        {
          id: 'demo-web',
          name: '示例前端仓',
          domain: 'projects',
          status: 'active',
          isPrivate: false,
          relativePath: 'work/demo-web',
          syncRepo: true,
          syncPriority: 5,
          docs: [],
        },
        {
          id: 'allnota',
          name: 'AllNota 工作台',
          domain: 'projects',
          status: 'active',
          isPrivate: false,
          relativePath: 'work/allnota',
          syncRepo: true,
          syncPriority: 10, // 即使 syncPriority 数字更大，AllNota 自身也必须强制置顶 #1
          docs: [],
        },
        {
          id: 'alpha-service',
          name: 'Alpha 核心服务',
          domain: 'projects',
          status: 'active',
          isPrivate: false,
          relativePath: 'work/alpha-service',
          syncRepo: true,
          syncPriority: 2,
          docs: [],
        },
        {
          id: 'private-vault',
          name: '私密笔记仓',
          domain: 'personal',
          status: 'active',
          isPrivate: true,
          relativePath: 'work/private-vault',
          syncRepo: true,
          syncPriority: 1,
          docs: [],
        },
      ],
    };
    fs.writeFileSync(path.join(dataDir, 'workspace.json'), JSON.stringify(workspace, null, 2), 'utf8');

    // 各仓分别生成新的已提交 Commit
    const allnotaHead = addLocalCommit(allnotaPair.workDir, 'a.txt', 'v1', 'feat(core): update workbench [DEV-011]');
    const alphaHead = addLocalCommit(alphaPair.workDir, 'b.txt', 'v1', 'fix(api): handle edge case [TS-009]');
    const webHead = addLocalCommit(webPair.workDir, 'c.txt', 'v1', 'feat(ui): polish sync cards');
    addLocalCommit(privPair.workDir, 'secret.txt', 'top-secret', 'docs: secret diary update');

    // 在 alpha-service 中制造未提交脏数据（包括已修改未暂存 + 未追踪新文件）
    fs.writeFileSync(path.join(alphaPair.workDir, 'b.txt'), 'dirty-modified-not-committed', 'utf8');
    fs.writeFileSync(path.join(alphaPair.workDir, 'untracked-draft.txt'), 'draft', 'utf8');

    const ctx = createRuntimeContext({
      appRoot: allnotaPair.workDir,
      workspaceRoot: tmp,
      dataDir,
      logsDir,
    });
    const logger = createLogger({ logsDir, processType: 'web', level: 'info' });
    clearGitStatusCache();

    // 1. 预览测试：默认 allowPrivate=false 时折叠隐私仓，其余按 allnota (#1) -> alpha-service (#2) -> demo-web (#3) 排序
    const preview = await getPushPreview(ctx, { allowPrivate: false }, { logger });
    assert.equal(preview.redactedPrivateAheadCount, 1);
    assert.deepEqual(
      preview.items.map((x) => ({ order: x.order, repoId: x.repoId, headShort: x.headShort, dirtyCount: x.dirtyCount })),
      [
        { order: 1, repoId: 'allnota', headShort: allnotaHead, dirtyCount: 0 },
        { order: 2, repoId: 'alpha-service', headShort: alphaHead, dirtyCount: 2 },
        { order: 3, repoId: 'demo-web', headShort: webHead, dirtyCount: 0 },
      ],
    );
    assert.equal(preview.items[0].lastCommitSubject, 'feat(core): update workbench [DEV-011]');
    assert.equal(preview.items[1].lastCommitSubject, 'fix(api): handle edge case [TS-009]');

    // 2. 故意按乱序传入 items，验证后端强制按内部先后次序串行执行 push
    const pushCallSequence = [];
    const trackingGitRunner = async (repoPath, args, opts) => {
      if (args[0] === 'push') {
        pushCallSequence.push(opts.repoId);
      }
      return runGitAsync(repoPath, args, opts);
    };

    const pushRes = await pushManagedRepos(
      ctx,
      {
        items: [
          { repoId: 'demo-web', expectedHead: webHead },
          { repoId: 'alpha-service', expectedHead: alphaHead },
          { repoId: 'allnota', expectedHead: allnotaHead },
        ],
        allowPrivate: false,
      },
      { logger, runGitImpl: trackingGitRunner },
    );

    assert.equal(pushRes.ok, true);
    assert.equal(pushRes.total, 3);
    assert.equal(pushRes.succeededCount, 3);
    assert.equal(pushRes.failedCount, 0);
    assert.deepEqual(pushCallSequence, ['allnota', 'alpha-service', 'demo-web']);
    assert.deepEqual(pushRes.results.map((r) => ({ order: r.order, repoId: r.repoId })), [
      { order: 1, repoId: 'allnota' },
      { order: 2, repoId: 'alpha-service' },
      { order: 3, repoId: 'demo-web' },
    ]);

    // 3. 验证远端 bare 仓库已收到最新已提交 Commit，且 alpha-service 的本地脏文件完好保留、绝未被自动提交或推送
    assert.equal(gitSync(alphaPair.bareDir, ['rev-parse', '--short', 'HEAD']), alphaHead);
    const alphaPorcelain = gitSync(alphaPair.workDir, ['status', '--porcelain']).split(/\r?\n/).filter(Boolean);
    assert.equal(alphaPorcelain.length, 2, '本地未提交脏文件必须原封不动保留');

    // 4. 验证 JSONL 日志完整记录了排序次序与单仓成功事件
    const logRecords = readAllJsonlLogs(logsDir);
    const batchStartLog = logRecords.find((e) => e.event === 'git_push_batch_started');
    assert.ok(batchStartLog);
    assert.deepEqual(batchStartLog.meta.orderedRepoIds, ['allnota', 'alpha-service', 'demo-web']);
    const okLogs = logRecords.filter((e) => e.event === 'git_push_ok');
    assert.equal(okLogs.length, 3);
    assert.equal(okLogs[1].meta.repoId, 'alpha-service');
    assert.equal(okLogs[1].meta.dirtyCountIgnored, 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('DEV-011: Push handles optimistic-lock head_mismatch, real non_fast_forward failure without aborting sibling repos, and logs warnings', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'allnota-push-fail-'));
  try {
    const allnotaPair = initPairedBareAndWorkRepo(tmp, 'allnota');
    const conflictPair = initPairedBareAndWorkRepo(tmp, 'conflict-app');
    const healthyPair = initPairedBareAndWorkRepo(tmp, 'healthy-app');

    const dataDir = path.join(tmp, 'data');
    const logsDir = path.join(tmp, 'logs');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'workspace.json'), JSON.stringify({
      schemaVersion: 1,
      domains: [{ id: 'projects', label: '开发项目' }],
      projects: [
        { id: 'allnota', name: 'AllNota', domain: 'projects', status: 'active', relativePath: 'work/allnota', syncRepo: true, syncPriority: 1 },
        { id: 'conflict-app', name: '冲突测试仓', domain: 'projects', status: 'active', relativePath: 'work/conflict-app', syncRepo: true, syncPriority: 2 },
        { id: 'healthy-app', name: '正常跟进仓', domain: 'projects', status: 'active', relativePath: 'work/healthy-app', syncRepo: true, syncPriority: 3 },
      ],
    }, null, 2), 'utf8');

    const allnotaHead = addLocalCommit(allnotaPair.workDir, '1.txt', '1', 'feat: commit 1');
    const conflictHead = addLocalCommit(conflictPair.workDir, 'local.txt', 'local', 'feat: local commit');
    const healthyHead = addLocalCommit(healthyPair.workDir, 'ok.txt', 'ok', 'feat: healthy commit');

    // 模拟另一台设备向 conflict-app 远端推入新提交（本地尚未 fetch，因此本地仍以为 behind=0，push 时将触发真实 non-fast-forward 拒绝）
    const otherMachineDir = path.join(tmp, 'other-machine-clone');
    gitSync(tmp, ['clone', conflictPair.bareDir, otherMachineDir]);
    gitSync(otherMachineDir, ['config', 'user.email', 'other@allnota.local']);
    gitSync(otherMachineDir, ['config', 'user.name', 'Other PC']);
    addLocalCommit(otherMachineDir, 'remote-new.txt', 'from-other-pc', 'feat: remote commit from other PC');
    gitSync(otherMachineDir, ['push', 'origin', 'main']);

    const ctx = createRuntimeContext({
      appRoot: allnotaPair.workDir,
      workspaceRoot: tmp,
      dataDir,
      logsDir,
    });
    const logger = createLogger({ logsDir, processType: 'web', level: 'info' });
    clearGitStatusCache();

    // allnota 故意传过期的 expectedHead 触发 head_mismatch；conflict-app 触发真实 non_fast_forward；healthy-app 应不受影响正常推送成功！
    const res = await pushManagedRepos(ctx, {
      items: [
        { repoId: 'allnota', expectedHead: 'deadbee' },
        { repoId: 'conflict-app', expectedHead: conflictHead },
        { repoId: 'healthy-app', expectedHead: healthyHead },
      ],
    }, { logger });

    assert.equal(res.ok, false);
    assert.equal(res.total, 3);
    assert.equal(res.succeededCount, 1);
    assert.equal(res.failedCount, 2);

    assert.equal(res.results[0].repoId, 'allnota');
    assert.equal(res.results[0].ok, false);
    assert.equal(res.results[0].reason, 'head_mismatch');

    assert.equal(res.results[1].repoId, 'conflict-app');
    assert.equal(res.results[1].ok, false);
    assert.equal(res.results[1].reason, 'non_fast_forward');
    assert.ok(res.results[1].detail.length > 0);

    assert.equal(res.results[2].repoId, 'healthy-app');
    assert.equal(res.results[2].ok, true);
    assert.equal(gitSync(healthyPair.bareDir, ['rev-parse', '--short', 'HEAD']), healthyHead);

    // 验证失败告警均已落入 JSONL warn 日志
    const logs = readAllJsonlLogs(logsDir);
    assert.ok(logs.some((l) => l.level === 'warn' && l.event === 'git_push_rejected' && l.meta?.reason === 'head_mismatch'));
    assert.ok(logs.some((l) => l.level === 'warn' && l.event === 'git_push_failed' && l.meta?.reason === 'non_fast_forward'));
    assert.ok(logs.some((l) => l.level === 'warn' && l.event === 'git_push_batch_completed' && l.meta?.failedCount === 2));

    // 补齐 expectedHead 后单推 allnota 应成功
    const retryAllnota = await pushManagedRepos(ctx, { repoId: 'allnota', expectedHead: allnotaHead }, { logger });
    assert.equal(retryAllnota.ok, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('DEV-011: classifyGitPushFailure categorizes timeout, auth, hook, and HTTP API enforces CSRF while MCP exposes zero push tools', async () => {
  assert.equal(classifyGitPushFailure({ killed: true, message: 'Command timed out' }).reason, 'network_or_timeout');
  assert.equal(classifyGitPushFailure({ stderr: 'fatal: could not read Username: terminal prompts disabled' }).reason, 'auth_failed');
  assert.equal(classifyGitPushFailure({ stderr: '! [remote rejected] main -> main (pre-receive hook declined)' }).reason, 'hook_declined');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'allnota-push-http-'));
  try {
    const pair = initPairedBareAndWorkRepo(tmp, 'allnota');
    const dataDir = path.join(tmp, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'workspace.json'), JSON.stringify({
      schemaVersion: 1,
      domains: [{ id: 'projects', label: '开发项目' }],
      projects: [
        { id: 'allnota', name: 'AllNota', domain: 'projects', status: 'active', relativePath: 'work/allnota', syncRepo: true, syncPriority: 1 },
      ],
    }, null, 2), 'utf8');

    const newHead = addLocalCommit(pair.workDir, 'http.txt', 'ok', 'feat(http): test push endpoint');

    // 确认 MCP 物理隔离：绝不暴露任何 push 工具
    const ctx = createRuntimeContext({ appRoot: pair.workDir, workspaceRoot: tmp, dataDir });
    const mcpToolNames = buildToolDefinitions(ctx).map((t) => t.name);
    assert.equal(mcpToolNames.some((n) => n.includes('push')), false);

    const app = createAppServer({
      appRoot: pair.workDir,
      workspaceRoot: tmp,
      dataDir,
      logsDir: path.join(tmp, 'logs'),
      port: 0,
    });
    const { url } = await app.listen(0);

    try {
      // 未带 Token 的 POST /api/git/push 必须被 403 拦截
      const unauthRes = await fetch(`${url}/api/git/push`, {
        method: 'POST',
        headers: { Origin: url, 'Content-Type': 'application/json' },
        body: JSON.stringify({ repoId: 'allnota' }),
      });
      assert.equal(unauthRes.status, 403);

      // GET /api/git/outgoing 获取最新 Commit hash + message
      const outRes = await fetch(`${url}/api/git/outgoing?repoId=allnota`);
      assert.equal(outRes.status, 200);
      const outData = await outRes.json();
      assert.equal(outData.items[0].headShort, newHead);
      assert.equal(outData.items[0].lastCommitSubject, 'feat(http): test push endpoint');

      // 携带合法 Origin + X-AllNota-Token 推送成功
      const okRes = await fetch(`${url}/api/git/push`, {
        method: 'POST',
        headers: {
          Origin: url,
          'X-AllNota-Token': app.sessionToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ repoId: 'allnota', expectedHead: newHead }),
      });
      assert.equal(okRes.status, 200);
      const okData = await okRes.json();
      assert.equal(okData.ok, true);
      assert.equal(gitSync(pair.bareDir, ['rev-parse', '--short', 'HEAD']), newHead);
    } finally {
      await app.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
