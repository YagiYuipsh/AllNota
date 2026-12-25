import { state } from './state.js';

export const THEME_STORAGE_KEY = 'allnota-theme';

export function getSavedTheme() {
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

export function applyTheme(theme, { persist = true } = {}) {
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

export function initThemeControls() {
  applyTheme(getSavedTheme(), { persist: false });

  const themeBtn = document.getElementById('btn-theme-toggle');
  if (themeBtn) {
    themeBtn.onclick = () => applyTheme(state.theme === 'light' ? 'dark' : 'light');
  }

  window.addEventListener('storage', (e) => {
    if (e.key === THEME_STORAGE_KEY && (e.newValue === 'light' || e.newValue === 'dark')) {
      applyTheme(e.newValue, { persist: false });
    }
  });
}
