// 產生 B1 方案的 n8n workflow JSON（S8：程式與 workflow 內嵌程式保持同步）
//
//   node scripts/build-workflows.mjs          產生 workflows/routa-api-*.v1.json
//   node scripts/build-workflows.mjs --check  只比對，不一致時結束碼 1（給測試與 CI 用）
//
// 每個 Code 節點 = lib/routa-core.js 全文 + code-nodes/api/ 對應的膠水程式。
// 不要在 n8n 介面直接改 Code 節點：改 lib 或 code-nodes/api，再重新產生、重新匯入。
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const CHECK = process.argv.includes('--check');

const LIB = readFileSync(join(root, 'lib', 'routa-core.js'), 'utf8')
  .replace(/\nif \(typeof module !== 'undefined'[^\n]*\n?$/, '\n');
const glue = (f) => readFileSync(join(root, 'code-nodes', 'api', f), 'utf8');

// 固定 ID：同樣的輸入產生同樣的 JSON，方便比對差異
const stableId = (...parts) => {
  const h = createHash('sha256').update(parts.join('|')).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

const JSON_HEADERS = [
  { name: 'Cache-Control', value: 'no-store' },
  { name: 'X-Content-Type-Options', value: 'nosniff' },
];

function builder(workflowName) {
  const nodes = [];
  const connections = {};
  let col = 0;
  const add = (name, type, typeVersion, parameters, extra = {}) => {
    const n = { parameters, id: stableId(workflowName, name), name, type, typeVersion,
      position: [extra.x ?? 240 + 220 * col++, extra.y ?? 300], ...extra.node };
    nodes.push(n);
    return name;
  };
  const api = {
    webhook(name, method, path, opts = {}) {
      return add(name, 'n8n-nodes-base.webhook', 2, {
        httpMethod: method, path, authentication: 'headerAuth', responseMode: 'responseNode', options: {},
      }, { ...opts, node: { webhookId: stableId(workflowName, name, 'webhook') } });
    },
    code(name, file, opts = {}) {
      const jsCode = [
        `// ${name}｜自動產生：lib/routa-core.js + code-nodes/api/${file}`,
        '// 請勿在 n8n 介面直接修改；改原始檔後執行 node scripts/build-workflows.mjs 重新匯入。',
        "const crypto = require('crypto');",
        LIB.trim(),
        'const core = createRoutaCore(crypto);',
        '',
        glue(file).trim(),
        '',
      ].join('\n');
      return add(name, 'n8n-nodes-base.code', 2, { jsCode }, opts);
    },
    pg(name, query, arg = '={{ $json.dbArg }}', opts = {}) {
      const parameters = { operation: 'executeQuery', query, options: arg ? { queryReplacement: arg } : {} };
      return add(name, 'n8n-nodes-base.postgres', 2.5, parameters, { ...opts, node: { onError: 'continueErrorOutput', alwaysOutputData: false } });
    },
    exec(name, command, opts = {}) {
      return add(name, 'n8n-nodes-base.executeCommand', 1, { command }, { ...opts, node: { onError: 'continueErrorOutput' } });
    },
    route(name, field, keys, opts = {}) {
      const values = keys.map((k) => ({
        conditions: {
          options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
          conditions: [{ id: stableId(workflowName, name, k), leftValue: `={{ ${field} }}`, rightValue: k,
            operator: { type: 'string', operation: 'equals' } }],
          combinator: 'and',
        },
        renameOutput: true, outputKey: k,
      }));
      return add(name, 'n8n-nodes-base.switch', 3.2, { rules: { values }, options: {} }, opts);
    },
    respondJson(name, opts = {}) {
      return add(name, 'n8n-nodes-base.respondToWebhook', 1.1, {
        respondWith: 'json',
        responseBody: '={{ JSON.stringify($json.body) }}',
        options: { responseCode: '={{ $json.http }}', responseHeaders: { entries: JSON_HEADERS } },
      }, opts);
    },
    respondAny(name, opts = {}) {
      return add(name, 'n8n-nodes-base.respondToWebhook', 1.1, {
        respondWith: 'text',
        responseBody: '={{ $json.payload ?? JSON.stringify($json.body) }}',
        options: {
          responseCode: '={{ $json.http }}',
          responseHeaders: { entries: [
            ...JSON_HEADERS,
            { name: 'Content-Type', value: "={{ $json.contentType || 'application/json; charset=utf-8' }}" },
            { name: 'Content-Security-Policy', value: "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" },
            { name: 'Referrer-Policy', value: 'no-referrer' },
          ] },
        },
      }, opts);
    },
    add,
    // 連線：from 的第 output 個輸出接到 to
    link(from, to, output = 0) {
      connections[from] ??= { main: [] };
      while (connections[from].main.length <= output) connections[from].main.push([]);
      connections[from].main[output].push({ node: to, type: 'main', index: 0 });
    },
    build(settings = {}) {
      return {
        name: workflowName,
        nodes,
        connections,
        active: false,
        settings: {
          executionOrder: 'v1',
          // S7：不在 n8n 執行紀錄留存檔案內容；除錯時改用合成資料暫時開啟
          saveDataSuccessExecution: 'none',
          saveDataErrorExecution: 'none',
          saveManualExecutions: false,
          saveExecutionProgress: false,
          ...settings,
        },
        pinData: {},
        meta: { routaGenerated: 'scripts/build-workflows.mjs', b1: 'v1.1', protectionRequired: true },
      };
    },
  };
  return api;
}

const CTX = "$('判斷登記結果').first().json.ctx";
const FILE = `/files/staging/{{ ${CTX}.fileId }}.{{ ${CTX}.extension }}`;

// ═══ ① POST /api/analyze ═══════════════════════════════════════
function analyzeWorkflow() {
  const w = builder('Routa API｜分析 /api/analyze');
  const hook = w.webhook('接收分析請求', 'POST', 'routa/analyze');
  const v = w.code('驗證分析請求', 'a1-validate-analyze.js');
  const s1 = w.route('請求是否合法', '$json.next', ['begin', 'respond']);
  const begin = w.pg('登記分析', "SELECT routa.call('analyze_begin', $1) AS r");
  const br = w.code('判斷登記結果', 'a2-begin-result.js');
  const dbDown = w.code('資料庫不可用', 'g-db-unavailable.js', { y: 520 });
  const s2 = w.route('是否需要分析', '$json.next', ['process', 'respond']);
  const write = w.add('寫入暫存', 'n8n-nodes-base.readWriteFile', 1, {
    operation: 'write', fileName: `=${FILE}`, dataPropertyName: `={{ $json.ctx.binaryKey }}`, options: {},
  }, { node: { onError: 'continueErrorOutput' } });
  const stFail = w.code('暫存失敗', 'a3-staging-failed.js', { y: 520 });
  const s3 = w.route('依格式擷取', `${CTX}.route`, ['office', 'text', 'pdf', 'image']);
  const office = w.exec('擷取 Office 文字', `=sh /opt/routa/routa-files.sh office {{ ${CTX}.fileId }} {{ ${CTX}.extension }}`, { y: 120 });
  const read = w.add('讀取暫存', 'n8n-nodes-base.readWriteFile', 1, {
    operation: 'read', fileSelector: `=${FILE}`, options: { dataPropertyName: 'data' },
  }, { node: { onError: 'continueErrorOutput' } });
  const s4 = w.route('讀取後分流', `${CTX}.route`, ['text', 'pdf', 'image']);
  const pdf = w.add('擷取 PDF 文字', 'n8n-nodes-base.extractFromFile', 1, {
    operation: 'pdf', binaryPropertyName: 'data', options: { joinPages: true },
  }, { node: { onError: 'continueErrorOutput' } });
  const prepText = w.code('準備文字分類請求', 'a4-prepare-text.js');
  const prepImg = w.code('準備圖片分類請求', 'a5-prepare-image.js', { y: 520 });
  const ollama = w.add('呼叫 Ollama', 'n8n-nodes-base.httpRequest', 4.2, {
    method: 'POST',
    url: "={{ ($env.ROUTA_OLLAMA_URL || 'http://host.docker.internal:11434') + '/api/generate' }}",
    sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json.ollamaBody) }}',
    options: { timeout: 400000 },
  }, { node: { onError: 'continueErrorOutput' } });
  const aiDown = w.code('AI 不可用', 'a7-ai-unavailable.js', { y: 520 });
  const decide = w.code('判斷與保護政策', 'a6-decide-policy.js');
  const s5 = w.route('政策檢查結果', '$json.next', ['complete', 'fail']);
  const complete = w.pg('完成分析', "SELECT routa.call('analyze_complete', $1) AS r");
  const fail = w.pg('記錄分析失敗', "SELECT routa.call('analyze_fail', $1) AS r", undefined, { y: 520 });
  const shape = w.code('整理分析回應', 'a9-shape-analyze-response.js');
  const respond = w.respondJson('回應');

  w.link(hook, v); w.link(v, s1);
  w.link(s1, begin, 0); w.link(s1, respond, 1);
  w.link(begin, br, 0); w.link(begin, dbDown, 1); w.link(dbDown, respond);
  w.link(br, s2); w.link(s2, write, 0); w.link(s2, respond, 1);
  w.link(write, s3, 0); w.link(write, stFail, 1); w.link(stFail, fail);
  w.link(s3, office, 0); w.link(s3, read, 1); w.link(s3, read, 2); w.link(s3, read, 3);
  w.link(office, prepText, 0); w.link(office, prepText, 1);
  w.link(read, s4, 0); w.link(read, prepText, 1);
  w.link(s4, prepText, 0); w.link(s4, pdf, 1); w.link(s4, prepImg, 2);
  w.link(pdf, prepText, 0); w.link(pdf, prepText, 1);
  w.link(prepText, ollama); w.link(prepImg, ollama);
  w.link(ollama, decide, 0); w.link(ollama, aiDown, 1); w.link(aiDown, fail);
  w.link(decide, s5); w.link(s5, complete, 0); w.link(s5, fail, 1);
  w.link(complete, shape, 0); w.link(complete, dbDown, 1);
  w.link(fail, shape, 0); w.link(fail, dbDown, 1);
  w.link(shape, respond);
  return w.build({ executionTimeout: 430 });
}

