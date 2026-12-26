import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createMcpHandler } from '../src/mcp-server.js';
import { createAppServer } from '../src/server.js';
import {
  createProject,
  createRuntimeContext,
  listProjectsWithLocalMeta,
  loadWorkspaceConfig,
  updateProject,
} from '../src/services/config.js';

function makeTempProjectEnv() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'allnota-proj-crud-'));
  const wsRoot = path.join(base, 'ws');
  const appRoot = path.join(wsRoot, 'projects', 'active', 'AllNota');
  const dataDir = path.join(appRoot, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.cpSync(path.resolve('data.example'), path.join(appRoot, 'data.example'), { recursive: true });
  fs.copyFileSync(path.resolve('data.example', 'workspace.json'), path.join(dataDir, 'workspace.json'));
  fs.copyFileSync(path.resolve('data.example', 'academic-meta.json'), path.join(dataDir, 'academic-meta.json'));
  fs.writeFileSync(
    path.join(appRoot, 'machine.local.json'),
    JSON.stringify({ machineName: 'TestPC', dataDir: '', academicRoot: '', port: 4390, logLevel: 'error' }),
  );
  const ctx = createRuntimeContext({ appRoot, workspaceRoot: wsRoot, dataDir });
  return { base, wsRoot, appRoot, dataDir, ctx };
}

