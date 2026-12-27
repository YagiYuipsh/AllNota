import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createRuntimeContext,
  saveLocalConfig,
  updateProject,
} from '../src/services/config.js';
import {
  clearGitStatusCache,
  fetchManagedRepo,
  pullAllManagedReposFfOnly,
  pullManagedRepoFfOnly,
  scanManagedRepos,
} from '../src/services/git-scanner.js';

function initGitRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('git', ['-C', dir, 'init'], { stdio: 'ignore', windowsHide: true });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'test@example.com'], { stdio: 'ignore', windowsHide: true });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Test User'], { stdio: 'ignore', windowsHide: true });
  fs.writeFileSync(path.join(dir, 'README.md'), '# Init\n', 'utf8');
  execFileSync('git', ['-C', dir, 'add', 'README.md'], { stdio: 'ignore', windowsHide: true });
  execFileSync('git', ['-C', dir, 'commit', '-m', 'init'], { stdio: 'ignore', windowsHide: true });
}

test('Git scanner distinguishes dir_not_found vs not_git_repo, refreshes cache on repoUrl change, and gracefully handles batch pull', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'allnota-missing-'));
  const wsRoot = path.join(base, 'ws');
  const appRoot = path.join(wsRoot, 'projects', 'active', 'AllNota');
  const dataDir = path.join(appRoot, 'data');
  const personalDir = path.join(wsRoot, 'personal'); // 存在但非 Git 仓库
  // demo-web-app 目录故意不创建 -> dir_not_found

  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(personalDir, { recursive: true });
  fs.cpSync(path.resolve('data.example'), path.join(appRoot, 'data.example'), { recursive: true });
  fs.copyFileSync(path.resolve('data.example', 'workspace.json'), path.join(dataDir, 'workspace.json'));
  fs.copyFileSync(path.resolve('data.example', 'academic-meta.json'), path.join(dataDir, 'academic-meta.json'));
  initGitRepo(appRoot);

  const ctx = createRuntimeContext({ appRoot, workspaceRoot: wsRoot, dataDir });
  clearGitStatusCache();

  try {
    const scan1 = await scanManagedRepos(ctx, { forceRefresh: true });
    assert.equal(scan1.summary.missingRepos, 2);

    const demoRepo = scan1.repos.find((r) => r.id === 'demo-web-app');
    const personalRepo = scan1.repos.find((r) => r.id === 'personal-notes');
    assert.equal(demoRepo.available, false);
    assert.equal(demoRepo.missingReason, 'dir_not_found');
    assert.equal(personalRepo.available, false);
    assert.equal(personalRepo.missingReason, 'not_git_repo');
    assert.equal(personalRepo.isPrivate, true);

    // 单仓 fetch / pull 同样提前拦截缺失目录与非 Git 目录，不触发底层 git 报错日志
    await assert.rejects(
      () => fetchManagedRepo(ctx, 'demo-web-app'),
      (err) => err.code === 'REPO_DIR_NOT_FOUND' && err.status === 400,
    );
    await assert.rejects(
      () => pullManagedRepoFfOnly(ctx, 'personal-notes'),
      (err) => err.code === 'NOT_GIT_REPO' && err.status === 400,
    );

    // 批量拉取对缺失目录与非 Git 目录均优雅返回对应 action，而非抛 git 底层错误
    const pullRes = await pullAllManagedReposFfOnly(ctx);
    const demoPull = pullRes.results.find((r) => r.repoId === 'demo-web-app');
    const personalPull = pullRes.results.find((r) => r.repoId === 'personal-notes');
    assert.equal(demoPull.ok, false);
    assert.equal(demoPull.action, 'missing_dir');
    assert.equal(personalPull.ok, false);
    assert.equal(personalPull.action, 'not_git_repo');

    // 更新 repoUrl 后即使 forceRefresh=false 也不应返回旧缓存中的 null repoUrl
    updateProject(ctx, { projectId: 'demo-web-app', repoUrl: 'https://github.com/example/demo-web-app.git' });
    const scan2 = await scanManagedRepos(ctx, { forceRefresh: false });
    const refreshedDemo = scan2.repos.find((r) => r.id === 'demo-web-app');
    assert.equal(refreshedDemo.repoUrl, 'https://github.com/example/demo-web-app.git');
    assert.equal(refreshedDemo.fromCache, false);

    // 标记为本机无此项目后，missingRepos 自动降为 1，notPresentCount 增为 1
    saveLocalConfig(ctx, { projectOverrides: { 'demo-web-app': { notPresent: true } } });
    const scan3 = await scanManagedRepos(ctx, { forceRefresh: false });
    assert.equal(scan3.summary.missingRepos, 1);
    assert.equal(scan3.summary.notPresentCount, 1);
    assert.equal(scan3.repos.some((r) => r.id === 'demo-web-app'), false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('Overview cards guard doc preview behind pathExists and hide local missing hints on redacted private projects', () => {
  const domainsGridSrc = fs.readFileSync(path.resolve('src', 'public', 'pages', 'overview', 'domains-grid.js'), 'utf8');
  assert.match(domainsGridSrc, /!redacted && proj\.pathExists && Array\.isArray\(proj\.docs\)/);
  assert.match(domainsGridSrc, /data-quick-bind/);
  assert.match(domainsGridSrc, /data-copy-clone/);

  const syncSrc = fs.readFileSync(path.resolve('src', 'public', 'pages', 'sync', 'index.js'), 'utf8');
  assert.match(syncSrc, /data-sync-bind/);
  assert.match(syncSrc, /data-sync-not-present/);
  assert.match(syncSrc, /data-copy-clone-cmd/);
  assert.match(syncSrc, /Boolean\(r\.isPrivate\) && !state\.includePrivate/);
  assert.match(syncSrc, /summary\?\.missingRepos/);

  const overviewCssSrc = fs.readFileSync(path.resolve('src', 'public', 'pages', 'overview', 'overview.css'), 'utf8');
  assert.match(overviewCssSrc, /\.project-card\.project-cloud-only/);

  const actionsSrc = fs.readFileSync(path.resolve('src', 'public', 'js', 'core', 'actions.js'), 'utf8');
  assert.match(actionsSrc, /export function buildGitCloneCommand/);
  assert.match(actionsSrc, /export async function quickBindProjectLocalPath/);
  assert.match(actionsSrc, /delete nextEntry\.repoPath/);
  assert.match(actionsSrc, /export async function quickMarkProjectNotPresent/);
});
