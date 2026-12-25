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
import {
  assertEnum,
  assertNonEmptyString,
  assertOptionalString,
  assertPlainObject,
  assertStringArray,
  createValidationError,
  LIMITS,
  parseStrictDueAt,
} from './validator.js';

const DEADLINE_STATUS_VALUES = ['todo', 'done', 'cancelled'];
const DEADLINE_LIST_STATUS_VALUES = ['todo', 'done', 'cancelled', 'all'];
const INBOX_STATUS_VALUES = ['open', 'promoted', 'archived'];
const INBOX_LIST_STATUS_VALUES = ['open', 'promoted', 'archived', 'all'];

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

function validateCourseField(rawCourse) {
  if (rawCourse === undefined || rawCourse === null) return '';
  if (typeof rawCourse !== 'string') {
    throw createValidationError('course 必须是字符串');
  }
  if (/[\\/\x00-\x1f]/.test(rawCourse)) {
    throw createValidationError('course 包含非法控制字符或路径分隔符');
  }
  const normalized = normalizeCourse(rawCourse);
  if (normalized.length > LIMITS.DEADLINE_COURSE_MAX) {
    throw createValidationError(`course 长度超出限制（最多 ${LIMITS.DEADLINE_COURSE_MAX} 字符）`);
  }
  return normalized;
}

export function extractDateKey(dueAt) {
  const parsed = parseStrictDueAt(dueAt);
  return parsed ? parsed.dateKey : null;
}

