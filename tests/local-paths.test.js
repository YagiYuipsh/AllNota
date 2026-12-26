import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAppServer } from '../src/server.js';
import {
  createRuntimeContext,
  findProject,
  getProjectPathMeta,
  loadLocalConfig,
  loadWorkspaceConfig,
  saveLocalConfig,
} from '../src/services/config.js';
import { clearGitStatusCache, getManagedRepos, pullAllManagedReposFfOnly, scanManagedRepos } from '../src/services/git-scanner.js';
import { saveHandoff } from '../src/services/handoff-service.js';

function initGitRepoWithCommit(dir) {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('git', ['-C', dir, 'init'], { stdio: 'ignore', windowsHide: true });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'test@example.com'], { stdio: 'ignore', windowsHide: true });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Test User'], { stdio: 'ignore', windowsHide: true });
  fs.writeFileSync(path.join(dir, 'README.md'), '# Custom Repo\n', 'utf8');
  execFileSync('git', ['-C', dir, 'add', '.'], { stdio: 'ignore', windowsHide: true });
  execFileSync('git', ['-C', dir, 'commit', '-m', 'init'], { stdio: 'ignore', windowsHide: true });
}

test('Custom local workspaceRoot and per-project overrides work independently of AllNota appRoot', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'allnota-lpath-'));
  const standaloneAppRoot = path.join(base, 'StandaloneTools', 'AllNota');
  const customWsRoot = path.join(base, 'MyCustomWorkspace');
  const externalProjDir = path.join(base, 'ExternalDriveCode', 'my-demo-app');
  const externalPersonalRepo = path.join(base, 'SeparatePersonalRepo');
  const externalPersonalNotes = path.join(externalPersonalRepo, 'notes-sub');

  fs.mkdirSync(path.join(standaloneAppRoot, 'data'), { recursive: true });
  fs.cpSync(path.resolve('data.example'), path.join(standaloneAppRoot, 'data.example'), { recursive: true });
  fs.copyFileSync(path.resolve('data.example', 'workspace.json'), path.join(standaloneAppRoot, 'data', 'workspace.json'));
  fs.copyFileSync(path.resolve('data.example', 'academic-meta.json'), path.join(standaloneAppRoot, 'data', 'academic-meta.json'));

  fs.mkdirSync(path.join(customWsRoot, 'projects', 'active', 'demo-sandbox'), { recursive: true });
  fs.mkdirSync(externalProjDir, { recursive: true });
  fs.mkdirSync(externalPersonalNotes, { recursive: true });

  // 注意：不传入 workspaceRoot，验证自动推导 -> 保存自定义 workspaceRoot 后热切换
  const ctx = createRuntimeContext({ appRoot: standaloneAppRoot });

  try {
    const saved = saveLocalConfig(ctx, {
      machineName: 'LaptopPC',
      workspaceRoot: customWsRoot,
      projectOverrides: {
        'demo-web-app': { path: externalProjDir },
        'personal-notes': { path: externalPersonalNotes, repoPath: externalPersonalRepo },
        'demo-paused-app': { path: '', repoPath: '', notPresent: false }, // 空条目应自动清理
      },
    });

    assert.equal(saved.effectiveWorkspaceRoot, customWsRoot);
    assert.equal(ctx.workspaceRoot, customWsRoot);
    assert.equal(Object.prototype.hasOwnProperty.call(saved.projectOverrides, 'demo-paused-app'), false);

    const { config: reloaded } = loadLocalConfig(ctx);
    const workspace = loadWorkspaceConfig(ctx);

    // 1. AllNota 自身始终指向当前程序目录 appRoot，即使 workspaceRoot 在别处
    const allnotaMeta = getProjectPathMeta(ctx, reloaded, findProject(workspace, 'allnota'));
    assert.equal(allnotaMeta.resolvedPath, standaloneAppRoot);
    assert.equal(allnotaMeta.resolvedRepoPath, standaloneAppRoot);
    assert.equal(allnotaMeta.pathSource, 'appRoot');

    // 2. 未覆写的相对路径项目跟随自定义 workspaceRoot
    const sandboxMeta = getProjectPathMeta(ctx, reloaded, findProject(workspace, 'demo-sandbox'));
    assert.equal(sandboxMeta.resolvedPath, path.join(customWsRoot, 'projects', 'active', 'demo-sandbox'));
    assert.equal(sandboxMeta.pathSource, 'workspace');
    assert.equal(sandboxMeta.pathExists, true);

    // 3. 单路径覆写项目：目录与 Git 仓库均指向自定义 path
    const demoMeta = getProjectPathMeta(ctx, reloaded, findProject(workspace, 'demo-web-app'));
    assert.equal(demoMeta.resolvedPath, externalProjDir);
    assert.equal(demoMeta.resolvedRepoPath, externalProjDir);
    assert.equal(demoMeta.pathSource, 'override');
    assert.equal(demoMeta.pathExists, true);

    // 4. 同时覆写 path 与独立 repoPath
    const personalMeta = getProjectPathMeta(ctx, reloaded, findProject(workspace, 'personal-notes'));
    assert.equal(personalMeta.resolvedPath, externalPersonalNotes);
    assert.equal(personalMeta.resolvedRepoPath, externalPersonalRepo);
    assert.equal(personalMeta.pathSource, 'override');

    // 5. 清空 workspaceRoot 后恢复自动推导
    const cleared = saveLocalConfig(ctx, { workspaceRoot: '' });
    assert.equal(cleared.workspaceRoot, '');
    assert.equal(ctx.workspaceRoot, ctx.defaultWorkspaceRoot);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('Local projectOverrides allows Explorer/doc preview inside custom path while blocking sibling/env/symlink escape, and skips notPresent repos in Git scan', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'allnota-lpath-http-'));
  const wsRoot = path.join(base, 'ws');
  const appRoot = path.join(wsRoot, 'projects', 'active', 'AllNota');
  const dataDir = path.join(appRoot, 'data');
  const customDemoDir = path.join(base, 'OtherDisk', 'custom-demo');
  const forbiddenSibling = path.join(base, 'OtherDisk', 'secret-sibling');

  fs.mkdirSync(dataDir, { recursive: true });
  fs.cpSync(path.resolve('data.example'), path.join(appRoot, 'data.example'), { recursive: true });
  fs.copyFileSync(path.resolve('data.example', 'workspace.json'), path.join(dataDir, 'workspace.json'));
  fs.copyFileSync(path.resolve('data.example', 'academic-meta.json'), path.join(dataDir, 'academic-meta.json'));

  initGitRepoWithCommit(appRoot);
  initGitRepoWithCommit(customDemoDir);
  fs.writeFileSync(path.join(customDemoDir, '.env'), 'API_KEY=secret\n', 'utf8');
  fs.mkdirSync(forbiddenSibling, { recursive: true });
  fs.writeFileSync(path.join(forbiddenSibling, 'leak.md'), 'DO NOT READ\n', 'utf8');

  // 在自定义项目目录内放一个指向兄弟目录的 Junction/软链，验证依然拦截越界
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(forbiddenSibling, path.join(customDemoDir, 'escape-link'), linkType);

  const explorerCalls = [];
  const app = createAppServer({
    appRoot,
    workspaceRoot: wsRoot,
    dataDir,
    logsDir: path.join(appRoot, 'logs'),
    port: 0,
    execExplorerImpl: async (args) => explorerCalls.push(args),
  });
  const { port, url } = await app.listen(0);
  clearGitStatusCache();

  try {
    const html = await (await fetch(`${url}/`)).text();
    const token = html.match(/<meta name="allnota-token" content="([0-9a-f]{48})"/)[1];
    const headers = {
      Origin: `http://127.0.0.1:${port}`,
      'X-AllNota-Token': token,
      'Content-Type': 'application/json',
    };

    // 通过 HTTP 保存本机项目映射：demo-web-app 指向外部 customDemoDir，personal-notes 标记本机无此项目
    const saveRes = await fetch(`${url}/api/settings/local`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        machineName: 'DesktopPC',
        projectOverrides: {
          'demo-web-app': { path: customDemoDir },
          'personal-notes': { notPresent: true },
        },
      }),
    });
    assert.equal(saveRes.status, 200);

    // 1. Bootstrap 反映自定义路径与本机无此项目状态，且未修改共享 workspace.json 中的 status
    const boot = await (await fetch(`${url}/api/bootstrap`)).json();
    const demoProj = boot.workspace.projects.find((p) => p.id === 'demo-web-app');
    const personalProj = boot.workspace.projects.find((p) => p.id === 'personal-notes');
    assert.equal(demoProj.resolvedPath, customDemoDir);
    assert.equal(demoProj.pathSource, 'override');
    assert.equal(demoProj.pathExists, true);
    assert.equal(personalProj.status, 'active'); // 共享状态未被污染
    assert.equal(personalProj.localNotPresent, true);
    assert.equal(personalProj.resolvedPath, null);
    assert.equal(personalProj.pathExists, false);

    // 2. 文档预览放行自定义项目内的 README.md，但拦截 .env 与 Junction 逃逸
    const okDoc = await fetch(`${url}/api/docs/preview?projectId=demo-web-app&doc=README.md`);
    assert.equal(okDoc.status, 200);
    const okDocBody = await okDoc.json();
    assert.match(okDocBody.content, /Custom Repo/);

    const envDoc = await fetch(`${url}/api/docs/preview?projectId=demo-web-app&doc=.env`);
    assert.equal(envDoc.status, 403);

    const escapeDoc = await fetch(`${url}/api/docs/preview?projectId=demo-web-app&doc=${encodeURIComponent('escape-link/leak.md')}`);
    assert.equal(escapeDoc.status, 403);

    // 3. Explorer 放行自定义项目目录，但严格拒绝同级未配置兄弟目录
    const okOpen = await fetch(`${url}/api/open-explorer`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ projectId: 'demo-web-app' }),
    });
    assert.equal(okOpen.status, 200);
    assert.deepEqual(explorerCalls[0], [customDemoDir]);

    const badOpen = await fetch(`${url}/api/open-explorer`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ path: forbiddenSibling }),
    });
    assert.equal(badOpen.status, 403);

    // 4. Git 扫描与批量拉取：正常扫到外部自定义路径仓库，自动静默跳过 notPresent 仓库
    const managed = getManagedRepos(app.ctx);
    assert.deepEqual(managed.map((r) => r.id), ['allnota', 'demo-web-app']);
    assert.equal(managed.notPresentSkippedCount, 1);

    const scanRes = await scanManagedRepos(app.ctx, { forceRefresh: true });
    assert.equal(scanRes.summary.notPresentCount, 1);
    assert.equal(scanRes.repos.length, 2);
    const scannedDemo = scanRes.repos.find((r) => r.id === 'demo-web-app');
    assert.equal(scannedDemo.available, true);
    assert.equal(scannedDemo.repoPath, customDemoDir);
    assert.ok(scannedDemo.headShort);

    const pullAll = await pullAllManagedReposFfOnly(app.ctx);
    assert.deepEqual(pullAll.results.map((r) => r.repoId), ['allnota', 'demo-web-app']);

    // 5. 交接记录：外部自定义路径能采到 gitHead；notPresent 项目也能正常保存交接（gitHead=null）
    const hoDemo = saveHandoff(app.ctx, { projectId: 'demo-web-app', summary: '外部路径测试交接' });
    assert.equal(hoDemo.handoff.gitHead, scannedDemo.headShort);

    const hoPersonal = saveHandoff(app.ctx, { projectId: 'personal-notes', summary: '本机无目录仍可交接' });
    assert.equal(hoPersonal.handoff.gitHead, null);
  } finally {
    await app.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('saveLocalConfig rejects invalid workspaceRoot and projectOverrides inputs', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'allnota-lpath-bad-'));
  const appRoot = path.join(base, 'ws', 'projects', 'active', 'AllNota');
  const dataDir = path.join(appRoot, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.copyFileSync(path.resolve('data.example', 'workspace.json'), path.join(dataDir, 'workspace.json'));
  const sampleFile = path.join(base, 'plain.txt');
  fs.writeFileSync(sampleFile, 'hello', 'utf8');
  const ctx = createRuntimeContext({ appRoot, workspaceRoot: path.join(base, 'ws'), dataDir });

  try {
    const driveRoot = path.parse(base).root;
    // 非法 workspaceRoot
    for (const badWs of ['./rel', driveRoot, appRoot, path.join(appRoot, 'src'), sampleFile]) {
      assert.throws(
        () => saveLocalConfig(ctx, { workspaceRoot: badWs }),
        (err) => err.code === 'INVALID_INPUT',
        `应拒绝非法 workspaceRoot: ${badWs}`,
      );
    }

    // 非法 projectOverrides
    assert.throws(
      () => saveLocalConfig(ctx, { projectOverrides: [] }),
      (err) => err.code === 'INVALID_INPUT',
    );
    assert.throws(
      () => saveLocalConfig(ctx, { projectOverrides: { allnota: { notPresent: true } } }),
      (err) => err.code === 'INVALID_INPUT',
    );
    assert.throws(
      () => saveLocalConfig(ctx, { projectOverrides: { 'bad/id': { notPresent: true } } }),
      (err) => err.code === 'INVALID_INPUT',
    );
    assert.throws(
      () => saveLocalConfig(ctx, { projectOverrides: { 'demo-web-app': { path: './relative' } } }),
      (err) => err.code === 'INVALID_INPUT',
    );
    assert.throws(
      () => saveLocalConfig(ctx, { projectOverrides: { 'demo-web-app': { path: driveRoot } } }),
      (err) => err.code === 'INVALID_INPUT',
    );
    assert.throws(
      () => saveLocalConfig(ctx, { projectOverrides: { 'demo-web-app': { notPresent: 'yes' } } }),
      (err) => err.code === 'INVALID_INPUT',
    );
    assert.throws(
      () => saveLocalConfig(ctx, { projectOverrides: { 'demo-web-app': { unknownField: 1 } } }),
      (err) => err.code === 'INVALID_INPUT',
    );
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
