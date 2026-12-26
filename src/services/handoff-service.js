import {
  assertValidProjectId,
  loadLocalConfig,
  loadWorkspaceConfig,
  resolveRepoPath,
  UNSORTED_BUCKET,
} from './config.js';
import { getAllNotaDataGitStatus, getRepoHeadShort } from './git-meta.js';
import { compareDueAtAsc } from './record-service.js';
import {
  atomicWriteJson,
  generateRecordId,
  getRecordDir,
  getRecordFilePath,
  readRecordsInDir,
  stripInternalFields,
} from './store.js';
import { formatBeijingISO } from './time.js';
import {
  assertBoundedInteger,
  assertEnum,
  assertNonEmptyString,
  assertPlainObject,
  assertStringArray,
  LIMITS,
} from './validator.js';

const HANDOFF_IDEMPOTENCY_WINDOW_MS = 60 * 1000;

function sortNewestFirst(records) {
  return [...records].sort((a, b) => {
    const msA = a.createdAt ? Date.parse(a.createdAt) : Number.NaN;
    const msB = b.createdAt ? Date.parse(b.createdAt) : Number.NaN;
    if (!Number.isNaN(msA) && !Number.isNaN(msB) && msA !== msB) {
      return msB - msA;
    }
    const tA = a.createdAt || '';
    const tB = b.createdAt || '';
    if (tA !== tB) return tB.localeCompare(tA);
    return (b.id || '').localeCompare(a.id || '');
  });
}

function makeHeadline(summary, maxLen = 40) {
  const firstLine = String(summary || '').split(/\r?\n/)[0].trim();
  if (firstLine.length <= maxLen) return firstLine;
  return `${firstLine.slice(0, maxLen - 1)}…`;
}

export function saveHandoff(ctx, params, { logger } = {}) {
  assertPlainObject(params, '保存交接参数');
  const workspace = loadWorkspaceConfig(ctx);
  const project = assertValidProjectId(workspace, params.projectId);
  const { config: localConfig } = loadLocalConfig(ctx, { logger });

  const summary = assertNonEmptyString(params.summary, 'summary', LIMITS.HANDOFF_SUMMARY_MAX);
  const decisions = assertStringArray(params.decisions, 'decisions', {
    maxItems: LIMITS.HANDOFF_LIST_MAX_ITEMS,
    maxItemLen: LIMITS.HANDOFF_ITEM_MAX_LEN,
  }) ?? [];
  const nextSteps = assertStringArray(params.nextSteps, 'nextSteps', {
    maxItems: LIMITS.HANDOFF_LIST_MAX_ITEMS,
    maxItemLen: LIMITS.HANDOFF_ITEM_MAX_LEN,
  }) ?? [];
  const keyFiles = assertStringArray(params.keyFiles, 'keyFiles', {
    maxItems: LIMITS.HANDOFF_LIST_MAX_ITEMS,
    maxItemLen: LIMITS.HANDOFF_ITEM_MAX_LEN,
  }) ?? [];
  const now = params.now instanceof Date ? params.now : new Date();

  const dir = getRecordDir(ctx, project.id, 'handoffs');
  const { records, corruptedFiles } = readRecordsInDir(dir, { logger, baseDir: ctx.dataDir });
  const sorted = sortNewestFirst(records);
  const latest = sorted[0];

  // 60 秒内同项目、同摘要与同下一步的重复调用直接幂等返回，避免 Agent 重试产生重复文件
  if (latest && latest.createdAt) {
    const ageMs = now.getTime() - Date.parse(latest.createdAt);
    const sameContent = latest.summary === summary
      && JSON.stringify(latest.nextSteps || []) === JSON.stringify(nextSteps)
      && JSON.stringify(latest.decisions || []) === JSON.stringify(decisions);
    if (ageMs >= 0 && ageMs <= HANDOFF_IDEMPOTENCY_WINDOW_MS && sameContent) {
      logger?.info('handoff_deduplicated', { projectId: project.id, recordId: latest.id });
      return {
        deduplicated: true,
        handoff: stripInternalFields(latest),
        corruptedFiles,
      };
    }
  }

  const recordId = generateRecordId(localConfig.machineName, now);
  const repoPath = resolveRepoPath(ctx, project, localConfig);
  const gitHead = getRepoHeadShort(repoPath);

  const record = {
    id: recordId,
    projectId: project.id,
    summary,
    decisions,
    nextSteps,
    keyFiles,
    createdAt: formatBeijingISO(now),
    machine: localConfig.machineName,
    gitHead,
  };

  const filePath = getRecordFilePath(ctx, project.id, 'handoffs', recordId);
  atomicWriteJson(filePath, record, { logger });

  logger?.info('handoff_saved', {
    projectId: project.id,
    recordId,
    summaryLength: summary.length,
    decisionsCount: decisions.length,
    nextStepsCount: nextSteps.length,
    gitHead,
  });

  return {
    deduplicated: false,
    handoff: record,
    corruptedFiles,
  };
}

