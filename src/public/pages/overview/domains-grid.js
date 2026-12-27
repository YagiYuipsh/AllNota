import { escapeHtml, formatShortTime } from '../../js/api.js';
import {
  copyGitCloneCommand,
  quickBindProjectLocalPath,
  quickMarkProjectNotPresent,
  toggleProjectStatus,
} from '../../js/core/actions.js';
import { navigateToTab, state } from '../../js/core/state.js';
import { openPathInExplorer } from '../../js/core/ui.js';
import { openDocPreviewModal } from '../../js/modals/doc-preview-modal.js';
import { openProjectHandoffModal } from '../../js/modals/handoff-modal.js';
import { openCreateProjectModal, openEditProjectModal } from '../../js/modals/project-modal.js';
import { openSettingsModal } from '../../js/modals/settings-modal.js';

export function renderDomainsGrid() {
  if (!state.bootstrap) return;
  const { domains, projects } = state.bootstrap.workspace;
  const projectMap = new Map(projects.map((p) => [p.id, p]));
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
      const isAcademicProj = proj.externalRootKey === 'academicRoot' || proj.id === 'study-courses';
      const isAllNotaSelf = proj.id === 'allnota';
      const canQuickBind = !redacted && !isAllNotaSelf && !isAcademicProj && !proj.pathExists;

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

      let localDirBadge = '';
      if (!redacted && !isAllNotaSelf) {
        if (proj.localNotPresent) {
          localDirBadge = '<span class="badge badge-neutral" title="已标记本机无此项目：交接/DDL/Inbox 照常云端同步，本机 Git 扫描已静默跳过">☁️ 仅云端记录</span>';
        } else if (!proj.pathExists) {
          if (isAcademicProj) {
            localDirBadge = '<span class="badge badge-neutral" title="尚未配置本机学习资料目录 (academicRoot)">📁 未配置学习目录</span>';
          } else {
            const missTip = proj.resolvedPath
              ? `本机未找到目录（${proj.resolvedPath}），交接/DDL/Inbox 照常可用`
              : '尚未在本机绑定此项目目录，交接/DDL/Inbox 照常可用';
            localDirBadge = `<span class="badge badge-neutral" title="${escapeHtml(missTip)}">☁️ 本机未关联目录</span>`;
          }
        }
      }

      const toggleStatusBtn = !isAllNotaSelf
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

      // 无本地目录时自动隐藏文档预览按钮，避免点击触发 404
      const docsBtns = (!redacted && proj.pathExists && Array.isArray(proj.docs) && proj.docs.length > 0)
        ? proj.docs.slice(0, 2).map((doc) => `<button class="btn btn-xs btn-ghost" data-preview-doc="${escapeHtml(doc)}" data-project="${escapeHtml(proj.id)}">📄 ${escapeHtml(doc)}</button>`).join('')
        : '';

      const quickMissingBtns = [];
      if (!redacted && isAcademicProj && !proj.pathExists) {
        quickMissingBtns.push('<button class="btn btn-xs" data-config-academic="1" title="在设置中配置本机学习资料根目录">⚙ 配置学习目录</button>');
      }
      if (canQuickBind) {
        quickMissingBtns.push(`<button class="btn btn-xs" data-quick-bind="${escapeHtml(proj.id)}" title="选择本机文件夹绑定此项目（仅存本机配置，不影响其他设备）">🔗 绑定本机目录</button>`);
        if (proj.repoUrl) {
          quickMissingBtns.push(`<button class="btn btn-xs btn-ghost" data-copy-clone="${escapeHtml(proj.repoUrl)}" title="复制 git clone 命令以便在本机克隆仓库">📋 git clone</button>`);
        }
        if (!proj.localNotPresent && proj.syncRepo && !isPaused) {
          quickMissingBtns.push(`<button class="btn btn-xs btn-ghost" data-quick-not-present="${escapeHtml(proj.id)}" title="在本机标记为无此项目：静默跳过同步中心扫描，不影响其他设备的 active 状态">🚫 本机无此项目</button>`);
        }
      }

      return `
        <div class="project-card ${isPaused ? 'project-paused' : ''} ${(!redacted && !proj.pathExists && !isAllNotaSelf) ? 'project-cloud-only' : ''}">
          <div>
            <div class="card-top">
              <div class="card-title">${escapeHtml(proj.name)}</div>
              <div class="card-badges">
                ${statusBadge}
                ${localDirBadge}
                ${gitBadge}
                ${staleBadge}
              </div>
            </div>
            <div style="margin-top:10px;">${handoffHtml}</div>
          </div>
          <div class="card-portal">
            ${proj.pathExists ? `<button class="btn btn-xs" data-open-proj="${escapeHtml(proj.id)}">📂 打开目录</button>` : ''}
            ${proj.id === 'study-courses' && proj.pathExists ? '<button class="btn btn-xs btn-primary" data-jump-academic="1">📚 展开课程目录</button>' : ''}
            ${!redacted ? `<button class="btn btn-xs" data-handoff-modal="${escapeHtml(proj.id)}">📝 交接详情</button>` : ''}
            ${docsBtns}
            ${quickMissingBtns.join('')}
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
  container.querySelectorAll('[data-config-academic]').forEach((btn) => {
    btn.onclick = () => openSettingsModal({ focusField: 'academicRoot' });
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
  container.querySelectorAll('[data-quick-bind]').forEach((btn) => {
    btn.onclick = () => {
      const proj = projectMap.get(btn.dataset.quickBind);
      if (proj) quickBindProjectLocalPath(proj, { triggerBtn: btn });
    };
  });
  container.querySelectorAll('[data-copy-clone]').forEach((btn) => {
    btn.onclick = () => copyGitCloneCommand(btn.dataset.copyClone);
  });
  container.querySelectorAll('[data-quick-not-present]').forEach((btn) => {
    btn.onclick = () => {
      const proj = projectMap.get(btn.dataset.quickNotPresent);
      if (proj) quickMarkProjectNotPresent(proj, { triggerBtn: btn });
    };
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
