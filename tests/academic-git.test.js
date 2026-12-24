import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  getAcademicOverview,
  listAcademicDirectory,
  saveCourseMeta,
  sortSemestersDesc,
} from '../src/services/academic-tree.js';
import { createRuntimeContext } from '../src/services/config.js';
import { clearGitStatusCache, getManagedRepos, scanManagedRepos } from '../src/services/git-scanner.js';
import { addDeadline, findSuspectedDeadlineDuplicates, listDeadlines, updateDeadline } from '../src/services/record-service.js';

test('sortSemestersDesc orders university academic years newest-first (2627Fall > 2526Spring > 2526Fall)', () => {
  const sorted = sortSemestersDesc(['2526Fall', '2627Fall', '2526Spring', '2526Winter']);
  assert.deepEqual(sorted, ['2627Fall', '2526Spring', '2526Winter', '2526Fall']);
});

test('Academic lazy tree filters noise dirs by default, drills down safely, and saves course meta', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'allnota-acad-'));
  const appRoot = path.join(tmp, 'app');
  const acadRoot = path.join(tmp, 'Study');
  fs.mkdirSync(path.join(appRoot, 'data'), { recursive: true });
  fs.copyFileSync(path.resolve('data.example', 'workspace.json'), path.join(appRoot, 'data', 'workspace.json'));
  fs.copyFileSync(path.resolve('data.example', 'academic-meta.json'), path.join(appRoot, 'data', 'academic-meta.json'));
  fs.writeFileSync(
    path.join(appRoot, 'machine.local.json'),
    JSON.stringify({ machineName: 'TestPC', academicRoot: acadRoot, port: 4390, logLevel: 'error' }),
  );

  // 构造模拟学期与课程目录（含噪音目录 tmp_hw2 与 __pycache__）
  fs.mkdirSync(path.join(acadRoot, '2526Spring', 'CS101', 'lectures'), { recursive: true });
  fs.mkdirSync(path.join(acadRoot, '2627Fall', 'CS201', 'Lecture'), { recursive: true });
  fs.mkdirSync(path.join(acadRoot, '2627Fall', 'CS201', 'tmp_hw2'), { recursive: true });
  fs.mkdirSync(path.join(acadRoot, '2627Fall', 'CS201', '__pycache__'), { recursive: true });
  fs.writeFileSync(path.join(acadRoot, '2627Fall', 'CS201', 'Lecture', 'lec01.pdf'), 'pdf-bytes');

  const ctx = createRuntimeContext({ appRoot, workspaceRoot: tmp, dataDir: path.join(appRoot, 'data') });

  try {
    saveCourseMeta(ctx, {
      course: 'cs 201',
      note: '期末复习中',
      links: [{ label: 'Course Portal', url: 'https://lms.example.edu/courses/201' }],
    });

    const ov = getAcademicOverview(ctx);
    assert.equal(ov.available, true);
    assert.equal(ov.activeSemester, '2627Fall');
    assert.equal(ov.courses.length, 1);
    assert.equal(ov.courses[0].code, 'CS201');
    assert.equal(ov.courses[0].modules.length, 1);
    assert.equal(ov.courses[0].modules[0].name, 'Lecture');
    assert.equal(ov.courses[0].hiddenModuleCount, 2);
    assert.equal(ov.courses[0].note, '期末复习中');

    // 按需展开第二层
    const dir = listAcademicDirectory(ctx, { semester: '2627Fall', course: 'CS201', subPath: 'Lecture' });
    assert.equal(dir.files.length, 1);
    assert.equal(dir.files[0].name, 'lec01.pdf');

    // 越界访问拦截
    assert.throws(
      () => listAcademicDirectory(ctx, { semester: '2627Fall', course: 'CS201', subPath: '../../app' }),
      (err) => err.code === 'PATH_FORBIDDEN',
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Suspected duplicate DDL reminder disappears once ackDuplicate boolean is confirmed', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'allnota-dup-'));
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.copyFileSync(path.resolve('data.example', 'workspace.json'), path.join(dataDir, 'workspace.json'));
  const ctx = createRuntimeContext({ appRoot: tmp, dataDir });

  try {
    const d1 = addDeadline(ctx, { projectId: 'study-courses', course: 'CS101', title: 'PA3', dueAt: '2026-12-28' });
    const d2 = addDeadline(ctx, {
      projectId: 'study-courses',
      course: 'CS101',
      title: 'PA3 Report',
      dueAt: '2026-12-30',
      force: true,
    });

    // d1 尚未勾选 ackDuplicate，主页会检测出一组疑似重复提醒
    let all = listDeadlines(ctx, { status: 'todo' }).deadlines;
    assert.equal(findSuspectedDeadlineDuplicates(all).length, 1);

    // 将 d1 的重复豁免布尔值设为 true 后（d2 force 创建时已为 true），主页不再提醒
    updateDeadline(ctx, { projectId: 'study-courses', id: d1.deadline.id, ackDuplicate: true });
    assert.equal(d2.deadline.ackDuplicate, true);
    all = listDeadlines(ctx, { status: 'todo' }).deadlines;
    assert.equal(findSuspectedDeadlineDuplicates(all).length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Managed Git scanner skips paused repos by default and mutes their summary alerts', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'allnota-git-'));
  const appRoot = path.join(tmp, 'projects', 'active', 'AllNota');
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.copyFileSync(path.resolve('data.example', 'workspace.json'), path.join(dataDir, 'workspace.json'));

  const repoDirs = [
    path.join(tmp, 'projects', 'active', 'AllNota'),
    path.join(tmp, 'personal'),
    path.join(tmp, 'projects', 'active', 'demo-web-app'),
    path.join(tmp, 'projects', 'paused', 'demo-paused-app'),
  ];
  for (const dir of repoDirs) {
    fs.mkdirSync(dir, { recursive: true });
    execFileSync('git', ['-C', dir, 'init'], { stdio: 'ignore', windowsHide: true });
  }

  const ctx = createRuntimeContext({ appRoot, workspaceRoot: tmp, dataDir });
  clearGitStatusCache();

  try {
    // 默认 includePaused=false：自动跳过 demo-paused-app
    const activeOnly = getManagedRepos(ctx);
    assert.deepEqual(
      activeOnly.map((r) => r.id),
      ['allnota', 'personal-notes', 'demo-web-app'],
    );
    assert.equal(activeOnly.pausedSkippedCount, 1);

    const first = await scanManagedRepos(ctx, { forceRefresh: true });
    assert.equal(first.repos.length, 3);
    assert.equal(first.summary.pausedCount, 1);
    assert.equal(first.repos[0].id, 'allnota');
    assert.equal(first.repos[0].fromCache, false);

    const second = await scanManagedRepos(ctx, { forceRefresh: false });
    assert.equal(second.repos[0].fromCache, true);

    // 即使传 includePaused=true 查看全部 4 仓，summary.total 也仅统计 3 个 active 仓库
    const withPaused = await scanManagedRepos(ctx, { forceRefresh: false, includePaused: true });
    assert.equal(withPaused.repos.length, 4);
    assert.equal(withPaused.summary.total, 3);
    assert.equal(withPaused.summary.pausedCount, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