// ═══ ② POST /api/review ════════════════════════════════════════
// Additional triggers share the existing workflows and authenticated DB bindings.
function cancellation(w, respond, dbDown) {
  const hook=w.webhook('取消未送審案件','POST','routa/cancel-analysis');
  const check=w.code('驗證取消請求','r1-validate-review.js');
  const valid=w.route('可否取消','$json.next',['lookup','respond']);
  const query="SELECT routa.call('cancel_analysis', $1) AS r";
  const claim=w.pg('鎖定未送審案件',query);
  const state=w.code('讀取取消狀態','cancel-claim.js');
  const need=w.route('需要清除副本','$json.next',['clean','respond']);
  const clean=w.exec('清除分析副本','=sh /opt/routa/routa-files.sh clean {{ $json.fileId }} {{ $json.extension }}');
  const verify=w.code('確認清除成功','cancel-confirm.js');
  const ok=w.route('可否完成取消','$json.next',['finish','respond']);
  const finish=w.pg('記錄副本已清除',query);
  const shape=w.code('回傳取消結果','g-shape-response.js');
  w.link(hook,check);w.link(check,valid);w.link(valid,claim);w.link(valid,respond,1);
  w.link(claim,state);w.link(claim,dbDown,1);w.link(state,need);w.link(need,clean);w.link(need,respond,1);
  w.link(clean,verify);w.link(clean,verify,1);w.link(verify,ok);w.link(ok,finish);w.link(ok,respond,1);
  w.link(finish,shape);w.link(finish,dbDown,1);w.link(shape,respond);
}

