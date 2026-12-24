import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAppServer } from '../src/server.js';

test('HTTP server injects no-store session token, blocks CSRF, serves APIs, and enforces Explorer /select,', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'allnota-srv-'));
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.copyFileSync(path.resolve('data.example', 'workspace.json'), path.join(dataDir, 'workspace.json'));
  fs.copyFileSync(path.resolve('data.example', 'academic-meta.json'), path.join(dataDir, 'academic-meta.json'));
  const sampleFile = path.join(tmp, 'notes.md');
  fs.writeFileSync(sampleFile, '# Sample Note\n', 'utf8');
  fs.writeFileSync(path.join(tmp, '.env'), 'SECRET=123\n', 'utf8');

  const explorerCalls = [];
  const app = createAppServer({
    appRoot: tmp,
    workspaceRoot: tmp,
    dataDir,
    logsDir: path.join(tmp, 'logs'),
    port: 0,
    execExplorerImpl: async (args) => {
      explorerCalls.push(args);
    },
  });

  const { port, url } = await app.listen(0);
  try {
    // 1. 首页必须带 Cache-Control: no-store 并动态注入随机 Token，同时包含白天/黑夜主题切换控件与浅色样式
    const htmlRes = await fetch(`${url}/`);
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.headers.get('cache-control') || '', /no-store/);
    const html = await htmlRes.text();
    const tokenMatch = html.match(/<meta name="allnota-token" content="([0-9a-f]{48})"/);
    assert.ok(tokenMatch, '首页必须注入 48 位 hex token');
    assert.match(html, /id="btn-theme-toggle"/, '首页必须包含白天/黑夜切换按钮');
    assert.match(html, /allnota-theme/, '首页必须包含防闪烁主题初始化脚本');
    const cssRes = await fetch(`${url}/styles.css`);
    assert.equal(cssRes.status, 200);
    const cssText = await cssRes.text();
    assert.match(cssText, /:root\[data-theme="light"\]/, 'styles.css 必须定义白天浅色主题变量');
    const token = tokenMatch[1];

    // 2. 无 Token 的写请求必须 403
    const noTokenRes = await fetch(`${url}/api/inbox`, {
      method: 'POST',
      headers: { Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'bad' }),
    });
    assert.equal(noTokenRes.status, 403);

    // 3. 跨站 Origin 的写请求必须 403
    const badOriginRes = await fetch(`${url}/api/inbox`, {
      method: 'POST',
      headers: {
        Origin: 'https://evil.example.com',
        'X-AllNota-Token': token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text: 'bad' }),
    });
    assert.equal(badOriginRes.status, 403);

    // 4. 合法 Token + 同源 Origin 写入成功
    const okInbox = await fetch(`${url}/api/inbox`, {
      method: 'POST',
      headers: {
        Origin: `http://127.0.0.1:${port}`,
        'X-AllNota-Token': token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text: '周四整理 CS201 期末速查表' }),
    });
    assert.equal(okInbox.status, 200);
    const inboxBody = await okInbox.json();
    assert.equal(inboxBody.status, 'created');

    // 5. Bootstrap 能立即读到新想法且默认折叠隐私板块
    const bootRes = await fetch(`${url}/api/bootstrap`);
    assert.equal(bootRes.status, 200);
    const boot = await bootRes.json();
    assert.equal(boot.inbox.length, 1);
    const privateProj = boot.overview.projects.find((p) => p.id === 'personal-notes');
    assert.equal(privateProj.privateRedacted, true);

    // 6. 打开文件必须强制走 /select,
    const openRes = await fetch(`${url}/api/open-explorer`, {
      method: 'POST',
      headers: {
        Origin: `http://127.0.0.1:${port}`,
        'X-AllNota-Token': token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ path: sampleFile, select: false }),
    });
    assert.equal(openRes.status, 200);
    assert.deepEqual(explorerCalls[0], [`/select,${sampleFile}`]);

    // 7. 尝试打开敏感文件 .env 必须 403
    const envRes = await fetch(`${url}/api/open-explorer`, {
      method: 'POST',
      headers: {
        Origin: `http://127.0.0.1:${port}`,
        'X-AllNota-Token': token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ path: path.join(tmp, '.env') }),
    });
    assert.equal(envRes.status, 403);

    // 8. PATCH /api/projects/status 切换项目 active / paused
    const statusRes = await fetch(`${url}/api/projects/status`, {
      method: 'PATCH',
      headers: {
        Origin: `http://127.0.0.1:${port}`,
        'X-AllNota-Token': token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ projectId: 'demo-paused-app', status: 'active' }),
    });
    assert.equal(statusRes.status, 200);
    const statusBody = await statusRes.json();
    assert.equal(statusBody.project.status, 'active');
  } finally {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('External dataDir (Google Drive) supports auto-migration on Device 1 and non-destructive reuse on Device 2', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'allnota-gdrive-'));
  const device1Root = path.join(base, 'device1-app');
  const device2Root = path.join(base, 'device2-app');
  const sharedCloudDir = path.join(base, 'GoogleDrive', 'AllNota-Data');
  fs.mkdirSync(device1Root, { recursive: true });
  fs.mkdirSync(device2Root, { recursive: true });
  fs.cpSync(path.resolve('data.example'), path.join(device1Root, 'data.example'), { recursive: true });
  fs.cpSync(path.resolve('data.example'), path.join(device2Root, 'data.example'), { recursive: true });

  const explorerCalls = [];
  const app1 = createAppServer({
    appRoot: device1Root,
    workspaceRoot: base,
    logsDir: path.join(device1Root, 'logs'),
    port: 0,
    execExplorerImpl: async (args) => explorerCalls.push(args),
  });

  const { port: port1, url: url1 } = await app1.listen(0);
  try {
    const html1 = await (await fetch(`${url1}/`)).text();
    const token1 = html1.match(/<meta name="allnota-token" content="([0-9a-f]{48})"/)[1];
    const headers1 = {
      Origin: `http://127.0.0.1:${port1}`,
      'X-AllNota-Token': token1,
      'Content-Type': 'application/json',
    };

    // 设备 1 先在默认本地 data/ 记一条想法
    const addRes = await fetch(`${url1}/api/inbox`, {
      method: 'POST',
      headers: headers1,
      body: JSON.stringify({ text: '迁移到 Google Drive 的测试灵感' }),
    });
    assert.equal(addRes.status, 200);

    // 设备 1 在设置中把 dataDir 指向全新的 Google Drive 目录 -> 自动迁移已有数据并热生效
    const save1 = await fetch(`${url1}/api/settings/local`, {
      method: 'POST',
      headers: headers1,
      body: JSON.stringify({ machineName: 'DesktopPC', dataDir: sharedCloudDir, academicRoot: '', logLevel: 'error' }),
    });
    assert.equal(save1.status, 200);
    const save1Body = await save1.json();
    assert.equal(save1Body.machine.isExternalDataDir, true);
    assert.equal(save1Body.migration.migrated, true);

    // 打开当前外部数据目录必须被安全白名单放行
    const openDataRes = await fetch(`${url1}/api/open-explorer`, {
      method: 'POST',
      headers: headers1,
      body: JSON.stringify({ openDataDir: true }),
    });
    assert.equal(openDataRes.status, 200);
    assert.deepEqual(explorerCalls[0], [sharedCloudDir]);

    // 设备 1 此时读 bootstrap 能看到刚才迁移过去的想法，且处于外部云盘模式
    const boot1 = await (await fetch(`${url1}/api/bootstrap`)).json();
    assert.equal(boot1.machine.isExternalDataDir, true);
    assert.equal(boot1.inbox.length, 1);
    assert.equal(boot1.inbox[0].text, '迁移到 Google Drive 的测试灵感');
  } finally {
    await app1.close();
  }

  // 设备 2（学校电脑）：全新安装，指向同一个已有数据的 Google Drive 目录 -> 直接复用，绝不覆盖！
  const app2 = createAppServer({
    appRoot: device2Root,
    workspaceRoot: base,
    logsDir: path.join(device2Root, 'logs'),
    port: 0,
  });
  const { port: port2, url: url2 } = await app2.listen(0);
  try {
    const html2 = await (await fetch(`${url2}/`)).text();
    const token2 = html2.match(/<meta name="allnota-token" content="([0-9a-f]{48})"/)[1];
    const save2 = await fetch(`${url2}/api/settings/local`, {
      method: 'POST',
      headers: {
        Origin: `http://127.0.0.1:${port2}`,
        'X-AllNota-Token': token2,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ machineName: 'LaptopPC', dataDir: sharedCloudDir, academicRoot: '', logLevel: 'error' }),
    });
    assert.equal(save2.status, 200);
    const save2Body = await save2.json();
    assert.equal(save2Body.migration.migrated, false);
    assert.equal(save2Body.migration.reusedExisting, true);

    const boot2 = await (await fetch(`${url2}/api/bootstrap`)).json();
    assert.equal(boot2.machine.machineName, 'LaptopPC');
    assert.equal(boot2.machine.isExternalDataDir, true);
    assert.equal(boot2.inbox.length, 1);
    assert.equal(boot2.inbox[0].text, '迁移到 Google Drive 的测试灵感');
  } finally {
    await app2.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});
