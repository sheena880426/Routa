#!/usr/bin/env node
// Routa B1 命令列測試客戶端（地端）：不等待 Web，直接以 HTTP 呼叫兩個端點與審核台，跑 B1 第 6 節 T1–T8。
//
// 用法（PowerShell，於專案資料夾）：
//   node tests/client/routa-api-test.mjs --mode fixed     固定模型回應（自動啟動 127.0.0.1:11435 模擬 Ollama）
//   node tests/client/routa-api-test.mjs --mode real      真實 Ollama（模型辨識結果另列，不判通過）
// 選項：
//   --routes direct|gateway  direct：直接打 n8n（/webhook/routa/...，預設）；gateway：打同源入口（/api/...）
//   --db docker|url|none     查資料庫的方式（預設 docker：docker compose exec postgres）
//   --files docker|local     檢查歸檔檔案的方式（預設 docker：docker compose exec n8n）
// 環境變數：
//   ROUTA_BASE_URL               預設 http://localhost:5679
//   ROUTA_TEST_GATEWAY_TOKEN     direct 模式必填：n8n Header Auth 憑證的值（只用於測試環境）
//   ROUTA_GATEWAY_HEADER         預設 X-Routa-Gateway-Token
//   ROUTA_TEST_SUBMITTER / ROUTA_TEST_SUBMITTER2 / ROUTA_TEST_REVIEWER  預設 test-alice / test-bob / test-reviewer
//   ROUTA_TEST_DB_URL            --db url 時使用
//   ROUTA_FILES / ROUTA_7Z / ROUTA_PW_FILE  --files local 時使用（自我驗證用）
// 結果：主控台與 test-results/api-test-<時間>.md（只含 ID 與結果，不含檔案內容與密碼）
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { fixtures } from '../fixtures/make-fixtures.mjs';
import { startMockOllama } from './mock-ollama.mjs';

const exec = promisify(execFile);
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = (name, def) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : def; };
const MODE = arg('mode', 'fixed');
const ROUTES = arg('routes', 'direct');
const DBMODE = arg('db', 'docker');
const FILESMODE = arg('files', 'docker');
const BASE = (process.env.ROUTA_BASE_URL || 'http://localhost:5679').replace(/\/$/, '');
const TOKEN = process.env.ROUTA_TEST_GATEWAY_TOKEN || '';
const TOKEN_HEADER = process.env.ROUTA_GATEWAY_HEADER || 'X-Routa-Gateway-Token';
const U = { alice: process.env.ROUTA_TEST_SUBMITTER || 'test-alice', bob: process.env.ROUTA_TEST_SUBMITTER2 || 'test-bob',
  rev: process.env.ROUTA_TEST_REVIEWER || 'test-reviewer' };
const PATHS = ROUTES === 'gateway'
  ? { analyze: '/api/analyze', review: '/api/review', desk: '/review-desk', decision: '/review-desk/decision' }
  : { analyze: '/webhook/routa/analyze', review: '/webhook/routa/review', desk: '/webhook/routa/review-desk', decision: '/webhook/routa/review-decision' };

if (!['fixed', 'real'].includes(MODE)) { console.error('--mode 只能是 fixed 或 real'); process.exit(2); }
if (ROUTES === 'direct' && !TOKEN) { console.error('direct 模式需要 ROUTA_TEST_GATEWAY_TOKEN（n8n Header Auth 憑證的值）'); process.exit(2); }

const FX = fixtures();
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const rid = () => `cli-${crypto.randomUUID()}`;

