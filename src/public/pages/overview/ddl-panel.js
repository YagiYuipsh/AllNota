import { apiRequest, escapeHtml, formatDueBadge } from '../../js/api.js';
import { loadBootstrap } from '../../js/core/actions.js';
import { state } from '../../js/core/state.js';
import { closeModal, openModal, showToast } from '../../js/core/ui.js';

export function syncDdlCourseVisibility() {
  const ddlProjectEl = document.getElementById('ddl-project');
  const courseInput = document.getElementById('ddl-course');
  if (!ddlProjectEl || !courseInput) return;

  const projId = ddlProjectEl.value;
  const proj = state.bootstrap?.workspace?.projects?.find((p) => p.id === projId);
  if (proj?.requiresCourseForDeadline) {
    courseInput.required = true;
    courseInput.placeholder = '课程必填 (如 CS101)';
    courseInput.classList.remove('hidden');
  } else {
    courseInput.required = false;
    courseInput.placeholder = '标签/子项 (选填)';
  }
}

export function populateDdlProjectSelect(projects) {
  const ddlSel = document.getElementById('ddl-project');
  if (!ddlSel) return;
  const prevDdl = ddlSel.value || 'study-courses';
  ddlSel.innerHTML = projects
    .map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}${p.status === 'paused' ? ' (已暂停)' : ''}</option>`)
    .join('');
  if ([...ddlSel.options].some((o) => o.value === prevDdl)) ddlSel.value = prevDdl;
  syncDdlCourseVisibility();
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
      try {
        await apiRequest('/api/deadlines', {
          method: 'POST',
          body: { ...pendingPayload, force: true, ackDuplicate: true },
        });
        closeModal();
        document.getElementById('ddl-title').value = '';
        showToast('已确认非重复并添加 DDL');
        await loadBootstrap();
      } catch (err) {
        showToast(err.message);
      }
    };

    body.querySelectorAll('[data-reschedule-id]').forEach((btn) => {
      btn.onclick = async () => {
        try {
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
        } catch (err) {
          showToast(err.message);
        }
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
        try {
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
        } catch (err) {
          showToast(err.message);
        }
      };
    });
    body.querySelectorAll('[data-done-id]').forEach((btn) => {
      btn.onclick = async () => {
        try {
          await apiRequest('/api/deadlines', {
            method: 'PATCH',
            body: { projectId: btn.dataset.project, id: btn.dataset.doneId, status: 'done' },
          });
          closeModal();
          await loadBootstrap();
        } catch (err) {
          showToast(err.message);
        }
      };
    });
  });
}

export function renderDeadlinesPanel() {
  if (!state.bootstrap) return;
  const all = state.bootstrap.deadlines || [];
  const filtered = all.filter((d) => {
    const st = d.status || 'todo';
    if (state.ddlFilter === 'all') return true;
    return st === state.ddlFilter;
  });

  const suspected = state.bootstrap.suspectedDuplicates || [];
  const dupBanner = document.getElementById('ddl-dup-banner');
  if (dupBanner) {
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
  }

  const listEl = document.getElementById('ddl-list');
  if (!listEl) return;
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
      try {
        await apiRequest('/api/deadlines', {
          method: 'PATCH',
          body: {
            projectId: btn.dataset.project,
            id: btn.dataset.ddlToggle,
            status: btn.dataset.next,
          },
        });
        await loadBootstrap();
      } catch (err) {
        showToast(err.message);
      }
    };
  });
}

export function bindDdlPanelEvents() {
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
}
