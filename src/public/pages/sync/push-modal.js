import { apiRequest, escapeHtml, formatShortTime } from '../../js/api.js';
import { loadGitStatus } from '../../js/core/actions.js';
import { state } from '../../js/core/state.js';
import { closeModal, openModal, openPathInExplorer, showToast } from '../../js/core/ui.js';

function renderCommitSummaryLine(item) {
  if (!item.headShort) {
    return '<div class="push-commit-line muted-text">暂无本地 Commit 记录</div>';
  }
  const timeSuffix = item.lastCommitAt ? ` <span class="muted-text">(${escapeHtml(formatShortTime(item.lastCommitAt))})</span>` : '';
  const subjectText = item.lastCommitSubject ? escapeHtml(item.lastCommitSubject) : '<span class="muted-text">(无提交说明)</span>';
  return `
    <div class="push-commit-line">
      <span class="push-commit-label">最新 Commit</span>
      <code class="push-commit-hash">${escapeHtml(item.headShort)}</code>
      <span class="push-commit-msg">${subjectText}</span>${timeSuffix}
    </div>
  `;
}

function renderDirtyAlertBox(dirtyCount) {
  if (!dirtyCount || dirtyCount <= 0) return '';
  return `
    <div class="push-dirty-alert" role="alert">
      ⚠️ <strong>脏数据提醒：</strong>本地工作区仍有 <strong>${escapeHtml(dirtyCount)}</strong> 个未提交改动，不会随本次推送（仅推送已提交的最新 Commit）。
    </div>
  `;
}

function renderResultRow(r) {
  if (r.ok) {
    return `
      <div class="push-confirm-card push-result-ok">
        <div class="push-card-head">
          <div class="record-title-row">
            <span class="push-order-badge">#${escapeHtml(r.order)}</span>
            <strong>${escapeHtml(r.name)}</strong>
            <span class="badge badge-ok">✅ 推送成功</span>
            ${r.branch && r.upstream ? `<span class="badge badge-neutral">${escapeHtml(r.branch)} → ${escapeHtml(r.upstream)}</span>` : ''}
          </div>
          <span class="record-meta">${escapeHtml(r.durationMs || 0)} ms</span>
        </div>
        ${renderCommitSummaryLine(r)}
        ${r.dirtyCount > 0 ? `<div class="record-meta" style="margin-top:4px;">ℹ️ 本地原有的 ${escapeHtml(r.dirtyCount)} 个未提交改动未作处理，仍保留在工作区。</div>` : ''}
      </div>
    `;
  }

  return `
    <div class="push-confirm-card push-result-fail">
      <div class="push-card-head">
        <div class="record-title-row">
          <span class="push-order-badge">#${escapeHtml(r.order)}</span>
          <strong>${escapeHtml(r.name)}</strong>
          <span class="badge badge-danger">❌ 推送失败 · ${escapeHtml(r.reason || 'error')}</span>
          ${r.branch && r.upstream ? `<span class="badge badge-neutral">${escapeHtml(r.branch)} → ${escapeHtml(r.upstream)}</span>` : ''}
        </div>
        ${r.repoPath ? `<button type="button" class="btn btn-xs" data-push-open-dir="${escapeHtml(r.repoPath)}">📂 打开目录排查</button>` : ''}
      </div>
      ${r.headShort ? renderCommitSummaryLine(r) : ''}
      <div class="push-error-box">
        <div><strong>失败原因：</strong>${escapeHtml(r.message || '推送失败')}</div>
        ${r.detail ? `<div class="push-error-detail">${escapeHtml(r.detail)}</div>` : ''}
      </div>
    </div>
  `;
}

function bindOpenDirButtons(container) {
  container.querySelectorAll('[data-push-open-dir]').forEach((btn) => {
    btn.onclick = () => openPathInExplorer({ path: btn.dataset.pushOpenDir });
  });
}

