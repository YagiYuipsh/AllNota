import fs from 'node:fs';
import path from 'node:path';
import { formatBeijingDateStamp, formatBeijingISO } from './time.js';

const LEVEL_PRIORITY = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

// 严格脱敏：以下字段绝不写入日志文件，避免日志成为新的隐私泄露点
const BLOCKED_META_KEYS = new Set([
  'summary',
  'text',
  'body',
  'content',
  'note',
  'token',
  'decisions',
  'nextSteps',
  'keyFiles',
  'password',
  'secret',
]);

export function sanitizeMeta(meta) {
  if (!meta || typeof meta !== 'object') return undefined;
  const clean = {};
  for (const [key, value] of Object.entries(meta)) {
    if (BLOCKED_META_KEYS.has(key)) {
      clean[`${key}Length`] = typeof value === 'string'
        ? value.length
        : Array.isArray(value)
          ? value.length
          : 0;
      continue;
    }
    if (value instanceof Error) {
      clean[key] = { name: value.name, message: value.message, code: value.code };
    } else if (typeof value === 'string' && value.length > 300) {
      clean[key] = `${value.slice(0, 297)}...`;
    } else {
      clean[key] = value;
    }
  }
  return clean;
}

export function pruneOldLogs(logsDir, retentionDays = 14) {
  try {
    if (!fs.existsSync(logsDir)) return 0;
    const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
    let removed = 0;
    for (const entry of fs.readdirSync(logsDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
      const fullPath = path.join(logsDir, entry.name);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.mtimeMs < cutoff) {
          fs.unlinkSync(fullPath);
          removed += 1;
        }
      } catch {
        // 清理失败不影响主流程
      }
    }
    return removed;
  } catch {
    return 0;
  }
}

export function createLogger({
  logsDir,
  processType = 'cli',
  level = process.env.ALLNOTA_LOG_LEVEL || 'info',
  retentionDays = 14,
  mirrorToStderr = false,
} = {}) {
  const normalizedLevel = LEVEL_PRIORITY[level] ? level : 'info';
  const minPriority = LEVEL_PRIORITY[normalizedLevel];

  if (logsDir) {
    try {
      fs.mkdirSync(logsDir, { recursive: true });
      pruneOldLogs(logsDir, retentionDays);
    } catch {
      // 目录不可写时降级到仅 stderr
    }
  }

  function write(entryLevel, event, meta) {
    const priority = LEVEL_PRIORITY[entryLevel] ?? LEVEL_PRIORITY.info;
    if (priority < minPriority) return;

    const record = {
      ts: formatBeijingISO(),
      level: entryLevel,
      proc: processType,
      pid: process.pid,
      event,
    };
    const cleaned = sanitizeMeta(meta);
    if (cleaned && Object.keys(cleaned).length > 0) {
      record.meta = cleaned;
    }

    const line = `${JSON.stringify(record)}\n`;

    if (logsDir) {
      try {
        const filePath = path.join(logsDir, `${processType}-${formatBeijingDateStamp()}.jsonl`);
        fs.appendFileSync(filePath, line, 'utf8');
      } catch {
        // 避免日志 IO 错误反过来打断业务
      }
    }

    if (mirrorToStderr && priority >= LEVEL_PRIORITY.warn) {
      try {
        process.stderr.write(line);
      } catch {
        // ignore
      }
    }
  }

  return {
    level: normalizedLevel,
    debug: (event, meta) => write('debug', event, meta),
    info: (event, meta) => write('info', event, meta),
    warn: (event, meta) => write('warn', event, meta),
    error: (event, meta) => write('error', event, meta),
  };
}

/**
 * MCP Stdio 进程专用：强制把所有 console.log / console.info 重定向到 stderr 与日志，
 * 确保 stdout 100% 只输出合法的 JSON-RPC 协议帧。
 */
export function redirectConsoleToStderr(logger) {
  const forward = (level) => (...args) => {
    const message = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
    if (logger) {
      logger[level]('console_redirect', { messageLength: message.length });
    }
    try {
      process.stderr.write(`[allnota:${level}] ${message}\n`);
    } catch {
      // ignore
    }
  };
  console.log = forward('info');
  console.info = forward('info');
  console.debug = forward('debug');
  console.warn = forward('warn');
  console.error = forward('error');
}

export function readRecentLogAlerts(logsDir, limit = 20) {
  const alerts = [];
  if (!logsDir || !fs.existsSync(logsDir)) return alerts;
  try {
    const files = fs.readdirSync(logsDir)
      .filter((name) => name.endsWith('.jsonl'))
      .sort()
      .reverse();

    for (const file of files) {
      if (alerts.length >= limit) break;
      const lines = fs.readFileSync(path.join(logsDir, file), 'utf8').split(/\r?\n/).filter(Boolean);
      for (let i = lines.length - 1; i >= 0 && alerts.length < limit; i -= 1) {
        try {
          const parsed = JSON.parse(lines[i]);
          if (parsed.level === 'warn' || parsed.level === 'error') {
            alerts.push(parsed);
          }
        } catch {
          // 跳过损坏日志行
        }
      }
    }
  } catch {
    // ignore
  }
  return alerts;
}
