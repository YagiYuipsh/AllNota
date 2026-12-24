import path from 'node:path';
import {
  assertValidProjectId,
  loadLocalConfig,
  loadWorkspaceConfig,
  UNSORTED_BUCKET,
} from './config.js';
import {
  atomicWriteJson,
  generateRecordId,
  getRecordDir,
  getRecordFilePath,
  moveRecordJson,
  readRecordsInDir,
  stripInternalFields,
} from './store.js';
import { formatBeijingISO } from './time.js';

/**
 * 标题规范化：NFKC + 小写 + 去除空格与常见中英文标点。
 * 例："CS 101 - PA3" -> "cs101pa3"
 */
export function normalizeTitle(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\-_.,:;!?()[\]{}/\\'"`~·，。！？；：（）【】、]+/g, '');
}

export function normalizeCourse(raw) {
  if (typeof raw !== 'string') return '';
  return raw.normalize('NFKC').trim().toUpperCase().replace(/\s+/g, '');
}

export function extractDateKey(dueAt) {
  if (typeof dueAt !== 'string') return null;
  const trimmed = dueAt.trim();
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  if (!match) return null;
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) return null;
  return match[1];
}

function titlesContainEachOther(normA, normB) {
  if (!normA || !normB) return false;
  const minLen = Math.min(normA.length, normB.length);
  if (minLen < 2) return false;
  return normA.includes(normB) || normB.includes(normA);
}

/**
 * DDL 精准名称查重（按 projectId + course 比较，绝不对“仅日期接近”报警）：
 * 1. 同范围 + 规范化标题相同 + 截止日期同日 -> 硬拦截 (rejected_duplicate)
 * 2. 同范围 + 规范化标题相同 + 日期不同 -> 软警告 (warning_duplicate: same_title_different_date)
 * 3. 同范围 + 标题互相包含 -> 软警告 (warning_duplicate: similar_title)
 */
export function detectDeadlineDuplicate(existingOpenDeadlines, { course, title, dueAt }) {
  const normCourse = normalizeCourse(course);
  const normTitle = normalizeTitle(title);
  const newDateKey = extractDateKey(dueAt);

  const sameScope = existingOpenDeadlines.filter((item) => normalizeCourse(item.course) === normCourse);

  const exactSameDateMatches = [];
  const sameTitleDiffDateMatches = [];
  const similarTitleMatches = [];

  for (const item of sameScope) {
    const itemNormTitle = normalizeTitle(item.title);
    const itemDateKey = extractDateKey(item.dueAt);

    if (itemNormTitle === normTitle) {
      if (newDateKey && itemDateKey && newDateKey === itemDateKey) {
        exactSameDateMatches.push(item);
      } else {
        sameTitleDiffDateMatches.push(item);
      }
    } else if (titlesContainEachOther(normTitle, itemNormTitle)) {
      similarTitleMatches.push(item);
    }
  }

  const summarize = (arr) => arr.map((item) => ({
    id: item.id,
    projectId: item.projectId,
    course: item.course || null,
    title: item.title,
    dueAt: item.dueAt,
    status: item.status || 'todo',
  }));

  if (exactSameDateMatches.length > 0) {
    return {
      decision: 'reject',
      reason: 'exact_same_title_and_date',
      message: '同范围下已存在同名且同截止日期的未完成 DDL，已拦截重复添加。如需修改请走 update。',
      matches: summarize(exactSameDateMatches),
    };
  }

  if (sameTitleDiffDateMatches.length > 0) {
    return {
      decision: 'warn',
      reason: 'same_title_different_date',
      message: '同范围下已存在同名但不同截止日期的未完成 DDL：请确认是要改期（建议用 update）、还是旧条目忘了标完成；如确需新增请传 force: true。',
      matches: summarize(sameTitleDiffDateMatches),
    };
  }

  if (similarTitleMatches.length > 0) {
    return {
      decision: 'warn',
      reason: 'similar_title',
      message: '同范围下存在名称高度相似（互相包含）的未完成 DDL；如确认为不同任务请传 force: true 放行。',
      matches: summarize(similarTitleMatches),
    };
  }

  return { decision: 'allow', reason: null, message: null, matches: [] };
}

