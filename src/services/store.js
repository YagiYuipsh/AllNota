import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sanitizeMachineName } from './config.js';
import { formatBeijingRecordStamp } from './time.js';

const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const VALID_RECORD_TYPES = new Set(['handoffs', 'deadlines', 'inbox']);

function sleepSync(ms) {
  const buffer = new SharedArrayBuffer(4);
  const view = new Int32Array(buffer);
  Atomics.wait(view, 0, 0, ms);
}

/**
 * 统一防撞名文件名：YYYYMMDD-HHMMSS_<sanitizedMachine>_<6hex>.json
 * 统一采用东八区北京时间 + 清洗后设备名 + 6 位随机串，直观易读且杜绝跨机撞名与同秒连写覆盖。
 */
export function generateRecordId(machineName, now = new Date()) {
  const stamp = formatBeijingRecordStamp(now);
  const machine = sanitizeMachineName(machineName);
  const rand = crypto.randomBytes(3).toString('hex');
  return `${stamp}_${machine}_${rand}`;
}

export function getRecordDir(ctx, projectId, recordType) {
  if (!VALID_RECORD_TYPES.has(recordType)) {
    throw new Error(`无效的记录类型: ${recordType}`);
  }
  // 防御性校验：projectId 仅允许安全目录名
  if (!/^[a-z0-9_-]+$/i.test(projectId)) {
    throw new Error(`非法目录名 projectId: ${projectId}`);
  }
  return path.join(ctx.projectsDataDir, projectId, recordType);
}

export function getRecordFilePath(ctx, projectId, recordType, recordId) {
  if (!/^[A-Za-z0-9_-]+$/.test(recordId)) {
    throw new Error(`非法记录 ID: ${recordId}`);
  }
  return path.join(getRecordDir(ctx, projectId, recordType), `${recordId}.json`);
}

/**
 * 原子写入 JSON：先写临时文件，再 rename 覆盖。
 * 针对 Windows 杀毒软件/编辑器瞬时占用（EPERM/EBUSY）提供最多 5 次指数退避重试。
 */
export function atomicWriteJson(filePath, data, { logger, maxRetries = 5, baseDelayMs = 30 } = {}) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });

  const suffix = `${process.pid}.${crypto.randomBytes(3).toString('hex')}`;
  const tmpPath = `${filePath}.tmp.${suffix}`;
  const serialized = `${JSON.stringify(data, null, 2)}\n`;

  fs.writeFileSync(tmpPath, serialized, 'utf8');

  let attempts = 0;
  try {
    while (true) {
      try {
        fs.renameSync(tmpPath, filePath);
        if (attempts > 0) {
          logger?.warn('atomic_rename_retried', { file: path.basename(filePath), retries: attempts });
        }
        return { retries: attempts };
      } catch (err) {
        if (RETRYABLE_RENAME_CODES.has(err.code) && attempts < maxRetries) {
          attempts += 1;
          sleepSync(baseDelayMs * (2 ** (attempts - 1)));
          continue;
        }
        throw err;
      }
    }
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
    logger?.error('atomic_write_failed', { file: path.basename(filePath), error: err, retries: attempts });
    throw err;
  }
}

/**
 * 容错读取某个目录下的所有记录 JSON：单条损坏绝不拖垮整体，跳过并记录到 corruptedFiles。
 */
export function readRecordsInDir(dirPath, { logger, baseDir } = {}) {
  const records = [];
  const corruptedFiles = [];

  if (!fs.existsSync(dirPath)) {
    return { records, corruptedFiles };
  }

  const entries = fs.readdirSync(dirPath, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    try {
      const raw = fs.readFileSync(fullPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('JSON 根节点必须是对象');
      }
      records.push({
        ...parsed,
        id: parsed.id || entry.name.replace(/\.json$/i, ''),
        _filePath: fullPath,
      });
    } catch (err) {
      const relPath = baseDir ? path.relative(baseDir, fullPath) : fullPath;
      corruptedFiles.push({ path: relPath, error: err.message });
      logger?.error('corrupted_record_skipped', { file: relPath, error: err });
    }
  }

  return { records, corruptedFiles };
}

/**
 * 安全迁移记录（例如将 _unsorted/inbox 转正到某个项目的 inbox）：
 * 先原子写目标文件，确认落盘后再删除源文件，避免异常中断丢失数据。
 */
export function moveRecordJson(srcPath, destPath, updatedData, { logger } = {}) {
  atomicWriteJson(destPath, updatedData, { logger });
  if (path.resolve(srcPath) !== path.resolve(destPath) && fs.existsSync(srcPath)) {
    fs.unlinkSync(srcPath);
  }
}

export function stripInternalFields(record) {
  if (!record || typeof record !== 'object') return record;
  const { _filePath, ...rest } = record;
  return rest;
}