/**
 * 单卡片推送确认框：展示最新 Commit（hash + message）、脏数据显著提醒与失败错误回执。
 */
export async function openSingleRepoPushModal(repoId, { triggerBtn = null } = {}) {
  if (triggerBtn) triggerBtn.disabled = true;
  try {
    const preview = await apiRequest(
      `/api/git/outgoing?repoId=${encodeURIComponent(repoId)}&allowPrivate=${state.includePrivate}`,
    );
    const item = preview.items?.[0];
    if (!item) {
      showToast('未获取到仓库待推信息');
      return;
    }

    openModal(`⬆️ 确认推送 · ${item.name}`, `
      <div class="push-modal-wrap">
        <div class="muted-text">仅推送已提交到当前分支的最新 Commit（快进推送，不使用 <code>--force</code>，不处理未提交脏文件）。</div>
        <div class="push-confirm-card ${item.isAllNotaSelf ? 'repo-self' : ''}">
          <div class="push-card-head">
            <div class="record-title-row">
              <strong>${escapeHtml(item.name)}</strong>
              ${item.branch && item.upstream ? `<span class="badge badge-info">${escapeHtml(item.branch)} → ${escapeHtml(item.upstream)}</span>` : ''}
              <span class="badge ${item.ahead > 0 ? 'badge-ok' : 'badge-neutral'}">↑ 待推 ${escapeHtml(item.ahead)} 个已提交 Commit</span>
            </div>
          </div>
          ${renderCommitSummaryLine(item)}
          ${renderDirtyAlertBox(item.dirtyCount)}
          ${item.handoffStale ? '<div class="record-meta" style="margin-top:4px;">💡 提示：该仓库有新提交尚未保存 Handoff 交接记录。</div>' : ''}
          ${!item.canPush ? `<div class="push-error-box" style="margin-top:6px;">⛔ 当前无法直接推送：${escapeHtml(item.blockMessage || item.blockReason)}</div>` : ''}
        </div>

        <div id="single-push-error-slot"></div>

        <div class="row-actions" style="justify-content:flex-end;margin-top:10px;">
          <button type="button" id="btn-single-push-cancel" class="btn btn-ghost btn-sm">取消</button>
          <button type="button" id="btn-single-push-confirm" class="btn btn-primary btn-sm" ${item.canPush ? '' : 'disabled'}>
            ⬆️ 确认安全推送
          </button>
        </div>
      </div>
    `, (body) => {
      body.querySelector('#btn-single-push-cancel').onclick = closeModal;
      const confirmBtn = body.querySelector('#btn-single-push-confirm');
      const errSlot = body.querySelector('#single-push-error-slot');

      confirmBtn.onclick = async () => {
        confirmBtn.disabled = true;
        confirmBtn.textContent = '正在推送...';
        errSlot.innerHTML = '';
        try {
          const res = await apiRequest('/api/git/push', {
            method: 'POST',
            body: {
              repoId: item.repoId,
              expectedHead: item.headShort,
              allowPrivate: state.includePrivate,
            },
          });
          await loadGitStatus(true);
          const single = res.results?.[0];
          if (res.ok && single?.ok) {
            closeModal();
            showToast(`✅ ${single.message}`);
            return;
          }
          const failed = single || {
            order: 1,
            name: item.name,
            repoPath: item.repoPath,
            branch: item.branch,
            upstream: item.upstream,
            headShort: item.headShort,
            lastCommitSubject: item.lastCommitSubject,
            reason: 'git_push_failed',
            message: '推送未成功',
          };
          errSlot.innerHTML = renderResultRow(failed);
          bindOpenDirButtons(errSlot);
          confirmBtn.textContent = '↻ 重试推送';
          confirmBtn.disabled = false;
          showToast(`❌ ${failed.name} 推送失败: ${failed.message}`);
        } catch (err) {
          errSlot.innerHTML = `
            <div class="push-error-box">
              <div><strong>请求失败：</strong>${escapeHtml(err.message)}</div>
            </div>
          `;
          confirmBtn.textContent = '↻ 重试推送';
          confirmBtn.disabled = false;
          showToast(`推送失败: ${err.message}`);
        }
      };
    });
  } catch (err) {
    showToast(`读取待推状态失败: ${err.message}`);
  } finally {
    if (triggerBtn) triggerBtn.disabled = false;
  }
}