export function addDeadline(ctx, params, { logger } = {}) {
  const workspace = loadWorkspaceConfig(ctx);
  const project = assertValidProjectId(workspace, params.projectId);
  const { config: localConfig } = loadLocalConfig(ctx, { logger });

  const title = typeof params.title === 'string' ? params.title.trim() : '';
  if (!title) {
    const err = new Error('DDL title 不能为空');
    err.code = 'INVALID_INPUT';
    throw err;
  }

  const dueAt = typeof params.dueAt === 'string' ? params.dueAt.trim() : '';
  if (!extractDateKey(dueAt)) {
    const err = new Error('dueAt 必须是有效的 ISO 日期格式（如 2026-12-28 或 2026-12-28T23:59:00+08:00）');
    err.code = 'INVALID_INPUT';
    throw err;
  }

  const course = normalizeCourse(params.course);
  if (project.requiresCourseForDeadline && !course) {
    const err = new Error(`项目 "${project.id}" 下的 DDL 必须填写 course 字段（例如 CS101）`);
    err.code = 'COURSE_REQUIRED';
    throw err;
  }

  const dir = getRecordDir(ctx, project.id, 'deadlines');
  const { records, corruptedFiles } = readRecordsInDir(dir, { logger, baseDir: ctx.dataDir });
  const openDeadlines = records.filter((d) => (d.status || 'todo') === 'todo');

  const check = detectDeadlineDuplicate(openDeadlines, { course, title, dueAt });
  if (check.decision === 'reject') {
    logger?.info('deadline_rejected_duplicate', { projectId: project.id, course, reason: check.reason });
    return {
      status: 'rejected_duplicate',
      reason: check.reason,
      message: check.message,
      matches: check.matches,
      corruptedFiles,
    };
  }

  if (check.decision === 'warn' && params.force !== true) {
    logger?.info('deadline_warning_duplicate', { projectId: project.id, course, reason: check.reason });
    return {
      status: 'warning_duplicate',
      reason: check.reason,
      message: check.message,
      matches: check.matches,
      requiresForce: true,
      corruptedFiles,
    };
  }

  const now = params.now instanceof Date ? params.now : new Date();
  const recordId = generateRecordId(localConfig.machineName, now);
  const record = {
    id: recordId,
    projectId: project.id,
    course: course || null,
    title,
    dueAt,
    status: 'todo',
    note: typeof params.note === 'string' ? params.note.trim() : '',
    ackDuplicate: params.ackDuplicate === true || params.force === true,
    createdAt: formatBeijingISO(now),
    updatedAt: formatBeijingISO(now),
    machine: localConfig.machineName,
  };

  const filePath = getRecordFilePath(ctx, project.id, 'deadlines', recordId);
  atomicWriteJson(filePath, record, { logger });

  logger?.info('deadline_added', {
    projectId: project.id,
    recordId,
    course: course || null,
    forced: params.force === true,
  });

  return {
    status: 'created',
    deadline: record,
    corruptedFiles,
  };
}

export function updateDeadline(ctx, params, { logger } = {}) {
  const workspace = loadWorkspaceConfig(ctx);
  const project = assertValidProjectId(workspace, params.projectId);
  const { config: localConfig } = loadLocalConfig(ctx, { logger });

  if (!params.id || typeof params.id !== 'string') {
    const err = new Error('更新 DDL 需要提供 id');
    err.code = 'INVALID_INPUT';
    throw err;
  }

  const filePath = getRecordFilePath(ctx, project.id, 'deadlines', params.id);
  const dir = path.dirname(filePath);
  const { records, corruptedFiles } = readRecordsInDir(dir, { logger, baseDir: ctx.dataDir });
  const existing = records.find((r) => r.id === params.id);

  if (!existing) {
    const err = new Error(`在项目 "${project.id}" 下未找到 DDL: ${params.id}`);
    err.code = 'NOT_FOUND';
    throw err;
  }

  const updated = stripInternalFields(existing);
  if (typeof params.title === 'string' && params.title.trim()) {
    updated.title = params.title.trim();
  }
  if (typeof params.dueAt === 'string' && params.dueAt.trim()) {
    if (!extractDateKey(params.dueAt)) {
      const err = new Error('dueAt 必须是有效的 ISO 日期格式');
      err.code = 'INVALID_INPUT';
      throw err;
    }
    updated.dueAt = params.dueAt.trim();
  }
  if (typeof params.course === 'string') {
    const nextCourse = normalizeCourse(params.course);
    if (project.requiresCourseForDeadline && !nextCourse) {
      const err = new Error(`项目 "${project.id}" 下的 DDL 必须保留 course 字段`);
      err.code = 'COURSE_REQUIRED';
      throw err;
    }
    updated.course = nextCourse || null;
  }
  if (typeof params.status === 'string') {
    if (!['todo', 'done', 'cancelled'].includes(params.status)) {
      const err = new Error('status 仅支持 todo / done / cancelled');
      err.code = 'INVALID_INPUT';
      throw err;
    }
    updated.status = params.status;
  }
  if (typeof params.note === 'string') {
    updated.note = params.note.trim();
  }
  if (typeof params.ackDuplicate === 'boolean') {
    updated.ackDuplicate = params.ackDuplicate;
  }
  updated.updatedAt = formatBeijingISO();
  updated.updatedByMachine = localConfig.machineName;

  atomicWriteJson(filePath, updated, { logger });
  logger?.info('deadline_updated', { projectId: project.id, recordId: updated.id, status: updated.status });

  return { status: 'updated', deadline: updated, corruptedFiles };
}