export function compareDueAtAsc(dueA, dueB) {
  const pA = parseStrictDueAt(dueA);
  const pB = parseStrictDueAt(dueB);
  if (pA && pB && pA.sortMs !== pB.sortMs) {
    return pA.sortMs - pB.sortMs;
  }
  return String(dueA || '').localeCompare(String(dueB || ''));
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
  assertPlainObject(params, '新增 DDL 参数');
  const workspace = loadWorkspaceConfig(ctx);
  const project = assertValidProjectId(workspace, params.projectId);
  const { config: localConfig } = loadLocalConfig(ctx, { logger });

  const title = assertNonEmptyString(params.title, 'title', LIMITS.DEADLINE_TITLE_MAX);
  const parsedDue = parseStrictDueAt(params.dueAt);
  if (!parsedDue) {
    throw createValidationError('dueAt 必须是真实有效的公历 ISO 日期格式（如 2026-12-28 或 2026-12-28T23:59:00+08:00）');
  }
  const dueAt = parsedDue.normalized;

  const course = validateCourseField(params.course);
  if (project.requiresCourseForDeadline && !course) {
    throw createValidationError(`项目 "${project.id}" 下的 DDL 必须填写 course 字段（例如 CS101）`, 'COURSE_REQUIRED');
  }

  const note = assertOptionalString(params.note, 'note', LIMITS.DEADLINE_NOTE_MAX) ?? '';
  if (params.force !== undefined && typeof params.force !== 'boolean') {
    throw createValidationError('force 必须是布尔值');
  }
  if (params.ackDuplicate !== undefined && typeof params.ackDuplicate !== 'boolean') {
    throw createValidationError('ackDuplicate 必须是布尔值');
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
    note,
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
  assertPlainObject(params, '更新 DDL 参数');
  const workspace = loadWorkspaceConfig(ctx);
  const project = assertValidProjectId(workspace, params.projectId);
  const { config: localConfig } = loadLocalConfig(ctx, { logger });

  const id = assertNonEmptyString(params.id, 'id', 120);

  const filePath = getRecordFilePath(ctx, project.id, 'deadlines', id);
  const dir = path.dirname(filePath);
  const { records, corruptedFiles } = readRecordsInDir(dir, { logger, baseDir: ctx.dataDir });
  const existing = records.find((r) => r.id === id);

  if (!existing) {
    const err = new Error(`在项目 "${project.id}" 下未找到 DDL: ${id}`);
    err.code = 'NOT_FOUND';
    throw err;
  }

  const updated = stripInternalFields(existing);
  if (params.title !== undefined) {
    updated.title = assertNonEmptyString(params.title, 'title', LIMITS.DEADLINE_TITLE_MAX);
  }
  if (params.dueAt !== undefined) {
    const parsedDue = parseStrictDueAt(params.dueAt);
    if (!parsedDue) {
      throw createValidationError('dueAt 必须是真实有效的公历 ISO 日期格式');
    }
    updated.dueAt = parsedDue.normalized;
  }
  if (params.course !== undefined) {
    const nextCourse = validateCourseField(params.course);
    if (project.requiresCourseForDeadline && !nextCourse) {
      throw createValidationError(`项目 "${project.id}" 下的 DDL 必须保留 course 字段`, 'COURSE_REQUIRED');
    }
    updated.course = nextCourse || null;
  }
  if (params.status !== undefined) {
    assertEnum(params.status, 'status', DEADLINE_STATUS_VALUES);
    updated.status = params.status;
  }
  if (params.note !== undefined) {
    updated.note = assertOptionalString(params.note, 'note', LIMITS.DEADLINE_NOTE_MAX) ?? '';
  }
  if (params.ackDuplicate !== undefined) {
    if (typeof params.ackDuplicate !== 'boolean') {
      throw createValidationError('ackDuplicate 必须是布尔值');
    }
    updated.ackDuplicate = params.ackDuplicate;
  }

  // 更新不变量检查：禁止将待办 DDL 改名或改期为与同范围另一条待办 DDL 同名同日
  if ((updated.status || 'todo') === 'todo') {
    const peerOpen = records.filter((r) => r.id !== id && (r.status || 'todo') === 'todo');
    const dupCheck = detectDeadlineDuplicate(peerOpen, {
      course: updated.course,
      title: updated.title,
      dueAt: updated.dueAt,
    });
    if (dupCheck.decision === 'reject') {
      throw createValidationError(
        '更新后与同范围另一条未完成 DDL 同名且同截止日期冲突',
        'DUPLICATE_DEADLINE',
      );
    }
  }

  updated.updatedAt = formatBeijingISO();
  updated.updatedByMachine = localConfig.machineName;

  atomicWriteJson(filePath, updated, { logger });
  logger?.info('deadline_updated', { projectId: project.id, recordId: updated.id, status: updated.status });

  return { status: 'updated', deadline: updated, corruptedFiles };
}

export function listDeadlines(ctx, params = {}, { logger } = {}) {
  assertPlainObject(params, '查询 DDL 参数');
  const workspace = loadWorkspaceConfig(ctx);
  const includePrivate = params.includePrivate === true;
  const includePaused = params.includePaused === true;
  const statusFilter = params.status || 'todo';
  assertEnum(statusFilter, 'status', DEADLINE_LIST_STATUS_VALUES);

  const domainIds = workspace.domains.map((d) => d.id);
  if (params.domain !== undefined && params.domain !== '') {
    assertEnum(params.domain, 'domain', domainIds);
  }

  const courseFilter = validateCourseField(params.course);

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

  deadlines.sort((a, b) => compareDueAtAsc(a.dueAt, b.dueAt));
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
  assertPlainObject(params, '新增 Inbox 参数');
  const workspace = loadWorkspaceConfig(ctx);
  const bucketId = params.projectId || UNSORTED_BUCKET;
  const project = assertValidProjectId(workspace, bucketId, { allowUnsorted: true });
  const { config: localConfig } = loadLocalConfig(ctx, { logger });

  const text = assertNonEmptyString(params.text, 'text', LIMITS.INBOX_TEXT_MAX);
  const tags = assertStringArray(params.tags, 'tags', {
    maxItems: LIMITS.INBOX_TAGS_MAX_ITEMS,
    maxItemLen: LIMITS.INBOX_TAG_MAX_LEN,
  }) ?? [];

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
  assertPlainObject(params, '更新 Inbox 参数');
  const workspace = loadWorkspaceConfig(ctx);
  const bucketId = params.projectId || UNSORTED_BUCKET;
  const sourceProject = assertValidProjectId(workspace, bucketId, { allowUnsorted: true });
  const { config: localConfig } = loadLocalConfig(ctx, { logger });

  const id = assertNonEmptyString(params.id, 'id', 120);

  const srcPath = getRecordFilePath(ctx, sourceProject.id, 'inbox', id);
  const { records, corruptedFiles } = readRecordsInDir(path.dirname(srcPath), { logger, baseDir: ctx.dataDir });
  const existing = records.find((r) => r.id === id);
  if (!existing) {
    const err = new Error(`在 "${sourceProject.id}" 下未找到想法: ${id}`);
    err.code = 'NOT_FOUND';
    throw err;
  }

  const updated = stripInternalFields(existing);
  if (params.text !== undefined) {
    updated.text = assertNonEmptyString(params.text, 'text', LIMITS.INBOX_TEXT_MAX);
  }
  if (params.tags !== undefined) {
    updated.tags = assertStringArray(params.tags, 'tags', {
      maxItems: LIMITS.INBOX_TAGS_MAX_ITEMS,
      maxItemLen: LIMITS.INBOX_TAG_MAX_LEN,
    });
  }
  if (params.status !== undefined) {
    assertEnum(params.status, 'status', INBOX_STATUS_VALUES);
    updated.status = params.status;
  }
  updated.updatedAt = formatBeijingISO();
  updated.updatedByMachine = localConfig.machineName;

  if (params.targetProjectId && params.targetProjectId !== sourceProject.id) {
    const targetProject = assertValidProjectId(workspace, params.targetProjectId, { allowUnsorted: true });
    if ((updated.status || 'open') === 'open') {
      const targetDir = getRecordDir(ctx, targetProject.id, 'inbox');
      const targetRes = readRecordsInDir(targetDir, { logger, baseDir: ctx.dataDir });
      const normUpdated = normalizeTitle(updated.text);
      const targetDup = targetRes.records.find(
        (r) => r.id !== id && (r.status || 'open') === 'open' && normalizeTitle(r.text) === normUpdated,
      );
      if (targetDup) {
        throw createValidationError('目标项目下已存在相同内容的未处理想法', 'DUPLICATE_INBOX');
      }
    }
    updated.projectId = targetProject.id;
    const destPath = getRecordFilePath(ctx, targetProject.id, 'inbox', updated.id);
    moveRecordJson(srcPath, destPath, updated, { logger });
    logger?.info('inbox_moved', { from: sourceProject.id, to: targetProject.id, recordId: updated.id });
    return { status: 'moved', item: updated, corruptedFiles };
  }

  if ((updated.status || 'open') === 'open' && params.text !== undefined) {
    const normUpdated = normalizeTitle(updated.text);
    const peerDup = records.find(
      (r) => r.id !== id && (r.status || 'open') === 'open' && normalizeTitle(r.text) === normUpdated,
    );
    if (peerDup) {
      throw createValidationError('当前分类下已存在相同内容的未处理想法', 'DUPLICATE_INBOX');
    }
  }

  atomicWriteJson(srcPath, updated, { logger });
  logger?.info('inbox_updated', { projectId: sourceProject.id, recordId: updated.id, status: updated.status });
  return { status: 'updated', item: updated, corruptedFiles };
}

export function listInboxItems(ctx, params = {}, { logger } = {}) {
  assertPlainObject(params, '查询 Inbox 参数');
  const workspace = loadWorkspaceConfig(ctx);
  const includePrivate = params.includePrivate === true;
  const statusFilter = params.status || 'open';
  assertEnum(statusFilter, 'status', INBOX_LIST_STATUS_VALUES);

  const domainIds = workspace.domains.map((d) => d.id);
  if (params.domain !== undefined && params.domain !== '') {
    assertEnum(params.domain, 'domain', domainIds);
  }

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
