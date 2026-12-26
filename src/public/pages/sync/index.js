import { apiRequest, escapeHtml, formatShortTime } from '../../js/api.js';
import { loadGitStatus, toggleProjectStatus } from '../../js/core/actions.js';
import { state, subscribeState } from '../../js/core/state.js';
import { openPathInExplorer, showToast } from '../../js/core/ui.js';
import { openSettingsModal } from '../../js/modals/settings-modal.js';

const SYNC_TEMPLATE = `
  <div class="panel">
    <div class="panel-header wrap-gap">
      <div>
        <h2 class="panel-title">🔄 两地 Git 同步中心</h2>
        <p id="sync-subtitle" class="panel-subtitle">管理活跃项目代码仓（个人工作台数据已与 Git 解耦，由本机或 Google Drive 目录自动同步）</p>
      </div>
      <div class="row-actions">
        <label class="checkbox-label">
          <input type="checkbox" id="chk-sync-dirty-only" />
          出门巡检模式（仅看待处理）
        </label>
        <label class="checkbox-label">
          <input type="checkbox" id="chk-sync-show-paused" />
          查看已暂停仓
        </label>
        <button id="btn-pull-all" class="btn btn-primary btn-sm">🚀 开机一键安全拉取 (仅 Active)</button>
        <button id="btn-refresh-git" class="btn btn-ghost btn-sm">↻ 强制重扫状态</button>
      </div>
    </div>
    <div id="sync-repos-list" class="sync-repos-list"></div>
  </div>
`;

