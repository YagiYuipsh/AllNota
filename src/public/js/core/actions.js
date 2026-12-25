import { apiRequest } from '../api.js';
import { notifyStateChange, state } from './state.js';
import { renderCorruptedBanner, renderTopBar, showToast } from './ui.js';

export async function loadBootstrap() {
  const data = await apiRequest(`/api/bootstrap?includePrivate=${state.includePrivate}`);
  state.bootstrap = data;
  renderTopBar();
  renderCorruptedBanner();
  notifyStateChange('bootstrap');
}

export async function loadGitStatus(force = false) {
  try {
    const qs = new URLSearchParams();
    if (force) qs.set('force', '1');
    if (state.syncShowPaused) qs.set('includePaused', 'true');
    const query = qs.toString() ? `?${qs.toString()}` : '';
    state.gitStatus = await apiRequest(`/api/git/status${query}`);
    renderTopBar();
    notifyStateChange('git');
  } catch (err) {
    showToast(`读取 Git 状态失败: ${err.message}`);
  }
}

export async function toggleProjectStatus(projectId, nextStatus) {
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
