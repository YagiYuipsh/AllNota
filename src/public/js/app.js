import {
  apiRequest,
  escapeHtml,
  formatBytes,
  formatDueBadge,
  formatShortTime,
} from './api.js';

const THEME_STORAGE_KEY = 'allnota-theme';

const state = {
  theme: 'dark',
  activeTab: 'overview',
  includePrivate: false,
  hidePausedCards: false,
  ddlFilter: 'todo',
  bootstrap: null,
  gitStatus: null,
  academic: null,
  academicShowHidden: false,
  expandedDrawers: new Map(), // key: courseCode -> { semester, course, subPath, data }
  syncDirtyOnly: false,
  syncShowPaused: false,
};

function getSavedTheme() {
  const attr = document.documentElement.dataset.theme;
  if (attr === 'light' || attr === 'dark') return attr;
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // ignore storage errors in restricted contexts
  }
  return 'dark';
}

function applyTheme(theme, { persist = true } = {}) {
  const next = theme === 'light' ? 'light' : 'dark';
  state.theme = next;
  document.documentElement.dataset.theme = next;

  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', next === 'light' ? '#ffffff' : '#131a26');
  }

  const toggleBtn = document.getElementById('btn-theme-toggle');
  if (toggleBtn) {
    const isLight = next === 'light';
    toggleBtn.textContent = isLight ? '☀️ 白天模式' : '🌙 黑夜模式';
    toggleBtn.title = isLight ? '当前为白天模式，点击切换为黑夜模式' : '当前为黑夜模式，点击切换为白天模式';
    toggleBtn.setAttribute('aria-pressed', String(isLight));
  }

  if (persist) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
  }
}

function showToast(text) {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = text;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

function openModal(title, htmlContent, onMount) {
  document.getElementById('modal-title').textContent = title;
  const body = document.getElementById('modal-body');
  body.innerHTML = htmlContent;
  document.getElementById('modal-backdrop').classList.remove('hidden');
  if (onMount) onMount(body);
}

function closeModal() {
  document.getElementById('modal-backdrop').classList.add('hidden');
  document.getElementById('modal-body').innerHTML = '';
}

async function openPathInExplorer(payload) {
  try {
    await apiRequest('/api/open-explorer', { method: 'POST', body: payload });
    showToast(payload.select ? '已在资源管理器定位并高亮文件' : '已打开文件夹');
  } catch (err) {
    showToast(`打开失败: ${err.message}`);
  }
}

/* ==================== 数据加载 ==================== */
async function loadBootstrap() {
  const data = await apiRequest(`/api/bootstrap?includePrivate=${state.includePrivate}`);
  state.bootstrap = data;
  renderTopBar();
  renderCorruptedBanner();
  populateFormSelects();
  renderOverview();
}

async function loadGitStatus(force = false) {
  try {
    const qs = new URLSearchParams();
    if (force) qs.set('force', '1');
    if (state.syncShowPaused) qs.set('includePaused', 'true');
    const query = qs.toString() ? `?${qs.toString()}` : '';
    state.gitStatus = await apiRequest(`/api/git/status${query}`);
    renderTopBar();
    renderOverview();
    if (state.activeTab === 'sync') renderSyncView();
  } catch (err) {
    showToast(`读取 Git 状态失败: ${err.message}`);
  }
}

/* ==================== 顶部与全局提示 ==================== */
function renderTopBar() {
  const machine = state.bootstrap?.machine;
  if (machine) {
    document.getElementById('machine-badge').textContent = machine.machineName;
  }

  const privBtn = document.getElementById('btn-privacy-toggle');
  privBtn.textContent = state.includePrivate ? '🔓 隐私已展开' : '🔒 隐私已折叠';

  const dataDirBtn = document.getElementById('btn-data-dir');
  if (dataDirBtn && machine) {
    if (machine.isExternalDataDir) {
      dataDirBtn.textContent = '☁️ 云盘数据已接入';
      dataDirBtn.classList.add('btn-accent');
      dataDirBtn.classList.remove('btn-ghost');
      dataDirBtn.title = `当前外部数据目录：${machine.effectiveDataDir}（点击在资源管理器打开）`;
    } else {
      dataDirBtn.textContent = '💾 本地数据（未接云盘）';
      dataDirBtn.classList.remove('btn-accent');
      dataDirBtn.classList.add('btn-ghost');
      dataDirBtn.title = `当前数据存放在本机目录：${machine.effectiveDataDir || 'data/'}（不入 Git，点击配置 Google Drive 路径）`;
    }
  }

  const syncDot = document.getElementById('nav-sync-dot');
  const sum = state.gitStatus?.summary;
  if (sum && (sum.dirtyRepos > 0 || sum.aheadRepos > 0 || sum.behindRepos > 0 || sum.staleHandoffRepos > 0)) {
    syncDot.classList.remove('hidden');
  } else {
    syncDot.classList.add('hidden');
  }
}

function renderCorruptedBanner() {
  const corrupted = state.bootstrap?.overview?.corruptedFiles || [];
  const banner = document.getElementById('corrupted-banner');
  if (corrupted.length === 0) {
    banner.classList.add('hidden');
    return;
  }
  banner.textContent = `⚠️ 检测到 ${corrupted.length} 个损坏 JSON 数据文件已被安全跳过：${corrupted.map((c) => c.path).join(', ')}`;
  banner.classList.remove('hidden');
}

function populateFormSelects() {
  if (!state.bootstrap) return;
  const projects = state.bootstrap.workspace.projects
    .filter((p) => !p.isPrivate || state.includePrivate)
    .sort((a, b) => (a.status === 'paused' ? 1 : 0) - (b.status === 'paused' ? 1 : 0));

  const ddlSel = document.getElementById('ddl-project');
  const prevDdl = ddlSel.value || 'study-courses';
  ddlSel.innerHTML = projects
    .map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}${p.status === 'paused' ? ' (已暂停)' : ''}</option>`)
    .join('');
  if ([...ddlSel.options].some((o) => o.value === prevDdl)) ddlSel.value = prevDdl;
  syncDdlCourseVisibility();

  const inboxSel = document.getElementById('inbox-project');
  const prevInbox = inboxSel.value || '_unsorted';
  inboxSel.innerHTML = [
    '<option value="_unsorted">未归类灵感 (_unsorted)</option>',
    ...projects.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`),
  ].join('');
  if ([...inboxSel.options].some((o) => o.value === prevInbox)) inboxSel.value = prevInbox;
}