export function listDeadlines(ctx, params = {}, { logger } = {}) {
  const workspace = loadWorkspaceConfig(ctx);
  const includePrivate = params.includePrivate === true;
  const includePaused = params.includePaused === true;
  const statusFilter = params.status || 'todo';
  const courseFilter = normalizeCourse(params.course);

  let projects = workspace.projects;
  if (params.projectId) {
    const single = assertValidProjectId(workspace, params.projectId);
    if (single.isPrivate && !includePrivate) {
      return {
        blocked: true,
        isPrivate: true,
        deadlines: [],
        corruptedFiles: [],
        message: '该项目属于隐私域（isPrivate: true），请先确认后传 includePrivate: true 查看。',
      };
    }
    projects = [single];
  } else {
    if (params.domain) {
      projects = projects.filter((p) => p.domain === params.domain);
    }
    if (!includePaused) {
      projects = projects.filter((p) => p.status !== 'paused');
    }
  }

  const deadlines = [];
  const corruptedFiles = [];

  for (const project of projects) {
    if (project.isPrivate && !includePrivate) continue;
    const dir = getRecordDir(ctx, project.id, 'deadlines');
    const res = readRecordsInDir(dir, { logger, baseDir: ctx.dataDir });
    corruptedFiles.push(...res.corruptedFiles);

    for (const item of res.records) {
      const itemStatus = item.status || 'todo';
      if (statusFilter !== 'all' && itemStatus !== statusFilter) continue;
      if (courseFilter && normalizeCourse(item.course) !== courseFilter) continue;
      deadlines.push(stripInternalFields(item));
    }
  }

  deadlines.sort((a, b) => String(a.dueAt || '').localeCompare(String(b.dueAt || '')));
  return { blocked: false, deadlines, corruptedFiles };
}

/**
 * 扫描存量未完成 DDL 中的疑似重名/包含关系（供主页提醒与小窗调整 ackDuplicate 布尔值）。
 * 当组内所有条目都已标记 ackDuplicate === true 时不再重复提醒。
 */
export function findSuspectedDeadlineDuplicates(deadlines) {
  const openList = (deadlines || []).filter((d) => (d.status || 'todo') === 'todo');
  const groupsByScope = new Map();

  for (const d of openList) {
    const scopeKey = `${d.projectId}::${normalizeCourse(d.course)}`;
    if (!groupsByScope.has(scopeKey)) groupsByScope.set(scopeKey, []);
    groupsByScope.get(scopeKey).push(d);
  }

  const conflicts = [];
  for (const [scopeKey, list] of groupsByScope.entries()) {
    if (list.length < 2) continue;
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const a = list[i];
        const b = list[j];
        if (a.ackDuplicate === true && b.ackDuplicate === true) continue;
        const nA = normalizeTitle(a.title);
        const nB = normalizeTitle(b.title);
        if (!nA || !nB) continue;
        const exact = nA === nB;
        const contained = !exact && titlesContainEachOther(nA, nB);
        if (exact || contained) {
          conflicts.push({
            scopeKey,
            reason: exact ? 'same_title' : 'similar_title',
            items: [a, b],
          });
        }
      }
    }
  }
  return conflicts;
}

export function addInboxItem(ctx, params, { logger } = {}) {
  const workspace = loadWorkspaceConfig(ctx);
  const bucketId = params.projectId || UNSORTED_BUCKET;
  const project = assertValidProjectId(workspace, bucketId, { allowUnsorted: true });
  const { config: localConfig } = loadLocalConfig(ctx, { logger });

  const text = typeof params.text === 'string' ? params.text.trim() : '';
  if (!text) {
    const err = new Error('想法内容 text 不能为空');
    err.code = 'INVALID_INPUT';
    throw err;
  }

  const dir = getRecordDir(ctx, project.id, 'inbox');
  const { records, corruptedFiles } = readRecordsInDir(dir, { logger, baseDir: ctx.dataDir });
  const normText = normalizeTitle(text);
  const duplicate = records.find(
    (item) => (item.status || 'open') === 'open' && normalizeTitle(item.text) === normText,
  );

  if (duplicate) {
    logger?.info('inbox_rejected_duplicate', { projectId: project.id, existingId: duplicate.id });
    return {
      status: 'rejected_duplicate',
      message: '已存在相同内容的未处理想法，已跳过重复录入。',
      existing: stripInternalFields(duplicate),
      corruptedFiles,
    };
  }

  const now = params.now instanceof Date ? params.now : new Date();
  const recordId = generateRecordId(localConfig.machineName, now);
  const tags = Array.isArray(params.tags)
    ? params.tags.map((t) => (typeof t === 'string' ? t.trim() : '')).filter(Boolean)
    : [];

  const record = {
    id: recordId,
    projectId: project.id,
    text,
    tags,
    status: 'open',
    createdAt: formatBeijingISO(now),
    updatedAt: formatBeijingISO(now),
    machine: localConfig.machineName,
  };

  const filePath = getRecordFilePath(ctx, project.id, 'inbox', recordId);
  atomicWriteJson(filePath, record, { logger });

  logger?.info('inbox_added', { projectId: project.id, recordId, textLength: text.length });
  return { status: 'created', item: record, corruptedFiles };
}

