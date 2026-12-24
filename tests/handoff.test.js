import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRuntimeContext, updateProjectStatus } from '../src/services/config.js';
import { getHandoff, getOverview, saveHandoff } from '../src/services/handoff-service.js';
import { addDeadline, listDeadlines } from '../src/services/record-service.js';

function makeTempCtx() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'allnota-ho-'));
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.copyFileSync(
    path.resolve('data.example', 'workspace.json'),
    path.join(dataDir, 'workspace.json'),
  );
  fs.writeFileSync(
    path.join(root, 'machine.local.json'),
    JSON.stringify({ machineName: 'DesktopPC', academicRoot: '', port: 4310, logLevel: 'error' }),
  );
  return { root, ctx: createRuntimeContext({ appRoot: root, dataDir }) };
}

test('projectId validation rejects unknown IDs with validProjectIds list', () => {
  const { root, ctx } = makeTempCtx();
  try {
    assert.throws(
      () => saveHandoff(ctx, { projectId: 'UnknownProject', summary: 'test' }),
      (err) => err.code === 'INVALID_PROJECT_ID' && err.validProjectIds.includes('demo-paused-app'),
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('saveHandoff enforces 60s idempotency and getHandoff returns latest first', () => {
  const { root, ctx } = makeTempCtx();
  try {
    const t1 = new Date('2026-12-24T10:00:00Z');
    const s1 = saveHandoff(ctx, {
      projectId: 'demo-web-app',
      summary: '完成列表页交互重构',
      nextSteps: ['补充边界用例'],
      now: t1,
    });
    assert.equal(s1.deduplicated, false);

    // 30 秒内同内容重试应去重
    const sDup = saveHandoff(ctx, {
      projectId: 'demo-web-app',
      summary: '完成列表页交互重构',
      nextSteps: ['补充边界用例'],
      now: new Date('2026-12-24T10:00:30Z'),
    });
    assert.equal(sDup.deduplicated, true);
    assert.equal(sDup.handoff.id, s1.handoff.id);

    // 新进度生成新文件，并成为 latest
    const s2 = saveHandoff(ctx, {
      projectId: 'demo-web-app',
      summary: '完成集成测试并调整缓存策略',
      nextSteps: ['准备发布文档'],
      now: new Date('2026-12-24T11:00:00Z'),
    });
    assert.equal(s2.deduplicated, false);

    const read = getHandoff(ctx, { projectId: 'demo-web-app', historyLimit: 5 });
    assert.equal(read.blocked, false);
    assert.equal(read.totalCount, 2);
    assert.equal(read.latest.id, s2.handoff.id);
    assert.equal(read.history.length, 1);
    assert.equal(read.history[0].id, s1.handoff.id);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('private boolean isolation hides private project titles and DDLs unless explicitly enabled', () => {
  const { root, ctx } = makeTempCtx();
  try {
    saveHandoff(ctx, {
      projectId: 'personal-notes',
      summary: '私密计划准备清单',
      nextSteps: ['整理个人笔记'],
    });
    addDeadline(ctx, {
      projectId: 'personal-notes',
      title: '私密计划截止日期',
      dueAt: '2026-12-26',
    });
    addDeadline(ctx, {
      projectId: 'study-courses',
      course: 'CS101',
      title: 'Final Review',
      dueAt: '2026-12-27',
    });

    // 默认 includePrivate=false：严禁泄露 personal-notes 标题或 DDL
    const ovDefault = getOverview(ctx, {});
    const privateRow = ovDefault.projects.find((p) => p.id === 'personal-notes');
    assert.equal(privateRow.isPrivate, true);
    assert.equal(privateRow.privateRedacted, true);
    assert.equal(privateRow.latestHeadline, undefined);
    assert.equal(privateRow.openDeadlines, 1);
    assert.equal(JSON.stringify(ovDefault).includes('私密计划'), false);
    // 课程 DDL 属于非隐私域，应正常显示
    assert.equal(ovDefault.upcomingDeadlines.some((d) => d.title === 'Final Review'), true);

    // getHandoff 默认拦截隐私项目
    const hoBlocked = getHandoff(ctx, { projectId: 'personal-notes' });
    assert.equal(hoBlocked.blocked, true);
    assert.equal(JSON.stringify(hoBlocked).includes('私密计划'), false);

    // 显式确认后展开
    const hoAllowed = getHandoff(ctx, { projectId: 'personal-notes', allowPrivate: true });
    assert.equal(hoAllowed.blocked, false);
    assert.equal(hoAllowed.latest.summary, '私密计划准备清单');

    const ovPrivate = getOverview(ctx, { includePrivate: true });
    assert.equal(JSON.stringify(ovPrivate).includes('私密计划'), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('pausing a project mutes its global DDL reminders and overview noise until resumed', () => {
  const { root, ctx } = makeTempCtx();
  try {
    addDeadline(ctx, {
      projectId: 'demo-web-app',
      title: '整理发布清单',
      dueAt: '2026-12-29',
    });

    // active 时正常出现在全局 DDL 与 overview
    assert.equal(listDeadlines(ctx, { status: 'todo' }).deadlines.length, 1);
    assert.equal(getOverview(ctx).upcomingDeadlines.length, 1);

    // 设为 paused 后，全局 DDL 列表与 overview 临近提醒均自动忽略它
    updateProjectStatus(ctx, { projectId: 'demo-web-app', status: 'paused' });
    assert.equal(listDeadlines(ctx, { status: 'todo' }).deadlines.length, 0);
    const ovPaused = getOverview(ctx);
    assert.equal(ovPaused.upcomingDeadlines.length, 0);
    assert.equal(ovPaused.projects.some((p) => p.id === 'demo-web-app'), false);
    assert.equal(ovPaused.pausedProjects.some((p) => p.id === 'demo-web-app'), true);

    // 恢复为 active 后，提醒立刻恢复
    updateProjectStatus(ctx, { projectId: 'demo-web-app', status: 'active' });
    assert.equal(listDeadlines(ctx, { status: 'todo' }).deadlines.length, 1);
    assert.equal(getOverview(ctx).upcomingDeadlines.length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
