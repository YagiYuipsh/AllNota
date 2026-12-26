import { escapeHtml, formatShortTime } from '../../js/api.js';
import { toggleProjectStatus } from '../../js/core/actions.js';
import { navigateToTab, state } from '../../js/core/state.js';
import { openPathInExplorer } from '../../js/core/ui.js';
import { openDocPreviewModal } from '../../js/modals/doc-preview-modal.js';
import { openProjectHandoffModal } from '../../js/modals/handoff-modal.js';
import { openCreateProjectModal, openEditProjectModal } from '../../js/modals/project-modal.js';

export function renderDomainsGrid() {
  if (!state.bootstrap) return;
  const { domains, projects } = state.bootstrap.workspace;
  const ovMap = new Map((state.bootstrap.overview?.projects || []).map((p) => [p.id, p]));
  const gitMap = new Map((state.gitStatus?.repos || []).map((r) => [r.id, r]));

  const container = document.getElementById('domains-container');
  if (!container) return;

  container.innerHTML = domains.map((dom) => {
    const domProjects = projects
      .filter((p) => p.domain === dom.id && (!state.hidePausedCards || p.status !== 'paused'))
      .sort((a, b) => (a.status === 'paused' ? 1 : 0) - (b.status === 'paused' ? 1 : 0));
    if (domProjects.length === 0) return '';

    const cardsHtml = domProjects.map((proj) => {
      const ov = ovMap.get(proj.id) || {};
      const git = gitMap.get(proj.id);
      const redacted = ov.privateRedacted === true;
      const isPaused = proj.status === 'paused';

      let gitBadge = '';
      if (!isPaused && git?.available) {
        if (git.dirtyCount > 0 || git.ahead > 0) {
          gitBadge = `<span class="badge badge-warn">Git 待同步 (${git.dirtyCount} 脏 / ↑${git.ahead})</span>`;
        } else {
          gitBadge = '<span class="badge badge-ok">Git 干净</span>';
        }
      }

      const staleBadge = (!isPaused && git?.handoffStale)
        ? '<span class="badge badge-warn" title="检测到仓库有新于上次交接的 Git 提交">⚠️ 有新提交未交接</span>'
        : '';

      const statusBadge = isPaused
        ? '<span class="badge badge-neutral" title="已暂停：自动忽略未提交/未同步提醒、跳过一键拉取与全局 DDL 提醒">⏸ paused (免打扰)</span>'
        : '<span class="badge badge-info">active</span>';

      const toggleStatusBtn = proj.id !== 'allnota'
        ? (isPaused
          ? `<button class="btn btn-xs btn-accent" data-toggle-status="active" data-project="${escapeHtml(proj.id)}" title="恢复该项目提醒与 Git 同步扫描">▶ 恢复活跃</button>`
          : `<button class="btn btn-xs btn-ghost" data-toggle-status="paused" data-project="${escapeHtml(proj.id)}" title="暂停该项目：忽略未提交/未同步提醒、跳过拉取与 DDL 提醒">⏸ 设为暂停</button>`)
        : '';

      const handoffHtml = redacted
        ? `<div class="handoff-box"><div class="handoff-meta">🔒 隐私域已折叠（待办 DDL ${ov.openDeadlines || 0} · 想法 ${ov.openInbox || 0} · 最近更新 ${escapeHtml(formatShortTime(ov.lastHandoffAt))}）</div></div>`
        : `<div class="handoff-box">
            <div class="handoff-summary">${ov.latestHeadline ? escapeHtml(ov.latestHeadline) : '<span style="color:var(--text-dim)">暂无交接记录</span>'}</div>
            <div class="handoff-meta">
              ${ov.lastHandoffAt ? `${escapeHtml(ov.lastMachine || '')} · ${escapeHtml(formatShortTime(ov.lastHandoffAt))} · 下一步 ${ov.nextStepsCount || 0} 项` : '对 Agent 说「交接」或点击下方按钮记录'}
            </div>
          </div>`;

      const docsBtns = (!redacted && Array.isArray(proj.docs) && proj.docs.length > 0)
        ? proj.docs.slice(0, 2).map((doc) => `<button class="btn btn-xs btn-ghost" data-preview-doc="${escapeHtml(doc)}" data-project="${escapeHtml(proj.id)}">📄 ${escapeHtml(doc)}</button>`).join('')
        : '';

      return `
        <div class="project-card ${isPaused ? 'project-paused' : ''}">
          <div>
            <div class="card-top">
              <div class="card-title">${escapeHtml(proj.name)}</div>
              <div class="card-badges">
                ${statusBadge}
                ${gitBadge}
                ${staleBadge}
              </div>
            </div>
            <div style="margin-top:10px;">${handoffHtml}</div>
          </div>
          <div class="card-portal">
            ${proj.pathExists ? `<button class="btn btn-xs" data-open-proj="${escapeHtml(proj.id)}">📂 打开目录</button>` : ''}
            ${proj.id === 'study-courses' ? '<button class="btn btn-xs btn-primary" data-jump-academic="1">📚 展开课程目录</button>' : ''}
            ${!redacted ? `<button class="btn btn-xs" data-handoff-modal="${escapeHtml(proj.id)}">📝 交接详情</button>` : ''}
            ${docsBtns}
            ${!redacted ? `<button class="btn btn-xs btn-ghost" data-edit-proj="${escapeHtml(proj.id)}" title="编辑项目名称、路径、远端仓库地址与文档">✏️ 编辑</button>` : ''}
            ${toggleStatusBtn}
          </div>
        </div>
      `;
    }).join('');

    return `
      <div class="domain-block">
        <div class="domain-title-bar">
          <h3>${escapeHtml(dom.label)}</h3>
          <span class="muted-text">${escapeHtml(dom.description || '')}</span>
        </div>
        <div class="cards-grid">${cardsHtml}</div>
      </div>
    `;
  }).join('');

  container.querySelectorAll('[data-open-proj]').forEach((btn) => {
    btn.onclick = () => openPathInExplorer({ projectId: btn.dataset.openProj });
  });
  container.querySelectorAll('[data-jump-academic]').forEach((btn) => {
    btn.onclick = () => navigateToTab('academic');
  });
  container.querySelectorAll('[data-handoff-modal]').forEach((btn) => {
    btn.onclick = () => openProjectHandoffModal(btn.dataset.handoffModal);
  });
  container.querySelectorAll('[data-preview-doc]').forEach((btn) => {
    btn.onclick = () => openDocPreviewModal(btn.dataset.project, btn.dataset.previewDoc);
  });
  container.querySelectorAll('[data-toggle-status]').forEach((btn) => {
    btn.onclick = () => toggleProjectStatus(btn.dataset.project, btn.dataset.toggleStatus);
  });
  container.querySelectorAll('[data-edit-proj]').forEach((btn) => {
    btn.onclick = () => openEditProjectModal(btn.dataset.editProj);
  });
}

export function bindDomainsGridEvents() {
  document.getElementById('chk-hide-paused-cards').onchange = (e) => {
    state.hidePausedCards = e.target.checked;
    renderDomainsGrid();
  };
  const addBtn = document.getElementById('btn-add-project');
  if (addBtn) {
    addBtn.onclick = () => openCreateProjectModal();
  }
}
