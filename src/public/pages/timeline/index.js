import { apiRequest, escapeHtml, formatShortTime } from '../../js/api.js';
import { state, subscribeState } from '../../js/core/state.js';
import { showToast } from '../../js/core/ui.js';

const TIMELINE_TEMPLATE = `
  <div class="focus-grid">
    <div class="panel">
      <div class="panel-header">
        <div>
          <h2 class="panel-title">📜 跨设备交接时间线</h2>
          <p class="panel-subtitle">按时间倒序汇总各项目的最新会话交接记录</p>
        </div>
        <button id="btn-refresh-timeline" class="btn btn-ghost btn-sm">↻ 刷新</button>
      </div>
      <div id="timeline-list" class="timeline-list"></div>
    </div>

    <div class="panel">
      <div class="panel-header">
        <div>
          <h2 class="panel-title">🩺 系统自检与脱敏告警日志</h2>
          <p class="panel-subtitle">实时运行 doctor 检查项与最近 20 条 warn/error</p>
        </div>
        <button id="btn-refresh-health" class="btn btn-ghost btn-sm">↻ 重新自检</button>
      </div>
      <div id="health-checks" class="health-list"></div>
      <h3 class="sub-heading">最近日志告警（已脱敏）</h3>
      <div id="health-alerts" class="alerts-log-list"></div>
    </div>
  </div>
`;

export async function loadTimelinePage() {
  try {
    const [tl, health] = await Promise.all([
      apiRequest(`/api/handoffs/timeline?includePrivate=${state.includePrivate}&limit=30`),
      apiRequest('/api/health'),
    ]);

    const tlEl = document.getElementById('timeline-list');
    if (tlEl) {
      if (!tl.items || tl.items.length === 0) {
        tlEl.innerHTML = '<div class="empty-hint">暂无交接历史</div>';
      } else {
        tlEl.innerHTML = tl.items.map((item) => `
          <div class="timeline-item">
            <div class="record-title-row">
              <span class="badge badge-info">${escapeHtml(item.projectName)}</span>
              <span class="record-meta">${escapeHtml(item.machine || '')} · ${escapeHtml(formatShortTime(item.createdAt))}${item.gitHead ? ` · ${escapeHtml(item.gitHead)}` : ''}</span>
            </div>
            <div style="margin-top:6px;font-size:13.5px;">${escapeHtml(item.summary)}</div>
            ${item.nextSteps?.length ? `<ul class="timeline-list-ul">${item.nextSteps.map((s) => `<li>下一步：${escapeHtml(s)}</li>`).join('')}</ul>` : ''}
          </div>
        `).join('');
      }
    }

    const checksEl = document.getElementById('health-checks');
    if (checksEl) {
      const badgeMap = { ok: 'badge-ok', warn: 'badge-warn', error: 'badge-danger' };
      checksEl.innerHTML = (health.checks || []).map((c) => `
        <div class="record-item">
          <div class="record-main">
            <div class="record-title-row">
              <span class="badge ${badgeMap[c.status] || 'badge-neutral'}">${escapeHtml(c.status.toUpperCase())}</span>
              <strong>${escapeHtml(c.name)}</strong>
            </div>
            <div class="record-meta">${escapeHtml(c.message)}</div>
          </div>
        </div>
      `).join('');
    }

    const alertsEl = document.getElementById('health-alerts');
    if (alertsEl) {
      if (!health.recentAlerts || health.recentAlerts.length === 0) {
        alertsEl.innerHTML = '<div class="empty-hint">最近无 warn / error 日志</div>';
      } else {
        alertsEl.innerHTML = health.recentAlerts.map((a) => `
          <div class="record-item">
            <div class="record-main">
              <div class="record-title-row">
                <span class="badge ${a.level === 'error' ? 'badge-danger' : 'badge-warn'}">${escapeHtml(a.level)}</span>
                <strong>${escapeHtml(a.event)}</strong>
                <span class="record-meta">${escapeHtml(a.proc)} · ${escapeHtml(formatShortTime(a.ts))}</span>
              </div>
              ${a.meta ? `<div class="record-meta">${escapeHtml(JSON.stringify(a.meta))}</div>` : ''}
            </div>
          </div>
        `).join('');
      }
    }
  } catch (err) {
    showToast(`加载时间线或自检失败: ${err.message}`);
  }
}

export function initTimelinePage() {
  const container = document.getElementById('view-timeline');
  container.innerHTML = TIMELINE_TEMPLATE;

  document.getElementById('btn-refresh-timeline').onclick = loadTimelinePage;
  document.getElementById('btn-refresh-health').onclick = loadTimelinePage;

  subscribeState((topic) => {
    if (topic === 'privacy' && state.activeTab === 'timeline') {
      loadTimelinePage();
    }
  });
}
