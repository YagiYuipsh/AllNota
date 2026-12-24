import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRuntimeContext } from '../src/services/config.js';
import {
  addDeadline,
  addInboxItem,
  listDeadlines,
  listInboxItems,
  updateDeadline,
  updateInboxItem,
} from '../src/services/record-service.js';

function makeTempCtx() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'allnota-rec-'));
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.copyFileSync(
    path.resolve('data.example', 'workspace.json'),
    path.join(dataDir, 'workspace.json'),
  );
  fs.writeFileSync(
    path.join(root, 'machine.local.json'),
    JSON.stringify({ machineName: 'TestPC', academicRoot: '', port: 4310, logLevel: 'error' }),
  );
  return { root, ctx: createRuntimeContext({ appRoot: root, dataDir }) };
}

test('DDL dedup matrix: course required, exact same-date reject, diff-date & similar warn, same-date different-title allowed', () => {
  const { root, ctx } = makeTempCtx();
  try {
    // 1. study-courses 缺少 course 报错
    assert.throws(
      () => addDeadline(ctx, { projectId: 'study-courses', title: 'PA3', dueAt: '2026-12-28' }),
      (err) => err.code === 'COURSE_REQUIRED',
    );

    // 2. 正常新增 CS101 PA3
    const r1 = addDeadline(ctx, {
      projectId: 'study-courses',
      course: 'cs 101',
      title: 'PA3',
      dueAt: '2026-12-28T23:59:00+08:00',
    });
    assert.equal(r1.status, 'created');
    assert.equal(r1.deadline.course, 'CS101');

    // 3. 同一天同课程不同标题（Lab 5）绝不报警，直接允许
    const rDiffTitle = addDeadline(ctx, {
      projectId: 'study-courses',
      course: 'CS101',
      title: 'Lab 5',
      dueAt: '2026-12-28',
    });
    assert.equal(rDiffTitle.status, 'created');

    // 4. 同一天不同课程同标题（CS201 PA3）绝不报警，直接允许
    const rDiffCourse = addDeadline(ctx, {
      projectId: 'study-courses',
      course: 'CS201',
      title: 'PA3',
      dueAt: '2026-12-28',
    });
    assert.equal(rDiffCourse.status, 'created');

    // 5. 同课程 + 同名（忽略大小写标点）+ 同日期 -> 硬拦截
    const rExactDup = addDeadline(ctx, {
      projectId: 'study-courses',
      course: 'CS101',
      title: 'pa-3',
      dueAt: '2026-12-28',
    });
    assert.equal(rExactDup.status, 'rejected_duplicate');
    assert.equal(rExactDup.matches[0].id, r1.deadline.id);

    // 6. 同课程 + 同名 + 不同日期 -> 软警告；force: true 可放行
    const rDiffDateWarn = addDeadline(ctx, {
      projectId: 'study-courses',
      course: 'CS101',
      title: 'PA3',
      dueAt: '2027-01-05',
    });
    assert.equal(rDiffDateWarn.status, 'warning_duplicate');
    assert.equal(rDiffDateWarn.reason, 'same_title_different_date');

    const rDiffDateForced = addDeadline(ctx, {
      projectId: 'study-courses',
      course: 'CS101',
      title: 'PA3',
      dueAt: '2027-01-05',
      force: true,
    });
    assert.equal(rDiffDateForced.status, 'created');

    // 7. 同课程 + 标题互相包含（PA3 Report）-> 软警告；force: true 可放行
    const rSimilarWarn = addDeadline(ctx, {
      projectId: 'study-courses',
      course: 'CS101',
      title: 'PA3 Report',
      dueAt: '2026-12-30',
    });
    assert.equal(rSimilarWarn.status, 'warning_duplicate');
    assert.equal(rSimilarWarn.reason, 'similar_title');

    const rSimilarForced = addDeadline(ctx, {
      projectId: 'study-courses',
      course: 'CS101',
      title: 'PA3 Report',
      dueAt: '2026-12-30',
      force: true,
    });
    assert.equal(rSimilarForced.status, 'created');

    // 8. 更新截止日期与状态不改文件名
    const upd = updateDeadline(ctx, {
      projectId: 'study-courses',
      id: r1.deadline.id,
      dueAt: '2026-12-29',
      status: 'done',
    });
    assert.equal(upd.deadline.id, r1.deadline.id);
    assert.equal(upd.deadline.status, 'done');

    const listedTodo = listDeadlines(ctx, { projectId: 'study-courses', course: 'CS101', status: 'todo' });
    assert.equal(listedTodo.deadlines.length, 3);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Inbox dedup and promotion move between _unsorted and target project', () => {
  const { root, ctx } = makeTempCtx();
  try {
    const added = addInboxItem(ctx, { text: '给工作台增加快捷搜索过滤', tags: ['ui'] });
    assert.equal(added.status, 'created');
    assert.equal(added.item.projectId, '_unsorted');

    // 重复录入拦截
    const dup = addInboxItem(ctx, { text: '给工作台增加快捷搜索过滤！' });
    assert.equal(dup.status, 'rejected_duplicate');

    // 转正移动到 demo-web-app
    const moved = updateInboxItem(ctx, {
      projectId: '_unsorted',
      id: added.item.id,
      status: 'promoted',
      targetProjectId: 'demo-web-app',
    });
    assert.equal(moved.status, 'moved');
    assert.equal(moved.item.projectId, 'demo-web-app');

    const unsortedAfter = listInboxItems(ctx, { projectId: '_unsorted', status: 'all' });
    assert.equal(unsortedAfter.items.length, 0);

    const targetAfter = listInboxItems(ctx, { projectId: 'demo-web-app', status: 'all' });
    assert.equal(targetAfter.items.length, 1);
    assert.equal(targetAfter.items[0].id, added.item.id);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