function preview(w) {
  const hook=w.webhook('預覽待審副本','POST','routa/review-preview');
  const check=w.code('驗證預覽請求','preview-check.js');
  const valid=w.route('可否查詢預覽','$json.next',['lookup','respond']);
  const lookup=w.pg('查詢待審原件',"SELECT routa.call('preview_lookup', $1) AS r");
  const meta=w.code('確認預覽權限','preview-meta.js');
  const allow=w.route('是否允許讀取','$json.next',['read','respond']);
  const errors={node:{onError:'continueErrorOutput'}};
  const read=w.add('讀取待審副本','n8n-nodes-base.readWriteFile',1,{
    operation:'read',fileSelector:'=/files/staging/{{ $json.fileId }}.{{ $json.extension }}',options:{dataPropertyName:'data'}
  },errors);
  const bytes=w.code('驗證副本與預覽','preview-bytes.js');
  const route=w.route('預覽擷取分流','$json.next',['office','pdf','respond']);
  const office=w.exec('預覽 Office','=sh /opt/routa/routa-files.sh office {{ $json.fileId }} {{ $json.extension }}');
  const pdf=w.add('預覽 PDF','n8n-nodes-base.extractFromFile',1,{operation:'pdf',binaryPropertyName:'data',options:{joinPages:true}},errors);
  const extract=w.code('限制節錄長度','preview-extract.js');
  const out=w.respondJson('回傳文件預覽');
  w.link(hook,check);w.link(check,valid);w.link(valid,lookup);w.link(valid,out,1);
  w.link(lookup,meta);w.link(lookup,meta,1);w.link(meta,allow);w.link(allow,read);w.link(allow,out,1);
  w.link(read,bytes);w.link(read,bytes,1);w.link(bytes,route);w.link(route,office);w.link(route,pdf,1);w.link(route,out,2);
  for(const node of [office,pdf]){w.link(node,extract);w.link(node,extract,1);}
  w.link(extract,out);
}