function syncDdlCourseVisibility() {
  const projId = document.getElementById('ddl-project').value;
  const proj = state.bootstrap?.workspace?.projects?.find((p) => p.id === projId);
  const courseInput = document.getElementById('ddl-course');
  if (proj?.requiresCourseForDeadline) {
    courseInput.required = true;
    courseInput.placeholder = '课程必填 (如 CS101)';
    courseInput.classList.remove('hidden');
  } else {
    courseInput.required = false;
    courseInput.placeholder = '标签/子项 (选填)';
  }
}

/* ==================== 视图 1：总览看板 ==================== */
function renderOverview() {
  if (!state.bootstrap) return;
  renderDeadlinesPanel();
  renderInboxPanel();
  renderDomainsGrid();
}

function renderDeadlinesPanel() {
  const all = state.bootstrap.deadlines || [];
  const filtered = all.filter((d) => {
    const st = d.status || 'todo';
    if (state.ddlFilter === 'all') return true;
    return st === state.ddlFilter;
  });

  // 存量疑似重名提醒横幅
  const suspected = state.bootstrap.suspectedDuplicates || [];
  const dupBanner = document.getElementById('ddl-dup-banner');
  if (suspected.length > 0) {
    dupBanner.innerHTML = `
      <span>⚠️ 检测到 <strong>${suspected.length}</strong> 组名称相同或包含的待办 DDL</span>
      <button type="button" id="btn-review-dup-ddls" class="btn btn-xs">打开小窗调整重复布尔值</button>
    `;
    dupBanner.classList.remove('hidden');
    document.getElementById('btn-review-dup-ddls').onclick = () => openExistingDuplicatesModal(suspected);
  } else {
    dupBanner.classList.add('hidden');
  }

  const listEl = document.getElementById('ddl-list');
  if (filtered.length === 0) {
    listEl.innerHTML = '<div class="empty-hint">当前筛选下没有 DDL 记录</div>';
    return;
  }

  listEl.innerHTML = filtered.map((d) => {
    const isDone = d.status === 'done';
    const due = formatDueBadge(d.dueAt);
    return `
      <div class="record-item ${isDone ? 'record-done' : ''}">
        <div class="record-main">
          <div class="record-title-row">
            ${d.course ? `<span class="badge badge-info">${escapeHtml(d.course)}</span>` : `<span class="badge badge-neutral">${escapeHtml(d.projectId)}</span>`}
            <span class="record-title">${escapeHtml(d.title)}</span>
            ${!isDone ? `<span class="badge ${due.cls}">${escapeHtml(due.label)}</span>` : '<span class="badge badge-neutral">已完成</span>'}
            ${d.ackDuplicate ? '<span class="badge badge-neutral" title="已确认非重复">非重复✓</span>' : ''}
          </div>
          ${d.note ? `<div class="record-meta">${escapeHtml(d.note)}</div>` : ''}
        </div>
        <div class="record-actions">
          <button class="btn btn-xs" data-ddl-toggle="${escapeHtml(d.id)}" data-project="${escapeHtml(d.projectId)}" data-next="${isDone ? 'todo' : 'done'}">
            ${isDone ? '恢复待办' : '✓ 完成'}
          </button>
        </div>
      </div>
    `;
  }).join('');

  listEl.querySelectorAll('[data-ddl-toggle]').forEach((btn) => {
    btn.onclick = async () => {
      await apiRequest('/api/deadlines', {
        method: 'PATCH',
        body: {
          projectId: btn.dataset.project,
          id: btn.dataset.ddlToggle,
          status: btn.dataset.next,
        },
      });
      await loadBootstrap();
    };
  });
}

