import { apiRequest, escapeHtml } from '../../js/api.js';
import { state } from '../../js/core/state.js';
import { closeModal, openModal, showToast } from '../../js/core/ui.js';

export function openCourseMetaModal(courseCode, { onSaved } = {}) {
  const current = state.academic?.courses?.find((c) => c.code === courseCode) || { links: [], note: '' };
  const linksText = (current.links || []).map((l) => `${l.label} | ${l.url}`).join('\n');

  openModal(`${courseCode} · 课程外链与备注`, `
    <form id="form-course-meta">
      <div class="form-field">
        <label>学习进度备注</label>
        <input type="text" id="cm-note" value="${escapeHtml(current.note || '')}" placeholder="例如：第 7 章补学中" />
      </div>
      <div class="form-field" style="margin-top:10px;">
        <label>常用网页外链（每行一条，格式：名称 | https://...）</label>
        <textarea id="cm-links" rows="4" placeholder="课程主页 | https://lms.example.edu/...">${escapeHtml(linksText)}</textarea>
      </div>
      <div class="row-actions" style="justify-content:flex-end;margin-top:12px;">
        <button type="submit" class="btn btn-primary btn-sm">保存</button>
      </div>
    </form>
  `, (body) => {
    body.querySelector('#form-course-meta').onsubmit = async (e) => {
      e.preventDefault();
      const note = body.querySelector('#cm-note').value.trim();
      const links = body.querySelector('#cm-links').value
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const idx = line.indexOf('|');
          if (idx === -1) return { label: '课程链接', url: line };
          return { label: line.slice(0, idx).trim(), url: line.slice(idx + 1).trim() };
        });

      try {
        await apiRequest('/api/academic/course-meta', {
          method: 'POST',
          body: { course: courseCode, note, links },
        });
        closeModal();
        showToast('已保存课程元信息');
        if (onSaved) await onSaved();
      } catch (err) {
        showToast(`保存失败: ${err.message}`);
      }
    };
  });
}
