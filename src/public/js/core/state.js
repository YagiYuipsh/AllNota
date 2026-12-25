export const state = {
  theme: 'dark',
  activeTab: 'overview',
  includePrivate: false,
  hidePausedCards: false,
  ddlFilter: 'todo',
  bootstrap: null,
  gitStatus: null,
  academic: null,
  academicShowHidden: false,
  expandedDrawers: new Map(),
  syncDirtyOnly: false,
  syncShowPaused: false,
};

const listeners = new Set();
let tabSwitcher = null;

export function subscribeState(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function notifyStateChange(topic) {
  for (const fn of listeners) {
    fn(topic, state);
  }
}

export function registerTabSwitcher(fn) {
  tabSwitcher = fn;
}

export function navigateToTab(tabName) {
  if (tabSwitcher) {
    tabSwitcher(tabName);
  }
}
