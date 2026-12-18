// 以模擬執行器跑產生的 workflow，驗證 B1 第 6 節 T1–T7 的地端行為（T8 見結構測試）
// 需要專用測試資料庫：ROUTA_TEST_DB_URL=postgres://... node --test tests/workflows/flows.test.mjs
// 這是「固定模型回應」測試：Ollama 由程式模擬；真實模型辨識另見 tests/client 的 --real 模式。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { Emulator, loadWorkflow } from './emulator.mjs';
import { fixtures } from '../fixtures/make-fixtures.mjs';
import { fixedModel, M } from '../fixtures/fixed-model.mjs';

const exec = promisify(execFile);
const DB = process.env.ROUTA_TEST_DB_URL;
const skip = !DB ? 'ROUTA_TEST_DB_URL 未設定' : false;
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const STUB = join(root, 'tests', 'scripts', 'stub-7zz.sh');
const FX = fixtures();
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const sql = async (q) => (await exec('psql', [DB, '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-c', q])).stdout.trim();

const WF = {
  analyze: loadWorkflow('routa-api-analyze.v1.json'),
  review: loadWorkflow('routa-api-review.v1.json'),
  desk: loadWorkflow('routa-review-desk.v1.json'),
  maint: loadWorkflow('routa-maintenance.v1.json'),
};

let FILES;
const opts = (o = {}) => ({ dbUrl: DB, filesDir: FILES, sevenZip: STUB, pwFile: join(FILES, '..', 'pw'),
  env: { ROUTA_OLLAMA_URL: 'http://host.docker.internal:11435' }, ollama: fixedModel, pdf: async () => '', ...o });

let seq = 0;
const rid = () => `r-${Date.now()}-${++seq}`;
const mime = (n) => (n.endsWith('.png') ? 'image/png' : n.endsWith('.docx') ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : 'text/plain');

async function analyze(name, buf, o = {}) {
  const headers = { 'x-routa-client': 'secure-web', 'x-routa-user': 'alice', ...(o.headers || {}) };
  for (const k of Object.keys(headers)) if (headers[k] === undefined) delete headers[k];
  const item = { json: { headers, body: { requestId: o.requestId ?? rid(), webCategory: o.webCategory ?? 'PENDING', protectionRequired: o.protectionRequired ?? 'false' } },
    binary: { file: { data: buf, fileName: o.uploadName ?? name, mimeType: mime(name) } } };
  const emu = new Emulator(WF.analyze, opts(o.emu));
  await emu.run('接收分析請求', [item]);
  return { ...emu.response, emu, requestId: item.json.body.requestId };
}
async function review(fileId, user = 'alice', body = { fileId }) {
  const emu = new Emulator(WF.review, opts());
  await emu.run('接收送審請求', [{ json: { headers: { 'x-routa-client': 'secure-web', 'x-routa-user': user }, body } }]);
  return emu.response;
}
async function decide(fileId, decision, o = {}) {
  const emu = new Emulator(WF.desk, opts(o.emu));
  await emu.run('送出審核決定', [{ json: { headers: { 'x-routa-client': 'routa-review-desk', 'x-routa-user': o.reviewer ?? 'rev' },
    body: { fileId, decision, category: o.category ?? null, note: o.note ?? (decision === 'reject' ? '測試：缺少簽核頁' : '') } } }]);
  return emu.response;
}
const archiveFiles = () => (existsSync(join(FILES, 'archive')) ? readdirSync(join(FILES, 'archive'), { recursive: true }).filter((f) => /\./.test(f)) : []);
const status = (fid) => sql(`SELECT status FROM routa.cases WHERE file_id='${fid}'`);

