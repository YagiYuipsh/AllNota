function getSessionToken() {
  return document.querySelector('meta[name="allnota-token"]')?.getAttribute('content') || '';
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export async function apiRequest(path, { method = 'GET', body } = {}) {
  const headers = {};
  if (method !== 'GET' && method !== 'HEAD') {
    headers['X-AllNota-Token'] = getSessionToken();
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `请求失败 (${res.status})`);
  }
  return data;
}

const BEIJING_FMT = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function formatShortTime(iso) {
  if (!iso) return '暂无记录';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return BEIJING_FMT.format(d).replace(/\//g, '-');
}

export function formatDueBadge(dueAt) {
  if (!dueAt) return { label: '无日期', cls: 'badge-neutral' };
  const dateKey = String(dueAt).slice(0, 10);
  const target = new Date(`${dateKey}T23:59:59+08:00`);
  const now = new Date();
  const diffDays = Math.ceil((target.getTime() - now.getTime()) / (24 * 3600 * 1000));
  if (diffDays < 0) return { label: `逾期 ${Math.abs(diffDays)} 天 (${dateKey})`, cls: 'badge-danger' };
  if (diffDays === 0) return { label: `今天截止 (${dateKey})`, cls: 'badge-danger' };
  if (diffDays <= 3) return { label: `剩 ${diffDays} 天 (${dateKey})`, cls: 'badge-warn' };
  return { label: `剩 ${diffDays} 天 (${dateKey})`, cls: 'badge-ok' };
}

export function formatBytes(bytes) {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