/**
 * 多选勾选批量推送向导：
 * 阶段 1 (select)：勾选要推送的仓库（每项展示最新 Commit hash + message 与脏数据显著提醒）
 * 阶段 2 (confirm)：按内部固定先后次序展示确认卡片（同样展示最新 Commit hash + message 与脏数据显著提醒）
 * 阶段 3 (result)：按序串行执行后的成功/失败结果与错误详情回执
 */
export async function openBatchPushModal({ triggerBtn = null } = {}) {
  if (triggerBtn) triggerBtn.disabled = true;
  try {
    const preview = await apiRequest(`/api/git/outgoing?allowPrivate=${state.includePrivate}`);
    const items = preview.items || [];
    const redactedCount = preview.redactedPrivateAheadCount || 0;

    if (items.length === 0) {
      if (redactedCount > 0) {
        showToast(`当前有 ${redactedCount} 个隐私仓库存在待推提交，请先开启左侧「隐私视图」后再选择推送`);
      } else {
        showToast('🎉 当前没有待推送的活跃仓库（所有已提交 Commit 均已同步至远端）');
      }
      return;
    }

    const selectedIds = new Set(items.filter((x) => x.canPush).map((x) => x.repoId));
    let step = 'select'; // 'select' | 'confirm' | 'result'
    let pushReport = null;

    openModal('📤 批量选择推送（仅推送已提交 Commit）', '<div id="batch-push-root"></div>', (body) => {
      const root = body.querySelector('#batch-push-root');

      function getOrderedSelectedItems() {
        // items 已由后端按 compareRepoPushOrder 排好先后次序，过滤后天然保持严格执行次序
        return items.filter((x) => x.canPush && selectedIds.has(x.repoId));
      }

      function render() {
        if (step === 'select') {
          const pushableItems = items.filter((x) => x.canPush);
          const selectedCount = getOrderedSelectedItems().length;

          root.innerHTML = `
            <div class="push-modal-wrap">
              <div class="push-step-bar">
                <span class="muted-text">第 1 / 2 步：勾选要推送的仓库（内部按 <strong>AllNota 置顶 → 优先级 → 项目 ID</strong> 先后次序串行推送）</span>
                <div class="row-actions">
                  <button type="button" id="btn-push-select-all" class="btn btn-xs" ${pushableItems.length === 0 ? 'disabled' : ''}>全选可推项</button>
                  <button type="button" id="btn-push-select-none" class="btn btn-xs btn-ghost" ${selectedCount === 0 ? 'disabled' : ''}>清空勾选</button>
                </div>
              </div>

              ${redactedCount > 0 ? `
                <div class="push-info-banner">
                  🔒 另有 <strong>${escapeHtml(redactedCount)}</strong> 个隐私仓库存在待推提交已折叠隐藏；如需纳入推送，请先开启左侧「隐私视图」。
                </div>
              ` : ''}

              <div class="push-cards-list">
                ${items.map((item) => {
                  const checked = item.canPush && selectedIds.has(item.repoId);
                  return `
                    <label class="push-select-card ${checked ? 'is-selected' : ''} ${!item.canPush ? 'is-disabled' : ''}">
                      <input
                        type="checkbox"
                        class="push-repo-checkbox"
                        data-push-check="${escapeHtml(item.repoId)}"
                        ${checked ? 'checked' : ''}
                        ${item.canPush ? '' : 'disabled'}
                      />
                      <div class="push-select-main">
                        <div class="push-card-head">
                          <div class="record-title-row">
                            <span class="push-order-badge" title="内部预设优先级次序">#${escapeHtml(item.order)}</span>
                            <strong>${escapeHtml(item.name)}</strong>
                            ${item.isAllNotaSelf ? '<span class="badge badge-ok">工作台自身</span>' : ''}
                            ${item.branch && item.upstream ? `<span class="badge badge-info">${escapeHtml(item.branch)} → ${escapeHtml(item.upstream)}</span>` : ''}
                            <span class="badge ${item.canPush ? 'badge-ok' : 'badge-warn'}">↑ 待推 ${escapeHtml(item.ahead)}${item.behind > 0 ? ` / ↓ 待拉 ${escapeHtml(item.behind)}` : ''}</span>
                          </div>
                        </div>
                        ${renderCommitSummaryLine(item)}
                        ${renderDirtyAlertBox(item.dirtyCount)}
                        ${!item.canPush ? `<div class="push-error-box" style="margin-top:5px;">⛔ 暂不可勾选：${escapeHtml(item.blockMessage || item.blockReason)}</div>` : ''}
                      </div>
                    </label>
                  `;
                }).join('')}
              </div>

              <div class="row-actions" style="justify-content:flex-end;margin-top:10px;">
                <button type="button" id="btn-batch-cancel" class="btn btn-ghost btn-sm">取消</button>
                <button type="button" id="btn-batch-next" class="btn btn-primary btn-sm" ${selectedCount === 0 ? 'disabled' : ''}>
                  下一步：核对确认卡片 (${escapeHtml(selectedCount)} 仓) →
                </button>
              </div>
            </div>
          `;

          root.querySelectorAll('[data-push-check]').forEach((chk) => {
            chk.onchange = () => {
              const id = chk.dataset.pushCheck;
              if (chk.checked) {
                selectedIds.add(id);
              } else {
                selectedIds.delete(id);
              }
              render();
            };
          });
          root.querySelector('#btn-push-select-all').onclick = () => {
            for (const x of pushableItems) selectedIds.add(x.repoId);
            render();
          };
          root.querySelector('#btn-push-select-none').onclick = () => {
            selectedIds.clear();
            render();
          };
          root.querySelector('#btn-batch-cancel').onclick = closeModal;
          root.querySelector('#btn-batch-next').onclick = () => {
            if (getOrderedSelectedItems().length === 0) return;
            step = 'confirm';
            render();
          };
          return;
        }

        if (step === 'confirm') {
          const orderedSelected = getOrderedSelectedItems();
          const dirtyRepoCount = orderedSelected.filter((x) => x.dirtyCount > 0).length;

          root.innerHTML = `
            <div class="push-modal-wrap">
              <div class="push-step-bar">
                <span>第 2 / 2 步：请核对以下 <strong>${escapeHtml(orderedSelected.length)}</strong> 个仓库的最新 Commit（将严格按 <strong>#1 → #${escapeHtml(orderedSelected.length)}</strong> 顺序串行快进推送）</span>
              </div>

              ${dirtyRepoCount > 0 ? `
                <div class="push-dirty-alert" role="alert">
                  ⚠️ <strong>注意：</strong>已勾选的仓库中有 <strong>${escapeHtml(dirtyRepoCount)}</strong> 个存在本地未提交脏数据。系统不会执行 commit，仅推送下方展示的已提交最新 Commit，未提交改动将原样保留在本地！
                </div>
              ` : ''}

              <div class="push-cards-list">
                ${orderedSelected.map((item, idx) => `
                  <div class="push-confirm-card ${item.isAllNotaSelf ? 'repo-self' : ''}">
                    <div class="push-card-head">
                      <div class="record-title-row">
                        <span class="push-order-badge">执行 #${idx + 1}</span>
                        <strong>${escapeHtml(item.name)}</strong>
                        <span class="badge badge-info">${escapeHtml(item.branch)} → ${escapeHtml(item.upstream)}</span>
                        <span class="badge badge-ok">↑ 待推 ${escapeHtml(item.ahead)}</span>
                      </div>
                    </div>
                    ${renderCommitSummaryLine(item)}
                    ${renderDirtyAlertBox(item.dirtyCount)}
                  </div>
                `).join('')}
              </div>

              <div class="row-actions" style="justify-content:space-between;margin-top:10px;">
                <button type="button" id="btn-batch-back" class="btn btn-ghost btn-sm">← 返回调整勾选</button>
                <div class="row-actions">
                  <button type="button" id="btn-batch-cancel-2" class="btn btn-ghost btn-sm">取消</button>
                  <button type="button" id="btn-batch-execute" class="btn btn-primary btn-sm">
                    ⬆️ 确认按序推送 (${escapeHtml(orderedSelected.length)} 仓)
                  </button>
                </div>
              </div>
            </div>
          `;

          root.querySelector('#btn-batch-back').onclick = () => {
            step = 'select';
            render();
          };
          root.querySelector('#btn-batch-cancel-2').onclick = closeModal;
          const execBtn = root.querySelector('#btn-batch-execute');
          const backBtn = root.querySelector('#btn-batch-back');

          execBtn.onclick = async () => {
            execBtn.disabled = true;
            backBtn.disabled = true;
            execBtn.textContent = '正在按序推送...';
            try {
              const res = await apiRequest('/api/git/push', {
                method: 'POST',
                body: {
                  items: orderedSelected.map((x) => ({
                    repoId: x.repoId,
                    expectedHead: x.headShort,
                  })),
                  allowPrivate: state.includePrivate,
                },
              });
              await loadGitStatus(true);
              pushReport = res;
              step = 'result';
              render();
              if (res.ok) {
                showToast(`✅ 全部 ${res.succeededCount} 个仓库已按序推送完毕`);
              } else {
                showToast(`⚠️ 推送完成：成功 ${res.succeededCount} 仓，失败 ${res.failedCount} 仓`);
              }
            } catch (err) {
              execBtn.disabled = false;
              backBtn.disabled = false;
              execBtn.textContent = `⬆️ 重试按序推送 (${orderedSelected.length} 仓)`;
              showToast(`批量推送请求失败: ${err.message}`);
            }
          };
          return;
        }

        // step === 'result'
        const results = pushReport?.results || [];
        const allOk = Boolean(pushReport?.ok);
        root.innerHTML = `
          <div class="push-modal-wrap">
            <div class="${allOk ? 'push-success-banner' : 'push-dirty-alert'}">
              ${allOk
                ? `✅ <strong>按序推送全部完成：</strong>共 <strong>${escapeHtml(pushReport.succeededCount)}</strong> 个仓库已同步至远端（耗时 ${escapeHtml(pushReport.durationMs || 0)} ms，执行日志已记录）。`
                : `⚠️ <strong>推送执行回执：</strong>成功 <strong>${escapeHtml(pushReport?.succeededCount || 0)}</strong> 仓，失败 <strong>${escapeHtml(pushReport?.failedCount || 0)}</strong> 仓（失败原因与终端输出已写入运行日志）。`}
            </div>

            <div class="push-cards-list">
              ${results.map(renderResultRow).join('')}
            </div>

            <div class="row-actions" style="justify-content:flex-end;margin-top:10px;">
              <button type="button" id="btn-batch-done" class="btn btn-primary btn-sm">完成并关闭</button>
            </div>
          </div>
        `;
        bindOpenDirButtons(root);
        root.querySelector('#btn-batch-done').onclick = closeModal;
      }

      render();
    });
  } catch (err) {
    showToast(`加载批量待推列表失败: ${err.message}`);
  } finally {
    if (triggerBtn) triggerBtn.disabled = false;
  }
}
