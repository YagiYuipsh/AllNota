import { apiRequest, escapeHtml } from '../api.js';
import { loadBootstrap, loadGitStatus } from '../core/actions.js';
import { notifyStateChange, state } from '../core/state.js';
import { closeModal, openModal, openPathInExplorer, showToast } from '../core/ui.js';

export function openSettingsModal() {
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
        notifyStateChange('settings');
      } catch (err) {
        showToast(`保存失败: ${err.message}`);
      }
    };
  });
}
