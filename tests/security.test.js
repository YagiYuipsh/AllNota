import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openInExplorer } from '../src/services/launcher.js';
import {
  generateSessionToken,
  resolveAndValidateAllowedPath,
  verifyHttpRequest,
} from '../src/services/security.js';

test('verifyHttpRequest enforces Host whitelist, Origin check, and constant-time Token validation', () => {
  const token = generateSessionToken();
  const port = 4390;

  // 1. DNS Rebinding 非法 Host 拦截
  const badHost = verifyHttpRequest(
    { method: 'GET', url: '/api/bootstrap', headers: { host: 'evil.attacker.com:4390' } },
    { port, sessionToken: token },
  );
  assert.equal(badHost.ok, false);
  assert.equal(badHost.status, 403);

  // 2. 合法 GET 放行
  const goodGet = verifyHttpRequest(
    { method: 'GET', url: '/api/bootstrap', headers: { host: '127.0.0.1:4390' } },
    { port, sessionToken: token },
  );
  assert.equal(goodGet.ok, true);

  // 3. 跨站 POST 拦截
  const badOrigin = verifyHttpRequest(
    {
      method: 'POST',
      url: '/api/open-explorer',
      headers: { host: '127.0.0.1:4390', origin: 'https://malicious.site', 'x-allnota-token': token },
    },
    { port, sessionToken: token },
  );
  assert.equal(badOrigin.ok, false);

  // 4. 错误 Token 拦截
  const badToken = verifyHttpRequest(
    {
      method: 'POST',
      url: '/api/open-explorer',
      headers: { host: '127.0.0.1:4390', origin: 'http://127.0.0.1:4390', 'x-allnota-token': 'wrong' },
    },
    { port, sessionToken: token },
  );
  assert.equal(badToken.ok, false);

  // 5. 完整合法 POST 放行
  const goodPost = verifyHttpRequest(
    {
      method: 'POST',
      url: '/api/open-explorer',
      headers: { host: '127.0.0.1:4390', origin: 'http://127.0.0.1:4390', 'x-allnota-token': token },
    },
    { port, sessionToken: token },
  );
  assert.equal(goodPost.ok, true);
});

test('resolveAndValidateAllowedPath blocks prefix sibling bypass, traversal, and sensitive files', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'allnota-sec-'));
  const wsRoot = path.join(base, 'WorkspaceRoot');
  const evilSibling = path.join(base, 'WorkspaceRootEvil');
  const acadRoot = path.join(base, 'Study');
  fs.mkdirSync(wsRoot, { recursive: true });
  fs.mkdirSync(evilSibling, { recursive: true });
  fs.mkdirSync(acadRoot, { recursive: true });

  try {
    const extData = path.join(base, 'GoogleDrive', 'AllNota-Data');
    fs.mkdirSync(extData, { recursive: true });

    const okPath = resolveAndValidateAllowedPath(path.join(wsRoot, 'projects', 'README.md'), {
      workspaceRoot: wsRoot,
      academicRoot: acadRoot,
      dataDir: extData,
    });
    assert.ok(okPath.endsWith('README.md'));

    // 允许访问配置的外部 dataDir（如 Google Drive 同步文件夹），但仍拦截其中敏感文件名
    const okDataPath = resolveAndValidateAllowedPath(extData, {
      workspaceRoot: wsRoot,
      academicRoot: acadRoot,
      dataDir: extData,
    });
    assert.equal(okDataPath, extData);

    assert.throws(
      () => resolveAndValidateAllowedPath(path.join(extData, '.env'), { workspaceRoot: wsRoot, academicRoot: acadRoot, dataDir: extData }),
      (err) => err.code === 'PATH_FORBIDDEN',
    );

    // 同前缀兄弟目录绕过必须被拒绝
    assert.throws(
      () => resolveAndValidateAllowedPath(path.join(evilSibling, 'secret.txt'), { workspaceRoot: wsRoot, academicRoot: acadRoot, dataDir: extData }),
      (err) => err.code === 'PATH_FORBIDDEN',
    );

    // 敏感文件与目录必须被拒绝
    for (const bad of ['.env', '.env.production', '.git/config', 'machine.local.json', 'logs/web-20261224.jsonl', 'id_rsa', 'cert.pem']) {
      assert.throws(
        () => resolveAndValidateAllowedPath(path.join(wsRoot, bad), { workspaceRoot: wsRoot, academicRoot: acadRoot }),
        (err) => err.code === 'PATH_FORBIDDEN',
      );
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('openInExplorer opens folders directly and ALWAYS uses /select, for files (never executes .bat/.exe)', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'allnota-launch-'));
  try {
    const subDir = path.join(tmp, 'CS101');
    fs.mkdirSync(subDir);
    const dangerousBat = path.join(subDir, 'run_me (1).bat');
    fs.writeFileSync(dangerousBat, '@echo off\necho pwned\n', 'utf8');

    const calls = [];
    const mockExec = async (args) => {
      calls.push(args);
    };

    const resDir = await openInExplorer(subDir, { workspaceRoot: tmp, execImpl: mockExec });
    assert.equal(resDir.mode, 'folder');
    assert.deepEqual(calls[0], [subDir]);

    // 即使调用方传了 select: false，只要目标是文件就强制走 /select, 绝不执行！
    const resFile = await openInExplorer(dangerousBat, { select: false, workspaceRoot: tmp, execImpl: mockExec });
    assert.equal(resFile.mode, 'select');
    assert.deepEqual(calls[1], [`/select,${dangerousBat}`]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