// ── HTTP ─────────────────────────────────────────────────────
function authHeaders(user, client = 'secure-web') {
  const h = {};
  if (ROUTES === 'direct') h[TOKEN_HEADER] = TOKEN;
  if (client) h['X-Routa-Client'] = client;
  if (user) h['X-Routa-User'] = user;
  return h;
}
async function call(path, init) {
  const res = await fetch(BASE + path, { ...init, signal: AbortSignal.timeout(430000) });
  const text = await res.text();
  let body = text;
  try { body = JSON.parse(text); } catch { /* HTML 或非 JSON */ }
  return { status: res.status, headers: res.headers, body };
}
async function analyze(name, buf, o = {}) {
  const form = new FormData();
  form.append('file', new Blob([buf]), o.uploadName ?? name);
  const requestId = o.requestId ?? rid();
  form.append('requestId', requestId);
  form.append('webCategory', o.webCategory ?? 'PENDING');
  form.append('protectionRequired', o.protectionRequired ?? 'false');
  const headers = authHeaders(o.user === undefined ? U.alice : o.user, o.client === undefined ? 'secure-web' : o.client);
  const r = await call(PATHS.analyze, { method: 'POST', headers, body: form });
  return { ...r, requestId };
}
const review = (fileId, user = U.alice, body = { fileId }) => call(PATHS.review, {
  method: 'POST', headers: { ...authHeaders(user), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const decide = (fileId, decision, o = {}) => call(PATHS.decision, {
  method: 'POST', headers: { ...authHeaders(o.reviewer ?? U.rev, 'routa-review-desk'), 'Content-Type': 'application/json' },
  body: JSON.stringify({ fileId, decision, category: o.category ?? null, note: o.note ?? (decision === 'reject' ? '測試：缺少簽核頁' : '') }) });
const desk = (user) => call(PATHS.desk, { method: 'GET', headers: authHeaders(user, null) });

// B1 第 3 節：成功回應欄位與型別
function checkAnalyze200(r) {
  const b = r.body; const p = [];
  if (r.status !== 200) return [`HTTP ${r.status} ${JSON.stringify(b)}`];
  if (r.headers.get('cache-control') !== 'no-store') p.push('缺 Cache-Control: no-store');
  if (b.requestId !== r.requestId) p.push('requestId 不符');
  if (typeof b.fileId !== 'string' || !b.fileId) p.push('fileId');
  if (!['CONTRACT', 'INVOICE', 'MEETING', 'OTHER'].includes(b.category)) p.push('category');
  if (typeof b.reason !== 'string' || !b.reason) p.push('reason');
  if (!['機密', '內部', '未知'].includes(b.sensitivity)) p.push('sensitivity');
  if (typeof b.needEncrypt !== 'boolean') p.push('needEncrypt 型別');
  if (['機密', '未知'].includes(b.sensitivity) && b.needEncrypt !== true) p.push('機密或未知卻未加密');
  if (['CONTRACT', 'INVOICE', 'OTHER'].includes(b.category) && b.needEncrypt !== true) p.push(`${b.category} 未加密`);
  return p;
}

// ── 資料庫與檔案（只讀查狀態；修改只用於製造過期與改檔情境）──────
async function sql(q) {
  if (DBMODE === 'none') throw new Error('未設定資料庫存取');
  const args = DBMODE === 'url'
    ? ['psql', [process.env.ROUTA_TEST_DB_URL, '-XAtq', '-c', q]]
    : ['docker', ['compose', 'exec', '-T', 'postgres', 'psql', '-U', 'routa', '-d', 'routa', '-XAtq', '-c', q]];
  const { stdout } = await exec(args[0], args[1], { cwd: root });
  return stdout.trim();
}
const status = (fid) => { if (!UUID.test(fid)) throw new Error('bad fileId'); return sql(`SELECT status FROM routa.cases WHERE file_id='${fid}'`); };
async function inFiles(shell) {
  const env = FILESMODE === 'local' ? { ...process.env } : process.env;
  const args = FILESMODE === 'local' ? ['sh', ['-c', shell]] : ['docker', ['compose', 'exec', '-T', 'n8n', 'sh', '-c', shell]];
  const { stdout } = await exec(args[0], args[1], { cwd: root, env });
  return stdout.trim();
}
const F = '"${ROUTA_FILES:-/files}"';
const countArchive = async (fid) => Number(await inFiles(`ls ${F}/archive/*/${fid}.* 2>/dev/null | wc -l`));
const restoredSha = (fid, ext, cat) => inFiles(
  `"\${ROUTA_7Z:-7zz}" e -so -p"$(cat "\${ROUTA_PW_FILE:-/run/secrets/routa_archive_password}")" ${F}/archive/${cat}/${fid}.${ext}.7z | sha256sum | cut -d' ' -f1`);

// ── 案例 ─────────────────────────────────────────────────────
const results = [];
const modelNotes = [];
async function scenario(id, title, fn, { needs = [] } = {}) {
  const missing = needs.filter((n) => (n === 'db' && DBMODE === 'none') || (n === 'fixed' && MODE !== 'fixed'));
  if (missing.length) { results.push({ id, title, status: '未測', notes: [`需要 ${missing.join('、')}`] }); return; }
  const notes = [];
  const check = (cond, msg) => { if (!cond) notes.push(msg); };
  try { await fn(check, notes); } catch (e) { notes.push(`例外：${e.message}`); }
  const failed = notes.some((n) => !n.startsWith('ℹ'));
  results.push({ id, title, status: failed ? '失敗' : '通過', notes });
  console.log(`${failed ? '✗' : '✓'} ${id} ${title}${notes.length ? '\n    ' + notes.join('\n    ') : ''}`);
}

let mock = null;
if (MODE === 'fixed') {
  mock = await startMockOllama();
  console.log(`已啟動固定回應 Ollama：127.0.0.1:${mock.port}（請確認 .env 的 ROUTA_OLLAMA_URL 指向 host.docker.internal:${mock.port}）`);
}

await scenario('T1', '只送勾選的未命名01.docx，建議回原列，未送審不建待審', async (check, notes) => {
  const r = await analyze('未命名01.docx', FX['未命名01.docx']);
  checkAnalyze200(r).forEach((p) => check(false, p));
  if (MODE === 'fixed') {
    check(mock.state.calls > 0, 'n8n 沒有呼叫模擬 Ollama：ROUTA_OLLAMA_URL 未指向 11435，固定回應測試無效');
    check(r.body.category === 'CONTRACT', `預期 CONTRACT，得到 ${r.body.category}`);
  } else modelNotes.push(`T1 未命名01.docx → ${r.body.category}／${r.body.sensitivity}`);
  if (DBMODE !== 'none') {
    check(await status(r.body.fileId) === 'analyzed', '狀態應為 analyzed（未送審）');
  }
  notes.push(`ℹ fileId ${r.body.fileId}`);
});

await scenario('T2', '會議紀錄含模擬薪資：機密加密；HR 改 MEETING 仍加密', async (check, notes) => {
  const r = await analyze('每週會議紀錄.txt', FX['每週會議紀錄.txt']);
  checkAnalyze200(r).forEach((p) => check(false, p));
  check(r.body.sensitivity === '機密' && r.body.needEncrypt === true, `得到 ${r.body.sensitivity}／${r.body.needEncrypt}`);
  check(!/48,000|52,000|王小明/.test(r.body.reason), 'reason 含個資原值');
  if (MODE === 'real') modelNotes.push(`T2 每週會議紀錄.txt → ${r.body.category}（真實模型；政策另以固定回應測）`);
  check((await review(r.body.fileId)).status === 200, '送審失敗');
  const d = await decide(r.body.fileId, 'approve', { category: 'MEETING' });
  check(d.status === 200 && d.body.encrypted === true, `改 MEETING 核准後 ${JSON.stringify(d.body)}`);
  if (d.status === 200) check(await restoredSha(r.body.fileId, 'txt', 'MEETING') === sha(FX['每週會議紀錄.txt']), '解密內容與原檔 SHA-256 不一致');
  if (MODE === 'fixed') {
    const hr = await analyze('scan.txt', Buffer.from('人事資料：員工基本資料表（合成）'));
    check(hr.body.category === 'OTHER' && hr.body.needEncrypt === true, `HR 對外應為 OTHER 加密，得到 ${JSON.stringify(hr.body)}`);
    await review(hr.body.fileId);
    const d2 = await decide(hr.body.fileId, 'approve', { category: 'MEETING' });
    check(d2.body.encrypted === true, 'HR 改 MEETING 後未加密');
  } else notes.push('ℹ HR 改類需固定回應，真實模式略過');
});

await scenario('T3', '中斷後重試、重啟、連點送審：同一 fileId、一筆待審、最多一份正式檔', async (check, notes) => {
  const requestId = rid();
  if (MODE === 'fixed') {
    mock.state.down = true;
    const down = await analyze('未命名01.docx', FX['未命名01.docx'], { requestId });
    mock.state.down = false;
    check(down.status === 503 && down.body.code === 'AI_UNAVAILABLE' && down.body.retryable === true, `AI 中斷應回 503，得到 ${down.status} ${JSON.stringify(down.body)}`);
  } else notes.push('ℹ AI 中斷需固定回應或手動停 Ollama，真實模式略過');
  const a = await analyze('未命名01.docx', FX['未命名01.docx'], { requestId });
  const b = await analyze('未命名01.docx', FX['未命名01.docx'], { requestId });
  check(a.status === 200 && b.status === 200 && a.body.fileId === b.body.fileId, '同一 requestId 重試應回同一 fileId');
  const rs = await Promise.all(Array.from({ length: 5 }, () => review(a.body.fileId)));
  check(rs.every((x) => x.status === 200 && x.body.status === 'pending_review'), `連點送審：${rs.map((x) => x.status).join(',')}`);
  if (DBMODE !== 'none') {
    check(await sql(`SELECT count(*) FROM routa.events WHERE file_id='${a.body.fileId}' AND event='review_submitted'`) === '1', '待審事件不只一筆');
  }
  const ds = await Promise.all([decide(a.body.fileId, 'approve'), decide(a.body.fileId, 'approve')]);
  check(ds.map((d) => d.status).sort().join() === '200,409', `並行核准：${ds.map((d) => d.status).join(',')}`);
  check(await countArchive(a.body.fileId) === 1, '正式檔數量不是 1');
  if (process.argv.includes('--with-restart') && FILESMODE === 'docker') {
    const c = await analyze('未命名01.docx', FX['未命名01.docx']);
    await exec('docker', ['compose', 'restart', 'n8n'], { cwd: root });
    let up = false;
    for (let i = 0; i < 60 && !up; i++) {
      await new Promise((ok) => setTimeout(ok, 2000));
      try { up = (await desk(U.rev)).status === 200; } catch { /* 尚未啟動 */ }
    }
    check(up, 'n8n 重啟後 120 秒內未恢復');
    check((await review(c.body.fileId)).status === 200, '重啟後依 fileId 送審失敗');
  } else notes.push('ℹ 加上 --with-restart 會實際重啟 n8n 容器並驗證重啟後仍可送審');
});

await scenario('T4', '無權限、他人案件、退回', async (check) => {
  const r401 = await analyze('a.txt', Buffer.from('x'), { user: null });
  check(r401.status === 401 && r401.body.code === 'UNAUTHENTICATED', `未登入：${r401.status}`);
  const r403 = await analyze('a.txt', Buffer.from('x'), { user: 'not-registered-user' });
  check(r403.status === 403, `未登記身分：${r403.status}`);
  const r = await analyze('未命名01.docx', FX['未命名01.docx']);
  check((await review(r.body.fileId, U.bob)).status === 404, '他人案件應 404');
  await review(r.body.fileId);
  check((await decide(r.body.fileId, 'approve', { reviewer: U.alice })).status === 403, '非審核者核准應 403');
  check((await desk(U.alice)).status === 403, '非審核者開審核台應 403');
  const page = await desk(U.rev);
  check(page.status === 200 && String(page.body?.html ?? page.body).includes(r.body.fileId), '審核台應顯示 fileId');
  const rej = await decide(r.body.fileId, 'reject');
  check(rej.status === 200 && rej.body.status === 'rejected', `退回：${JSON.stringify(rej.body)}`);
  check(await countArchive(r.body.fileId) === 0, '退回卻產生正式檔');
  check((await review(r.body.fileId)).body.code === 'CASE_CLOSED', '已結案應 409 CASE_CLOSED');
  if (MODE === 'fixed') {
    mock.state.down = true;
    const down = await analyze('a.txt', Buffer.from('會議'));
    mock.state.down = false;
    check(down.status === 503, '服務中斷應 503，不得回成功');
  }
});

await scenario('T5', '兩份同名 PNG 不同內容：不串列；原 ID 換檔 409', async (check) => {
  const a = await analyze('IMG_0001.png', FX['IMG_0001-a.png'], { uploadName: 'IMG_0001.png' });
  const b = await analyze('IMG_0001.png', FX['IMG_0001-b.png'], { uploadName: 'IMG_0001.png' });
  checkAnalyze200(a).concat(checkAnalyze200(b)).forEach((p) => check(false, p));
  check(a.body.fileId !== b.body.fileId, 'fileId 重複');
  const swap = await analyze('IMG_0001.png', FX['IMG_0001-b.png'], { requestId: a.requestId, uploadName: 'IMG_0001.png' });
  check(swap.status === 409 && swap.body.code === 'REQUEST_CONFLICT', `換檔：${swap.status} ${JSON.stringify(swap.body)}`);
  if (DBMODE !== 'none') check(await sql(`SELECT content_sha256 FROM routa.cases WHERE file_id='${a.body.fileId}'`) === sha(FX['IMG_0001-a.png']), '原紀錄被改');
  if (MODE === 'real') modelNotes.push(`T5 PNG → ${a.body.category}、${b.body.category}`);
});

await scenario('T6', '空白、末段個資、模型缺欄、型別錯誤：保守處理', async (check) => {
  const blank = await analyze('空白.txt', FX['空白.txt']);
  check(blank.body.sensitivity === '未知' && blank.body.needEncrypt === true, `空白：${JSON.stringify(blank.body)}`);
  const tail = await analyze('末段個資.txt', FX['末段個資.txt']);
  check(tail.body.sensitivity === '機密' && tail.body.needEncrypt === true, `末段個資：${JSON.stringify(tail.body)}`);
  if (MODE === 'fixed') {
    for (const marker of ['MOCK_MISSING_FIELDS', 'MOCK_BAD_TYPES']) {
      const r = await analyze('m.txt', Buffer.from(`測試 ${marker}`));
      check(r.status === 200 && r.body.sensitivity === '未知' && r.body.needEncrypt === true, `${marker}：${JSON.stringify(r.body)}`);
    }
  }
});

await scenario('T7', '暫存過期、內容被改、超限、未支援格式', async (check) => {
  const big = await analyze('big.txt', Buffer.alloc(10485761, 0x41));
  check(big.status === 413 && big.body.code === 'FILE_TOO_LARGE', `超限：${big.status}（若為 n8n 原生 413，表示 N8N_PAYLOAD_SIZE_MAX 太小）`);
  const exe = await analyze('不支援.exe', FX['不支援.exe']);
  check(exe.status === 415 && exe.body.code === 'UNSUPPORTED_TYPE', `未支援：${exe.status}`);
  const old = await analyze('未命名01.docx', FX['未命名01.docx']);
  await sql(`UPDATE routa.cases SET expires_at = now() - interval '1 minute' WHERE file_id='${old.body.fileId}' AND status='analyzed'`);
  const rOld = await review(old.body.fileId);
  check(rOld.status === 410 && rOld.body.code === 'FILE_EXPIRED', `過期：${rOld.status}`);
  const ch = await analyze('未命名01.docx', FX['未命名01.docx']);
  if (!UUID.test(ch.body.fileId)) throw new Error('bad fileId');
  await inFiles(`printf tampered > ${F}/staging/${ch.body.fileId}.docx`);
  const rCh = await review(ch.body.fileId);
  check(rCh.status === 409 && rCh.body.code === 'FILE_CHANGED', `改檔：${rCh.status}`);
}, { needs: ['db'] });

results.push({ id: 'T8', title: '公開 Lite 與本機 Secure 分開啟動、斷外網', status: '待整合',
  notes: ['地端已驗：workflow 不含外部網址（npm test 結構測試）、Ollama 走本機。Lite／入口／斷網全流程由整合負責人驗收'] });

if (mock) mock.server.close();

// ── 報告 ─────────────────────────────────────────────────────
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const lines = [`# Routa B1 地端 API 測試結果`, '', `- 時間：${new Date().toISOString()}`, `- 模式：${MODE === 'fixed' ? '固定模型回應' : '真實 Ollama'}`,
  `- 路由：${ROUTES}（${BASE}）`, `- 資料庫檢查：${DBMODE}；檔案檢查：${FILESMODE}`, '', '| ID | 案例 | 結果 | 說明 |', '|---|---|---|---|',
  ...results.map((r) => `| ${r.id} | ${r.title} | ${r.status} | ${r.notes.join('；').replace(/\|/g, '/')} |`)];
if (modelNotes.length) lines.push('', '## 真實模型辨識（另列，不計入通過與否）', '', ...modelNotes.map((n) => `- ${n}`));
mkdirSync(join(root, 'test-results'), { recursive: true });
const out = join(root, 'test-results', `api-test-${stamp}.md`);
writeFileSync(out, lines.join('\n') + '\n');
console.log(`\n報告：${out}`);
process.exit(results.some((r) => r.status === '失敗') ? 1 : 0);
