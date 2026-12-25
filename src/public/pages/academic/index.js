import { apiRequest, escapeHtml, formatBytes } from '../../js/api.js';
import { state, subscribeState } from '../../js/core/state.js';
import { openPathInExplorer, showToast } from '../../js/core/ui.js';
import { openCourseMetaModal } from './course-meta-modal.js';

const ACADEMIC_TEMPLATE = `
  <div class="panel">
    <div class="panel-header wrap-gap">
      <div>
        <h2 class="panel-title">📚 学习资料目录展开</h2>
        <p id="academic-root-label" class="panel-subtitle">正在读取本机目录...</p>
      </div>
      <div class="row-actions">
        <label class="checkbox-label">
          <input type="checkbox" id="chk-academic-hidden" />
          显示临时目录 (tmp / __pycache__)
        </label>
        <button id="btn-open-academic-root" class="btn btn-ghost btn-sm">📂 打开根目录</button>
        <button id="btn-refresh-academic" class="btn btn-ghost btn-sm">↻ 刷新</button>
      </div>
    </div>
    <div id="semester-bar" class="pill-bar"></div>
    <div id="courses-grid" class="courses-grid"></div>
  </div>
`;

function renderExplorerDrawerHtml(courseName, drawer) {
  const { subPath, data } = drawer;
  const parts = subPath.split('/').filter(Boolean);
  const parentSub = parts.length > 1 ? parts.slice(0, -1).join('/') : '';

  const dirsHtml = data.directories.map((d) => `
    <div class="file-row" data-course="${escapeHtml(courseName)}" data-drill-sub="${escapeHtml(d.subPath)}">
      <span>📁 ${escapeHtml(d.name)}</span>
      <span class="file-size">进入子目录 →</span>
    </div>
  `).join('');

  const filesHtml = data.files.map((f) => `
    <div class="file-row" data-select-file="${escapeHtml(f.fullPath)}" title="点击在资源管理器中高亮选中此文件">
      <span>📄 ${escapeHtml(f.name)}</span>
      <span class="file-size">${escapeHtml(formatBytes(f.sizeBytes))}</span>
    </div>
  `).join('');

  return `
    <div class="explorer-drawer">
      <div class="breadcrumb-bar">
        <span>📂 ${escapeHtml(courseName)} / ${escapeHtml(subPath)}</span>
        <div class="row-actions">
          ${parentSub ? `<button class="btn btn-xs btn-ghost" data-course="${escapeHtml(courseName)}" data-drill-sub="${escapeHtml(parentSub)}">↑ 上一级</button>` : ''}
          <button class="btn btn-xs btn-ghost" data-open-drawer-dir="${escapeHtml(data.dirPath)}">打开此目录</button>
        </div>
      </div>
      ${dirsHtml || filesHtml ? `${dirsHtml}${filesHtml}` : '<div class="muted-text">此目录为空</div>'}
    </div>
  `;
}

async function expandAcademicSubPath(semester, courseName, subPath) {
  try {
    const qs = new URLSearchParams({
      semester,
      course: courseName,
      subPath,
      showHidden: String(state.academicShowHidden),
    });
    const dirData = await apiRequest(`/api/academic/dir?${qs.toString()}`);
    state.expandedDrawers.set(courseName, { semester, course: courseName, subPath, data: dirData });
    renderAcademicPage();
  } catch (err) {
    showToast(`展开目录失败: ${err.message}`);
  }
}

export async function loadAcademicPage(semester) {
  try {
    const qs = new URLSearchParams();
    if (semester) qs.set('semester', semester);
    if (state.academicShowHidden) qs.set('showHidden', 'true');
    state.academic = await apiRequest(`/api/academic?${qs.toString()}`);
    renderAcademicPage();
  } catch (err) {
    showToast(`读取学习目录失败: ${err.message}`);
  }
}