function reviewWorkflow() {
  const w = builder('Routa API｜送審 /api/review');
  const hook = w.webhook('接收送審請求', 'POST', 'routa/review');
  const v = w.code('驗證送審請求', 'r1-validate-review.js');
  const s1 = w.route('請求是否合法', '$json.next', ['lookup', 'respond']);
  const look = w.pg('查詢案件', "SELECT routa.call('review_lookup', $1) AS r");
  const dbDown = w.code('資料庫不可用', 'g-db-unavailable.js', { y: 520 });
  const lr = w.code('判斷案件狀態', 'r2-lookup-result.js');
  const s2 = w.route('是否核對雜湊', '$json.next', ['verify', 'respond']);
  const hash = w.exec('核對暫存雜湊', '=sh /opt/routa/routa-files.sh hash {{ $json.fileId }} {{ $json.extension }}');
  const prep = w.code('準備送審', 'r3-prepare-submit.js');
  const s3 = w.route('可否送審', '$json.next', ['submit', 'respond']);
  const submit = w.pg('建立待審', "SELECT routa.call('review_submit', $1) AS r");
  const shape = w.code('整理回應', 'g-shape-response.js');
  const respond = w.respondJson('回應');

  cancellation(w, respond, dbDown);
  w.link(hook, v); w.link(v, s1);
  w.link(s1, look, 0); w.link(s1, respond, 1);
  w.link(look, lr, 0); w.link(look, dbDown, 1); w.link(dbDown, respond);
  w.link(lr, s2); w.link(s2, hash, 0); w.link(s2, respond, 1);
  w.link(hash, prep, 0); w.link(hash, prep, 1);
  w.link(prep, s3); w.link(s3, submit, 0); w.link(s3, respond, 1);
  w.link(submit, shape, 0); w.link(submit, dbDown, 1);
  w.link(shape, respond);
  return w.build({ executionTimeout: 60 });
}