export function renderSyncPage() {
  const listEl = document.getElementById('sync-repos-list');
  if (!listEl) return;

  if (!state.gitStatus) {
    listEl.innerHTML = '<div class="empty-hint">正在扫描活跃仓库状态...</div>';
    return;
  }

  const pausedCount = state.gitStatus.summary?.pausedCount || 0;
  const notPresentCount = state.gitStatus.summary?.notPresentCount || 0;
  const subEl = document.getElementById('sync-subtitle');
  const isExternalData = Boolean(state.bootstrap?.machine?.isExternalDataDir);
  if (subEl) {
    const dataHint = isExternalData
      ? '个人数据由外部云盘目录自动同步'
      : '个人数据存本机不入 Git，可在「⚙ 设置」接入 Google Drive';
    const skipParts = [];
    if (notPresentCount > 0) skipParts.push(`已跳过 ${notPresentCount} 个本机无此项目`);
    if (pausedCount > 0) skipParts.push(`已忽略 ${pausedCount} 个暂停项目`);
    subEl.textContent = skipParts.length > 0
      ? `${skipParts.join(' · ')}（${dataHint}）`
      : `当前所有纳管代码仓均为 active（${dataHint}）`;
  }

  let repos = state.gitStatus.repos || [];
  if (state.syncDirtyOnly) {
    repos = repos.filter((r) => !r.isPaused && (!r.available || r.dirtyCount > 0 || r.ahead > 0 || r.behind > 0 || r.handoffStale));
  }

  if (repos.length === 0) {
    listEl.innerHTML = '<div class="empty-hint">🎉 所有纳管活跃仓库均干净且已同步，可以安心合盖出门！</div>';
    return;
  }

  listEl.innerHTML = repos.map((r) => {
    if (!r.available) {
      return `
        <div class="repo-card">
          <div class="repo-top">
            <div>
              <div class="record-title-row">
                <strong>${escapeHtml(r.name)}</strong>
                <span class="badge badge-danger">${escapeHtml(r.error || '不可用')}</span>
              </div>
              <div class="record-meta" style="margin-top:3px;">本地预期路径：${escapeHtml(r.repoPath)}</div>
              ${r.repoUrl ? `<div class="record-meta" style="margin-top:2px;">远端克隆地址：<code>${escapeHtml(r.repoUrl)}</code></div>` : ''}
            </div>
            <div class="row-actions">
              ${r.repoUrl ? `<button class="btn btn-xs" data-copy-repo-url="${escapeHtml(r.repoUrl)}">📋 复制克隆地址</button>` : ''}
              <button class="btn btn-xs" data-open-settings="1">⚙ 配置本机路径 / 标记无此项目</button>
            </div>
          </div>
        </div>
      `;
    }

    const badges = r.isPaused
      ? [
        '<span class="badge badge-neutral">⏸ 已暂停（免打扰：不计入待同步告警，跳过一键拉取）</span>',
        `<span class="badge badge-neutral">分支: ${escapeHtml(r.branch)}</span>`,
      ].join('')
      : [
        `<span class="badge badge-neutral">分支: ${escapeHtml(r.branch)}</span>`,
        r.dirtyCount > 0
          ? `<span class="badge badge-warn">未提交改动: ${r.dirtyCount}</span>`
          : '<span class="badge badge-ok">工作树干净</span>',
        r.hasUpstream
          ? `<span class="badge ${r.ahead > 0 || r.behind > 0 ? 'badge-info' : 'badge-neutral'}">↑ 待推 ${r.ahead} / ↓ 待拉 ${r.behind}</span>`
          : '<span class="badge badge-neutral">未绑定远端分支</span>',
        r.handoffStale ? '<span class="badge badge-warn">⚠️ 有新提交未交接</span>' : '',
      ].join('');

    return `
      <div class="repo-card ${r.isAllNotaSelf ? 'repo-self' : ''} ${r.isPaused ? 'repo-paused' : ''}">
        <div class="repo-top">
          <div>
            <div class="record-title-row">
              <strong>${escapeHtml(r.name)}</strong>
              ${r.isAllNotaSelf ? '<span class="badge badge-ok">置顶 #1 · 工作台代码仓</span>' : ''}
              ${r.isAllNotaSelf ? `<span class="badge ${isExternalData ? 'badge-info' : 'badge-neutral'}">${isExternalData ? '☁️ 数据托管于云盘目录' : '💾 数据存本机（不入 Git）'}</span>` : ''}
              ${badges}
            </div>
            <div class="record-meta" style="margin-top:3px;">
              ${escapeHtml(r.repoPath)}
              ${r.headShort ? ` · 最新提交 ${escapeHtml(r.headShort)} (${escapeHtml(formatShortTime(r.lastCommitAt))}) ${escapeHtml(r.lastCommitSubject || '')}` : ''}
              ${r.repoUrl ? ` · 远端: ${escapeHtml(r.repoUrl)}` : ''}
            </div>
          </div>
          <div class="row-actions">
            ${r.isPaused ? `
              <button class="btn btn-xs btn-accent" data-resume-repo="${escapeHtml(r.id)}">▶ 恢复活跃</button>
            ` : `
              <button class="btn btn-xs" data-fetch-repo="${escapeHtml(r.id)}">🔄 Fetch</button>
              <button class="btn btn-xs btn-primary" data-pull-repo="${escapeHtml(r.id)}">⬇️ Pull (--ff-only)</button>
            `}
            ${r.repoUrl ? `<button class="btn btn-xs btn-ghost" data-copy-repo-url="${escapeHtml(r.repoUrl)}" title="复制登记的 Git 远端地址">📋 远端</button>` : ''}
            ${r.isAllNotaSelf ? '<button class="btn btn-xs" data-open-datadir="1">📁 数据目录</button>' : ''}
            <button class="btn btn-xs" data-open-repo="${escapeHtml(r.repoPath)}">📂 打开目录</button>
          </div>
        </div>
        ${(!r.isPaused && r.dirtyPreview?.length > 0) ? `<div class="dirty-files-box">${r.dirtyPreview.map(escapeHtml).join('\n')}</div>` : ''}
      </div>
    `;
  }).join('');

  listEl.querySelectorAll('[data-open-repo]').forEach((btn) => {
    btn.onclick = () => openPathInExplorer({ path: btn.dataset.openRepo });
  });
  listEl.querySelectorAll('[data-open-datadir]').forEach((btn) => {
    btn.onclick = () => openPathInExplorer({ openDataDir: true });
  });
  listEl.querySelectorAll('[data-fetch-repo]').forEach((btn) => {
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        await apiRequest('/api/git/fetch', { method: 'POST', body: { repoId: btn.dataset.fetchRepo } });
        showToast('Fetch 完成');
        await loadGitStatus(true);
      } catch (err) {
        showToast(`Fetch 失败: ${err.message}`);
      } finally {
        btn.disabled = false;
      }
    };
  });
  listEl.querySelectorAll('[data-pull-repo]').forEach((btn) => {
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        const res = await apiRequest('/api/git/pull', { method: 'POST', body: { repoId: btn.dataset.pullRepo } });
        showToast(res.ok ? '快进拉取完成' : res.message);
        await loadGitStatus(true);
      } catch (err) {
        showToast(`Pull 失败: ${err.message}`);
      } finally {
        btn.disabled = false;
      }
    };
  });
  listEl.querySelectorAll('[data-resume-repo]').forEach((btn) => {
    btn.onclick = () => toggleProjectStatus(btn.dataset.resumeRepo, 'active');
  });
  listEl.querySelectorAll('[data-open-settings]').forEach((btn) => {
    btn.onclick = () => openSettingsModal();
  });
  listEl.querySelectorAll('[data-copy-repo-url]').forEach((btn) => {
    btn.onclick = async () => {
      const urlText = btn.dataset.copyRepoUrl;
      try {
        await navigator.clipboard.writeText(urlText);
        showToast('已复制远端仓库地址');
      } catch {
        showToast(`远端地址: ${urlText}`);
      }
    };
  });
}

export function initSyncPage() {
  const container = document.getElementById('view-sync');
  container.innerHTML = SYNC_TEMPLATE;

  document.getElementById('chk-sync-dirty-only').onchange = (e) => {
    state.syncDirtyOnly = e.target.checked;
    renderSyncPage();
  };
  document.getElementById('chk-sync-show-paused').onchange = (e) => {
    state.syncShowPaused = e.target.checked;
    loadGitStatus(false);
  };
  document.getElementById('btn-refresh-git').onclick = () => loadGitStatus(true);
  document.getElementById('btn-pull-all').onclick = async () => {
    const btn = document.getElementById('btn-pull-all');
    btn.disabled = true;
    try {
      const res = await apiRequest('/api/git/pull', { method: 'POST', body: { all: true } });
      const failed = (res.results || []).filter((r) => !r.ok);
      showToast(failed.length === 0 ? '全部活跃仓已检查/快进更新完毕' : `有 ${failed.length} 个仓库需手动检查`);
      await loadGitStatus(true);
    } catch (err) {
      showToast(`批量拉取失败: ${err.message}`);
    } finally {
      btn.disabled = false;
    }
  };

  subscribeState((topic) => {
    if ((topic === 'git' || topic === 'bootstrap') && state.activeTab === 'sync') {
      renderSyncPage();
    }
  });
}