function openAddDuplicateConfirmModal(pendingPayload, warnResp) {
  const matchesHtml = (warnResp.matches || []).map((m) => `
    <div class="record-item">
      <div class="record-main">
        <div class="record-title-row">
          ${m.course ? `<span class="badge badge-info">${escapeHtml(m.course)}</span>` : ''}
          <span class="record-title">${escapeHtml(m.title)}</span>
          <span class="badge badge-warn">截止: ${escapeHtml(m.dueAt)}</span>
        </div>
      </div>
      <button type="button" class="btn btn-xs btn-primary" data-reschedule-id="${escapeHtml(m.id)}">
        直接把这条改期到 ${escapeHtml(pendingPayload.dueAt)}
      </button>
    </div>
  `).join('');

  openModal('⚠️ 疑似重名 DDL 确认', `
    <p style="font-size:13px;color:var(--alert-warn-text);">${escapeHtml(warnResp.message)}</p>
    <div class="record-list">${matchesHtml}</div>
    <div class="handoff-box" style="margin-top:6px;">
      <label class="checkbox-label" style="color:var(--text-main);">
        <input type="checkbox" id="chk-force-ack-dup" />
        <strong>确认非重复（将重复豁免布尔值 ackDuplicate 设为 true 并强制新增）</strong>
      </label>
    </div>
    <div class="row-actions" style="justify-content:flex-end;margin-top:8px;">
      <button type="button" id="btn-cancel-dup" class="btn btn-ghost btn-sm">取消</button>
      <button type="button" id="btn-confirm-force-ddl" class="btn btn-primary btn-sm" disabled>确认新增</button>
    </div>
  `, (body) => {
    const chk = body.querySelector('#chk-force-ack-dup');
    const confirmBtn = body.querySelector('#btn-confirm-force-ddl');
    chk.onchange = () => { confirmBtn.disabled = !chk.checked; };
    body.querySelector('#btn-cancel-dup').onclick = closeModal;

    confirmBtn.onclick = async () => {
      await apiRequest('/api/deadlines', {
        method: 'POST',
        body: { ...pendingPayload, force: true, ackDuplicate: true },
      });
      closeModal();
      document.getElementById('ddl-title').value = '';
      showToast('已确认非重复并添加 DDL');
      await loadBootstrap();
    };

    body.querySelectorAll('[data-reschedule-id]').forEach((btn) => {
      btn.onclick = async () => {
        await apiRequest('/api/deadlines', {
          method: 'PATCH',
          body: {
            projectId: pendingPayload.projectId,
            id: btn.dataset.rescheduleId,
            dueAt: pendingPayload.dueAt,
          },
        });
        closeModal();
        document.getElementById('ddl-title').value = '';
        showToast('已更新原有 DDL 截止日期');
        await loadBootstrap();
      };
    });
  });
}

function openExistingDuplicatesModal(suspectedGroups) {
  const seen = new Map();
  for (const g of suspectedGroups) {
    for (const item of g.items) seen.set(item.id, item);
  }
  const items = [...seen.values()];

  const rowsHtml = items.map((item) => `
    <div class="record-item">
      <div class="record-main">
        <div class="record-title-row">
          ${item.course ? `<span class="badge badge-info">${escapeHtml(item.course)}</span>` : `<span class="badge badge-neutral">${escapeHtml(item.projectId)}</span>`}
          <span class="record-title">${escapeHtml(item.title)}</span>
          <span class="badge badge-neutral">${escapeHtml(item.dueAt)}</span>
        </div>
      </div>
      <div class="record-actions">
        <label class="checkbox-label">
          <input type="checkbox" data-ack-id="${escapeHtml(item.id)}" data-project="${escapeHtml(item.projectId)}" ${item.ackDuplicate ? 'checked' : ''} />
          确认非重复 (ackDuplicate)
        </label>
        <button class="btn btn-xs" data-done-id="${escapeHtml(item.id)}" data-project="${escapeHtml(item.projectId)}">标为完成</button>
      </div>
    </div>
  `).join('');

  openModal('调整疑似重名 DDL 的重复布尔值', `
    <p class="muted-text">将两条确认为独立任务的「确认非重复 (ackDuplicate)」勾选后，主页不再弹出疑似重复提醒；若其中一条是旧作业忘了勾掉，可直接标为完成。</p>
    <div class="record-list">${rowsHtml}</div>
  `, (body) => {
    body.querySelectorAll('[data-ack-id]').forEach((chk) => {
      chk.onchange = async () => {
        await apiRequest('/api/deadlines', {
          method: 'PATCH',
          body: {
            projectId: chk.dataset.project,
            id: chk.dataset.ackId,
            ackDuplicate: chk.checked,
          },
        });
        showToast('已更新重复豁免布尔值');
        await loadBootstrap();
      };
    });
    body.querySelectorAll('[data-done-id]').forEach((btn) => {
      btn.onclick = async () => {
        await apiRequest('/api/deadlines', {
          method: 'PATCH',
          body: { projectId: btn.dataset.project, id: btn.dataset.doneId, status: 'done' },
        });
        closeModal();
        await loadBootstrap();
      };
    });
  });
}