test('B1 workflow 流程（固定模型回應）', { skip }, async (t) => {
  chmodSync(STUB, 0o755);
  const base = mkdtempSync(join(tmpdir(), 'routa-flow-'));
  FILES = join(base, 'files');
  for (const d of ['staging', 'archive', 'work', 'logs']) mkdirSync(join(FILES, d), { recursive: true });
  writeFileSync(join(base, 'pw'), 'TestPassword1234');
  await sql(`TRUNCATE routa.notifications, routa.events, routa.cases, routa.users CASCADE;
    INSERT INTO routa.users (user_id, role, is_test) VALUES ('alice','submitter',true),('bob','submitter',true),('rev','reviewer',true),('rev2','reviewer',true);`);

  await t.test('T1 只送勾選的未命名01.docx：建議合約、回填同一 requestId，未送審不建待審', async () => {
    const r = await analyze('未命名01.docx', FX['未命名01.docx']);
    assert.equal(r.status, 200, JSON.stringify(r.body) + r.emu.trace.join(' → '));
    assert.equal(r.headers['cache-control'], 'no-store');
    assert.equal(r.body.requestId, r.requestId);
    assert.deepEqual(Object.keys(r.body).sort(), ['category', 'fileId', 'needEncrypt', 'reason', 'requestId', 'sensitivity', 'suggestedCategory']);
    assert.equal(r.body.category, 'CONTRACT');
    assert.equal(r.body.needEncrypt, true);
    assert.equal(typeof r.body.needEncrypt, 'boolean');
    assert.ok(!r.emu.lastOllama.body.prompt.includes('未命名01'), '分析不依檔名');
    assert.match(r.emu.lastOllama.url, /^http:\/\/host\.docker\.internal:\d+\/api\/generate$/);
    assert.equal(await status(r.body.fileId), 'analyzed');
    assert.equal(await sql("SELECT count(*) FROM routa.cases WHERE status='pending_review'"), '0');
    assert.ok(existsSync(join(FILES, 'staging', `${r.body.fileId}.docx`)));
  });

  await t.test('T2 會議紀錄含模擬薪資：模型說沒有個資也維持機密加密；改類 MEETING 核准仍加密', async () => {
    const r = await analyze('每週會議紀錄.txt', FX['每週會議紀錄.txt']);
    assert.equal(r.status, 200);
    assert.deepEqual([r.body.category, r.body.sensitivity, r.body.needEncrypt], ['MEETING', '機密', true]);
    assert.match(r.body.reason, /薪資/);
    assert.doesNotMatch(r.body.reason, /48,000|52,000|王小明/);
    assert.equal((await review(r.body.fileId)).status, 200);
    const d = await decide(r.body.fileId, 'approve', { category: 'MEETING' });
    assert.deepEqual(d.body, { fileId: r.body.fileId, status: 'archived', encrypted: true });
    assert.ok(existsSync(join(FILES, 'archive', 'MEETING', `${r.body.fileId}.txt.7z`)));
  });

  await t.test('T2 另測 HR 改 MEETING：保留加密；一般會議改合約：升級加密', async () => {
    const hr = await analyze('scan.txt', Buffer.from('人事資料：員工基本資料表（合成）'));
    assert.deepEqual([hr.body.category, hr.body.needEncrypt], ['OTHER', true]);
    await review(hr.body.fileId);
    assert.equal((await decide(hr.body.fileId, 'approve', { category: 'MEETING' })).body.encrypted, true);

    const plain = await analyze('週會.txt', Buffer.from('會議：討論下週活動場地與流程安排。'));
    assert.deepEqual([plain.body.category, plain.body.sensitivity, plain.body.needEncrypt], ['MEETING', '內部', false]);
    await review(plain.body.fileId);
    const up = await decide(plain.body.fileId, 'approve', { category: 'CONTRACT' });
    assert.equal(up.body.encrypted, true);
    assert.ok(existsSync(join(FILES, 'archive', 'CONTRACT', `${plain.body.fileId}.txt.7z`)));

    // 無個資的 OTHER（預設加密）改成 MEETING：原保護要求不得因改類取消
    const other = await analyze('活動文案.txt', FX['活動文案.txt']);
    assert.deepEqual([other.body.category, other.body.needEncrypt], ['OTHER', true]);
    await review(other.body.fileId);
    assert.equal((await decide(other.body.fileId, 'approve', { category: 'MEETING' })).body.encrypted, true);

    const keep = await analyze('週會2.txt', Buffer.from('會議：討論茶水間整理。'));
    await review(keep.body.fileId);
    const k = await decide(keep.body.fileId, 'approve');
    assert.equal(k.body.encrypted, false);
    assert.ok(existsSync(join(FILES, 'archive', 'MEETING', `${keep.body.fileId}.txt`)));
  });

  await t.test('保護條件不得重放較寬鬆的回應，核准改類後也要加密', async () => {
    const buf = Buffer.from('會議：安排展示流程。');
    for (const protectionRequired of ['true','false']) {
      const requestId = rid();
      const r = await analyze('會議.txt',buf,{requestId,protectionRequired});
      assert.equal(r.body.needEncrypt,protectionRequired === 'true');
      const conflict = await analyze('會議.txt',buf,{requestId,protectionRequired:protectionRequired === 'true'?'false':'true'});
      assert.equal(conflict.body.code,'REQUEST_CONFLICT');
      assert.deepEqual((await analyze('會議.txt',buf,{requestId,protectionRequired})).body,r.body);
      await review(r.body.fileId);
      assert.equal((await decide(r.body.fileId,'approve',{category:'MEETING'})).body.encrypted,protectionRequired==='true');
    }
  });

  await t.test('T3 AI 中斷後重試：503 可重試，原 requestId 接續同一 fileId，完成後再送回原結果', async () => {
    const requestId = rid();
    const down = await analyze('未命名01.docx', FX['未命名01.docx'], { requestId, emu: { ollama: () => { throw new Error('ECONNREFUSED'); } } });
    assert.deepEqual([down.status, down.body], [503, { code: 'AI_UNAVAILABLE', retryable: true }]);
    const fid = await sql(`SELECT file_id FROM routa.cases WHERE request_id='${requestId}'`);
    assert.equal(await status(fid), 'failed');
    const ok = await analyze('未命名01.docx', FX['未命名01.docx'], { requestId });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.fileId, fid);
    const again = await analyze('未命名01.docx', FX['未命名01.docx'], { requestId });
    assert.deepEqual(again.body, ok.body);
    assert.equal(again.emu.lastOllama, undefined, '已完成的請求不再呼叫模型');
    assert.equal(await sql(`SELECT count(*) FROM routa.cases WHERE request_id='${requestId}'`), '1');
  });

  await t.test('T3 連點送審、兩人同時核准：一筆待審、最多一份正式檔，還原內容等於原檔', async () => {
    const r = await analyze('未命名01.docx', FX['未命名01.docx']);
    const fid = r.body.fileId;
    const rs = await Promise.all(Array.from({ length: 5 }, () => review(fid)));
    assert.ok(rs.every((x) => x.status === 200 && x.body.status === 'pending_review'));
    assert.equal(await sql(`SELECT count(*) FROM routa.events WHERE file_id='${fid}' AND event='review_submitted'`), '1');
    const before = archiveFiles().length;
    const ds = await Promise.all([decide(fid, 'approve'), decide(fid, 'approve', { reviewer: 'rev2' })]);
    assert.deepEqual(ds.map((d) => d.status).sort(), [200, 409]);
    assert.equal(archiveFiles().length, before + 1);
    const arc = readFileSync(join(FILES, 'archive', 'CONTRACT', `${fid}.docx.7z`));
    assert.equal(sha(arc.subarray(arc.indexOf('\n', arc.indexOf('\n') + 1) + 1)), sha(FX['未命名01.docx']));
    assert.ok(!existsSync(join(FILES, 'staging', `${fid}.docx`)), '成功且紀錄完成後才清本案暫存');
  });

  await t.test('T3 服務重啟：狀態在資料庫，新執行仍可依 fileId 送審', async () => {
    const r = await analyze('未命名01.docx', FX['未命名01.docx']);
    // 每次 review() 都是全新的執行器，沒有任何記憶體狀態
    assert.equal((await review(r.body.fileId)).status, 200);
  });

  await t.test('T4 無權限、他人案件、服務中斷、退回', async () => {
    const noUser = await analyze('a.txt', Buffer.from('x'), { headers: { 'x-routa-user': undefined } });
    assert.deepEqual([noUser.status, noUser.body.code], [401, 'UNAUTHENTICATED']);
    assert.equal((await analyze('a.txt', Buffer.from('x'), { headers: { 'x-routa-user': 'mallory' } })).status, 403);
    assert.equal((await analyze('a.txt', Buffer.from('x'), { headers: { 'x-routa-client': undefined } })).status, 400);

    const r = await analyze('未命名01.docx', FX['未命名01.docx']);
    assert.equal((await review(r.body.fileId, 'bob')).status, 404);
    await review(r.body.fileId);
    assert.equal((await decide(r.body.fileId, 'approve', { reviewer: 'alice' })).status, 403);
    assert.equal(await status(r.body.fileId), 'pending_review');

    const dbDown = await analyze('a.txt', Buffer.from('x'), { emu: { dbDown: true } });
    assert.deepEqual([dbDown.status, dbDown.body], [503, { code: 'SERVICE_UNAVAILABLE', retryable: true }]);

    const before = archiveFiles().length;
    const rej = await decide(r.body.fileId, 'reject');
    assert.deepEqual(rej.body, { fileId: r.body.fileId, status: 'rejected' });
    assert.equal(archiveFiles().length, before, '退回不產生正式檔');
    assert.ok(existsSync(join(FILES, 'quarantine', 'rejected', `${r.body.fileId}.docx`)));
    assert.equal((await review(r.body.fileId)).body.code, 'CASE_CLOSED');
  });

  await t.test('T5 兩份同名 PNG、不同內容：結果不串列；原 ID 換檔回 409，原紀錄不變', async () => {
    const a = await analyze('IMG_0001.png', FX['IMG_0001-a.png'], { uploadName: 'IMG_0001.png' });
    const b = await analyze('IMG_0001.png', FX['IMG_0001-b.png'], { uploadName: 'IMG_0001.png' });
    assert.equal(a.status, 200);
    assert.notEqual(a.body.fileId, b.body.fileId);
    assert.equal(a.body.requestId, a.requestId);
    assert.equal(b.body.requestId, b.requestId);
    assert.ok(a.emu.lastOllama.body.images[0].length > 0);
    const swap = await analyze('IMG_0001.png', FX['IMG_0001-b.png'], { requestId: a.requestId, uploadName: 'IMG_0001.png' });
    assert.deepEqual([swap.status, swap.body], [409, { code: 'REQUEST_CONFLICT', retryable: false }]);
    assert.equal(await sql(`SELECT content_sha256 FROM routa.cases WHERE file_id='${a.body.fileId}'`), sha(FX['IMG_0001-a.png']));
  });

  await t.test('T6 空白、末段個資、模型缺欄、型別錯誤：保守處理，不誤顯安全', async () => {
    const blank = await analyze('空白.txt', FX['空白.txt']);
    assert.deepEqual([blank.body.sensitivity, blank.body.needEncrypt, blank.body.category], ['未知', true, 'OTHER']);
    const tail = await analyze('末段個資.txt', FX['末段個資.txt'], { emu: { ollama: () => M({ category: 'MEETING' }) } });
    assert.deepEqual([tail.body.sensitivity, tail.body.needEncrypt], ['機密', true]);
    // 掃描型 PDF：擷取不到文字 → 未知、OTHER、加密；PDF 擷取失敗走錯誤輸出也一樣
    const scanned = await analyze('掃描.pdf', Buffer.from('%PDF-1.4 fake'), { emu: { pdf: async () => '' } });
    assert.deepEqual([scanned.status, scanned.body.category, scanned.body.sensitivity, scanned.body.needEncrypt], [200, 'OTHER', '未知', true]);
    const broken = await analyze('壞檔.pdf', Buffer.from('%PDF broken'), { emu: { pdf: async () => { throw new Error('bad xref'); } } });
    assert.deepEqual([broken.status, broken.body.sensitivity, broken.body.needEncrypt], [200, '未知', true]);
    const pdfOk = await analyze('會議.pdf', Buffer.from('%PDF ok'), { emu: { pdf: async () => '會議：討論茶水間整理。' } });
    assert.deepEqual([pdfOk.body.category, pdfOk.body.needEncrypt], ['MEETING', false]);
    for (const bad of ['{"category":"MEETING"}', '{"category":"MEETING","confidence":"0.9","reason":"r","containsPersonalData":"false"}', 'not json']) {
      const r = await analyze('週會.txt', Buffer.from('會議：討論茶水間整理。'), { emu: { ollama: () => bad } });
      assert.equal(r.status, 200);
      assert.deepEqual([r.body.sensitivity, r.body.needEncrypt], ['未知', true], bad);
    }
  });

  await t.test('T7 內容被改 409、暫存過期或遺失 410、超限 413、未支援 415，不建立錯誤案件', async () => {
    const before = await sql('SELECT count(*) FROM routa.cases');
    const big = await analyze('big.txt', Buffer.alloc(10485761, 0x41));
    assert.deepEqual([big.status, big.body.code], [413, 'FILE_TOO_LARGE']);
    const exe = await analyze('不支援.exe', FX['不支援.exe']);
    assert.deepEqual([exe.status, exe.body.code], [415, 'UNSUPPORTED_TYPE']);
    assert.equal(await sql('SELECT count(*) FROM routa.cases'), before);

    const changed = await analyze('未命名01.docx', FX['未命名01.docx']);
    writeFileSync(join(FILES, 'staging', `${changed.body.fileId}.docx`), 'tampered');
    assert.deepEqual((await review(changed.body.fileId)).body, { code: 'FILE_CHANGED', retryable: false });

    const gone = await analyze('未命名01.docx', FX['未命名01.docx']);
    await exec('rm', [join(FILES, 'staging', `${gone.body.fileId}.docx`)]);
    assert.equal((await review(gone.body.fileId)).status, 410);

    const old = await analyze('未命名01.docx', FX['未命名01.docx']);
    await sql(`UPDATE routa.cases SET expires_at = now() - interval '1 minute' WHERE file_id='${old.body.fileId}'`);
    assert.deepEqual((await review(old.body.fileId)).body, { code: 'FILE_EXPIRED', retryable: false });
    assert.equal(await sql("SELECT count(*) FROM routa.cases WHERE status='pending_review' AND file_id IN " +
      `('${changed.body.fileId}','${gone.body.fileId}','${old.body.fileId}')`), '0');
  });

  await t.test('請求格式：review 多帶欄位 400；非 UUID 400', async () => {
    const r = await analyze('未命名01.docx', FX['未命名01.docx']);
    assert.equal((await review(r.body.fileId, 'alice', { fileId: r.body.fileId, needEncrypt: false })).status, 400);
    assert.equal((await review('f01', 'alice', { fileId: 'f01' })).status, 400);
  });

  await t.test('暫存寫入失敗（磁碟滿）：500，案件可由同一 requestId 接續', async () => {
    const requestId = rid();
    const r = await analyze('未命名01.docx', FX['未命名01.docx'], { requestId, emu: { writeFails: true } });
    assert.deepEqual([r.status, r.body.code], [500, 'INTERNAL_ERROR']);
    const ok = await analyze('未命名01.docx', FX['未命名01.docx'], { requestId });
    assert.equal(ok.status, 200);
  });

  await t.test('S6 歸檔失敗：不發布、保留來源；重跑後只有一份', async () => {
    const r = await analyze('未命名01.docx', FX['未命名01.docx']);
    const fid = r.body.fileId;
    await review(fid);
    const f = await decide(fid, 'approve', { emu: { execEnv: { STUB_FAIL: 'a' } } });
    assert.deepEqual(f.body, { code: 'INTERNAL_ERROR', retryable: false, fileId: fid, status: 'archive_failed' });
    assert.ok(!existsSync(join(FILES, 'archive', 'CONTRACT', `${fid}.docx.7z`)));
    assert.ok(existsSync(join(FILES, 'staging', `${fid}.docx`)));
    const retry = await decide(fid, 'retry');
    assert.equal(retry.body.status, 'archived');
    assert.equal(await status(fid), 'archived');
  });

  await t.test('S6 正式檔已產生但紀錄寫入失敗：記待對帳、保留來源；重跑不產生第二份', async () => {
    const r = await analyze('未命名01.docx', FX['未命名01.docx']);
    const fid = r.body.fileId;
    await review(fid);
    const f = await decide(fid, 'approve', { emu: { dbDownNodes: ['記錄歸檔結果'] } });
    assert.equal(f.body.status, 'needs_reconcile');
    assert.ok(existsSync(join(FILES, 'archive', 'CONTRACT', `${fid}.docx.7z`)));
    assert.ok(existsSync(join(FILES, 'staging', `${fid}.docx`)));
    assert.match(readFileSync(join(FILES, 'logs', 'routa-reconcile.jsonl'), 'utf8'), new RegExp(fid));
    await sql(`UPDATE routa.cases SET decided_at = now() - interval '2 hours' WHERE file_id='${fid}'`);
    await new Emulator(WF.maint, opts()).run('每 15 分鐘', [{ json: {} }]);
    assert.equal(await status(fid), 'needs_reconcile');
    const retry = await decide(fid, 'retry');
    assert.equal(retry.body.status, 'archived');
    assert.equal(readdirSync(join(FILES, 'archive', 'CONTRACT')).filter((x) => x.startsWith(fid)).length, 1);
  });

  await t.test('審核台：審核者看到 fileId；非審核者 403；未登入 401', async () => {
    const r = await analyze('未命名01.docx', FX['未命名01.docx']);
    await review(r.body.fileId);
    const page = async (user) => {
      const emu = new Emulator(WF.desk, opts());
      const headers = user ? { 'x-routa-user': user } : {};
      await emu.run('開啟審核台', [{ json: { headers } }]);
      return emu.response;
    };
    const ok = await page('rev');
    assert.equal(ok.status, 200);
    assert.match(ok.headers['content-type'], /text\/html/);
    assert.ok(ok.body.includes(r.body.fileId));
    assert.match(ok.headers['content-security-policy'], /frame-ancestors 'none'/);
    assert.equal((await page('alice')).status, 403);
    assert.equal((await page(null)).status, 401);
  });

  await t.test('維護流程：未送審副本過期後清除暫存，待審中的不動', async () => {
    const a = await analyze('未命名01.docx', FX['未命名01.docx']);
    const p = await analyze('未命名01.docx', FX['未命名01.docx']);
    await review(p.body.fileId);
    await sql(`UPDATE routa.cases SET expires_at = now() - interval '1 minute' WHERE file_id='${a.body.fileId}';
      UPDATE routa.cases SET updated_at = now() - interval '10 days' WHERE file_id='${p.body.fileId}'`);
    await new Emulator(WF.maint, opts()).run('每 15 分鐘', [{ json: {} }]);
    assert.ok(!existsSync(join(FILES, 'staging', `${a.body.fileId}.docx`)));
    assert.ok(existsSync(join(FILES, 'staging', `${p.body.fileId}.docx`)));
    assert.equal(await status(a.body.fileId), 'expired');
  });
  await t.test('V2 取消未送審副本、重試、預覽及關閉權限',async()=>{
    async function request(preview,fileId){
      const emu=new Emulator(preview?WF.desk:WF.review,opts());
      const headers={'x-routa-client':preview?'routa-review-desk':'secure-web','x-routa-user':preview?'rev':'alice'};
      await emu.run(preview?'預覽待審副本':'取消未送審案件',[{json:{headers,body:{fileId}}}]);
      return emu.response;
    }
    const name='未命名01.docx';
    const {fileId:id}= (await analyze(name,FX[name])).body;
    assert.equal((await request(true,id)).status,404);
    assert.equal((await request(false,id)).body.cleaned,true);
    assert.ok(!existsSync(join(FILES,'staging',id+'.docx')));
    assert.equal((await request(false,id)).body.cleaned,true);
    const {fileId}= (await analyze(name,FX[name])).body;
    await review(fileId);
    assert.equal((await request(false,fileId)).status,409);
    assert.match((await request(true,fileId)).body.text,/合約|契約/);
    await decide(fileId,'reject');
    assert.equal((await request(true,fileId)).status,404);
    const lost=(await analyze(name,FX[name])).body.fileId;
    await sql("SELECT routa.cancel_analysis(jsonb_build_object('fileId','"+lost+"','submitter','alice'))");
    await sql("UPDATE routa.cases SET expires_at=now()-interval '1 minute' WHERE file_id='"+lost+"'");
    await new Emulator(WF.maint,opts()).run('每 15 分鐘',[{json:{}}]);
    assert.ok(!existsSync(join(FILES,'staging',lost+'.docx')));
    assert.equal((await request(false,lost)).body.cleaned,true);
  });

});
