import { apiRequest, escapeHtml, formatShortTime } from '../../js/api.js';
import {
  buildGitCloneCommand,
  copyGitCloneCommand,
  loadGitStatus,
  quickBindProjectLocalPath,
  quickMarkProjectNotPresent,
  toggleProjectStatus,
} from '../../js/core/actions.js';
import { state, subscribeState } from '../../js/core/state.js';
import { openPathInExplorer, showToast } from '../../js/core/ui.js';
import { openSettingsModal } from '../../js/modals/settings-modal.js';
import { openBatchPushModal, openSingleRepoPushModal } from './push-modal.js';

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
        <button id="btn-push-batch" class="btn btn-accent btn-sm">📤 批量选择推送</button>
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
  const missingCount = state.gitStatus.summary?.missingRepos || 0;
  const aheadReposCount = state.gitStatus.summary?.aheadRepos || 0;
  const batchPushBtn = document.getElementById('btn-push-batch');
  if (batchPushBtn) {
    batchPushBtn.textContent = aheadReposCount > 0
      ? `📤 批量选择推送 (${aheadReposCount})`
      : '📤 批量选择推送';
  }
  const subEl = document.getElementById('sync-subtitle');
  const isExternalData = Boolean(state.bootstrap?.machine?.isExternalDataDir);
  if (subEl) {
    const dataHint = isExternalData
      ? '个人数据由外部云盘目录自动同步'
      : '个人数据存本机不入 Git，可在「⚙ 设置」接入 Google Drive';
    const skipParts = [];
    if (missingCount > 0) skipParts.push(`有 ${missingCount} 个活跃仓本机未关联目录`);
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

  const repoMap = new Map(repos.map((r) => [r.id, r]));

  listEl.innerHTML = repos.map((r) => {
    const redacted = Boolean(r.isPrivate) && !state.includePrivate;

    if (!r.available) {
      const isMissingDir = r.missingReason === 'dir_not_found';
      const cloneCmd = !redacted ? buildGitCloneCommand(r.repoUrl) : '';
      const badgeCls = isMissingDir ? 'badge-warn' : 'badge-danger';
      const badgeLabel = isMissingDir ? '☁️ 本机未找到目录' : escapeHtml(r.error || '不可用');
      return `
        <div class="repo-card">
          <div class="repo-top">
            <div>
              <div class="record-title-row">
                <strong>${escapeHtml(r.name)}</strong>
                <span class="badge ${badgeCls}">${badgeLabel}</span>
                ${redacted ? '<span class="badge badge-neutral">🔒 隐私域已折叠</span>' : ''}
              </div>
              ${redacted
                ? '<div class="record-meta" style="margin-top:3px;">🔒 隐私仓库路径与克隆地址已折叠（点击左侧「隐私已折叠」解锁后可查看或绑定本机目录）</div>'
                : `
                  <div class="record-meta" style="margin-top:3px;">本地预期路径：${escapeHtml(r.repoPath)}</div>
                  ${cloneCmd ? `<div class="record-meta" style="margin-top:2px;">克隆指引：<code>${escapeHtml(cloneCmd)}</code></div>` : ''}
                `}
            </div>
            <div class="row-actions">
              ${(!redacted && !r.isAllNotaSelf) ? `<button class="btn btn-xs btn-primary" data-sync-bind="${escapeHtml(r.id)}">🔗 绑定本机目录</button>` : ''}
              ${cloneCmd ? `<button class="btn btn-xs" data-copy-clone-cmd="${escapeHtml(r.repoUrl)}">📋 复制 git clone</button>` : ''}
              ${!r.isAllNotaSelf ? `<button class="btn btn-xs btn-ghost" data-sync-not-present="${escapeHtml(r.id)}" title="在本机静默跳过此仓库，不影响另一台设备的 active 状态">🚫 本机无此项目</button>` : ''}
              ${!redacted ? `<button class="btn btn-xs btn-ghost" data-open-settings-project="${escapeHtml(r.id)}">⚙ 设置</button>` : ''}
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
              ${redacted
                ? `🔒 隐私仓库路径与提交说明已折叠${r.headShort ? ` · HEAD ${escapeHtml(r.headShort)} (${escapeHtml(formatShortTime(r.lastCommitAt))})` : ''}`
                : `
                  ${escapeHtml(r.repoPath)}
                  ${r.headShort ? ` · 最新提交 ${escapeHtml(r.headShort)} (${escapeHtml(formatShortTime(r.lastCommitAt))}) ${escapeHtml(r.lastCommitSubject || '')}` : ''}
                  ${r.repoUrl ? ` · 远端: ${escapeHtml(r.repoUrl)}` : ''}
                `}
            </div>
          </div>
          <div class="row-actions">
            ${r.isPaused ? `
              <button class="btn btn-xs btn-accent" data-resume-repo="${escapeHtml(r.id)}">▶ 恢复活跃</button>
            ` : `
              <button class="btn btn-xs" data-fetch-repo="${escapeHtml(r.id)}">🔄 Fetch</button>
              <button class="btn btn-xs btn-primary" data-pull-repo="${escapeHtml(r.id)}">⬇️ Pull (--ff-only)</button>
              ${(!redacted && r.hasUpstream && r.ahead > 0 && r.behind === 0)
                ? `<button class="btn btn-xs btn-accent" data-push-repo="${escapeHtml(r.id)}" title="预览最新已提交 Commit 并确认快进推送">⬆️ Push (${escapeHtml(r.ahead)})</button>`
                : ''}
              ${(!redacted && r.hasUpstream && r.ahead > 0 && r.behind > 0)
                ? `<button class="btn btn-xs btn-ghost" data-push-blocked-behind="${escapeHtml(r.behind)}" title="本地落后于远端，需先 Pull 后再推送">⬆️ Push (需先 Pull)</button>`
                : ''}
            `}
            ${(!redacted && r.repoUrl) ? `<button class="btn btn-xs btn-ghost" data-copy-repo-url="${escapeHtml(r.repoUrl)}" title="复制登记的 Git 远端地址">📋 远端</button>` : ''}
            ${r.isAllNotaSelf ? '<button class="btn btn-xs" data-open-datadir="1">📁 数据目录</button>' : ''}
            ${!redacted ? `<button class="btn btn-xs" data-open-repo="${escapeHtml(r.repoPath)}">📂 打开目录</button>` : ''}
          </div>
        </div>
        ${(!redacted && !r.isPaused && r.dirtyPreview?.length > 0) ? `<div class="dirty-files-box">${r.dirtyPreview.map(escapeHtml).join('\n')}</div>` : ''}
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
  listEl.querySelectorAll('[data-push-repo]').forEach((btn) => {
    btn.onclick = () => openSingleRepoPushModal(btn.dataset.pushRepo, { triggerBtn: btn });
  });
  listEl.querySelectorAll('[data-push-blocked-behind]').forEach((btn) => {
    btn.onclick = () => showToast(`本地分支落后于远端（↓ ${btn.dataset.pushBlockedBehind}），请先执行 Pull (--ff-only)`);
  });
  listEl.querySelectorAll('[data-resume-repo]').forEach((btn) => {
    btn.onclick = () => toggleProjectStatus(btn.dataset.resumeRepo, 'active');
  });
  listEl.querySelectorAll('[data-open-settings-project]').forEach((btn) => {
    btn.onclick = () => openSettingsModal({ focusProjectId: btn.dataset.openSettingsProject });
  });
  listEl.querySelectorAll('[data-sync-bind]').forEach((btn) => {
    btn.onclick = () => {
      const repo = repoMap.get(btn.dataset.syncBind);
      if (repo) quickBindProjectLocalPath(repo, { triggerBtn: btn, bindTarget: 'repo' });
    };
  });
  listEl.querySelectorAll('[data-sync-not-present]').forEach((btn) => {
    btn.onclick = () => {
      const repo = repoMap.get(btn.dataset.syncNotPresent);
      if (repo) quickMarkProjectNotPresent(repo, { triggerBtn: btn });
    };
  });
  listEl.querySelectorAll('[data-copy-clone-cmd]').forEach((btn) => {
    btn.onclick = () => copyGitCloneCommand(btn.dataset.copyCloneCmd);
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
  document.getElementById('btn-push-batch').onclick = (e) => openBatchPushModal({ triggerBtn: e.currentTarget });
  document.getElementById('btn-pull-all').onclick = async () => {
    const btn = document.getElementById('btn-pull-all');
    btn.disabled = true;
    try {
      const res = await apiRequest('/api/git/pull', { method: 'POST', body: { all: true } });
      const results = res.results || [];
      const missing = results.filter((r) => r.action === 'missing_dir');
      const otherFailed = results.filter((r) => !r.ok && r.action !== 'missing_dir');
      if (otherFailed.length === 0 && missing.length === 0) {
        showToast('全部活跃仓已检查/快进更新完毕');
      } else if (otherFailed.length === 0) {
        showToast(`其余活跃仓已更新；另有 ${missing.length} 个项目本机未找到目录，可绑定或标为无此项目`);
      } else {
        showToast(`有 ${otherFailed.length} 个仓库需手动检查${missing.length > 0 ? `，另有 ${missing.length} 个本机未找到目录` : ''}`);
      }
      await loadGitStatus(true);
    } catch (err) {
      showToast(`批量拉取失败: ${err.message}`);
    } finally {
      btn.disabled = false;
    }
  };

  subscribeState((topic) => {
    if ((topic === 'git' || topic === 'bootstrap' || topic === 'privacy') && state.activeTab === 'sync') {
      renderSyncPage();
    }
  });
}
