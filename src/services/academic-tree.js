import fs from 'node:fs';
import path from 'node:path';
import { loadLocalConfig } from './config.js';
import { normalizeCourse } from './record-service.js';
import { resolveAndValidateAllowedPath } from './security.js';
import { atomicWriteJson } from './store.js';
import { formatBeijingISO } from './time.js';
import {
  assertNonEmptyString,
  assertOptionalString,
  assertPlainObject,
  createValidationError,
  LIMITS,
} from './validator.js';

const TERM_ORDER = {
  fall: 1,
  autumn: 1,
  winter: 2,
  spring: 3,
  summer: 4,
};

const DEFAULT_IGNORED_PATTERNS = [
  '^tmp',
  '^_pdf_utf8$',
  '^__pycache__$',
  '^node_modules$',
  '^\\.git$',
];

const MAX_IGNORE_PATTERN_LEN = 120;

/**
 * 解析学年学期目录名用于倒序排列（最新学期排最前）。
 * 例：2627Fall > 2526Spring > 2526Fall
 */
export function parseSemesterRank(name) {
  const match = String(name).match(/^(\d{4})\s*([A-Za-z]+)$/);
  if (!match) return -1;
  const yearCode = Number.parseInt(match[1], 10);
  const termKey = match[2].toLowerCase();
  const termRank = TERM_ORDER[termKey] || 0;
  return yearCode * 10 + termRank;
}

export function sortSemestersDesc(names) {
  return [...names].sort((a, b) => {
    const rA = parseSemesterRank(a);
    const rB = parseSemesterRank(b);
    if (rA !== rB) return rB - rA;
    return b.localeCompare(a);
  });
}

export function loadAcademicMeta(ctx) {
  if (!fs.existsSync(ctx.academicMetaPath)) {
    return { schemaVersion: 1, ignoredDirPatterns: DEFAULT_IGNORED_PATTERNS, courses: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(ctx.academicMetaPath, 'utf8'));
    return {
      schemaVersion: parsed.schemaVersion || 1,
      ignoredDirPatterns: Array.isArray(parsed.ignoredDirPatterns) && parsed.ignoredDirPatterns.length > 0
        ? parsed.ignoredDirPatterns
        : DEFAULT_IGNORED_PATTERNS,
      courses: parsed.courses && typeof parsed.courses === 'object' && !Array.isArray(parsed.courses)
        ? parsed.courses
        : {},
    };
  } catch {
    return { schemaVersion: 1, ignoredDirPatterns: DEFAULT_IGNORED_PATTERNS, courses: {} };
  }
}

function compileIgnoreMatchers(patterns) {
  return patterns.map((p) => {
    if (typeof p !== 'string' || !p || p.length > MAX_IGNORE_PATTERN_LEN) return null;
    try {
      return new RegExp(p, 'i');
    } catch {
      return null;
    }
  }).filter(Boolean);
}

function isHiddenDirName(name, matchers) {
  if (name.startsWith('.')) return true;
  return matchers.some((re) => re.test(name));
}

function assertSafeSegment(seg, label) {
  if (typeof seg !== 'string' || !seg.trim() || seg.includes('\0') || seg.includes('..') || /[\\/]/.test(seg)) {
    const err = new Error(`非法的 ${label} 名称: ${seg}`);
    err.code = 'INVALID_PATH';
    throw err;
  }
  return seg.trim();
}

function validateCourseLinkUrl(rawUrl) {
  const urlStr = assertNonEmptyString(rawUrl, 'links[].url', LIMITS.COURSE_LINK_URL_MAX);
  if (!/^https?:\/\/\S+$/i.test(urlStr)) {
    throw createValidationError(`课程外链必须以 http:// 或 https:// 开头且不含空白字符: ${urlStr}`);
  }
  let parsed;
  try {
    parsed = new URL(urlStr);
  } catch {
    throw createValidationError(`无效的课程外链 URL: ${urlStr}`);
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
    throw createValidationError(`无效的课程外链协议或主机名: ${urlStr}`);
  }
  return urlStr;
}

/**
 * 第一层懒加载：列出所有学期，并仅展开当前选中学期下的课程与一级模块胶囊。
 */