export function renderAcademicPage() {
  const data = state.academic;
  if (!data) return;
  const label = document.getElementById('academic-root-label');
  const semBar = document.getElementById('semester-bar');
  const grid = document.getElementById('courses-grid');
  if (!label || !semBar || !grid) return;

  if (!data.available) {
    label.textContent = data.message || '学习目录不可用';
    semBar.innerHTML = '';
    grid.innerHTML = `<div class="empty-hint">${escapeHtml(data.message)}（可点击右上角「⚙ 设置」配置本机路径）</div>`;
    return;
  }

  label.textContent = `当前路径：${data.academicRoot}（点击模块胶囊按层展开，点击文件在资源管理器高亮定位）`;
  semBar.innerHTML = data.semesters.map((sem) => `
    <button class="sem-pill ${sem === data.activeSemester ? 'active' : ''}" data-sem="${escapeHtml(sem)}">
      ${escapeHtml(sem)}
    </button>
  `).join('');

  semBar.querySelectorAll('[data-sem]').forEach((btn) => {
    btn.onclick = () => {
      state.expandedDrawers.clear();
      loadAcademicPage(btn.dataset.sem);
    };
  });

  const openCourseDdls = (state.bootstrap?.deadlines || []).filter(
    (d) => d.projectId === 'study-courses' && (d.status || 'todo') === 'todo',
  );

  grid.innerHTML = data.courses.map((course) => {
    const courseDdls = openCourseDdls.filter((d) => d.course === course.code);
    const drawer = state.expandedDrawers.get(course.name);

    const linksHtml = (course.links || []).map((l) => `
      <a class="btn btn-xs btn-ghost" href="${escapeHtml(l.url)}" target="_blank" rel="noopener noreferrer">🌐 ${escapeHtml(l.label)}</a>
    `).join('');

    const modulesHtml = course.modules.length > 0
      ? course.modules.map((m) => {
        const isActive = drawer && (drawer.subPath === m.name || drawer.subPath.startsWith(`${m.name}/`));
        return `<button class="mod-pill ${isActive ? 'active' : ''}" data-course="${escapeHtml(course.name)}" data-mod="${escapeHtml(m.name)}">📁 ${escapeHtml(m.name)}</button>`;
      }).join('')
      : '<span class="muted-text">暂无子模块目录</span>';

    return `
      <div class="course-card">
        <div class="card-top">
          <div>
            <div class="card-title">${escapeHtml(course.name)}</div>
            ${course.note ? `<div class="record-meta">${escapeHtml(course.note)}</div>` : ''}
          </div>
          <div class="row-actions">
            ${linksHtml}
            <button class="btn btn-xs btn-ghost" data-edit-course="${escapeHtml(course.code)}">+ 外链/备注</button>
            <button class="btn btn-xs" data-open-course-path="${escapeHtml(course.fullPath)}">📂 目录</button>
          </div>
        </div>

        ${courseDdls.length > 0 ? `
          <div class="card-badges">
            ${courseDdls.map((d) => `<span class="badge badge-warn">⏰ ${escapeHtml(d.title)} (${escapeHtml(String(d.dueAt).slice(0, 10))})</span>`).join('')}
          </div>
        ` : ''}

        <div class="module-pills">${modulesHtml}</div>
        ${course.hiddenModuleCount > 0 ? `<div class="record-meta">已默认隐藏 ${course.hiddenModuleCount} 个临时目录</div>` : ''}

        ${drawer ? renderExplorerDrawerHtml(course.name, drawer) : ''}
      </div>
    `;
  }).join('');

  grid.querySelectorAll('[data-open-course-path]').forEach((btn) => {
    btn.onclick = () => openPathInExplorer({ path: btn.dataset.openCoursePath });
  });

  grid.querySelectorAll('[data-edit-course]').forEach((btn) => {
    btn.onclick = () => openCourseMetaModal(btn.dataset.editCourse, {
      onSaved: () => loadAcademicPage(state.academic?.activeSemester),
    });
  });

  grid.querySelectorAll('[data-mod]').forEach((btn) => {
    btn.onclick = async () => {
      const courseName = btn.dataset.course;
      const modName = btn.dataset.mod;
      const existing = state.expandedDrawers.get(courseName);
      if (existing && existing.subPath === modName) {
        state.expandedDrawers.delete(courseName);
        renderAcademicPage();
        return;
      }
      await expandAcademicSubPath(data.activeSemester, courseName, modName);
    };
  });

  grid.querySelectorAll('[data-drill-sub]').forEach((el) => {
    el.onclick = () => expandAcademicSubPath(data.activeSemester, el.dataset.course, el.dataset.drillSub);
  });

  grid.querySelectorAll('[data-select-file]').forEach((el) => {
    el.onclick = () => openPathInExplorer({ path: el.dataset.selectFile, select: true });
  });

  grid.querySelectorAll('[data-open-drawer-dir]').forEach((btn) => {
    btn.onclick = () => openPathInExplorer({ path: btn.dataset.openDrawerDir });
  });
}

export function initAcademicPage() {
  const container = document.getElementById('view-academic');
  container.innerHTML = ACADEMIC_TEMPLATE;

  document.getElementById('chk-academic-hidden').onchange = (e) => {
    state.academicShowHidden = e.target.checked;
    state.expandedDrawers.clear();
    loadAcademicPage(state.academic?.activeSemester);
  };
  document.getElementById('btn-refresh-academic').onclick = () => loadAcademicPage(state.academic?.activeSemester);
  document.getElementById('btn-open-academic-root').onclick = () => {
    const root = state.bootstrap?.machine?.academicRoot;
    if (root) openPathInExplorer({ path: root });
  };

  subscribeState((topic) => {
    if (topic === 'bootstrap' && state.academic) {
      renderAcademicPage();
    } else if (topic === 'settings') {
      state.expandedDrawers.clear();
      if (state.activeTab === 'academic') {
        loadAcademicPage();
      } else {
        state.academic = null;
      }
    }
  });
}