export function updateInboxItem(ctx, params, { logger } = {}) {
  const workspace = loadWorkspaceConfig(ctx);
  const bucketId = params.projectId || UNSORTED_BUCKET;
  const sourceProject = assertValidProjectId(workspace, bucketId, { allowUnsorted: true });
  const { config: localConfig } = loadLocalConfig(ctx, { logger });

  if (!params.id || typeof params.id !== 'string') {
    const err = new Error('更新想法需要提供 id');
    err.code = 'INVALID_INPUT';
    throw err;
  }

  const srcPath = getRecordFilePath(ctx, sourceProject.id, 'inbox', params.id);
  const { records, corruptedFiles } = readRecordsInDir(path.dirname(srcPath), { logger, baseDir: ctx.dataDir });
  const existing = records.find((r) => r.id === params.id);
  if (!existing) {
    const err = new Error(`在 "${sourceProject.id}" 下未找到想法: ${params.id}`);
    err.code = 'NOT_FOUND';
    throw err;
  }

  const updated = stripInternalFields(existing);
  if (typeof params.text === 'string' && params.text.trim()) {
    updated.text = params.text.trim();
  }
  if (Array.isArray(params.tags)) {
    updated.tags = params.tags.map((t) => (typeof t === 'string' ? t.trim() : '')).filter(Boolean);
  }
  if (typeof params.status === 'string') {
    if (!['open', 'promoted', 'archived'].includes(params.status)) {
      const err = new Error('status 仅支持 open / promoted / archived');
      err.code = 'INVALID_INPUT';
      throw err;
    }
    updated.status = params.status;
  }
  updated.updatedAt = formatBeijingISO();
  updated.updatedByMachine = localConfig.machineName;

  if (params.targetProjectId && params.targetProjectId !== sourceProject.id) {
    const targetProject = assertValidProjectId(workspace, params.targetProjectId, { allowUnsorted: true });
    updated.projectId = targetProject.id;
    const destPath = getRecordFilePath(ctx, targetProject.id, 'inbox', updated.id);
    moveRecordJson(srcPath, destPath, updated, { logger });
    logger?.info('inbox_moved', { from: sourceProject.id, to: targetProject.id, recordId: updated.id });
    return { status: 'moved', item: updated, corruptedFiles };
  }

  atomicWriteJson(srcPath, updated, { logger });
  logger?.info('inbox_updated', { projectId: sourceProject.id, recordId: updated.id, status: updated.status });
  return { status: 'updated', item: updated, corruptedFiles };
}

export function listInboxItems(ctx, params = {}, { logger } = {}) {
  const workspace = loadWorkspaceConfig(ctx);
  const includePrivate = params.includePrivate === true;
  const statusFilter = params.status || 'open';

  const buckets = [];
  if (params.projectId) {
    const single = assertValidProjectId(workspace, params.projectId, { allowUnsorted: true });
    if (single.isPrivate && !includePrivate) {
      return {
        blocked: true,
        isPrivate: true,
        items: [],
        corruptedFiles: [],
        message: '该项目属于隐私域（isPrivate: true），请先确认后传 includePrivate: true 查看。',
      };
    }
    buckets.push(single);
  } else {
    buckets.push({ id: UNSORTED_BUCKET, isPrivate: false });
    for (const p of workspace.projects) {
      if (params.domain && p.domain !== params.domain) continue;
      if (p.isPrivate && !includePrivate) continue;
      buckets.push(p);
    }
  }

  const items = [];
  const corruptedFiles = [];

  for (const bucket of buckets) {
    const dir = getRecordDir(ctx, bucket.id, 'inbox');
    const res = readRecordsInDir(dir, { logger, baseDir: ctx.dataDir });
    corruptedFiles.push(...res.corruptedFiles);
    for (const item of res.records) {
      const itemStatus = item.status || 'open';
      if (statusFilter !== 'all' && itemStatus !== statusFilter) continue;
      items.push(stripInternalFields(item));
    }
  }

  items.sort((a, b) => {
    const msA = a.createdAt ? Date.parse(a.createdAt) : 0;
    const msB = b.createdAt ? Date.parse(b.createdAt) : 0;
    if (msA !== msB) return msB - msA;
    return String(b.id || '').localeCompare(String(a.id || ''));
  });
  return { blocked: false, items, corruptedFiles };
}
