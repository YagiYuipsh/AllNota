import { initAcademicPage, loadAcademicPage } from '../pages/academic/index.js';
import { initOverviewPage } from '../pages/overview/index.js';
import { initSyncPage, renderSyncPage } from '../pages/sync/index.js';
import { initTimelinePage, loadTimelinePage } from '../pages/timeline/index.js';
import { loadBootstrap, loadGitStatus } from './core/actions.js';
import { notifyStateChange, registerTabSwitcher, state } from './core/state.js';
import { initThemeControls } from './core/theme.js';
import { initModalControls, openPathInExplorer } from './core/ui.js';
import { openSettingsModal } from './modals/settings-modal.js';

const TABS = ['overview', 'academic', 'sync', 'timeline'];

function switchTab(tabName) {
  if (!TABS.includes(tabName)) return;
  state.activeTab = tabName;

  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  for (const t of TABS) {
    document.getElementById(`view-${t}`).classList.toggle('hidden', t !== tabName);
  }

  if (tabName === 'academic' && !state.academic) loadAcademicPage();
  if (tabName === 'sync') renderSyncPage();
  if (tabName === 'timeline') loadTimelinePage();
}

function bindTopBarEvents() {
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.onclick = () => switchTab(btn.dataset.tab);
  });

  document.getElementById('btn-open-settings').onclick = openSettingsModal;
  document.getElementById('btn-data-dir').onclick = () => {
    if (state.bootstrap?.machine?.isExternalDataDir) {
      openPathInExplorer({ openDataDir: true });
    } else {
      openSettingsModal();
    }
  };

  document.getElementById('btn-privacy-toggle').onclick = async () => {
    if (!state.includePrivate) {
      const ok = window.confirm('确认在当前工作台展开隐私板块内容吗？');
      if (!ok) return;
    }
    state.includePrivate = !state.includePrivate;
    await loadBootstrap();
    notifyStateChange('privacy');
  };
}

/* ==================== 应用初始化 ==================== */
registerTabSwitcher(switchTab);
initThemeControls();
initModalControls();
initOverviewPage();
initAcademicPage();
initSyncPage();
initTimelinePage();
bindTopBarEvents();

await loadBootstrap();
loadGitStatus(false);
