import { apiRequest } from '../api.js';
import { notifyStateChange, state } from './state.js';
import { renderCorruptedBanner, renderTopBar, showToast } from './ui.js';

export function buildGitCloneCommand(repoUrl) {
  if (typeof repoUrl !== 'string') return '';
  const cleaned = repoUrl.trim();
  if (!cleaned) return '';
  return `git clone ${cleaned}`;
}

export async function copyGitCloneCommand(repoUrl) {
  const cmd = buildGitCloneCommand(repoUrl);
  if (!cmd) {
    showToast('该项目尚未登记 Git 远端地址');
    return false;
  }
  try {
    await navigator.clipboard.writeText(cmd);
    showToast(`已复制克隆命令：${cmd}`);
    return true;
  } catch {
    showToast(`请手动复制：${cmd}`);
    return false;
  }
}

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

export async function quickBindProjectLocalPath(project, { triggerBtn = null, bindTarget = 'project' } = {}) {
  if (!project || !project.id || project.id === 'allnota') return { cancelled: true };
  const originalLabel = triggerBtn ? triggerBtn.textContent : '';
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.textContent = '选择中...';
  }
  try {
    const machine = state.bootstrap?.machine || {};
    const wsProj = (state.bootstrap?.workspace?.projects || []).find((p) => p.id === project.id) || project;
    const initialDir = project.resolvedPath || project.repoPath || wsProj.resolvedPath || machine.workspaceRoot || '';
    const hasSplitRepoSubdir = Boolean(
      wsProj.repoRelativePath && wsProj.repoRelativePath !== wsProj.relativePath,
    );
    const titleLabel = bindTarget === 'repo' && hasSplitRepoSubdir
      ? `选择项目「${project.name || project.id}」的本机 Git 仓库根目录`
      : `选择项目「${project.name || project.id}」在本机的文件夹`;

    const picked = await apiRequest('/api/pick-directory', {
      method: 'POST',
      body: {
        title: titleLabel,
        initialDir,
      },
    });
    if (picked.cancelled || !picked.path) {
      return { cancelled: true };
    }

    const existingOverrides = machine.projectOverrides || {};
    const prevEntry = existingOverrides[project.id] || {};
    const nextEntry = { ...prevEntry };
    delete nextEntry.notPresent;

    if (bindTarget === 'repo' && hasSplitRepoSubdir) {
      nextEntry.repoPath = picked.path;
      if (!wsProj.pathExists) {
        nextEntry.path = picked.path;
      }
    } else {
      nextEntry.path = picked.path;
      // 清除可能残留的失效独立 repoPath，防止旧 repoPath 覆盖新选路径导致 Git 扫描仍报缺失
      delete nextEntry.repoPath;
    }

    const nextOverrides = {
      ...existingOverrides,
      [project.id]: nextEntry,
    };

    await apiRequest('/api/settings/local', {
      method: 'POST',
      body: { projectOverrides: nextOverrides },
    });
    showToast(`已将「${project.name || project.id}」绑定到本机目录：${picked.path}`);
    await loadBootstrap();
    await loadGitStatus(true);
    notifyStateChange('settings');
    return { cancelled: false, path: picked.path };
  } catch (err) {
    showToast(`绑定本机目录失败: ${err.message}`);
    return { cancelled: false, error: err.message };
  } finally {
    if (triggerBtn) {
      triggerBtn.textContent = originalLabel;
      triggerBtn.disabled = false;
    }
  }
}

export async function quickMarkProjectNotPresent(project, { triggerBtn = null } = {}) {
  if (!project || !project.id || project.id === 'allnota') return false;
  if (triggerBtn) triggerBtn.disabled = true;
  try {
    const machine = state.bootstrap?.machine || {};
    const existingOverrides = machine.projectOverrides || {};
    const prevEntry = existingOverrides[project.id] || {};
    const nextOverrides = {
      ...existingOverrides,
      [project.id]: { ...prevEntry, notPresent: true },
    };

    await apiRequest('/api/settings/local', {
      method: 'POST',
      body: { projectOverrides: nextOverrides },
    });
    showToast(`已在本机标记「${project.name || project.id}」为无此项目（仅云端记录，不影响其他设备）`);
    await loadBootstrap();
    await loadGitStatus(true);
    notifyStateChange('settings');
    return true;
  } catch (err) {
    showToast(`标记失败: ${err.message}`);
    return false;
  } finally {
    if (triggerBtn) triggerBtn.disabled = false;
  }
}
