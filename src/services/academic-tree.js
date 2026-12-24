import fs from 'node:fs';
import path from 'node:path';
import { loadLocalConfig } from './config.js';
import { normalizeCourse } from './record-service.js';
import { resolveAndValidateAllowedPath } from './security.js';
import { atomicWriteJson } from './store.js';
import { formatBeijingISO } from './time.js';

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
      courses: parsed.courses && typeof parsed.courses === 'object' ? parsed.courses : {},
    };
  } catch {
    return { schemaVersion: 1, ignoredDirPatterns: DEFAULT_IGNORED_PATTERNS, courses: {} };
  }
}

function compileIgnoreMatchers(patterns) {
  return patterns.map((p) => {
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
  if (typeof seg !== 'string' || !seg.trim() || seg.includes('..') || /[\\/]/.test(seg)) {
    const err = new Error(`非法的 ${label} 名称: ${seg}`);
    err.code = 'INVALID_PATH';
    throw err;
  }
  return seg.trim();
}

/**
 * 第一层懒加载：列出所有学期，并仅展开当前选中学期下的课程与一级模块胶囊。
 */
export function getAcademicOverview(ctx, { semester, showHidden = false } = {}, { logger } = {}) {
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

    return {
      name: courseDirName,
      code: normCode,
      fullPath: courseFullPath,
      modules,
      hiddenModuleCount,
      rootFileCount,
      links: Array.isArray(savedMeta.links) ? savedMeta.links : [],
      note: savedMeta.note || '',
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
  if (!academicRoot || !fs.existsSync(academicRoot)) {
    const err = new Error('学习资料目录未配置或不存在');
    err.code = 'ACADEMIC_UNAVAILABLE';
    throw err;
  }

  const safeSemester = assertSafeSegment(semester, 'semester');
  const safeCourse = assertSafeSegment(course, 'course');
  const cleanSub = typeof subPath === 'string' ? subPath.replace(/^[/\\]+|[/\\]+$/g, '') : '';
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

export function saveCourseMeta(ctx, { course, links, note }, { logger } = {}) {
  const code = normalizeCourse(course);
  if (!code) {
    const err = new Error('course 不能为空');
    err.code = 'INVALID_INPUT';
    throw err;
  }

  const meta = loadAcademicMeta(ctx);
  const cleanLinks = Array.isArray(links)
    ? links
      .filter((item) => item && typeof item.url === 'string' && /^https?:\/\//i.test(item.url.trim()))
      .map((item) => ({
        label: typeof item.label === 'string' && item.label.trim() ? item.label.trim() : '链接',
        url: item.url.trim(),
      }))
    : (meta.courses[code]?.links || []);

  meta.courses[code] = {
    links: cleanLinks,
    note: typeof note === 'string' ? note.trim() : (meta.courses[code]?.note || ''),
  };

  atomicWriteJson(ctx.academicMetaPath, meta, { logger });
  logger?.info('academic_course_meta_saved', { course: code, linksCount: cleanLinks.length });
  return meta.courses[code];
}
