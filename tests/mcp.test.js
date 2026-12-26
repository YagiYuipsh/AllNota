import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import { createMcpHandler } from '../src/mcp-server.js';
import { createRuntimeContext } from '../src/services/config.js';

function makeTempCtx() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'allnota-mcp-'));
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.copyFileSync(
    path.resolve('data.example', 'workspace.json'),
    path.join(dataDir, 'workspace.json'),
  );
  fs.writeFileSync(
    path.join(root, 'machine.local.json'),
    JSON.stringify({ machineName: 'TestPC', academicRoot: '', port: 4390, logLevel: 'error' }),
  );
  return { root, ctx: createRuntimeContext({ appRoot: root, dataDir }) };
}

test('MCP handler exposes all 9 tools with dynamic projectId enum and executes end-to-end tool calls', async () => {
  const { root, ctx } = makeTempCtx();
  try {
    const handle = createMcpHandler(ctx);

    const init = await handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26' },
    });
    assert.equal(init.result.protocolVersion, '2025-03-26');
    assert.equal(init.result.serverInfo.name, 'allnota');

    const list = await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    assert.equal(list.result.tools.length, 9);
    const toolNames = list.result.tools.map((t) => t.name);
    assert.ok(toolNames.includes('allnota_academic_tree'));
    assert.ok(toolNames.includes('allnota_git_status'));
    assert.ok(toolNames.includes('allnota_set_project_status'));
    assert.ok(toolNames.includes('allnota_manage_projects'));

    const saveTool = list.result.tools.find((t) => t.name === 'allnota_save_handoff');
    assert.ok(saveTool.inputSchema.properties.projectId.enum.includes('demo-web-app'));
    assert.ok(saveTool.inputSchema.properties.projectId.enum.includes('demo-paused-app'));

    const callInvalid = await handle({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'allnota_save_handoff',
        arguments: { projectId: 'bad-id', summary: 'nope' },
      },
    });
    assert.equal(callInvalid.result.isError, true);
    const errBody = JSON.parse(callInvalid.result.content[0].text);
    assert.equal(errBody.code, 'INVALID_PROJECT_ID');

    const callOverview = await handle({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'allnota_overview', arguments: {} },
    });
    assert.equal(callOverview.result.isError, false);
    const overviewBody = JSON.parse(callOverview.result.content[0].text);
    assert.equal(overviewBody.includePrivate, false);
    assert.ok(overviewBody.projects.length >= 4);
    assert.ok(overviewBody.pausedProjects.some((p) => p.id === 'demo-paused-app'));

    // 测试通过 MCP 切换项目状态，且禁止将 allnota 自身设为 paused
    const pauseDemo = await handle({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'allnota_set_project_status', arguments: { projectId: 'demo-sandbox', status: 'paused' } },
    });
    assert.equal(pauseDemo.result.isError, false);
    assert.equal(JSON.parse(pauseDemo.result.content[0].text).status, 'paused');

    const pauseSelf = await handle({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'allnota_set_project_status', arguments: { projectId: 'allnota', status: 'paused' } },
    });
    assert.equal(pauseSelf.result.isError, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Real stdio child process outputs pure JSON-RPC frames on stdout without pollution', async () => {
  const serverPath = path.resolve('src', 'mcp-server.js');
  const child = spawn(process.execPath, [serverPath], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  const responses = [];
  const rl = readline.createInterface({ input: child.stdout });
  rl.on('line', (line) => {
    responses.push(JSON.parse(line));
  });

  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'initialize', params: { protocolVersion: '2025-03-26' } })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'tools/list' })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 12, method: 'ping' })}\n`);
  child.stdin.end();

  await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });

  assert.equal(responses.length, 3);
  assert.equal(responses[0].id, 10);
  assert.equal(responses[0].result.serverInfo.name, 'allnota');
  assert.equal(responses[1].id, 11);
  assert.equal(responses[1].result.tools.length, 9);
  assert.equal(responses[2].id, 12);
});
