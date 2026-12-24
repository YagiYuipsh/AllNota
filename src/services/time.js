const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

function toShiftedBeijingDate(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  return new Date(d.getTime() + BEIJING_OFFSET_MS);
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function pad3(n) {
  return String(n).padStart(3, '0');
}

/**
 * 输出标准 ISO-8601 东八区北京时间，如：2026-12-24T22:04:15.123+08:00
 * - 任何机器系统时区下结果一致
 * - Date.parse() 无损兼容
 */
export function formatBeijingISO(date = new Date()) {
  const bj = toShiftedBeijingDate(date);
  const y = bj.getUTCFullYear();
  const mo = pad2(bj.getUTCMonth() + 1);
  const d = pad2(bj.getUTCDate());
  const h = pad2(bj.getUTCHours());
  const mi = pad2(bj.getUTCMinutes());
  const s = pad2(bj.getUTCSeconds());
  const ms = pad3(bj.getUTCMilliseconds());
  return `${y}-${mo}-${d}T${h}:${mi}:${s}.${ms}+08:00`;
}

/**
 * 按北京时间输出日期戳：YYYYMMDD（用于按天切分日志文件，确保与行内 ts 跨零点一致）
 */
export function formatBeijingDateStamp(date = new Date()) {
  const bj = toShiftedBeijingDate(date);
  return `${bj.getUTCFullYear()}${pad2(bj.getUTCMonth() + 1)}${pad2(bj.getUTCDate())}`;
}

/**
 * 按北京时间输出紧凑文件名时间戳：YYYYMMDD-HHmmss
 */
export function formatBeijingRecordStamp(date = new Date()) {
  const bj = toShiftedBeijingDate(date);
  const y = bj.getUTCFullYear();
  const mo = pad2(bj.getUTCMonth() + 1);
  const d = pad2(bj.getUTCDate());
  const h = pad2(bj.getUTCHours());
  const mi = pad2(bj.getUTCMinutes());
  const s = pad2(bj.getUTCSeconds());
  return `${y}${mo}${d}-${h}${mi}${s}`;
}

/**
 * 按北京时间输出分钟级可读时间：YYYY-MM-DD HH:mm +08:00（用于数据同步 commit 信息）
 */
export function formatBeijingMinute(date = new Date()) {
  const bj = toShiftedBeijingDate(date);
  const y = bj.getUTCFullYear();
  const mo = pad2(bj.getUTCMonth() + 1);
  const d = pad2(bj.getUTCDate());
  const h = pad2(bj.getUTCHours());
  const mi = pad2(bj.getUTCMinutes());
  return `${y}-${mo}-${d} ${h}:${mi} +08:00`;
}
