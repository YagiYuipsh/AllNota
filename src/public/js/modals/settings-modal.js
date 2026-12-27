import { apiRequest, escapeHtml } from '../api.js';
import { loadBootstrap, loadGitStatus } from '../core/actions.js';
import { notifyStateChange, state } from '../core/state.js';
import { bindDirectoryPickers, closeModal, openModal, openPathInExplorer, showToast } from '../core/ui.js';

function renderProjectOverrideRows(projects, overrides, defaultFallbackDir = '') {
  const configurable = projects.filter((p) => p.id !== 'allnota' && p.externalRootKey !== 'academicRoot');
  if (configurable.length === 0) {
    return '<div class="record-meta">当前暂无可单独配置路径的项目。</div>';
  }

  return configurable.map((proj) => {
    const ov = overrides?.[proj.id] || {};
    const isNotPresent = ov.notPresent === true;
    const customPath = ov.path || '';
    const customRepoPath = ov.repoPath || '';
    const hasSeparateRepo = Boolean(
      customRepoPath || (proj.repoRelativePath && proj.repoRelativePath !== proj.relativePath),
    );
    const rowFallback = proj.resolvedPath || defaultFallbackDir || '';

    let statusBadge = '';
    if (isNotPresent) {
      statusBadge = '<span class="badge badge-neutral">本机无此项目</span>';
    } else if (proj.pathSource === 'override') {
      statusBadge = proj.pathExists
        ? '<span class="badge badge-info">自定义路径 · 存在</span>'
        : '<span class="badge badge-warn">自定义路径 · 未找到</span>';
    } else if (proj.pathExists) {
      statusBadge = '<span class="badge badge-ok">默认路径 · 存在</span>';
    } else {
      statusBadge = '<span class="badge badge-neutral">默认路径 · 未找到</span>';
    }

    const defaultHint = proj.relativePath
      ? `默认相对路径：${proj.relativePath}${proj.repoRelativePath && proj.repoRelativePath !== proj.relativePath ? `（仓库：${proj.repoRelativePath}）` : ''}`
      : '未配置默认相对路径';

    return `
      <div class="override-row ${isNotPresent ? 'override-disabled' : ''}" data-override-project="${escapeHtml(proj.id)}">
        <div class="override-row-top">
          <div class="record-title-row">
            <strong>${escapeHtml(proj.name)}</strong>
            <span class="record-meta">${escapeHtml(proj.id)}</span>
            ${statusBadge}
          </div>
          <label class="checkbox-label">
            <input type="checkbox" data-ov-not-present="${escapeHtml(proj.id)}" ${isNotPresent ? 'checked' : ''} />
            本机无此项目
          </label>
        </div>
        <div class="record-meta">${escapeHtml(defaultHint)}</div>
        <div class="input-with-picker">
          <input
            type="text"
            class="override-input"
            data-ov-path="${escapeHtml(proj.id)}"
            value="${escapeHtml(customPath)}"
            placeholder="留空走默认工作区路径，或选本机绝对路径（如 E:\\Code\\${escapeHtml(proj.id)}）"
            ${isNotPresent ? 'disabled' : ''}
          />
          <button
            type="button"
            class="btn btn-xs btn-pick-dir"
            data-pick-target="[data-ov-path=&quot;${escapeHtml(proj.id)}&quot;]"
            data-pick-title="选择项目「${escapeHtml(proj.name)}」的本机目录"
            data-pick-fallback="${escapeHtml(rowFallback)}"
            ${isNotPresent ? 'disabled' : ''}
          >📂 选择...</button>
        </div>
        ${proj.syncRepo ? `
          <div class="override-repo-wrap ${hasSeparateRepo ? '' : 'hidden'}" data-ov-repo-wrap="${escapeHtml(proj.id)}">
            <div class="input-with-picker">
              <input
                type="text"
                class="override-input"
                data-ov-repo="${escapeHtml(proj.id)}"
                value="${escapeHtml(customRepoPath)}"
                placeholder="可选：本机 Git 仓库根目录（留空则跟随上方项目路径）"
                ${isNotPresent ? 'disabled' : ''}
              />
              <button
                type="button"
                class="btn btn-xs btn-pick-dir"
                data-pick-target="[data-ov-repo=&quot;${escapeHtml(proj.id)}&quot;]"
                data-pick-title="选择项目「${escapeHtml(proj.name)}」的 Git 仓库根目录"
                data-pick-fallback="${escapeHtml(proj.resolvedRepoPath || rowFallback)}"
                ${isNotPresent ? 'disabled' : ''}
              >📂 选择...</button>
            </div>
          </div>
          ${!hasSeparateRepo ? `
            <div>
              <button type="button" class="btn btn-xs btn-ghost" data-ov-toggle-repo="${escapeHtml(proj.id)}">+ 单独指定 Git 仓库根目录</button>
            </div>
          ` : ''}
        ` : ''}
      </div>
    `;
  }).join('');
}