export function getAcademicOverview(ctx, { semester, showHidden = false } = {}, { logger } = {}) {
  if (semester !== undefined && semester !== '') {
    assertSafeSegment(semester, 'semester');
  }

  const { config: localConfig } = loadLocalConfig(ctx, { logger });
  const academicRoot = localConfig.academicRoot;

  if (!academicRoot) {
    return {
      available: false,
      reason: 'unconfigured',
      academicRoot: '',
      message: '尚未在 machine.local.json 配置 academicRoot（学习资料目录）',
      semesters: [],
      activeSemester: null,
      courses: [],
    };
  }

  if (!fs.existsSync(academicRoot)) {
    logger?.warn('academic_root_not_found', { academicRoot });
    return {
      available: false,
      reason: 'not_found',
      academicRoot,
      message: `学习资料目录不存在或尚未挂载：${academicRoot}`,
      semesters: [],
      activeSemester: null,
      courses: [],
    };
  }

  let rootStat;
  try {
    rootStat = fs.statSync(academicRoot);
  } catch {
    rootStat = null;
  }
  if (!rootStat || !rootStat.isDirectory()) {
    logger?.warn('academic_root_not_directory', { academicRoot });
    return {
      available: false,
      reason: 'not_directory',
      academicRoot,
      message: `配置的 academicRoot 不是有效文件夹：${academicRoot}`,
      semesters: [],
      activeSemester: null,
      courses: [],
    };
  }

  const meta = loadAcademicMeta(ctx);
  const ignoreMatchers = compileIgnoreMatchers(meta.ignoredDirPatterns);

  const rawSemesters = fs.readdirSync(academicRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !isHiddenDirName(d.name, ignoreMatchers))
    .map((d) => d.name);

  const semesters = sortSemestersDesc(rawSemesters);
  if (semesters.length === 0) {
    return {
      available: true,
      academicRoot,
      semesters: [],
      activeSemester: null,
      courses: [],
    };
  }

  const activeSemester = semester && semesters.includes(semester) ? semester : semesters[0];
  const semPath = resolveAndValidateAllowedPath(path.join(academicRoot, activeSemester), {
    workspaceRoot: ctx.workspaceRoot,
    academicRoot,
    logger,
  });

  const courseDirs = fs.readdirSync(semPath, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => d.name)
    .sort((a, b) => a.localeCompare(b));

  const courses = courseDirs.map((courseDirName) => {
    const courseFullPath = path.join(semPath, courseDirName);
    let subEntries = [];
    try {
      subEntries = fs.readdirSync(courseFullPath, { withFileTypes: true });
    } catch {
      subEntries = [];
    }

    const modules = [];
    let hiddenModuleCount = 0;
    let rootFileCount = 0;

    for (const entry of subEntries) {
      if (entry.isDirectory()) {
        const hidden = isHiddenDirName(entry.name, ignoreMatchers);
        if (hidden && !showHidden) {
          hiddenModuleCount += 1;
          continue;
        }
        modules.push({ name: entry.name, hidden });
      } else if (entry.isFile()) {
        rootFileCount += 1;
      }
    }

    modules.sort((a, b) => a.name.localeCompare(b.name));
    const normCode = normalizeCourse(courseDirName);
    const savedMeta = meta.courses[normCode] || { links: [], note: '' };

    const safeLinks = Array.isArray(savedMeta.links)
      ? savedMeta.links.filter(
        (item) => item && typeof item === 'object' && typeof item.url === 'string' && /^https?:\/\/\S+$/i.test(item.url.trim()),
      ).map((item) => ({
        label: typeof item.label === 'string' && item.label.trim() ? item.label.trim() : '链接',
        url: item.url.trim(),
      }))
      : [];

    return {
      name: courseDirName,
      code: normCode,
      fullPath: courseFullPath,
      modules,
      hiddenModuleCount,
      rootFileCount,
      links: safeLinks,
      note: typeof savedMeta.note === 'string' ? savedMeta.note : '',
    };
  });

  return {
    available: true,
    academicRoot,
    semesters,
    activeSemester,
    showHidden: Boolean(showHidden),
    courses,
  };
}

/**
 * 第二层按需懒加载：仅当用户点击某门课下的具体模块胶囊（或子文件夹）时才读取该层文件列表。
 */