function renderInboxPanel() {
  const items = state.bootstrap.inbox || [];
  document.getElementById('inbox-count-badge').textContent = `${items.length} 条未处理`;
  const listEl = document.getElementById('inbox-list');

  if (items.length === 0) {
    listEl.innerHTML = '<div class="empty-hint">想法池很干净，有灵感随时在上方回车记录</div>';
    return;
  }

  const projects = state.bootstrap.workspace.projects.filter((p) => !p.isPrivate || state.includePrivate);

  listEl.innerHTML = items.map((item) => `
    <div class="record-item">
      <div class="record-main">
        <div class="record-title-row">
          <span class="badge badge-neutral">${escapeHtml(item.projectId === '_unsorted' ? '未归类' : item.projectId)}</span>
          <span class="record-title">${escapeHtml(item.text)}</span>
        </div>
        <div class="record-meta">${escapeHtml(item.machine || '')} · ${escapeHtml(formatShortTime(item.createdAt))}</div>
      </div>
      <div class="record-actions">
        <select class="btn-xs" data-promote-id="${escapeHtml(item.id)}" data-src="${escapeHtml(item.projectId)}" title="转入项目">
          <option value="">转入项目...</option>
          ${projects.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`).join('')}
        </select>
        <button class="btn btn-xs" data-archive-id="${escapeHtml(item.id)}" data-src="${escapeHtml(item.projectId)}">归档</button>
      </div>
    </div>
  `).join('');

  listEl.querySelectorAll('[data-promote-id]').forEach((sel) => {
    sel.onchange = async () => {
      if (!sel.value) return;
      await apiRequest('/api/inbox', {
        method: 'PATCH',
        body: {
          projectId: sel.dataset.src,
          id: sel.dataset.promoteId,
          targetProjectId: sel.value,
        },
      });
      showToast(`已转入 ${sel.value}`);
      await loadBootstrap();
    };
  });

  listEl.querySelectorAll('[data-archive-id]').forEach((btn) => {
    btn.onclick = async () => {
      await apiRequest('/api/inbox', {
        method: 'PATCH',
        body: { projectId: btn.dataset.src, id: btn.dataset.archiveId, status: 'archived' },
      });
      await loadBootstrap();
    };
  });
}

function renderDomainsGrid() {
  const { domains, projects } = state.bootstrap.workspace;
  const ovMap = new Map((state.bootstrap.overview?.projects || []).map((p) => [p.id, p]));
  const gitMap = new Map((state.gitStatus?.repos || []).map((r) => [r.id, r]));

  const container = document.getElementById('domains-container');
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
    btn.onclick = () => switchTab('academic');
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
}

async function toggleProjectStatus(projectId, nextStatus) {
  try {
    const res = await apiRequest('/api/projects/status', {
      method: 'PATCH',
      body: { projectId, status: nextStatus },
    });
    const label = nextStatus === 'paused'
      ? `已将「${res.project.name}」设为暂停（已静默未同步与 DDL 提醒）`
      : `已将「${res.project.name}」恢复为活跃`;
    showToast(label);
    await loadBootstrap();
    await loadGitStatus(true);
  } catch (err) {
    showToast(`切换状态失败: ${err.message}`);
  }
}

async function openProjectHandoffModal(projectId) {
  const data = await apiRequest(`/api/handoffs?projectId=${encodeURIComponent(projectId)}&allowPrivate=${state.includePrivate}&historyLimit=8`);
  if (data.blocked) {
    showToast(data.message);
    return;
  }

  const latest = data.latest;
  const latestHtml = latest ? `
    <div class="handoff-box">
      <div style="font-weight:600;margin-bottom:6px;">最新交接（${escapeHtml(latest.machine)} · ${escapeHtml(formatShortTime(latest.createdAt))}${latest.gitHead ? ` · commit ${escapeHtml(latest.gitHead)}` : ''}）</div>
      <div>${escapeHtml(latest.summary)}</div>
      ${latest.decisions?.length ? `<div class="muted-text" style="margin-top:6px;">关键决策：</div><ul class="timeline-list-ul">${latest.decisions.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ul>` : ''}
      ${latest.nextSteps?.length ? `<div class="muted-text" style="margin-top:6px;">下一步：</div><ul class="timeline-list-ul">${latest.nextSteps.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ul>` : ''}
    </div>
  ` : '<div class="empty-hint">该项目暂无交接记录</div>';

  openModal(`${data.project.name} · 交接记录`, `
    ${latestHtml}
    <h4 style="font-size:13.5px;margin-top:6px;">手动补充一条新交接</h4>
    <form id="form-modal-handoff" class="modal-form">
      <div class="form-field">
        <label>本次完成摘要 (必填)</label>
        <input type="text" id="ho-summary" required placeholder="例如：完成模块重构与单元测试验证" />
      </div>
      <div class="form-field" style="margin-top:8px;">
        <label>下一步行动（每行一条）</label>
        <textarea id="ho-next" rows="3" placeholder="例如：在测试群验证新预设触发频率"></textarea>
      </div>
      <div class="row-actions" style="justify-content:flex-end;margin-top:10px;">
        <button type="submit" class="btn btn-primary btn-sm">保存交接</button>
      </div>
    </form>
  `, (body) => {
    body.querySelector('#form-modal-handoff').onsubmit = async (e) => {
      e.preventDefault();
      const summary = body.querySelector('#ho-summary').value.trim();
      const nextSteps = body.querySelector('#ho-next').value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      await apiRequest('/api/handoffs', {
        method: 'POST',
        body: { projectId, summary, nextSteps },
      });
      closeModal();
      showToast('交接记录已保存');
      await loadBootstrap();
      loadGitStatus(true);
    };
  });
}

async function openDocPreviewModal(projectId, docPath) {
  try {
    const res = await apiRequest(`/api/docs/preview?projectId=${encodeURIComponent(projectId)}&doc=${encodeURIComponent(docPath)}&allowPrivate=${state.includePrivate}`);
    openModal(`${res.projectName} · ${res.docPath}`, `
      <div class="row-actions" style="justify-content:space-between;">
        <span class="muted-text">大小 ${formatBytes(res.sizeBytes)} · 更新于 ${escapeHtml(formatShortTime(res.mtime))}</span>
        <button class="btn btn-xs" id="btn-locate-doc">📂 在资源管理器定位</button>
      </div>
      <pre class="code-preview">${escapeHtml(res.content)}</pre>
    `, (body) => {
      body.querySelector('#btn-locate-doc').onclick = () => openPathInExplorer({ path: res.fullPath, select: true });
    });
  } catch (err) {
    showToast(`预览失败: ${err.message}`);
  }
}

/* ==================== 视图 2：学习资料展开器 ==================== */
async function loadAcademicView(semester) {
  const qs = new URLSearchParams();
  if (semester) qs.set('semester', semester);
  if (state.academicShowHidden) qs.set('showHidden', 'true');
  state.academic = await apiRequest(`/api/academic?${qs.toString()}`);
  renderAcademicView();
}

function renderAcademicView() {
  const data = state.academic;
  if (!data) return;
  const label = document.getElementById('academic-root-label');
  const semBar = document.getElementById('semester-bar');
  const grid = document.getElementById('courses-grid');

  if (!data.available) {
    label.textContent = data.message || '学习目录不可用';
    semBar.innerHTML = '';
    grid.innerHTML = `<div class="empty-hint">${escapeHtml(data.message)}（可点击右上角「⚙ 设置」配置本机路径）</div>`;
    return;
  }

  label.textContent = `当前路径：${data.academicRoot}（点击模块胶囊按层展开，点击文件在资源管理器高亮定位）`;
  semBar.innerHTML = data.semesters.map((sem) => `
    <button class="sem-pill ${sem === data.activeSemester ? 'active' : ''}" data-sem="${escapeHtml(sem)}">
      ${escapeHtml(sem)}
    </button>
  `).join('');

  semBar.querySelectorAll('[data-sem]').forEach((btn) => {
    btn.onclick = () => {
      state.expandedDrawers.clear();
      loadAcademicView(btn.dataset.sem);
    };
  });

  const openCourseDdls = (state.bootstrap?.deadlines || []).filter(
    (d) => d.projectId === 'study-courses' && (d.status || 'todo') === 'todo',
  );

  grid.innerHTML = data.courses.map((course) => {
    const courseDdls = openCourseDdls.filter((d) => d.course === course.code);
    const drawer = state.expandedDrawers.get(course.name);

    const linksHtml = (course.links || []).map((l) => `
      <a class="btn btn-xs btn-ghost" href="${escapeHtml(l.url)}" target="_blank" rel="noopener noreferrer">🌐 ${escapeHtml(l.label)}</a>
    `).join('');

    const modulesHtml = course.modules.length > 0
      ? course.modules.map((m) => {
        const isActive = drawer && (drawer.subPath === m.name || drawer.subPath.startsWith(`${m.name}/`));
        return `<button class="mod-pill ${isActive ? 'active' : ''}" data-course="${escapeHtml(course.name)}" data-mod="${escapeHtml(m.name)}">📁 ${escapeHtml(m.name)}</button>`;
      }).join('')
      : '<span class="muted-text">暂无子模块目录</span>';

    return `
      <div class="course-card">
        <div class="card-top">
          <div>
            <div class="card-title">${escapeHtml(course.name)}</div>
            ${course.note ? `<div class="record-meta">${escapeHtml(course.note)}</div>` : ''}
          </div>
          <div class="row-actions">
            ${linksHtml}
            <button class="btn btn-xs btn-ghost" data-edit-course="${escapeHtml(course.code)}" data-note="${escapeHtml(course.note || '')}">+ 外链/备注</button>
            <button class="btn btn-xs" data-open-course-path="${escapeHtml(course.fullPath)}">📂 目录</button>
          </div>
        </div>

        ${courseDdls.length > 0 ? `
          <div class="card-badges">
            ${courseDdls.map((d) => `<span class="badge badge-warn">⏰ ${escapeHtml(d.title)} (${escapeHtml(String(d.dueAt).slice(0, 10))})</span>`).join('')}
          </div>
        ` : ''}

        <div class="module-pills">${modulesHtml}</div>
        ${course.hiddenModuleCount > 0 ? `<div class="record-meta">已默认隐藏 ${course.hiddenModuleCount} 个临时目录</div>` : ''}

        ${drawer ? renderExplorerDrawerHtml(course.name, drawer) : ''}
      </div>
    `;
  }).join('');

  grid.querySelectorAll('[data-open-course-path]').forEach((btn) => {
    btn.onclick = () => openPathInExplorer({ path: btn.dataset.openCoursePath });
  });

  grid.querySelectorAll('[data-edit-course]').forEach((btn) => {
    btn.onclick = () => openCourseMetaModal(btn.dataset.editCourse);
  });

  grid.querySelectorAll('[data-mod]').forEach((btn) => {
    btn.onclick = async () => {
      const courseName = btn.dataset.course;
      const modName = btn.dataset.mod;
      const existing = state.expandedDrawers.get(courseName);
      if (existing && existing.subPath === modName) {
        state.expandedDrawers.delete(courseName);
        renderAcademicView();
        return;
      }
      await expandAcademicSubPath(data.activeSemester, courseName, modName);
    };
  });

  grid.querySelectorAll('[data-drill-sub]').forEach((el) => {
    el.onclick = () => expandAcademicSubPath(data.activeSemester, el.dataset.course, el.dataset.drillSub);
  });

  grid.querySelectorAll('[data-select-file]').forEach((el) => {
    el.onclick = () => openPathInExplorer({ path: el.dataset.selectFile, select: true });
  });

  grid.querySelectorAll('[data-open-drawer-dir]').forEach((btn) => {
    btn.onclick = () => openPathInExplorer({ path: btn.dataset.openDrawerDir });
  });
}

async function expandAcademicSubPath(semester, courseName, subPath) {
  const qs = new URLSearchParams({
    semester,
    course: courseName,
    subPath,
    showHidden: String(state.academicShowHidden),
  });
  const dirData = await apiRequest(`/api/academic/dir?${qs.toString()}`);
  state.expandedDrawers.set(courseName, { semester, course: courseName, subPath, data: dirData });
  renderAcademicView();
}

function renderExplorerDrawerHtml(courseName, drawer) {
  const { subPath, data } = drawer;
  const parts = subPath.split('/').filter(Boolean);
  const parentSub = parts.length > 1 ? parts.slice(0, -1).join('/') : '';

  const dirsHtml = data.directories.map((d) => `
    <div class="file-row" data-course="${escapeHtml(courseName)}" data-drill-sub="${escapeHtml(d.subPath)}">
      <span>📁 ${escapeHtml(d.name)}</span>
      <span class="file-size">进入子目录 →</span>
    </div>
  `).join('');

  const filesHtml = data.files.map((f) => `
    <div class="file-row" data-select-file="${escapeHtml(f.fullPath)}" title="点击在资源管理器中高亮选中此文件">
      <span>📄 ${escapeHtml(f.name)}</span>
      <span class="file-size">${escapeHtml(formatBytes(f.sizeBytes))}</span>
    </div>
  `).join('');

  return `
    <div class="explorer-drawer">
      <div class="breadcrumb-bar">
        <span>📂 ${escapeHtml(courseName)} / ${escapeHtml(subPath)}</span>
        <div class="row-actions">
          ${parentSub ? `<button class="btn btn-xs btn-ghost" data-course="${escapeHtml(courseName)}" data-drill-sub="${escapeHtml(parentSub)}">↑ 上一级</button>` : ''}
          <button class="btn btn-xs btn-ghost" data-open-drawer-dir="${escapeHtml(data.dirPath)}">打开此目录</button>
        </div>
      </div>
      ${dirsHtml || filesHtml ? `${dirsHtml}${filesHtml}` : '<div class="muted-text">此目录为空</div>'}
    </div>
  `;
}

function openCourseMetaModal(courseCode) {
  const current = state.academic?.courses?.find((c) => c.code === courseCode) || { links: [], note: '' };
  const linksText = (current.links || []).map((l) => `${l.label} | ${l.url}`).join('\n');

  openModal(`${courseCode} · 课程外链与备注`, `
    <form id="form-course-meta">
      <div class="form-field">
        <label>学习进度备注</label>
        <input type="text" id="cm-note" value="${escapeHtml(current.note || '')}" placeholder="例如：第 7 章补学中" />
      </div>
      <div class="form-field" style="margin-top:10px;">
        <label>常用网页外链（每行一条，格式：名称 | https://...）</label>
        <textarea id="cm-links" rows="4" placeholder="课程主页 | https://lms.example.edu/...">${escapeHtml(linksText)}</textarea>
      </div>
      <div class="row-actions" style="justify-content:flex-end;margin-top:12px;">
        <button type="submit" class="btn btn-primary btn-sm">保存</button>
      </div>
    </form>
  `, (body) => {
    body.querySelector('#form-course-meta').onsubmit = async (e) => {
      e.preventDefault();
      const note = body.querySelector('#cm-note').value.trim();
      const links = body.querySelector('#cm-links').value
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const idx = line.indexOf('|');
          if (idx === -1) return { label: '课程链接', url: line };
          return { label: line.slice(0, idx).trim(), url: line.slice(idx + 1).trim() };
        });

      await apiRequest('/api/academic/course-meta', {
        method: 'POST',
        body: { course: courseCode, note, links },
      });
      closeModal();
      showToast('已保存课程元信息');
      await loadAcademicView(state.academic?.activeSemester);
    };
  });
}

/* ==================== 视图 3：两地同步中心 ==================== */
function renderSyncView() {
  const listEl = document.getElementById('sync-repos-list');
  if (!state.gitStatus) {
    listEl.innerHTML = '<div class="empty-hint">正在扫描活跃仓库状态...</div>';
    return;
  }

  const pausedCount = state.gitStatus.summary?.pausedCount || 0;
  const subEl = document.getElementById('sync-subtitle');
  const isExternalData = Boolean(state.bootstrap?.machine?.isExternalDataDir);
  if (subEl) {
    const dataHint = isExternalData
      ? '个人数据由外部云盘目录自动同步'
      : '个人数据存本机不入 Git，可在「⚙ 设置」接入 Google Drive';
    subEl.textContent = pausedCount > 0
      ? `已自动忽略 ${pausedCount} 个暂停项目仓库的提醒与拉取（${dataHint}）`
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
            <strong>${escapeHtml(r.name)}</strong>
            <span class="badge badge-danger">${escapeHtml(r.error || '不可用')}</span>
          </div>
          <div class="record-meta">${escapeHtml(r.repoPath)}</div>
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
            </div>
          </div>
          <div class="row-actions">
            ${r.isPaused ? `
              <button class="btn btn-xs btn-accent" data-resume-repo="${escapeHtml(r.id)}">▶ 恢复活跃</button>
            ` : `
              <button class="btn btn-xs" data-fetch-repo="${escapeHtml(r.id)}">🔄 Fetch</button>
              <button class="btn btn-xs btn-primary" data-pull-repo="${escapeHtml(r.id)}">⬇️ Pull (--ff-only)</button>
            `}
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
}

/* ==================== 视图 4：交接时间线 & 诊断 ==================== */
async function loadTimelineAndHealth() {
  const [tl, health] = await Promise.all([
    apiRequest(`/api/handoffs/timeline?includePrivate=${state.includePrivate}&limit=30`),
    apiRequest('/api/health'),
  ]);

  const tlEl = document.getElementById('timeline-list');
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

  const checksEl = document.getElementById('health-checks');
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

  const alertsEl = document.getElementById('health-alerts');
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

/* ==================== 设置弹窗与事件绑定 ==================== */
function openSettingsModal() {
  const m = state.bootstrap?.machine || {};
  openModal('⚙ 本机专属配置 (machine.local.json · 不入 Git)', `
    <form id="form-local-settings">
      <div class="form-field">
        <label>本机标识名 (仅保留英文字母/数字/短横线，用于区分两地交接来源)</label>
        <input type="text" id="cfg-machine" value="${escapeHtml(m.machineName || '')}" required />
      </div>
      <div class="form-field" style="margin-top:10px;">
        <label>工作台数据目录 (dataDir · 推荐填 Google Drive 同步文件夹，留空默认本机 data/)</label>
        <input type="text" id="cfg-datadir" value="${escapeHtml(m.dataDir || '')}" placeholder="例如 G:\\我的云端硬盘\\AllNota-Data" />
        <div class="record-meta">
          当前生效：${escapeHtml(m.effectiveDataDir || 'data/')}。若新目录为空会自动迁移当前数据过去；另一台电脑填同一云盘目录则直接接入已有数据（不覆盖）。
        </div>
      </div>
      <div class="form-field" style="margin-top:10px;">
        <label>学习资料根目录 (academicRoot)</label>
        <input type="text" id="cfg-academic" value="${escapeHtml(m.academicRoot || '')}" placeholder="例如 D:\\Study" />
      </div>
      <div class="form-field" style="margin-top:10px;">
        <label>日志级别</label>
        <select id="cfg-loglevel">
          ${['info', 'debug', 'warn', 'error'].map((lv) => `<option value="${lv}" ${m.logLevel === lv ? 'selected' : ''}>${lv}</option>`).join('')}
        </select>
      </div>
      <div class="row-actions" style="justify-content:space-between;margin-top:14px;">
        <button type="button" id="btn-modal-open-datadir" class="btn btn-ghost btn-sm">📂 打开当前数据目录</button>
        <button type="submit" class="btn btn-primary btn-sm">保存本机配置</button>
      </div>
    </form>
  `, (body) => {
    body.querySelector('#btn-modal-open-datadir').onclick = () => openPathInExplorer({ openDataDir: true });
    body.querySelector('#form-local-settings').onsubmit = async (e) => {
      e.preventDefault();
      try {
        const res = await apiRequest('/api/settings/local', {
          method: 'POST',
          body: {
            machineName: body.querySelector('#cfg-machine').value,
            dataDir: body.querySelector('#cfg-datadir').value,
            academicRoot: body.querySelector('#cfg-academic').value,
            logLevel: body.querySelector('#cfg-loglevel').value,
          },
        });
        closeModal();
        if (res.migration?.migrated) {
          showToast('本机配置已保存，并将现有数据自动迁移至新目录');
        } else if (res.migration?.reusedExisting) {
          showToast('本机配置已保存，已接入目标目录中的已有数据（未覆盖）');
        } else {
          showToast('本机配置已保存');
        }
        await loadBootstrap();
        await loadGitStatus(true);
        if (state.activeTab === 'academic') loadAcademicView();
      } catch (err) {
        showToast(`保存失败: ${err.message}`);
      }
    };
  });
}

function switchTab(tabName) {
  state.activeTab = tabName;
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  ['overview', 'academic', 'sync', 'timeline'].forEach((t) => {
    document.getElementById(`view-${t}`).classList.toggle('hidden', t !== tabName);
  });

  if (tabName === 'academic' && !state.academic) loadAcademicView();
  if (tabName === 'sync') renderSyncView();
  if (tabName === 'timeline') loadTimelineAndHealth();
}

function bindEvents() {
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.onclick = () => switchTab(btn.dataset.tab);
  });

  document.getElementById('modal-close').onclick = closeModal;
  document.getElementById('modal-backdrop').onclick = (e) => {
    if (e.target.id === 'modal-backdrop') closeModal();
  };

  document.getElementById('btn-open-settings').onclick = openSettingsModal;
  document.getElementById('btn-data-dir').onclick = () => {
    if (state.bootstrap?.machine?.isExternalDataDir) {
      openPathInExplorer({ openDataDir: true });
    } else {
      openSettingsModal();
    }
  };

  const themeBtn = document.getElementById('btn-theme-toggle');
  if (themeBtn) {
    themeBtn.onclick = () => applyTheme(state.theme === 'light' ? 'dark' : 'light');
  }
  window.addEventListener('storage', (e) => {
    if (e.key === THEME_STORAGE_KEY && (e.newValue === 'light' || e.newValue === 'dark')) {
      applyTheme(e.newValue, { persist: false });
    }
  });

  document.getElementById('btn-privacy-toggle').onclick = async () => {
    if (!state.includePrivate) {
      const ok = window.confirm('确认在当前工作台展开隐私板块内容吗？');
      if (!ok) return;
    }
    state.includePrivate = !state.includePrivate;
    await loadBootstrap();
    if (state.activeTab === 'timeline') loadTimelineAndHealth();
  };

  document.getElementById('ddl-project').onchange = syncDdlCourseVisibility;

  document.querySelectorAll('#ddl-filter-group .seg-btn').forEach((btn) => {
    btn.onclick = () => {
      state.ddlFilter = btn.dataset.status;
      document.querySelectorAll('#ddl-filter-group .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
      renderDeadlinesPanel();
    };
  });

  document.getElementById('form-add-ddl').onsubmit = async (e) => {
    e.preventDefault();
    const payload = {
      projectId: document.getElementById('ddl-project').value,
      course: document.getElementById('ddl-course').value.trim(),
      title: document.getElementById('ddl-title').value.trim(),
      dueAt: document.getElementById('ddl-due').value,
    };
    try {
      const res = await apiRequest('/api/deadlines', { method: 'POST', body: payload });
      if (res.status === 'rejected_duplicate') {
        showToast(`⛔ 已拦截同名同日重复 DDL：${res.matches?.[0]?.title || payload.title}`);
        return;
      }
      if (res.status === 'warning_duplicate') {
        openAddDuplicateConfirmModal(payload, res);
        return;
      }
      document.getElementById('ddl-title').value = '';
      showToast('已添加 DDL');
      await loadBootstrap();
    } catch (err) {
      showToast(err.message);
    }
  };

  document.getElementById('form-add-inbox').onsubmit = async (e) => {
    e.preventDefault();
    const textInput = document.getElementById('inbox-text');
    const payload = {
      projectId: document.getElementById('inbox-project').value,
      text: textInput.value.trim(),
    };
    try {
      const res = await apiRequest('/api/inbox', { method: 'POST', body: payload });
      if (res.status === 'rejected_duplicate') {
        showToast('已存在相同想法，已自动跳过');
        return;
      }
      textInput.value = '';
      showToast('灵感已记入 Inbox');
      await loadBootstrap();
    } catch (err) {
      showToast(err.message);
    }
  };

  document.getElementById('chk-academic-hidden').onchange = (e) => {
    state.academicShowHidden = e.target.checked;
    state.expandedDrawers.clear();
    loadAcademicView(state.academic?.activeSemester);
  };
  document.getElementById('btn-refresh-academic').onclick = () => loadAcademicView(state.academic?.activeSemester);
  document.getElementById('btn-open-academic-root').onclick = () => {
    const root = state.bootstrap?.machine?.academicRoot;
    if (root) openPathInExplorer({ path: root });
  };

  document.getElementById('chk-sync-dirty-only').onchange = (e) => {
    state.syncDirtyOnly = e.target.checked;
    renderSyncView();
  };
  document.getElementById('chk-sync-show-paused').onchange = (e) => {
    state.syncShowPaused = e.target.checked;
    loadGitStatus(false);
  };
  document.getElementById('chk-hide-paused-cards').onchange = (e) => {
    state.hidePausedCards = e.target.checked;
    renderDomainsGrid();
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

  document.getElementById('btn-refresh-timeline').onclick = loadTimelineAndHealth;
  document.getElementById('btn-refresh-health').onclick = loadTimelineAndHealth;
}

/* ==================== 初始化 ==================== */
applyTheme(getSavedTheme(), { persist: false });
bindEvents();
await loadBootstrap();
loadGitStatus(false);
