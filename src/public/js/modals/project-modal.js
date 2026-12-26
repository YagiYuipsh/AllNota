import { apiRequest, escapeHtml } from '../api.js';
import { loadBootstrap, loadGitStatus } from '../core/actions.js';
import { notifyStateChange, state } from '../core/state.js';
import { bindDirectoryPickers, closeModal, openModal, showToast } from '../core/ui.js';

function parseDocsInput(rawText) {
  return String(rawText || '')
    .split(/[\r\n,]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function openProjectFormModal(existingProject = null) {
  const isEdit = Boolean(existingProject);
  const domains = state.bootstrap?.workspace?.domains || [];
  const machine = state.bootstrap?.machine || {};
  const existingOverrides = machine.projectOverrides || {};
  const currentOverride = isEdit ? (existingOverrides[existingProject.id] || {}) : {};
  const isAllNotaSelf = isEdit && existingProject.id === 'allnota';
  const isExternalAcademic = isEdit && existingProject.externalRootKey === 'academicRoot';
  const canBindLocalPath = !isAllNotaSelf && !isExternalAcademic;

  const defaultDomain = isEdit
    ? existingProject.domain
    : (domains.find((d) => d.id === 'projects')?.id || domains[0]?.id || '');

  const title = isEdit
    ? `✏️ 编辑项目 · ${existingProject.name}`
    : '➕ 新增工作台项目（写入共享 workspace.json，云盘自动同步）';

  const hasAdvancedValues = isEdit && Boolean(
    existingProject.repoRelativePath || existingProject.syncPriority,
  );

  openModal(title, `
    <form id="form-project-crud">
      <div class="form-grid-2">
        <div class="form-field">
          <label>项目 ID（唯一英文 slug，如 my-app）</label>
          <input
            type="text"
            id="proj-id"
            value="${escapeHtml(isEdit ? existingProject.id : '')}"
            placeholder="例如 my-new-app"
            pattern="[a-z0-9][a-z0-9_-]{1,59}"
            ${isEdit ? 'disabled' : 'required'}
          />
        </div>
        <div class="form-field">
          <label>归属领域 (domain)</label>
          <select id="proj-domain" required>
            ${domains.map((d) => `<option value="${escapeHtml(d.id)}" ${d.id === defaultDomain ? 'selected' : ''}>${escapeHtml(d.label)} (${escapeHtml(d.id)})</option>`).join('')}
          </select>
        </div>
      </div>

      <div class="form-field" style="margin-top:10px;">
        <label>项目显示名称</label>
        <input
          type="text"
          id="proj-name"
          value="${escapeHtml(isEdit ? existingProject.name : '')}"
          placeholder="例如 My Awesome App"
          required
        />
      </div>

      ${!isExternalAcademic ? `
        <div class="form-field" style="margin-top:10px;">
          <label>默认共享相对路径 (relativePath · 相对于各自电脑的 workspaceRoot，可留空)</label>
          <input
            type="text"
            id="proj-rel-path"
            value="${escapeHtml(isEdit ? (existingProject.relativePath || '') : '')}"
            placeholder="例如 projects/active/my-new-app（各设备路径不同时可留空，改用下方本机路径）"
          />
        </div>
      ` : ''}

      <div class="form-field" style="margin-top:10px;">
        <label>Git 仓库远端地址 (repoUrl · 可选，供跨设备克隆参考)</label>
        <input
          type="text"
          id="proj-repo-url"
          value="${escapeHtml(isEdit ? (existingProject.repoUrl || '') : '')}"
          placeholder="例如 https://github.com/user/repo.git 或 git@github.com:user/repo.git"
        />
      </div>

      <div class="form-grid-2" style="margin-top:10px;">
        <div class="form-field">
          <label>工作台状态 (status)</label>
          <select id="proj-status" ${isAllNotaSelf ? 'disabled' : ''}>
            <option value="active" ${(!isEdit || existingProject.status !== 'paused') ? 'selected' : ''}>active（正常提醒与同步）</option>
            <option value="paused" ${(isEdit && existingProject.status === 'paused') ? 'selected' : ''}>paused（免打扰静默）</option>
          </select>
        </div>
        <div class="form-field" style="justify-content:flex-end;">
          <div class="row-actions" style="min-height:32px;">
            <label class="checkbox-label">
              <input type="checkbox" id="proj-sync-repo" ${(isEdit ? existingProject.syncRepo : true) ? 'checked' : ''} ${(isAllNotaSelf || isExternalAcademic) ? 'disabled' : ''} />
              纳入 Git 同步中心
            </label>
            <label class="checkbox-label">
              <input type="checkbox" id="proj-private" ${(isEdit && existingProject.isPrivate) ? 'checked' : ''} ${(isAllNotaSelf || isExternalAcademic) ? 'disabled' : ''} />
              隐私板块 (isPrivate)
            </label>
          </div>
        </div>
      </div>

      <div class="form-field" style="margin-top:10px;">
        <label>常用预览文档 (docs · 逗号或换行分隔，相对于项目目录)</label>
        <input
          type="text"
          id="proj-docs"
          value="${escapeHtml(isEdit ? (existingProject.docs || []).join(', ') : 'AGENTS.md, README.md')}"
          placeholder="例如 AGENTS.md, README.md"
        />
      </div>

      ${canBindLocalPath ? `
        <div class="form-field" style="margin-top:10px;">
          <label>当前电脑专属路径（可选 · 仅存本机 machine.local.json，不影响其他设备）</label>
          <div class="input-with-picker">
            <input
              type="text"
              id="proj-local-path"
              value="${escapeHtml(currentOverride.path || '')}"
              placeholder="留空走默认相对路径；若本机放在独立位置可选取绝对路径，如 E:\\Code\\my-app"
              ${currentOverride.notPresent ? 'disabled' : ''}
            />
            <button
              type="button"
              class="btn btn-sm btn-pick-dir"
              data-pick-target="#proj-local-path"
              data-pick-title="选择项目在本机的文件夹目录"
              data-pick-fallback="${escapeHtml((isEdit && existingProject.resolvedPath) || machine.workspaceRoot || '')}"
              ${currentOverride.notPresent ? 'disabled' : ''}
            >📂 选择...</button>
          </div>
          ${currentOverride.notPresent ? '<div class="record-meta">当前已在「⚙ 设置」中将此项目标记为「本机无此项目」。</div>' : ''}
        </div>
      ` : ''}

      <details class="form-details" style="margin-top:10px;" ${hasAdvancedValues ? 'open' : ''}>
        <summary>高级选项（独立 Git 仓库相对路径、同步排序权重）</summary>
        <div class="form-grid-2" style="margin-top:8px;">
          ${!isExternalAcademic ? `
            <div class="form-field">
              <label>Git 仓库相对路径 (repoRelativePath · 留空同 relativePath)</label>
              <input
                type="text"
                id="proj-repo-rel-path"
                value="${escapeHtml(isEdit ? (existingProject.repoRelativePath || '') : '')}"
                placeholder="例如 personal（当项目是仓库子目录时填）"
              />
            </div>
          ` : ''}
          <div class="form-field">
            <label>同步排序权重 (syncPriority · 1~99，越小越靠前)</label>
            <input
              type="text"
              id="proj-sync-priority"
              value="${escapeHtml(isEdit && existingProject.syncPriority ? String(existingProject.syncPriority) : '')}"
              placeholder="留空自动分配"
            />
          </div>
        </div>
      </details>

      <div class="row-actions" style="justify-content:flex-end;margin-top:14px;">
        <button type="button" id="btn-cancel-proj" class="btn btn-ghost btn-sm">取消</button>
        <button type="submit" class="btn btn-primary btn-sm">${isEdit ? '保存项目修改' : '创建并同步项目'}</button>
      </div>
    </form>
  `, (body) => {
    body.querySelector('#btn-cancel-proj').onclick = () => closeModal();
    bindDirectoryPickers(body);

    const idInput = body.querySelector('#proj-id');
    if (idInput && !isEdit) {
      idInput.onblur = () => {
        idInput.value = idInput.value.trim().toLowerCase().replace(/\s+/g, '-');
      };
    }

    body.querySelector('#form-project-crud').onsubmit = async (e) => {
      e.preventDefault();
      const rawId = isEdit ? existingProject.id : body.querySelector('#proj-id').value.trim().toLowerCase();
      const name = body.querySelector('#proj-name').value.trim();
      const domain = body.querySelector('#proj-domain').value;
      const status = body.querySelector('#proj-status').value;
      const syncRepo = body.querySelector('#proj-sync-repo').checked;
      const isPrivate = body.querySelector('#proj-private').checked;
      const docs = parseDocsInput(body.querySelector('#proj-docs').value);
      const repoUrl = body.querySelector('#proj-repo-url').value.trim();
      const relPathEl = body.querySelector('#proj-rel-path');
      const relativePath = relPathEl ? relPathEl.value.trim() : undefined;
      const repoRelEl = body.querySelector('#proj-repo-rel-path');
      const repoRelativePath = repoRelEl ? repoRelEl.value.trim() : undefined;
      const prioRaw = body.querySelector('#proj-sync-priority').value.trim();

      let syncPriority;
      if (prioRaw) {
        if (!/^\d+$/.test(prioRaw)) {
          showToast('syncPriority 必须是 1~99 之间的整数');
          return;
        }
        syncPriority = Number.parseInt(prioRaw, 10);
      }

      const payload = {
        ...(isEdit ? { projectId: rawId } : { id: rawId }),
        ...(isEdit && state.includePrivate ? { allowPrivate: true } : {}),
        name,
        domain,
        ...(isAllNotaSelf ? {} : { status }),
        ...((isAllNotaSelf || isExternalAcademic) ? {} : { syncRepo, isPrivate }),
        ...(relativePath !== undefined ? { relativePath } : {}),
        ...(repoRelativePath !== undefined ? { repoRelativePath } : {}),
        repoUrl,
        docs,
        ...(syncPriority !== undefined ? { syncPriority } : {}),
      };

      try {
        const res = await apiRequest('/api/projects', {
          method: isEdit ? 'PATCH' : 'POST',
          body: payload,
        });

        const localPathEl = body.querySelector('#proj-local-path');
        let localPathNotice = '';
        let localPathFailed = false;
        if (canBindLocalPath && localPathEl && !localPathEl.disabled) {
          const nextLocalPath = localPathEl.value.trim();
          const prevLocalPath = currentOverride.path || '';
          if (nextLocalPath !== prevLocalPath) {
            const nextOverrides = { ...existingOverrides };
            const entry = { ...(nextOverrides[res.project.id] || {}) };
            if (nextLocalPath) {
              entry.path = nextLocalPath;
            } else {
              delete entry.path;
            }
            if (Object.keys(entry).length > 0) {
              nextOverrides[res.project.id] = entry;
            } else {
              delete nextOverrides[res.project.id];
            }
            try {
              await apiRequest('/api/settings/local', {
                method: 'POST',
                body: { projectOverrides: nextOverrides },
              });
              localPathNotice = nextLocalPath ? '（并已绑定本机路径）' : '（并已清除本机路径覆写）';
            } catch (localErr) {
              localPathFailed = true;
              showToast(`项目元数据已保存，但本机路径校验未通过: ${localErr.message}`);
            }
          }
        }

        await loadBootstrap();
        await loadGitStatus(true);
        notifyStateChange('projects');
        closeModal();
        if (!localPathFailed) {
          showToast(`${isEdit ? '已更新项目' : '已新增项目'}「${res.project.name}」${localPathNotice}`);
        }
      } catch (err) {
        showToast(`${isEdit ? '保存失败' : '创建失败'}: ${err.message}`);
      }
    };
  });
}

export function openCreateProjectModal() {
  openProjectFormModal(null);
}

export function openEditProjectModal(projectId) {
  const proj = (state.bootstrap?.workspace?.projects || []).find((p) => p.id === projectId);
  if (!proj) {
    showToast(`未找到项目: ${projectId}`);
    return;
  }
  openProjectFormModal(proj);
}
