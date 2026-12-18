// workflow 結構檢查（不需資料庫）：同步、連線、引用、外連、憑證、留存設定
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorkflow } from './emulator.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FILES = readdirSync(join(root, 'workflows')).filter((f) => /^routa-(api|review-desk|maintenance)-?.*\.v1\.json$/.test(f));
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const TRIGGERS = ['n8n-nodes-base.webhook', 'n8n-nodes-base.scheduleTrigger'];

test('S8 workflow 與 lib、code-nodes/api 同步', () => {
  execFileSync('node', [join(root, 'scripts', 'build-workflows.mjs'), '--check'], { stdio: 'pipe' });
});

test('產生四個 workflow', () => assert.equal(FILES.length, 4, FILES.join(',')));

for (const file of FILES) {
  test(`結構：${file}`, () => {
    const wf = loadWorkflow(file);
    const names = wf.nodes.map((n) => n.name);
    assert.equal(new Set(names).size, names.length, '節點名稱不可重複');
    const incoming = new Set();
    for (const [from, c] of Object.entries(wf.connections)) {
      assert.ok(names.includes(from), `連線來源不存在：${from}`);
      for (const out of c.main) for (const t of out) { assert.ok(names.includes(t.node), `連線目標不存在：${t.node}`); incoming.add(t.node); }
    }
    for (const n of wf.nodes) {
      if (!TRIGGERS.includes(n.type)) assert.ok(incoming.has(n.name), `節點沒有輸入：${n.name}`);
      const text = JSON.stringify(n.parameters);
      for (const m of text.matchAll(/\$\('([^']+)'\)/g)) assert.ok(names.includes(m[1]), `${n.name} 引用不存在的節點 ${m[1]}`);
      assert.equal(n.credentials, undefined, `${n.name} 不可內含憑證`);
      if (n.type === 'n8n-nodes-base.code') new AsyncFunction('$input', '$', '$env', 'require', '$execution', n.parameters.jsCode);
      if (n.type === 'n8n-nodes-base.webhook') {
        assert.equal(n.parameters.authentication, 'headerAuth', '只接受同源入口（Header Auth）');
        assert.equal(n.parameters.responseMode, 'responseNode');
      }
      if (n.type === 'n8n-nodes-base.executeCommand') {
        assert.match(n.parameters.command, /^=(sh \/opt\/routa\/routa-(archive|files)\.sh |printf '%s' "\{\{ \$json\.line64 \}\}" \| base64 -d >> \/files\/logs\/)/, n.name);
      }
      if (n.type === 'n8n-nodes-base.postgres') {
        assert.match(n.parameters.query, /routa\.(call|maintenance)\(/, '只呼叫 routa 函式');
      }
    }
    // 每個 Webhook 都要能走到回應節點
    for (const hook of wf.nodes.filter((n) => n.type === 'n8n-nodes-base.webhook')) {
      const seen = new Set([hook.name]); const stack = [hook.name]; let reachesRespond = false;
      while (stack.length) {
        const cur = stack.pop();
        if (wf.nodes.find((n) => n.name === cur).type === 'n8n-nodes-base.respondToWebhook') reachesRespond = true;
        for (const out of wf.connections[cur]?.main || []) for (const t of out) if (!seen.has(t.node)) { seen.add(t.node); stack.push(t.node); }
      }
      assert.ok(reachesRespond, `${hook.name} 走不到回應`);
    }
    assert.deepEqual(wf.pinData, {});
    assert.equal(wf.settings.saveDataSuccessExecution, 'none');
    assert.equal(wf.settings.saveDataErrorExecution, 'none');
  });

  test(`T8 靜態：${file} 不呼叫外部服務、不含 CDN`, () => {
    const raw = JSON.stringify(loadWorkflow(file));
    const urls = [...raw.matchAll(/https?:\/\/[^\s"'\\)]+/g)].map((m) => m[0])
      .filter((u) => !u.startsWith('http://host.docker.internal:11434'));
    assert.deepEqual(urls, []);
  });
}

test('B1 路由：六個 webhook 路徑唯一', () => {
  const paths = FILES.flatMap((f) => loadWorkflow(f).nodes.filter((n) => n.type === 'n8n-nodes-base.webhook').map((n) => `${n.parameters.httpMethod} ${n.parameters.path}`));
  assert.deepEqual(paths.sort(), ['GET routa/review-desk', 'POST routa/analyze', 'POST routa/cancel-analysis', 'POST routa/review', 'POST routa/review-decision', 'POST routa/review-preview']);
});
