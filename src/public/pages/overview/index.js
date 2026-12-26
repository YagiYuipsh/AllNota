import { state, subscribeState } from '../../js/core/state.js';
import {
  bindDdlPanelEvents,
  populateDdlProjectSelect,
  renderDeadlinesPanel,
} from './ddl-panel.js';
import { bindDomainsGridEvents, renderDomainsGrid } from './domains-grid.js';
import {
  bindInboxPanelEvents,
  populateInboxProjectSelect,
  renderInboxPanel,
} from './inbox-panel.js';

const OVERVIEW_TEMPLATE = `
  <div class="focus-grid">
    <!-- 左：DDL 雷达 -->
    <div class="panel">
      <div class="panel-header">
        <div>
          <h2 class="panel-title">⏰ DDL 雷达</h2>
          <p class="panel-subtitle">课程作业 / 投递 / 阶段节点（仅检查名称重复，不限制同日多作业）</p>
        </div>
        <div class="segmented" id="ddl-filter-group">
          <button class="seg-btn active" data-status="todo">待办</button>
          <button class="seg-btn" data-status="done">已完成</button>
          <button class="seg-btn" data-status="all">全部</button>
        </div>
      </div>

      <div id="ddl-dup-banner" class="alert-inline alert-warn hidden"></div>

      <form id="form-add-ddl" class="quick-form ddl-form">
        <select id="ddl-project" required title="归属项目"></select>
        <input id="ddl-course" type="text" placeholder="课程 (如 CS101)" class="input-course" />
        <input id="ddl-title" type="text" placeholder="DDL 名称 (如 Assignment 1 / Lab 5)" required class="input-grow" />
        <input id="ddl-due" type="date" required />
        <button type="submit" class="btn btn-primary btn-sm">+ 添加</button>
      </form>

      <div id="ddl-list" class="record-list"></div>
    </div>

    <!-- 右：Idea Inbox 随手记 -->
    <div class="panel">
      <div class="panel-header">
        <div>
          <h2 class="panel-title">💡 Idea Inbox 想法池</h2>
          <p class="panel-subtitle">随时记下灵感关键词防忘，有空一键转入具体项目</p>
        </div>
        <span id="inbox-count-badge" class="badge badge-neutral">0 条未处理</span>
      </div>

      <form id="form-add-inbox" class="quick-form">
        <select id="inbox-project" title="归属分类"></select>
        <input id="inbox-text" type="text" placeholder="输入想法关键词，回车秒存..." required class="input-grow" />
        <button type="submit" class="btn btn-primary btn-sm">记录</button>
      </form>

      <div id="inbox-list" class="record-list"></div>
    </div>
  </div>

  <!-- 下半区：领域全景卡片 -->
  <div class="domains-header">
    <div>
      <h2>🧭 领域全景与快速 Portal</h2>
      <span class="muted-text">paused 状态自动静默一切未提交/未同步与 DDL 提醒（与文件夹物理位置无关）</span>
    </div>
    <div class="row-actions">
      <label class="checkbox-label">
        <input type="checkbox" id="chk-hide-paused-cards" />
        隐藏已暂停项目卡片
      </label>
      <button id="btn-add-project" class="btn btn-primary btn-xs">+ 新增项目</button>
    </div>
  </div>
  <div id="domains-container" class="domains-container"></div>
`;

function populateFormSelects() {
  if (!state.bootstrap) return;
  const projects = state.bootstrap.workspace.projects
    .filter((p) => !p.isPrivate || state.includePrivate)
    .sort((a, b) => (a.status === 'paused' ? 1 : 0) - (b.status === 'paused' ? 1 : 0));

  populateDdlProjectSelect(projects);
  populateInboxProjectSelect(projects);
}

export function renderOverviewPage() {
  if (!state.bootstrap) return;
  renderDeadlinesPanel();
  renderInboxPanel();
  renderDomainsGrid();
}

export function initOverviewPage() {
  const container = document.getElementById('view-overview');
  container.innerHTML = OVERVIEW_TEMPLATE;

  bindDdlPanelEvents();
  bindInboxPanelEvents();
  bindDomainsGridEvents();

  subscribeState((topic) => {
    if (topic === 'bootstrap') {
      populateFormSelects();
      renderOverviewPage();
    } else if (topic === 'git') {
      renderDomainsGrid();
    }
  });
}
