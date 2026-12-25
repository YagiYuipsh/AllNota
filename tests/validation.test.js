import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createMcpHandler } from '../src/mcp-server.js';
import { createAppServer } from '../src/server.js';
import { getAcademicOverview, saveCourseMeta } from '../src/services/academic-tree.js';
import {
  createRuntimeContext,
  resolveProjectPath,
  saveLocalConfig,
} from '../src/services/config.js';
import { getOverview, saveHandoff } from '../src/services/handoff-service.js';
import {
  addDeadline,
  addInboxItem,
  listDeadlines,
  listInboxItems,
  updateDeadline,
  updateInboxItem,
} from '../src/services/record-service.js';
import { resolveAndValidateAllowedPath } from '../src/services/security.js';
import { LIMITS } from '../src/services/validator.js';

function makeTempEnv() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'allnota-val-'));
  const wsRoot = path.join(base, 'workspace');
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
  const ctx = createRuntimeContext({ appRoot, workspaceRoot: wsRoot });
  return { base, wsRoot, appRoot, dataDir, ctx };
}

test('Strict Gregorian calendar & ISO dueAt validation blocks fake rollover dates like 2026-02-29', () => {
  const { base, ctx } = makeTempEnv();
  try {
    for (const fakeDue of [
      '2026-02-29', // 2026 为平年，V8 Date.parse 会静默进位到 3 月 1 日，必须拦截
      '2026-02-31',
      '2026-04-31',
      '2026-13-01',
      '2026-00-10',
      '2026-12-28 extra-garbage',
      '2026-12-28T25:00:00+08:00',
    ]) {
      assert.throws(
        () => addDeadline(ctx, { projectId: 'demo-web-app', title: 'Release', dueAt: fakeDue }),
        (err) => err.code === 'INVALID_INPUT',
        `应拦截非法日期: ${fakeDue}`,
      );
    }

    // 真实闰年 2028-02-29 应正常通过
    const leap = addDeadline(ctx, { projectId: 'demo-web-app', title: 'Leap Day Milestone', dueAt: '2028-02-29' });
    assert.equal(leap.status, 'created');

    // 同一天显式早间时间戳应排在纯日期（默认当天 23:59:59+08:00）之前
    addDeadline(ctx, { projectId: 'demo-web-app', title: 'End of Day Task', dueAt: '2026-12-28' });
    addDeadline(ctx, { projectId: 'demo-web-app', title: 'Morning Exam', dueAt: '2026-12-28T09:00:00+08:00' });

    const listed = listDeadlines(ctx, { projectId: 'demo-web-app', status: 'todo' });
    assert.equal(listed.deadlines[0].title, 'Morning Exam');
    assert.equal(listed.deadlines[1].title, 'End of Day Task');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('saveLocalConfig enforces safe directory boundaries, rejects relative/system/file paths, and validates fields', () => {
  const { base, wsRoot, appRoot, ctx } = makeTempEnv();
  try {
    const driveRoot = path.parse(base).root;
    const sampleFile = path.join(base, 'not-a-dir.txt');
    fs.writeFileSync(sampleFile, 'hello', 'utf8');

    // 拒绝相对路径、磁盘根目录、主目录本身、应用代码目录、工作区根目录、以及普通文件
    const badDirs = [
      './relative-folder',
      driveRoot,
      os.homedir(),
      os.tmpdir(),
      appRoot,
      path.join(appRoot, 'src'),
      wsRoot,
      sampleFile,
    ];
    if (process.env.SystemRoot) {
      badDirs.push(process.env.SystemRoot);
    }

    for (const badDir of badDirs) {
      assert.throws(
        () => saveLocalConfig(ctx, { dataDir: badDir }),
        (err) => err.code === 'INVALID_INPUT',
        `dataDir 应拒绝危险或非法目录: ${badDir}`,
      );
      assert.throws(
        () => saveLocalConfig(ctx, { academicRoot: badDir }),
        (err) => err.code === 'INVALID_INPUT',
        `academicRoot 应拒绝危险或非法目录: ${badDir}`,
      );
    }

    // 拒绝非法 port、非法 logLevel、纯中文/空 machineName 与未知字段
    assert.throws(() => saveLocalConfig(ctx, { port: 80 }), (err) => err.code === 'INVALID_INPUT');
    assert.throws(() => saveLocalConfig(ctx, { port: '4390' }), (err) => err.code === 'INVALID_INPUT');
    assert.throws(() => saveLocalConfig(ctx, { logLevel: 'verbose' }), (err) => err.code === 'INVALID_INPUT');
    assert.throws(() => saveLocalConfig(ctx, { machineName: '纯中文无字母' }), (err) => err.code === 'INVALID_INPUT');
    assert.throws(() => saveLocalConfig(ctx, { unknownKey: true }), (err) => err.code === 'INVALID_INPUT');

    // 若磁盘上 machine.local.json 被手工改坏把 academicRoot 指向普通文件，getAcademicOverview 不应抛 ENOTDIR 崩溃
    fs.writeFileSync(
      ctx.localConfigPath,
      JSON.stringify({ machineName: 'TestPC', academicRoot: sampleFile, port: 4390, logLevel: 'error' }),
    );
    const ov = getAcademicOverview(ctx);
    assert.equal(ov.available, false);
    assert.equal(ov.reason, 'not_directory');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('Symlink / NTFS Junction escape, cross-project doc preview, binary doc preview, and tampered workspace relativePath are blocked', async () => {
  const { base, wsRoot, appRoot, dataDir, ctx } = makeTempEnv();
  const outsideSecretDir = path.join(base, 'outside-secrets');
  const demoProjDir = path.join(wsRoot, 'projects', 'active', 'demo-web-app');
  const privateProjDir = path.join(wsRoot, 'personal', 'notes');
  fs.mkdirSync(outsideSecretDir, { recursive: true });
  fs.mkdirSync(demoProjDir, { recursive: true });
  fs.mkdirSync(privateProjDir, { recursive: true });

  fs.writeFileSync(path.join(outsideSecretDir, 'secret.md'), 'TOP SECRET OUTSIDE', 'utf8');
  fs.writeFileSync(path.join(privateProjDir, 'diary.md'), 'PRIVATE DIARY', 'utf8');
  fs.writeFileSync(path.join(demoProjDir, 'README.md'), '# Demo Web App\n', 'utf8');
  fs.writeFileSync(path.join(demoProjDir, 'logo.bin'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));

  // Windows 下目录联接 ('junction') 无需管理员权限即可创建，用于验证真实物理路径复核
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  const escapeJunction = path.join(demoProjDir, 'linked-outside');
  const crossProjJunction = path.join(demoProjDir, 'linked-private');
  fs.symlinkSync(outsideSecretDir, escapeJunction, linkType);
  fs.symlinkSync(privateProjDir, crossProjJunction, linkType);

  const app = createAppServer({
    appRoot,
    workspaceRoot: wsRoot,
    dataDir,
    logsDir: path.join(appRoot, 'logs'),
    port: 0,
  });
  const { url } = await app.listen(0);

  try {
    // 1. resolveAndValidateAllowedPath 必须拦截指向允许根目录之外的 Junction / 软链接
    assert.throws(
      () => resolveAndValidateAllowedPath(path.join(escapeJunction, 'secret.md'), { workspaceRoot: wsRoot }),
      (err) => err.code === 'PATH_FORBIDDEN',
    );

    // 2. HTTP /api/docs/preview 必须拦截通过 Junction 跨项目读取隐私目录文档
    const crossRes = await fetch(`${url}/api/docs/preview?projectId=demo-web-app&doc=${encodeURIComponent('linked-private/diary.md')}`);
    assert.equal(crossRes.status, 403);

    // 3. HTTP /api/docs/preview 必须拦截二进制文件（含 NUL 字节）
    const binRes = await fetch(`${url}/api/docs/preview?projectId=demo-web-app&doc=logo.bin`);
    assert.equal(binRes.status, 400);
    const binBody = await binRes.json();
    assert.equal(binBody.code, 'UNSUPPORTED_BINARY_DOC');

    // 4. HTTP 非法整数查询参数应返回 400 而非静默忽略
    const badLimitRes = await fetch(`${url}/api/handoffs/timeline?limit=not-a-number`);
    assert.equal(badLimitRes.status, 400);

    // 5. workspace.json 中被篡改的越界 relativePath 必须被拦截
    assert.throws(
      () => resolveProjectPath(ctx, { academicRoot: '' }, { id: 'tampered', relativePath: '../../outside-secrets' }),
      (err) => err.code === 'PATH_FORBIDDEN',
    );
  } finally {
    await app.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('Field length limits, update non-empty & dedup invariants, filter enums, and explicit course URL checks work', () => {
  const { base, ctx } = makeTempEnv();
  try {
    // 1. 长度与条数上限
    assert.throws(
      () => saveHandoff(ctx, { projectId: 'demo-web-app', summary: 'x'.repeat(LIMITS.HANDOFF_SUMMARY_MAX + 1) }),
      (err) => err.code === 'INVALID_INPUT',
    );
    assert.throws(
      () => saveHandoff(ctx, { projectId: 'demo-web-app', summary: 'ok', nextSteps: 'not-an-array' }),
      (err) => err.code === 'INVALID_INPUT',
    );

    // 2. 更新 DDL：禁止空标题，且禁止改期/改名撞上同范围另一条未完成 DDL
    const d1 = addDeadline(ctx, { projectId: 'study-courses', course: 'CS101', title: 'HW1', dueAt: '2026-12-28' });
    const d2 = addDeadline(ctx, { projectId: 'study-courses', course: 'CS101', title: 'HW2', dueAt: '2026-12-30' });
    assert.throws(
      () => updateDeadline(ctx, { projectId: 'study-courses', id: d2.deadline.id, title: '   ' }),
      (err) => err.code === 'INVALID_INPUT',
    );
    assert.throws(
      () => updateDeadline(ctx, { projectId: 'study-courses', id: d2.deadline.id, title: 'hw-1', dueAt: '2026-12-28' }),
      (err) => err.code === 'DUPLICATE_DEADLINE',
    );
    assert.ok(d1.deadline.id);

    // 3. 更新 Inbox：禁止空文本，且禁止转入已存在相同未处理想法的目标项目
    addInboxItem(ctx, { projectId: 'demo-web-app', text: '重构登录状态机' });
    const unsortedIdea = addInboxItem(ctx, { projectId: '_unsorted', text: '重构登录状态机' });
    assert.throws(
      () => updateInboxItem(ctx, { projectId: '_unsorted', id: unsortedIdea.item.id, text: '   ' }),
      (err) => err.code === 'INVALID_INPUT',
    );
    assert.throws(
      () => updateInboxItem(ctx, { projectId: '_unsorted', id: unsortedIdea.item.id, targetProjectId: 'demo-web-app' }),
      (err) => err.code === 'DUPLICATE_INBOX',
    );

    // 4. 列表过滤非法枚举必须报错而非静默返回空数组
    assert.throws(() => listDeadlines(ctx, { status: 'invalid-status' }), (err) => err.code === 'INVALID_INPUT');
    assert.throws(() => listDeadlines(ctx, { domain: 'unknown-domain' }), (err) => err.code === 'INVALID_INPUT');
    assert.throws(() => listInboxItems(ctx, { status: 'bad' }), (err) => err.code === 'INVALID_INPUT');
    assert.throws(() => getOverview(ctx, { domain: 'unknown-domain' }), (err) => err.code === 'INVALID_INPUT');

    // 5. 课程外链缺少 http(s):// 或使用 javascript: 协议必须显式报错，绝不静默吞掉
    assert.throws(
      () => saveCourseMeta(ctx, { course: 'CS101', links: [{ label: 'LMS', url: 'lms.example.edu/cs101' }] }),
      (err) => err.code === 'INVALID_INPUT',
    );
    assert.throws(
      () => saveCourseMeta(ctx, { course: 'CS101', links: [{ label: 'XSS', url: 'javascript:alert(1)' }] }),
      (err) => err.code === 'INVALID_INPUT',
    );

    // 读侧纵深防御：若磁盘 academic-meta.json 被手工改入非法协议外链，读取概览时必须自动过滤剔除
    const fakeAcadRoot = path.join(base, 'fake-acad');
    fs.mkdirSync(path.join(fakeAcadRoot, '2627Fall', 'CS101'), { recursive: true });
    saveLocalConfig(ctx, { academicRoot: fakeAcadRoot });
    fs.writeFileSync(
      ctx.academicMetaPath,
      JSON.stringify({
        schemaVersion: 1,
        courses: {
          CS101: {
            note: 'ok',
            links: [
              { label: 'BadJS', url: 'javascript:alert(1)' },
              { label: 'GoodHTTPS', url: 'https://lms.example.edu/cs101' },
            ],
          },
        },
      }),
      'utf8',
    );
    const acadOv = getAcademicOverview(ctx);
    const cs101 = acadOv.courses.find((c) => c.code === 'CS101');
    assert.equal(cs101.links.length, 1);
    assert.equal(cs101.links[0].url, 'https://lms.example.edu/cs101');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('MCP runtime schema validator rejects unknown fields, wrong types, and out-of-range integers', async () => {
  const { base, ctx } = makeTempEnv();
  try {
    const handle = createMcpHandler(ctx);

    // 1. 未知参数（违反 additionalProperties: false）必须被拦截，防止拼写错误被静默忽略
    const unknownField = await handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'allnota_manage_deadlines',
        arguments: { action: 'list', dueDateTypo: '2026-12-28' },
      },
    });
    assert.equal(unknownField.result.isError, true);
    assert.equal(JSON.parse(unknownField.result.content[0].text).code, 'INVALID_INPUT');

    // 2. 错误布尔类型（字符串 "true" 代替 boolean true）必须被拦截
    const wrongBool = await handle({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'allnota_overview',
        arguments: { includePrivate: 'true' },
      },
    });
    assert.equal(wrongBool.result.isError, true);
    assert.equal(JSON.parse(wrongBool.result.content[0].text).code, 'INVALID_INPUT');

    // 3. 越界整数（historyLimit > 20）必须被拦截
    const outOfRange = await handle({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'allnota_get_handoff',
        arguments: { projectId: 'demo-web-app', historyLimit: 99 },
      },
    });
    assert.equal(outOfRange.result.isError, true);
    assert.equal(JSON.parse(outOfRange.result.content[0].text).code, 'INVALID_INPUT');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
