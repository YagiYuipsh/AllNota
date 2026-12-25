import { apiRequest, escapeHtml, formatShortTime } from '../api.js';
import { loadBootstrap, loadGitStatus } from '../core/actions.js';
import { state } from '../core/state.js';
import { closeModal, openModal, showToast } from '../core/ui.js';

export async function openProjectHandoffModal(projectId) {
  try {
    const data = await apiRequest(`/api/handoffs?projectId=${encodeURIComponent(projectId)}&allowPrivate=${state.includePrivate}&historyLimit=8`);
    if (data.blocked) {
      showToast(data.message);
      return;
    }

    const latest = data.latest;
    const latestHtml = latest ? `
      <div class="handoff-box">
        <div style="font-weight:600;margin-bottom:6px;">最新交接（${escapeHtml(latest.machine)} · ${escapeHtml(formatShortTime(latest.createdAt))}${latest.gitHead ? ` · commit ${escapeHtml(latest.gitHead)}` : ''}）</div>
        <div>${escapeHtml(latest.summary)}</div>
        ${latest.decisions?.length ? `<div class="muted-text" style="margin-top:6px;">关键决策：</div><ul class="timeline-list-ul">${latest.decisions.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ul>` : ''}
        ${latest.nextSteps?.length ? `<div class="muted-text" style="margin-top:6px;">下一步：</div><ul class="timeline-list-ul">${latest.nextSteps.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ul>` : ''}
      </div>
    ` : '<div class="empty-hint">该项目暂无交接记录</div>';

    openModal(`${data.project.name} · 交接记录`, `
      ${latestHtml}
      <h4 style="font-size:13.5px;margin-top:6px;">手动补充一条新交接</h4>
      <form id="form-modal-handoff" class="modal-form">
        <div class="form-field">
          <label>本次完成摘要 (必填)</label>
          <input type="text" id="ho-summary" required placeholder="例如：完成模块重构与单元测试验证" />
        </div>
        <div class="form-field" style="margin-top:8px;">
          <label>下一步行动（每行一条）</label>
          <textarea id="ho-next" rows="3" placeholder="例如：在测试群验证新预设触发频率"></textarea>
        </div>
        <div class="row-actions" style="justify-content:flex-end;margin-top:10px;">
          <button type="submit" class="btn btn-primary btn-sm">保存交接</button>
        </div>
      </form>
    `, (body) => {
      body.querySelector('#form-modal-handoff').onsubmit = async (e) => {
        e.preventDefault();
        try {
          const summary = body.querySelector('#ho-summary').value.trim();
          const nextSteps = body.querySelector('#ho-next').value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
          await apiRequest('/api/handoffs', {
            method: 'POST',
            body: { projectId, summary, nextSteps },
          });
          closeModal();
          showToast('交接记录已保存');
          await loadBootstrap();
          loadGitStatus(true);
        } catch (err) {
          showToast(`保存失败: ${err.message}`);
        }
      };
    });
  } catch (err) {
    showToast(`加载交接失败: ${err.message}`);
  }
}
