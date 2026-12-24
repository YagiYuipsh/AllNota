import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { sanitizeMachineName } from '../src/services/config.js';
import { sanitizeMeta } from '../src/services/logger.js';
import { atomicWriteJson, generateRecordId, readRecordsInDir } from '../src/services/store.js';
import {
  formatBeijingDateStamp,
  formatBeijingISO,
  formatBeijingMinute,
} from '../src/services/time.js';

test('sanitizeMachineName strips spaces, Chinese characters, and slashes', () => {
  assert.equal(sanitizeMachineName('My PC / 台式电脑'), 'My-PC');
  assert.equal(sanitizeMachineName('   !!!   '), 'LocalPC');
  assert.equal(sanitizeMachineName('Laptop-PC_01'), 'Laptop-PC-01');
});

test('generateRecordId produces Beijing (+08:00) timestamped unique filenames even within the same millisecond', () => {
  // UTC 12:00:00Z -> 北京时间 20:00:00
  const fixed = new Date('2026-12-24T12:00:00Z');
  const a = generateRecordId('DesktopPC', fixed);
  const b = generateRecordId('DesktopPC', fixed);
  assert.notEqual(a, b);
  assert.match(a, /^20261224-200000_DesktopPC_[0-9a-f]{6}$/);
});

test('Beijing time helpers align ISO timestamp, date stamp, and commit stamp across UTC midnight', () => {
  // UTC 2026-12-24 16:30:05.042Z === 北京时间 2026-12-25 00:30:05.042+08:00
  const crossMidnight = new Date('2026-12-24T16:30:05.042Z');
  const iso = formatBeijingISO(crossMidnight);
  assert.equal(iso, '2026-12-25T00:30:05.042+08:00');
  assert.equal(Date.parse(iso), crossMidnight.getTime());
  assert.equal(formatBeijingDateStamp(crossMidnight), '20261225');
  assert.equal(formatBeijingMinute(crossMidnight), '2026-12-25 00:30 +08:00');
});

test('atomicWriteJson writes cleanly and readRecordsInDir skips corrupted JSON files', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'allnota-store-'));
  try {
    const validPath = path.join(tmpDir, '20261224-120000Z_DesktopPC_aaaaaa.json');
    atomicWriteJson(validPath, { id: 'valid-1', title: 'OK' });

    const brokenPath = path.join(tmpDir, '20261224-120001Z_DesktopPC_bbbbbb.json');
    fs.writeFileSync(brokenPath, '<<<<<<< HEAD\n{"broken": true\n=======\n', 'utf8');

    const { records, corruptedFiles } = readRecordsInDir(tmpDir, { baseDir: tmpDir });
    assert.equal(records.length, 1);
    assert.equal(records[0].id, 'valid-1');
    assert.equal(corruptedFiles.length, 1);
    assert.match(corruptedFiles[0].path, /bbbbbb\.json$/);

    // 确认没有残留 .tmp 文件
    const leftovers = fs.readdirSync(tmpDir).filter((f) => f.includes('.tmp.'));
    assert.equal(leftovers.length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('logger sanitizeMeta redacts sensitive payload fields', () => {
  const cleaned = sanitizeMeta({
    projectId: 'personal-notes',
    summary: '私密个人规划内容',
    token: 'secret-abc-123',
    decisions: ['a', 'b'],
  });
  assert.equal(cleaned.projectId, 'personal-notes');
  assert.equal(cleaned.summary, undefined);
  assert.equal(cleaned.token, undefined);
  assert.equal(cleaned.summaryLength, 8);
  assert.equal(cleaned.tokenLength, 14);
  assert.equal(cleaned.decisionsLength, 2);
});
