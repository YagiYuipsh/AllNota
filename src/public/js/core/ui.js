import { apiRequest } from '../api.js';
import { state } from './state.js';

export function showToast(text) {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = text;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

export function openModal(title, htmlContent, onMount) {
  document.getElementById('modal-title').textContent = title;
  const body = document.getElementById('modal-body');
  body.innerHTML = htmlContent;
  document.getElementById('modal-backdrop').classList.remove('hidden');
  if (onMount) onMount(body);
}

export function closeModal() {
  const backdrop = document.getElementById('modal-backdrop');
  if (!backdrop || backdrop.classList.contains('hidden')) return;
  backdrop.classList.add('hidden');
  document.getElementById('modal-body').innerHTML = '';
}

export function initModalControls() {
  document.getElementById('modal-close').onclick = closeModal;
  document.getElementById('modal-backdrop').onclick = (e) => {
    if (e.target.id === 'modal-backdrop') closeModal();
  };
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeModal();
    }
  });
}

export async function openPathInExplorer(payload) {
  try {
    await apiRequest('/api/open-explorer', { method: 'POST', body: payload });
    showToast(payload.select ? '已在资源管理器定位并高亮文件' : '已打开文件夹');
  } catch (err) {
    showToast(`打开失败: ${err.message}`);
  }
}

export async function pickDirectoryIntoInput(inputEl, {
  title = '选择本地文件夹',
  fallbackDir = '',
  triggerBtn = null,
} = {}) {
  if (!inputEl || inputEl.disabled) return null;
  const originalLabel = triggerBtn ? triggerBtn.textContent : '';
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.textContent = '选择中...';
  }
  try {
    const initialDir = (inputEl.value || '').trim() || fallbackDir || '';
    const res = await apiRequest('/api/pick-directory', {
      method: 'POST',
      body: { title, initialDir },
    });
    if (!res.cancelled && res.path) {
      inputEl.value = res.path;
      inputEl.dispatchEvent(new Event('input', { bubbles: true }));
      inputEl.dispatchEvent(new Event('change', { bubbles: true }));
      inputEl.focus();
      showToast('已填入所选目录路径');
      return res.path;
    }
    return null;
  } catch (err) {
    showToast(`选择目录失败: ${err.message}`);
    return null;
  } finally {
    if (triggerBtn) {
      triggerBtn.textContent = originalLabel;
      triggerBtn.disabled = Boolean(inputEl.disabled);
    }
  }
}

export function bindDirectoryPickers(containerEl) {
  if (!containerEl) return;
  containerEl.querySelectorAll('[data-pick-target]').forEach((btn) => {
    btn.onclick = () => {
      const selector = btn.dataset.pickTarget;
      const inputEl = selector ? containerEl.querySelector(selector) : null;
      if (!inputEl) return;
      pickDirectoryIntoInput(inputEl, {
        title: btn.dataset.pickTitle || '选择本地文件夹',
        fallbackDir: btn.dataset.pickFallback || '',
        triggerBtn: btn,
      });
    };
  });
}

export function renderTopBar() {
  const machine = state.bootstrap?.machine;
  if (machine) {
    document.getElementById('machine-badge').textContent = machine.machineName;
  }

  const privBtn = document.getElementById('btn-privacy-toggle');
  if (privBtn) {
    privBtn.textContent = state.includePrivate ? '🔓 隐私已展开' : '🔒 隐私已折叠';
  }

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
  if (syncDot) {
    if (sum && (sum.dirtyRepos > 0 || sum.aheadRepos > 0 || sum.behindRepos > 0 || sum.staleHandoffRepos > 0)) {
      syncDot.classList.remove('hidden');
    } else {
      syncDot.classList.add('hidden');
    }
  }
}

export function renderCorruptedBanner() {
  const corrupted = state.bootstrap?.overview?.corruptedFiles || [];
  const banner = document.getElementById('corrupted-banner');
  if (!banner) return;
  if (corrupted.length === 0) {
    banner.classList.add('hidden');
    return;
  }
  banner.textContent = `⚠️ 检测到 ${corrupted.length} 个损坏 JSON 数据文件已被安全跳过：${corrupted.map((c) => c.path).join(', ')}`;
  banner.classList.remove('hidden');
}
