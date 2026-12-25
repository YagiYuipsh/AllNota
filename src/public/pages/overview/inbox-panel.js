import { apiRequest, escapeHtml, formatShortTime } from '../../js/api.js';
import { loadBootstrap } from '../../js/core/actions.js';
import { state } from '../../js/core/state.js';
import { showToast } from '../../js/core/ui.js';

export function populateInboxProjectSelect(projects) {
  const inboxSel = document.getElementById('inbox-project');
  if (!inboxSel) return;
  const prevInbox = inboxSel.value || '_unsorted';
  inboxSel.innerHTML = [
    '<option value="_unsorted">未归类灵感 (_unsorted)</option>',
    ...projects.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`),
  ].join('');
  if ([...inboxSel.options].some((o) => o.value === prevInbox)) inboxSel.value = prevInbox;
}

export function renderInboxPanel() {
  if (!state.bootstrap) return;
  const items = state.bootstrap.inbox || [];
  const badgeEl = document.getElementById('inbox-count-badge');
  if (badgeEl) badgeEl.textContent = `${items.length} 条未处理`;

  const listEl = document.getElementById('inbox-list');
  if (!listEl) return;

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
      try {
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
      } catch (err) {
        showToast(err.message);
      }
    };
  });

  listEl.querySelectorAll('[data-archive-id]').forEach((btn) => {
    btn.onclick = async () => {
      try {
        await apiRequest('/api/inbox', {
          method: 'PATCH',
          body: { projectId: btn.dataset.src, id: btn.dataset.archiveId, status: 'archived' },
        });
        await loadBootstrap();
      } catch (err) {
        showToast(err.message);
      }
    };
  });
}

export function bindInboxPanelEvents() {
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
}