export function listAcademicDirectory(ctx, {
  semester,
  course,
  subPath = '',
  showHidden = false,
} = {}, { logger } = {}) {
  const { config: localConfig } = loadLocalConfig(ctx, { logger });
  const academicRoot = localConfig.academicRoot;
  if (!academicRoot || !fs.existsSync(academicRoot) || !fs.statSync(academicRoot).isDirectory()) {
    const err = new Error('学习资料目录未配置或不是有效文件夹');
    err.code = 'ACADEMIC_UNAVAILABLE';
    throw err;
  }

  const safeSemester = assertSafeSegment(semester, 'semester');
  const safeCourse = assertSafeSegment(course, 'course');
  if (typeof subPath !== 'string' || subPath.includes('\0')) {
    const err = new Error('非法的 subPath 参数');
    err.code = 'INVALID_PATH';
    throw err;
  }
  const cleanSub = subPath.replace(/^[/\\]+|[/\\]+$/g, '');
  if (cleanSub.split(/[\\/]+/).some((part) => part === '..')) {
    const err = new Error('禁止使用 .. 越界访问上级目录');
    err.code = 'PATH_FORBIDDEN';
    throw err;
  }

  const targetDir = resolveAndValidateAllowedPath(
    path.join(academicRoot, safeSemester, safeCourse, cleanSub),
    { workspaceRoot: ctx.workspaceRoot, academicRoot, logger },
  );

  if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
    const err = new Error(`目录不存在: ${cleanSub || safeCourse}`);
    err.code = 'NOT_FOUND';
    throw err;
  }

  const meta = loadAcademicMeta(ctx);
  const ignoreMatchers = compileIgnoreMatchers(meta.ignoredDirPatterns);
  const entries = fs.readdirSync(targetDir, { withFileTypes: true });

  const directories = [];
  const files = [];
  let hiddenCount = 0;

  for (const entry of entries) {
    if (entry.isDirectory()) {
      const hidden = isHiddenDirName(entry.name, ignoreMatchers);
      if (hidden && !showHidden) {
        hiddenCount += 1;
        continue;
      }
      const nextSubPath = cleanSub ? `${cleanSub}/${entry.name}` : entry.name;
      directories.push({
        name: entry.name,
        subPath: nextSubPath,
        fullPath: path.join(targetDir, entry.name),
        hidden,
      });
    } else if (entry.isFile()) {
      if (entry.name.startsWith('.') && !showHidden) {
        hiddenCount += 1;
        continue;
      }
      const fullPath = path.join(targetDir, entry.name);
      let sizeBytes = 0;
      let mtime = null;
      try {
        const st = fs.statSync(fullPath);
        sizeBytes = st.size;
        mtime = formatBeijingISO(st.mtime);
      } catch {
        // ignore stat failure
      }
      files.push({
        name: entry.name,
        ext: path.extname(entry.name).toLowerCase(),
        sizeBytes,
        mtime,
        fullPath,
      });
    }
  }

  directories.sort((a, b) => a.name.localeCompare(b.name));
  files.sort((a, b) => a.name.localeCompare(b.name));

  return {
    semester: safeSemester,
    course: safeCourse,
    subPath: cleanSub,
    dirPath: targetDir,
    directories,
    files,
    hiddenCount,
  };
}

export function saveCourseMeta(ctx, params, { logger } = {}) {
  assertPlainObject(params, '课程元信息参数');
  const rawCourse = assertNonEmptyString(params.course, 'course', LIMITS.DEADLINE_COURSE_MAX);
  if (/[\\/\x00-\x1f]/.test(rawCourse)) {
    throw createValidationError('course 包含非法字符');
  }
  const code = normalizeCourse(rawCourse);
  if (!code) {
    throw createValidationError('course 不能为空');
  }

  const meta = loadAcademicMeta(ctx);

  let cleanLinks = meta.courses[code]?.links || [];
  if (params.links !== undefined) {
    if (!Array.isArray(params.links)) {
      throw createValidationError('links 必须是数组');
    }
    if (params.links.length > LIMITS.COURSE_LINKS_MAX_ITEMS) {
      throw createValidationError(`课程外链数量超出限制（最多 ${LIMITS.COURSE_LINKS_MAX_ITEMS} 条）`);
    }
    cleanLinks = params.links.map((item, idx) => {
      assertPlainObject(item, `links[${idx}]`);
      const url = validateCourseLinkUrl(item.url);
      const label = assertOptionalString(item.label, `links[${idx}].label`, LIMITS.COURSE_LINK_LABEL_MAX) || '链接';
      return { label, url };
    });
  }

  const cleanNote = params.note !== undefined
    ? (assertOptionalString(params.note, 'note', LIMITS.COURSE_NOTE_MAX) ?? '')
    : (meta.courses[code]?.note || '');

  meta.courses[code] = {
    links: cleanLinks,
    note: cleanNote,
  };

  atomicWriteJson(ctx.academicMetaPath, meta, { logger });
  logger?.info('academic_course_meta_saved', { course: code, linksCount: cleanLinks.length });
  return meta.courses[code];
}