export function getHandoff(ctx, params, { logger } = {}) {
  assertPlainObject(params, '读取交接参数');
  const workspace = loadWorkspaceConfig(ctx);
  const project = assertValidProjectId(workspace, params.projectId);
  const allowPrivate = params.allowPrivate === true;

  let historyLimit = 0;
  if (params.historyLimit !== undefined) {
    historyLimit = Math.min(
      assertBoundedInteger(params.historyLimit, 'historyLimit', { min: 0, max: 50 }),
      20,
    );
  }

  if (project.isPrivate && !allowPrivate) {
    logger?.info('handoff_private_blocked', { projectId: project.id });
    return {
      blocked: true,
      isPrivate: true,
      projectId: project.id,
      projectName: project.name,
      message: '该项目属于隐私域（isPrivate: true）。请先向用户确认当前会话已进入该隐私任务，再传 allowPrivate: true 展开交接详情。',
    };
  }

  const dir = getRecordDir(ctx, project.id, 'handoffs');
  const { records, corruptedFiles } = readRecordsInDir(dir, { logger, baseDir: ctx.dataDir });
  const sorted = sortNewestFirst(records).map(stripInternalFields);

  logger?.info('handoff_read', {
    projectId: project.id,
    totalCount: sorted.length,
    isPrivate: Boolean(project.isPrivate),
  });

  return {
    blocked: false,
    project: {
      id: project.id,
      name: project.name,
      domain: project.domain,
      status: project.status,
      isPrivate: Boolean(project.isPrivate),
      relativePath: project.relativePath || null,
      docs: project.docs || [],
    },
    latest: sorted[0] || null,
    history: historyLimit > 0 ? sorted.slice(1, 1 + historyLimit) : [],
    totalCount: sorted.length,
    corruptedFiles,
  };
}

export function getOverview(ctx, params = {}, { logger } = {}) {
  assertPlainObject(params, '总览参数');
  const workspace = loadWorkspaceConfig(ctx);
  const includePrivate = params.includePrivate === true;
  const includePaused = params.includePaused === true;
  const domainFilter = typeof params.domain === 'string' && params.domain.trim()
    ? params.domain.trim()
    : null;

  if (domainFilter) {
    assertEnum(domainFilter, 'domain', workspace.domains.map((d) => d.id));
  }

  const corruptedFiles = [];
  const projectSummaries = [];
  const pausedProjects = [];
  const upcomingDeadlines = [];

  const targetProjects = domainFilter
    ? workspace.projects.filter((p) => p.domain === domainFilter)
    : workspace.projects;

  for (const project of targetProjects) {
    const isPaused = project.status === 'paused';
    if (isPaused) {
      pausedProjects.push({ id: project.id, name: project.name, domain: project.domain });
      if (!includePaused) {
        continue;
      }
    }

    const handoffRes = readRecordsInDir(getRecordDir(ctx, project.id, 'handoffs'), { logger, baseDir: ctx.dataDir });
    const deadlineRes = readRecordsInDir(getRecordDir(ctx, project.id, 'deadlines'), { logger, baseDir: ctx.dataDir });
    const inboxRes = readRecordsInDir(getRecordDir(ctx, project.id, 'inbox'), { logger, baseDir: ctx.dataDir });

    corruptedFiles.push(...handoffRes.corruptedFiles, ...deadlineRes.corruptedFiles, ...inboxRes.corruptedFiles);

    const latestHandoff = sortNewestFirst(handoffRes.records)[0] || null;
    const openDeadlines = deadlineRes.records.filter((d) => (d.status || 'todo') === 'todo');
    const openInbox = inboxRes.records.filter((i) => (i.status || 'open') === 'open');

    const redacted = Boolean(project.isPrivate) && !includePrivate;

    if (redacted) {
      projectSummaries.push({
        id: project.id,
        name: project.name,
        domain: project.domain,
        status: project.status,
        isPrivate: true,
        privateRedacted: true,
        lastHandoffAt: latestHandoff?.createdAt || null,
        openDeadlines: openDeadlines.length,
        openInbox: openInbox.length,
      });
    } else {
      projectSummaries.push({
        id: project.id,
        name: project.name,
        domain: project.domain,
        status: project.status,
        isPrivate: Boolean(project.isPrivate),
        privateRedacted: false,
        lastHandoffAt: latestHandoff?.createdAt || null,
        lastMachine: latestHandoff?.machine || null,
        latestHeadline: latestHandoff ? makeHeadline(latestHandoff.summary) : null,
        nextStepsCount: Array.isArray(latestHandoff?.nextSteps) ? latestHandoff.nextSteps.length : 0,
        openDeadlines: openDeadlines.length,
        openInbox: openInbox.length,
      });

      if (!isPaused) {
        for (const dl of openDeadlines) {
          upcomingDeadlines.push({
            id: dl.id,
            projectId: project.id,
            course: dl.course || null,
            title: dl.title,
            dueAt: dl.dueAt,
          });
        }
      }
    }
  }

  const unsortedRes = readRecordsInDir(getRecordDir(ctx, UNSORTED_BUCKET, 'inbox'), { logger, baseDir: ctx.dataDir });
  corruptedFiles.push(...unsortedRes.corruptedFiles);
  const unsortedOpenCount = unsortedRes.records.filter((i) => (i.status || 'open') === 'open').length;

  upcomingDeadlines.sort((a, b) => compareDueAtAsc(a.dueAt, b.dueAt));

  const allnotaDataStatus = getAllNotaDataGitStatus(ctx);

  logger?.info('overview_generated', {
    domain: domainFilter || 'all',
    includePrivate,
    projectsCount: projectSummaries.length,
    corruptedCount: corruptedFiles.length,
  });

  return {
    includePrivate,
    includePaused,
    domain: domainFilter,
    projects: projectSummaries,
    pausedProjects,
    upcomingDeadlines: upcomingDeadlines.slice(0, 10),
    unsortedInboxCount: unsortedOpenCount,
    allnotaDataStatus,
    corruptedFiles,
  };
}