export function openSettingsModal({ focusProjectId = null, focusField = null } = {}) {
  const m = state.bootstrap?.machine || {};
  const projects = state.bootstrap?.workspace?.projects || [];
  const overrides = m.projectOverrides || {};

  openModal('⚙ 本机专属配置 (machine.local.json · 不入 Git / 不入云盘)', `
    <form id="form-local-settings">
      <div class="form-field">
        <label>本机标识名 (仅保留英文字母/数字/短横线，用于区分两地交接来源)</label>
        <input type="text" id="cfg-machine" value="${escapeHtml(m.machineName || '')}" required />
      </div>
      <div class="form-field" style="margin-top:10px;">
        <label>工作台数据目录 (dataDir · 推荐选 Google Drive 同步文件夹，留空默认本机 data/)</label>
        <div class="input-with-picker">
          <input type="text" id="cfg-datadir" value="${escapeHtml(m.dataDir || '')}" placeholder="例如 G:\\我的云端硬盘\\AllNota-Data" />
          <button
            type="button"
            class="btn btn-sm btn-pick-dir"
            data-pick-target="#cfg-datadir"
            data-pick-title="选择 AllNota 工作台数据目录 (dataDir)"
            data-pick-fallback="${escapeHtml(m.effectiveDataDir || '')}"
          >📂 选择...</button>
        </div>
        <div class="record-meta">
          当前生效：${escapeHtml(m.effectiveDataDir || 'data/')}。若新目录为空会自动迁移当前数据过去；另一台电脑选同一云盘目录则直接接入已有数据（不覆盖）。
        </div>
      </div>
      <div class="form-field" style="margin-top:10px;">
        <label>本机默认工作区根目录 (workspaceRoot · 留空自动推导，两台电脑项目父目录不同时可覆盖)</label>
        <div class="input-with-picker">
          <input type="text" id="cfg-workspace-root" value="${escapeHtml(m.workspaceRootConfigured || '')}" placeholder="留空自动推导：${escapeHtml(m.defaultWorkspaceRoot || '')}" />
          <button
            type="button"
            class="btn btn-sm btn-pick-dir"
            data-pick-target="#cfg-workspace-root"
            data-pick-title="选择本机默认工作区根目录 (workspaceRoot)"
            data-pick-fallback="${escapeHtml(m.workspaceRoot || m.defaultWorkspaceRoot || '')}"
          >📂 选择...</button>
        </div>
        <div class="record-meta">
          当前生效：${escapeHtml(m.workspaceRoot || '')}（所有未单独覆写的相对路径项目均基于此目录解析；AllNota 自身固定指向当前程序目录）。
        </div>
      </div>
      <div class="form-field" style="margin-top:10px;">
        <label>学习资料根目录 (academicRoot)</label>
        <div class="input-with-picker">
          <input type="text" id="cfg-academic" value="${escapeHtml(m.academicRoot || '')}" placeholder="例如 D:\\Study" />
          <button
            type="button"
            class="btn btn-sm btn-pick-dir"
            data-pick-target="#cfg-academic"
            data-pick-title="选择学习资料根目录 (academicRoot)"
            data-pick-fallback="${escapeHtml(m.academicRoot || '')}"
          >📂 选择...</button>
        </div>
      </div>
      <div class="form-field" style="margin-top:10px;">
        <label>日志级别</label>
        <select id="cfg-loglevel">
          ${['info', 'debug', 'warn', 'error'].map((lv) => `<option value="${lv}" ${m.logLevel === lv ? 'selected' : ''}>${lv}</option>`).join('')}
        </select>
      </div>

      <div class="override-section">
        <div class="override-section-header">
          <div>
            <strong>本机项目路径映射（类似 .env · 仅当前电脑生效）</strong>
            <div class="record-meta">不同电脑项目位置不同时可逐项选择文件夹路径；勾选「本机无此项目」可静默跳过该项目的本机 Git 扫描，不影响另一台电脑状态。</div>
          </div>
        </div>
        <div id="cfg-project-overrides" class="override-list">
          ${renderProjectOverrideRows(projects, overrides, m.workspaceRoot || '')}
        </div>
      </div>

      <div class="row-actions" style="justify-content:space-between;margin-top:14px;">
        <button type="button" id="btn-modal-open-datadir" class="btn btn-ghost btn-sm">📂 打开当前数据目录</button>
        <button type="submit" class="btn btn-primary btn-sm">保存本机配置</button>
      </div>
    </form>
  `, (body) => {
    body.querySelector('#btn-modal-open-datadir').onclick = () => openPathInExplorer({ openDataDir: true });
    bindDirectoryPickers(body);

    if (focusField === 'academicRoot') {
      const acadInput = body.querySelector('#cfg-academic');
      acadInput?.focus();
      acadInput?.select();
    } else if (focusProjectId) {
      const targetRow = Array.from(body.querySelectorAll('[data-override-project]'))
        .find((el) => el.dataset.overrideProject === focusProjectId);
      if (targetRow) {
        targetRow.classList.add('override-highlight');
        targetRow.scrollIntoView({ behavior: 'smooth', block: 'center' });
        const input = targetRow.querySelector('input[type="text"]');
        if (input && !input.disabled) input.focus();
      }
    }

    body.querySelectorAll('[data-ov-not-present]').forEach((chk) => {
      chk.onchange = () => {
        const pid = chk.dataset.ovNotPresent;
        const row = body.querySelector(`[data-override-project="${pid}"]`);
        const disabled = chk.checked;
        row?.classList.toggle('override-disabled', disabled);
        row?.querySelectorAll('input[type="text"], .btn-pick-dir').forEach((el) => {
          el.disabled = disabled;
        });
      };
    });

    body.querySelectorAll('[data-ov-toggle-repo]').forEach((btn) => {
      btn.onclick = () => {
        const pid = btn.dataset.ovToggleRepo;
        const wrap = body.querySelector(`[data-ov-repo-wrap="${pid}"]`);
        wrap?.classList.remove('hidden');
        btn.classList.add('hidden');
      };
    });

    body.querySelector('#form-local-settings').onsubmit = async (e) => {
      e.preventDefault();
      const nextOverrides = {};
      body.querySelectorAll('[data-override-project]').forEach((row) => {
        const pid = row.dataset.overrideProject;
        const notPresent = Boolean(row.querySelector(`[data-ov-not-present="${pid}"]`)?.checked);
        const pathVal = (row.querySelector(`[data-ov-path="${pid}"]`)?.value || '').trim();
        const repoVal = (row.querySelector(`[data-ov-repo="${pid}"]`)?.value || '').trim();

        const entry = {};
        if (pathVal) entry.path = pathVal;
        if (repoVal) entry.repoPath = repoVal;
        if (notPresent) entry.notPresent = true;
        if (Object.keys(entry).length > 0) {
          nextOverrides[pid] = entry;
        }
      });

      try {
        const res = await apiRequest('/api/settings/local', {
          method: 'POST',
          body: {
            machineName: body.querySelector('#cfg-machine').value,
            dataDir: body.querySelector('#cfg-datadir').value,
            workspaceRoot: body.querySelector('#cfg-workspace-root').value,
            academicRoot: body.querySelector('#cfg-academic').value,
            logLevel: body.querySelector('#cfg-loglevel').value,
            projectOverrides: nextOverrides,
          },
        });
        closeModal();
        if (res.migration?.migrated) {
          showToast('本机配置已保存，并将现有数据自动迁移至新目录');
        } else if (res.migration?.reusedExisting) {
          showToast('本机配置已保存，已接入目标目录中的已有数据（未覆盖）');
        } else {
          showToast('本机配置与项目路径映射已保存并即时生效');
        }
        await loadBootstrap();
        await loadGitStatus(true);
        notifyStateChange('settings');
      } catch (err) {
        showToast(`保存失败: ${err.message}`);
      }
    };
  });
}
