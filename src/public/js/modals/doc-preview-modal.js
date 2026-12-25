import { apiRequest, escapeHtml, formatBytes, formatShortTime } from '../api.js';
import { state } from '../core/state.js';
import { openModal, openPathInExplorer, showToast } from '../core/ui.js';

export async function openDocPreviewModal(projectId, docPath) {
  try {
    const res = await apiRequest(`/api/docs/preview?projectId=${encodeURIComponent(projectId)}&doc=${encodeURIComponent(docPath)}&allowPrivate=${state.includePrivate}`);
    openModal(`${res.projectName} · ${res.docPath}`, `
      <div class="row-actions" style="justify-content:space-between;">
        <span class="muted-text">大小 ${formatBytes(res.sizeBytes)} · 更新于 ${escapeHtml(formatShortTime(res.mtime))}</span>
        <button class="btn btn-xs" id="btn-locate-doc">📂 在资源管理器定位</button>
      </div>
      <pre class="code-preview">${escapeHtml(res.content)}</pre>
    `, (body) => {
      body.querySelector('#btn-locate-doc').onclick = () => openPathInExplorer({ path: res.fullPath, select: true });
    });
  } catch (err) {
    showToast(`预览失败: ${err.message}`);
  }
}
