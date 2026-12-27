import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAppServer } from '../src/server.js';

test('Modular frontend serves all per-page stylesheets and recursively resolves the entire ES module import graph', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'allnota-fe-'));
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.copyFileSync(path.resolve('data.example', 'workspace.json'), path.join(dataDir, 'workspace.json'));
  fs.copyFileSync(path.resolve('data.example', 'academic-meta.json'), path.join(dataDir, 'academic-meta.json'));

  const app = createAppServer({
    appRoot: tmp,
    workspaceRoot: tmp,
    dataDir,
    logsDir: path.join(tmp, 'logs'),
    port: 0,
  });

  const { url } = await app.listen(0);
  try {
    const htmlRes = await fetch(`${url}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();

    // 1. 校验所有 <link rel="stylesheet"> 均可正常加载（包含四个独立页面目录的样式表）
    const cssHrefs = [...html.matchAll(/<link\s+rel="stylesheet"\s+href="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(cssHrefs, [
      '/styles.css',
      '/pages/overview/overview.css',
      '/pages/academic/academic.css',
      '/pages/sync/sync.css',
      '/pages/timeline/timeline.css',
    ]);
    for (const href of cssHrefs) {
      const res = await fetch(`${url}${href}`);
      assert.equal(res.status, 200, `样式表加载失败: ${href}`);
      assert.match(res.headers.get('content-type') || '', /text\/css/);
      assert.match(res.headers.get('cache-control') || '', /no-store/);
    }

    // 2. 从入口 /js/app.js 递归遍历所有原生 ES Module 相对引用，确保无断链或 404
    const visited = new Set();
    const queue = ['/js/app.js'];

    while (queue.length > 0) {
      const modPath = queue.shift();
      if (visited.has(modPath)) continue;
      visited.add(modPath);

      const res = await fetch(`${url}${modPath}`);
      assert.equal(res.status, 200, `前端模块加载失败: ${modPath}`);
      assert.match(res.headers.get('content-type') || '', /application\/javascript/);
      assert.match(res.headers.get('cache-control') || '', /no-store/);
      const code = await res.text();

      const importMatches = code.matchAll(/from\s+['"]([^'"]+)['"]/g);
      for (const match of importMatches) {
        const specifier = match[1];
        const resolvedUrl = new URL(specifier, `${url}${modPath}`);
        if (!visited.has(resolvedUrl.pathname)) {
          queue.push(resolvedUrl.pathname);
        }
      }
    }

    // 确保核心模块、弹窗模块和四个独立页面文件夹均在模块依赖图中被覆盖
    for (const expectedMod of [
      '/js/app.js',
      '/js/api.js',
      '/js/core/state.js',
      '/js/core/theme.js',
      '/js/core/ui.js',
      '/js/core/actions.js',
      '/js/modals/settings-modal.js',
      '/js/modals/handoff-modal.js',
      '/js/modals/doc-preview-modal.js',
      '/pages/overview/index.js',
      '/pages/overview/ddl-panel.js',
      '/pages/overview/inbox-panel.js',
      '/pages/overview/domains-grid.js',
      '/pages/academic/index.js',
      '/pages/academic/course-meta-modal.js',
      '/pages/sync/index.js',
      '/pages/sync/push-modal.js',
      '/pages/timeline/index.js',
    ]) {
      assert.ok(visited.has(expectedMod), `缺少预期模块: ${expectedMod}`);
    }
  } finally {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