test('createProject and updateProject validate inputs, protect core invariants, and enforce privacy redaction on list', () => {
  const { base, ctx } = makeTempProjectEnv();
  try {
    // 1. 正常创建项目（支持 Windows 反斜杠自动规范化为 POSIX、SSH repoUrl、docs 去重）
    const created = createProject(ctx, {
      id: 'New-Tool_1',
      name: '新工具项目',
      domain: 'projects',
      relativePath: 'projects\\active\\new-tool',
      syncRepo: true,
      repoUrl: 'git@github.com:example/new-tool.git',
      docs: ['AGENTS.md', 'README.md', 'readme.md'],
    });
    assert.equal(created.id, 'new-tool_1');
    assert.equal(created.relativePath, 'projects/active/new-tool');
    assert.equal(created.repoUrl, 'git@github.com:example/new-tool.git');
    assert.deepEqual(created.docs, ['AGENTS.md', 'README.md']);
    assert.ok(Number.isInteger(created.syncPriority) && created.syncPriority >= 2);

    // 2. 校验拦截：重复 ID、保留 ID、非法格式、越界/绝对相对路径、非法 repoUrl
    assert.throws(
      () => createProject(ctx, { id: 'new-tool_1', name: 'dup', domain: 'projects' }),
      (err) => err.code === 'DUPLICATE_PROJECT_ID',
    );
    for (const badId of ['_unsorted', '_sys', 'a', 'bad/id', '中文id']) {
      assert.throws(
        () => createProject(ctx, { id: badId, name: 'x', domain: 'projects' }),
        (err) => err.code === 'INVALID_INPUT',
      );
    }
    for (const badRel of ['../escape', 'projects/../../outside', 'C:\\abs\\path', '/etc/passwd']) {
      assert.throws(
        () => createProject(ctx, { id: 'ok-id', name: 'x', domain: 'projects', relativePath: badRel }),
        (err) => err.code === 'INVALID_INPUT',
      );
    }
    for (const badUrl of [
      'javascript:alert(1)',
      'https://github.com/user/repo.git;rm -rf /',
      'file:///etc/passwd',
      'not a url',
    ]) {
      assert.throws(
        () => createProject(ctx, { id: 'ok-id', name: 'x', domain: 'projects', repoUrl: badUrl }),
        (err) => err.code === 'INVALID_INPUT',
      );
    }

    // 3. 编辑项目：更新名称、HTTPS repoUrl 并支持清空
    const updated = updateProject(ctx, {
      projectId: 'new-tool_1',
      name: '新工具项目 v2',
      repoUrl: 'https://github.com/example/new-tool.git',
      status: 'paused',
    });
    assert.equal(updated.name, '新工具项目 v2');
    assert.equal(updated.repoUrl, 'https://github.com/example/new-tool.git');
    assert.equal(updated.status, 'paused');

    const clearedUrl = updateProject(ctx, { projectId: 'new-tool_1', repoUrl: '' });
    assert.equal(clearedUrl.repoUrl, undefined);

    // 4. 保护 allnota 自身核心不变量
    assert.throws(() => updateProject(ctx, { projectId: 'allnota', status: 'paused' }), (err) => err.code === 'INVALID_INPUT');
    assert.throws(() => updateProject(ctx, { projectId: 'allnota', isPrivate: true }), (err) => err.code === 'INVALID_INPUT');
    assert.throws(() => updateProject(ctx, { projectId: 'allnota', syncRepo: false }), (err) => err.code === 'INVALID_INPUT');

    // 5. listProjectsWithLocalMeta 严格遵守隐私折叠
    const redactedList = listProjectsWithLocalMeta(ctx, { includePrivate: false });
    const privHidden = redactedList.projects.find((p) => p.id === 'personal-notes');
    assert.equal(privHidden.privateRedacted, true);
    assert.equal(privHidden.relativePath, undefined);
    assert.equal(privHidden.docs, undefined);

    const fullList = listProjectsWithLocalMeta(ctx, { includePrivate: true });
    const privShown = fullList.projects.find((p) => p.id === 'personal-notes');
    assert.equal(privShown.privateRedacted, false);
    assert.equal(privShown.relativePath, 'personal/notes');

    // 6. 确认已持久化回 workspace.json
    const reloaded = loadWorkspaceConfig(ctx);
    assert.ok(reloaded.projects.some((p) => p.id === 'new-tool_1' && p.name === '新工具项目 v2'));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('HTTP POST/PATCH /api/projects creates and edits projects end-to-end with CSRF protection', async () => {
  const { base, wsRoot, appRoot, dataDir } = makeTempProjectEnv();
  const app = createAppServer({
    appRoot,
    workspaceRoot: wsRoot,
    dataDir,
    logsDir: path.join(appRoot, 'logs'),
    port: 0,
  });
  const { port, url } = await app.listen(0);

  try {
    const html = await (await fetch(`${url}/`)).text();
    const token = html.match(/<meta name="allnota-token" content="([0-9a-f]{48})"/)[1];
    const headers = {
      Origin: `http://127.0.0.1:${port}`,
      'X-AllNota-Token': token,
      'Content-Type': 'application/json',
    };

    // 无 Token 拦截
    const noToken = await fetch(`${url}/api/projects`, {
      method: 'POST',
      headers: { Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'unauth-app', name: 'Unauth', domain: 'projects' }),
    });
    assert.equal(noToken.status, 403);

    // 合法创建项目
    const createRes = await fetch(`${url}/api/projects`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        id: 'cloud-sync-app',
        name: 'Cloud Sync App',
        domain: 'projects',
        relativePath: 'projects/active/cloud-sync-app',
        syncRepo: true,
        repoUrl: 'https://github.com/example/cloud-sync-app.git',
        docs: ['README.md'],
      }),
    });
    assert.equal(createRes.status, 200);
    const createdBody = await createRes.json();
    assert.equal(createdBody.project.id, 'cloud-sync-app');

    // 立即编辑该项目
    const patchRes = await fetch(`${url}/api/projects`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        projectId: 'cloud-sync-app',
        name: 'Cloud Sync App Pro',
        docs: ['AGENTS.md', 'README.md'],
      }),
    });
    assert.equal(patchRes.status, 200);

    // Bootstrap 立即反映新项目，且可立刻给它保存交接记录
    const boot = await (await fetch(`${url}/api/bootstrap`)).json();
    const found = boot.workspace.projects.find((p) => p.id === 'cloud-sync-app');
    assert.equal(found.name, 'Cloud Sync App Pro');
    assert.equal(found.repoUrl, 'https://github.com/example/cloud-sync-app.git');

    const hoRes = await fetch(`${url}/api/handoffs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ projectId: 'cloud-sync-app', summary: '新项目首次交接' }),
    });
    assert.equal(hoRes.status, 200);
  } finally {
    await app.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('MCP allnota_manage_projects creates/updates projects and refreshes dynamic projectId enums immediately', async () => {
  const { base, ctx } = makeTempProjectEnv();
  try {
    const handle = createMcpHandler(ctx);

    const createRes = await handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'allnota_manage_projects',
        arguments: {
          action: 'create',
          id: 'mcp-added-proj',
          name: 'MCP Added Project',
          domain: 'playground',
          syncRepo: true,
          repoUrl: 'https://github.com/example/mcp-added.git',
        },
      },
    });
    assert.equal(createRes.result.isError, false);

    // 无需重启进程，tools/list 动态 projectId 枚举立即包含新项目
    const listTools = await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const handoffTool = listTools.result.tools.find((t) => t.name === 'allnota_save_handoff');
    assert.ok(handoffTool.inputSchema.properties.projectId.enum.includes('mcp-added-proj'));

    // 立刻为新项目保存交接记录
    const saveHo = await handle({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'allnota_save_handoff',
        arguments: { projectId: 'mcp-added-proj', summary: '通过 MCP 新建项目并写入交接' },
      },
    });
    assert.equal(saveHo.result.isError, false);

    // list 动作默认隐私隔离，update 动作可修改名称
    const listProj = await handle({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'allnota_manage_projects', arguments: { action: 'list' } },
    });
    assert.equal(listProj.result.isError, false);
    const listBody = JSON.parse(listProj.result.content[0].text);
    assert.ok(listBody.projects.some((p) => p.id === 'mcp-added-proj' && p.repoUrl === 'https://github.com/example/mcp-added.git'));
    assert.equal(listBody.projects.find((p) => p.id === 'personal-notes').privateRedacted, true);

    const updRes = await handle({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'allnota_manage_projects',
        arguments: { action: 'update', projectId: 'mcp-added-proj', name: 'MCP Added Renamed' },
      },
    });
    assert.equal(updRes.result.isError, false);
    assert.equal(JSON.parse(updRes.result.content[0].text).project.name, 'MCP Added Renamed');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