// ═══ ③ 審核台：GET 清單頁、POST 決定 ════════════════════════════
function reviewDeskWorkflow() {
  const w = builder('Routa 審核台｜依 fileId 核准、改類或退回');
  // GET 清單
  const g = w.webhook('開啟審核台', 'GET', 'routa/review-desk');
  const gc = w.code('檢查審核者', 'd1-check-reviewer.js');
  const gs = w.route('可否列出', '$json.next', ['list', 'respond']);
  const gl = w.pg('讀取待審清單', "SELECT routa.call('pending_list', $1) AS r");
  const gdb = w.code('清單資料庫不可用', 'g-db-unavailable.js', { y: 120 });
  const gr = w.code('產生審核頁', 'd2-render-desk.js');
  const grs = w.respondAny('回應審核頁');
  w.link(g, gc); w.link(gc, gs); w.link(gs, gl, 0); w.link(gs, grs, 1);
  w.link(gl, gr, 0); w.link(gl, gdb, 1); w.link(gdb, grs); w.link(gr, grs);

  // POST 決定（y 往下排）
  let x = 240; const Y = 520; const at = (dy = 0) => ({ x: (x += 220), y: Y + dy });
  const p = w.webhook('送出審核決定', 'POST', 'routa/review-decision', { x, y: Y });
  const pv = w.code('驗證審核決定', 'd3-validate-decision.js', at());
  const ps = w.route('可否登記', '$json.next', ['claim', 'respond'], at());
  const claim = w.pg('登記決定', "=SELECT routa.call('{{ $json.fn }}', $1) AS r", undefined, at());
  const pdb = w.code('決定資料庫不可用', 'g-db-unavailable.js', at(200));
  const dr = w.code('判斷審核決定', 'd4-decision-result.js', at());
  const ds = w.route('核准或退回', '$json.next', ['approve', 'reject', 'respond'], at());
  const arch = w.exec('產出加密並驗證',
    '=sh /opt/routa/routa-archive.sh {{ $json.fileId }} {{ $json.extension }} {{ $json.final.finalInternalCategory }} {{ $json.final.needEncrypt ? 1 : 0 }} {{ $json.sha256 }}', at());
  const ar = w.code('整理歸檔結果', 'd6-archive-result.js', at());
  const fin = w.pg('記錄歸檔結果', "SELECT routa.call('archive_finish', $1) AS r", undefined, at());
  const af = w.code('歸檔後處理', 'd7-after-finish.js', at());
  const as = w.route('歸檔後分流', '$json.next', ['clean', 'reconcile', 'respond'], at());
  const clean = w.exec('清理本案暫存', '=sh /opt/routa/routa-files.sh clean {{ $json.fileId }} {{ $json.extension }}', at());
  const done = w.code('歸檔完成', 'd10-archived-done.js', at());
  const recNeed = w.code('紀錄失敗待對帳', 'd8-reconcile-needed.js', at(200));
  const recWrite = w.exec('寫入待對帳清單',
    "=printf '%s' \"{{ $json.line64 }}\" | base64 -d >> /files/logs/routa-reconcile.jsonl && printf '{\"logged\":true}'", at(200));
  const recResp = w.code('回應待對帳', 'd9-reconcile-respond.js', at(200));
  const rej = w.exec('退回分區保存', '=sh /opt/routa/routa-files.sh quarantine {{ $json.fileId }} {{ $json.extension }} rejected', at(400));
  const rejDone = w.code('退回完成', 'd11-rejected-done.js', at(400));
  const prs = w.respondJson('回應決定', at());

  w.link(p, pv); w.link(pv, ps); w.link(ps, claim, 0); w.link(ps, prs, 1);
  w.link(claim, dr, 0); w.link(claim, pdb, 1); w.link(pdb, prs);
  w.link(dr, ds); w.link(ds, arch, 0); w.link(ds, rej, 1); w.link(ds, prs, 2);
  w.link(arch, ar, 0); w.link(arch, ar, 1);
  w.link(ar, fin); w.link(fin, af, 0); w.link(fin, recNeed, 1);
  w.link(af, as); w.link(as, clean, 0); w.link(as, recWrite, 1); w.link(as, prs, 2);
  w.link(recNeed, recWrite); w.link(recWrite, recResp, 0); w.link(recWrite, recResp, 1); w.link(recResp, prs);
  w.link(clean, done, 0); w.link(clean, done, 1); w.link(done, prs);
  w.link(rej, rejDone, 0); w.link(rej, rejDone, 1); w.link(rejDone, prs);
  preview(w);
  return w.build({ executionTimeout: 300 });
}

// ═══ ④ 定期維護 ════════════════════════════════════════════════
function maintenanceWorkflow() {
  const w = builder('Routa 維護｜過期清理與逾時處理');
  const t = w.add('每 15 分鐘', 'n8n-nodes-base.scheduleTrigger', 1.2, {
    rule: { interval: [{ field: 'minutes', minutesInterval: 15 }] },
  });
  const m = w.pg('執行維護', 'SELECT routa.maintenance() AS r', null);
  const s = w.code('列出過期暫存', 'm1-split-cleanup.js');
  const c = w.exec('清理過期暫存', '=sh /opt/routa/routa-files.sh clean {{ $json.fileId }} {{ $json.extension }}');
  w.link(t, m); w.link(m, s, 0); w.link(s, c);
  return w.build({ executionTimeout: 300 });
}

const outputs = {
  'routa-api-analyze.v1.json': analyzeWorkflow(),
  'routa-api-review.v1.json': reviewWorkflow(),
  'routa-review-desk.v1.json': reviewDeskWorkflow(),
  'routa-maintenance.v1.json': maintenanceWorkflow(),
};

let stale = 0;
for (const [file, wf] of Object.entries(outputs)) {
  const path = join(root, 'workflows', file);
  const text = JSON.stringify(wf, null, 2) + '\n';
  if (CHECK) {
    if (!existsSync(path) || readFileSync(path, 'utf8') !== text) { console.error(`過期：workflows/${file}`); stale++; }
  } else {
    writeFileSync(path, text);
    console.log(`已產生 workflows/${file}（${wf.nodes.length} 個節點）`);
  }
}
if (CHECK && stale) { console.error('請執行 node scripts/build-workflows.mjs 後重新匯入 n8n'); process.exit(1); }
if (CHECK) console.log('workflow 與原始碼一致');
