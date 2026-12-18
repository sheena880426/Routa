// 資料庫狀態與並行測試（S2、S5、T3、T5、T7）
// 需要一個「專用測試資料庫」，測試會清空 routa schema 的資料。
//   ROUTA_TEST_DB_URL=postgres://routa:密碼@127.0.0.1:5433/routa_test node --test tests/db/*.test.mjs
// 沒有設定時整組略過。請勿指向正式資料庫。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import crypto from 'node:crypto';

const exec = promisify(execFile);
const URL_ = process.env.ROUTA_TEST_DB_URL;
const skip = !URL_ ? 'ROUTA_TEST_DB_URL 未設定' : false;

async function sql(q) {
  const { stdout } = await exec('psql', [URL_, '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-c', q]);
  return stdout.trim();
}
async function call(fn, arg) {
  const b64 = Buffer.from(JSON.stringify(arg)).toString('base64');
  return JSON.parse(await sql(`SELECT routa.call('${fn}', '${b64}')`));
}
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
let n = 0;
function req(o = {}) {
  n += 1;
  return { submitter: 'alice', requestId: `r-${Date.now()}-${n}`, sha256: sha('content' + n), originalName: '未命名01.docx',
    extension: 'docx', sizeBytes: 1234, webCategory: '待確認', newFileId: crypto.randomUUID(), ...o };
}
const RESULT = (r, fid) => ({ requestId: r.requestId, fileId: fid, category: 'CONTRACT', reason: '合約條款', sensitivity: '機密', needEncrypt: true });
async function analyzed(o) {
  const r = req(o);
  const b = await call('analyze_begin', r);
  await call('analyze_complete', { fileId: b.fileId, result: RESULT(r, b.fileId), internal: { internalCategory: 'CONTRACT' } });
  return { r, fid: b.fileId };
}

test('資料庫狀態', { skip }, async (t) => {
  await sql(`TRUNCATE routa.notifications, routa.events, routa.cases, routa.users CASCADE;
    INSERT INTO routa.users (user_id, role, is_test) VALUES ('alice','submitter',true),('bob','submitter',true),('rev','reviewer',true),('rev2','reviewer',true);
    INSERT INTO routa.users (user_id, role, active, is_test) VALUES ('gone','submitter',false,true);`);

  await t.test('身分：未登入 401、未登記或停用 403', async () => {
    assert.equal((await call('analyze_begin', req({ submitter: '' }))).http, 401);
    assert.equal((await call('analyze_begin', req({ submitter: 'mallory' }))).body.code, 'FORBIDDEN');
    assert.equal((await call('analyze_begin', req({ submitter: 'gone' }))).http, 403);
  });

  await t.test('分析：新請求 → 完成 → 同請求重試回原結果，不重建', async () => {
    const r = req();
    const b = await call('analyze_begin', r);
    assert.equal(b.action, 'new');
    assert.equal(b.fileId, r.newFileId);
    const c = await call('analyze_complete', { fileId: b.fileId, result: RESULT(r, b.fileId), internal: {} });
    assert.equal(c.http, 200);
    const again = await call('analyze_begin', { ...r, newFileId: crypto.randomUUID() });
    assert.deepEqual(again, { http: 200, body: RESULT(r, b.fileId) });
    assert.equal(await sql(`SELECT count(*) FROM routa.cases WHERE request_id='${r.requestId}'`), '1');
  });

  await t.test('T5 同一 requestId 換檔或改參數回 REQUEST_CONFLICT，原紀錄不變', async () => {
    const { r, fid } = await analyzed();
    for (const change of [{ sha256: sha('other') }, { originalName: 'x.docx' }, { webCategory: '合約' }]) {
      const x = await call('analyze_begin', { ...r, ...change });
      assert.deepEqual(x.body, { code: 'REQUEST_CONFLICT', retryable: false });
      assert.equal(x.http, 409);
    }
    assert.equal(await sql(`SELECT content_sha256 FROM routa.cases WHERE file_id='${fid}'`), r.sha256);
  });

  await t.test('T5 兩份同名不同內容、不同 requestId：各自獨立的 fileId', async () => {
    const a = await analyzed({ originalName: 'IMG_0001.png', extension: 'png' });
    const b = await analyzed({ originalName: 'IMG_0001.png', extension: 'png' });
    assert.notEqual(a.fid, b.fid);
  });

  await t.test('不同提交者可用相同 requestId', async () => {
    const r = req();
    assert.equal((await call('analyze_begin', r)).action, 'new');
    assert.equal((await call('analyze_begin', { ...r, submitter: 'bob', newFileId: crypto.randomUUID() })).action, 'new');
  });

  await t.test('T3 並行：同一請求同時送 8 次，只建立 1 筆，其餘 IN_PROGRESS', async () => {
    const r = req();
    const results = await Promise.all(Array.from({ length: 8 }, () => call('analyze_begin', { ...r, newFileId: crypto.randomUUID() })));
    assert.equal(results.filter((x) => x.action === 'new').length, 1);
    assert.equal(results.filter((x) => x.body?.code === 'IN_PROGRESS').length, 7);
    assert.ok(results.every((x) => x.action === 'new' || x.http === 409));
    assert.equal(await sql(`SELECT count(*) FROM routa.cases WHERE request_id='${r.requestId}'`), '1');
  });

  await t.test('T3 中斷或暫時失敗後重試：沿用原 fileId 接續', async () => {
    const r = req();
    const b = await call('analyze_begin', r);
    const f = await call('analyze_fail', { fileId: b.fileId, code: 'AI_UNAVAILABLE', http: 503, retryable: true });
    assert.deepEqual(f, { http: 503, body: { code: 'AI_UNAVAILABLE', retryable: true } });
    const again = await call('analyze_begin', { ...r, newFileId: crypto.randomUUID() });
    assert.deepEqual(again, { action: 'resume', fileId: b.fileId });
    // 模擬服務重啟時留下的分析中狀態：超過逾時秒數即可接續
    await sql(`UPDATE routa.cases SET analyzing_since = now() - interval '1 hour' WHERE file_id='${b.fileId}'`);
    assert.equal((await call('analyze_begin', r)).action, 'resume');
    assert.equal(await sql(`SELECT attempts FROM routa.cases WHERE file_id='${b.fileId}'`), '3');
  });

  await t.test('送審：只傳 fileId，雜湊相符才轉待審；重送回相同 200', async () => {
    const { r, fid } = await analyzed();
    const look = await call('review_lookup', { submitter: 'alice', fileId: fid });
    assert.deepEqual(look, { action: 'verify', fileId: fid, extension: 'docx', sha256: r.sha256 });
    const ok = { http: 200, body: { fileId: fid, status: 'pending_review' } };
    assert.deepEqual(await call('review_submit', { submitter: 'alice', fileId: fid, observedSha256: r.sha256 }), ok);
    assert.deepEqual(await call('review_lookup', { submitter: 'alice', fileId: fid }), ok);
    assert.deepEqual(await call('review_submit', { submitter: 'alice', fileId: fid, observedSha256: r.sha256 }), ok);
    assert.equal(await sql(`SELECT expires_at IS NULL FROM routa.cases WHERE file_id='${fid}'`), 't');
  });

  await t.test('T1 只分析不送審：不會出現在待審清單', async () => {
    const { fid } = await analyzed();
    const list = await call('pending_list', { reviewer: 'rev' });
    assert.ok(!list.cases.some((c) => c.fileId === fid));
  });

  await t.test('T3 連點送審：8 次並行只產生 1 筆待審事件', async () => {
    const { r, fid } = await analyzed();
    const results = await Promise.all(Array.from({ length: 8 }, () =>
      call('review_submit', { submitter: 'alice', fileId: fid, observedSha256: r.sha256 })));
    assert.ok(results.every((x) => x.http === 200 && x.body.status === 'pending_review'));
    assert.equal(await sql(`SELECT count(*) FROM routa.events WHERE file_id='${fid}' AND event='review_submitted'`), '1');
  });

  await t.test('T4 別人的案件或不存在：404，不透露存在', async () => {
    const { fid } = await analyzed();
    assert.equal((await call('review_lookup', { submitter: 'bob', fileId: fid })).body.code, 'FILE_NOT_FOUND');
    assert.equal((await call('review_lookup', { submitter: 'alice', fileId: crypto.randomUUID() })).http, 404);
  });

  await t.test('T7 內容被改 409 FILE_CHANGED；暫存消失 410；過期 410', async () => {
    const a = await analyzed();
    assert.equal((await call('review_submit', { submitter: 'alice', fileId: a.fid, observedSha256: sha('tampered') })).body.code, 'FILE_CHANGED');
    assert.equal((await call('review_lookup', { submitter: 'alice', fileId: a.fid })).body.code, 'FILE_CHANGED');
    const b = await analyzed();
    assert.equal((await call('review_submit', { submitter: 'alice', fileId: b.fid, observedSha256: null })).http, 410);
    const c = await analyzed();
    await sql(`UPDATE routa.cases SET expires_at = now() - interval '1 minute' WHERE file_id='${c.fid}'`);
    assert.deepEqual((await call('review_lookup', { submitter: 'alice', fileId: c.fid })).body, { code: 'FILE_EXPIRED', retryable: false });
    assert.equal((await call('analyze_begin', c.r)).http, 410);
    assert.equal(await sql(`SELECT count(*) FROM routa.cases WHERE status='pending_review' AND file_id IN ('${a.fid}','${b.fid}','${c.fid}')`), '0');
  });

  await t.test('審核：非審核者 403；並行核准只有一次成功；結案後再送 409 CASE_CLOSED', async () => {
    const { r, fid } = await analyzed();
    await call('review_submit', { submitter: 'alice', fileId: fid, observedSha256: r.sha256 });
    assert.equal((await call('pending_list', { reviewer: 'alice' })).http, 403);
    assert.equal((await call('decision_claim', { reviewer: 'alice', fileId: fid, decision: 'approve' })).http, 403);
    const list = await call('pending_list', { reviewer: 'rev' });
    assert.ok(list.cases.some((c) => c.fileId === fid));
    const results = await Promise.all([
      call('decision_claim', { reviewer: 'rev', fileId: fid, decision: 'approve' }),
      call('decision_claim', { reviewer: 'rev2', fileId: fid, decision: 'approve' }),
      call('decision_claim', { reviewer: 'rev', fileId: fid, decision: 'reject' }),
    ]);
    assert.equal(results.filter((x) => x.action).length, 1);
    assert.equal(results.filter((x) => x.body?.code === 'CASE_CLOSED').length, 2);
    assert.equal((await call('review_lookup', { submitter: 'alice', fileId: fid })).body.code, 'CASE_CLOSED');
  });

  await t.test('歸檔結案：只有 approving 能結案；同一路徑不能有兩案', async () => {
    const mk = async () => {
      const { r, fid } = await analyzed();
      await call('review_submit', { submitter: 'alice', fileId: fid, observedSha256: r.sha256 });
      await call('decision_claim', { reviewer: 'rev', fileId: fid, decision: 'approve' });
      return fid;
    };
    const fid = await mk();
    const done = { fileId: fid, ok: true, finalCategory: 'CONTRACT', finalNeedEncrypt: true, archivePath: `/files/archive/CONTRACT/${fid}.docx.7z`, archiveSha256: sha('x') };
    assert.deepEqual(await call('archive_finish', done), { updated: true });
    assert.deepEqual(await call('archive_finish', done), { updated: false });
    const fid2 = await mk();
    await assert.rejects(call('archive_finish', { ...done, fileId: fid2 }));
  });

  await t.test('重新歸檔：只有歸檔失敗或待對帳能重跑，並帶回審核者分類', async () => {
    const { r, fid } = await analyzed();
    await call('review_submit', { submitter: 'alice', fileId: fid, observedSha256: r.sha256 });
    const d = await call('decision_claim', { reviewer: 'rev', fileId: fid, decision: 'approve', category: 'MEETING' });
    assert.equal(d.case.reviewerCategory, 'MEETING');
    assert.equal((await call('reconcile_claim', { reviewer: 'rev', fileId: fid })).body.code, 'CASE_CLOSED');
    await call('archive_finish', { fileId: fid, ok: false, error: 'encrypt_failed', finalCategory: 'MEETING', finalNeedEncrypt: true });
    assert.equal((await call('reconcile_claim', { reviewer: 'alice', fileId: fid })).http, 403);
    const again = await call('reconcile_claim', { reviewer: 'rev', fileId: fid });
    assert.equal(again.action, 'approve');
    assert.equal(again.case.reviewerCategory, 'MEETING');
    assert.equal(await sql(`SELECT status FROM routa.cases WHERE file_id='${fid}'`), 'approving');
  });

  await t.test('退回：案件結束，不能再送審', async () => {
    const { r, fid } = await analyzed();
    await call('review_submit', { submitter: 'alice', fileId: fid, observedSha256: r.sha256 });
    assert.equal((await call('decision_claim', { reviewer: 'rev', fileId: fid, decision: 'reject' })).action, 'reject');
    assert.equal((await call('review_submit', { submitter: 'alice', fileId: fid, observedSha256: r.sha256 })).body.code, 'CASE_CLOSED');
  });

  await t.test('維護：未送審過期回傳清理清單；待審中不清理；逾時分析與歸檔轉狀態', async () => {
    const old = await analyzed();
    await sql(`UPDATE routa.cases SET expires_at = now() - interval '1 minute' WHERE file_id='${old.fid}'`);
    const pend = await analyzed();
    await call('review_submit', { submitter: 'alice', fileId: pend.fid, observedSha256: pend.r.sha256 });
    await sql(`UPDATE routa.cases SET updated_at = now() - interval '10 days' WHERE file_id='${pend.fid}'`);
    const stuck = req();
    const s = await call('analyze_begin', stuck);
    await sql(`UPDATE routa.cases SET analyzing_since = now() - interval '1 hour' WHERE file_id='${s.fileId}'`);
    const m = JSON.parse(await sql('SELECT routa.maintenance()'));
    assert.ok(m.cleanup.some((c) => c.fileId === old.fid));
    assert.ok(!m.cleanup.some((c) => c.fileId === pend.fid));
    assert.equal(await sql(`SELECT status FROM routa.cases WHERE file_id='${pend.fid}'`), 'pending_review');
    assert.equal(await sql(`SELECT status FROM routa.cases WHERE file_id='${s.fileId}'`), 'failed');
  });

  await t.test('通知：退回附原因、歸檔附結果，只通知提交者；讀過後標為已讀', async () => {
    await sql("DELETE FROM routa.notifications");
    const a = await analyzed();
    await call('review_submit', { submitter: 'alice', fileId: a.fid, observedSha256: a.r.sha256 });
    await call('decision_claim', { reviewer: 'rev', fileId: a.fid, decision: 'reject', note: '缺少簽核頁，請補齊後重新上傳' });
    assert.equal(await sql(`SELECT decision_note FROM routa.cases WHERE file_id='${a.fid}'`), '缺少簽核頁，請補齊後重新上傳');
    const b = await analyzed();
    await call('review_submit', { submitter: 'alice', fileId: b.fid, observedSha256: b.r.sha256 });
    await call('decision_claim', { reviewer: 'rev', fileId: b.fid, decision: 'approve' });
    await call('archive_finish', { fileId: b.fid, ok: true, finalCategory: 'CONTRACT', finalNeedEncrypt: true, archivePath: `/files/archive/CONTRACT/${b.fid}.docx.7z`, archiveSha256: sha('n') });
    const first = await call('inbox', { user: 'alice' });
    assert.equal(first.http, 200);
    assert.equal(first.items.length, 2);
    assert.ok(first.items.every((i) => i.unread));
    const rej = first.items.find((i) => i.kind === 'rejected');
    assert.match(rej.message, /已被審核者退回。原因：缺少簽核頁/);
    assert.match(first.items.find((i) => i.kind === 'archived').message, /已核准、AES-256 加密並歸檔（分類 CONTRACT）/);
    const again = await call('inbox', { user: 'alice' });
    assert.ok(again.items.every((i) => !i.unread));
    assert.deepEqual((await call('inbox', { user: 'bob' })).items, []);
    assert.equal((await call('inbox', { user: 'mallory' })).http, 403);
    // 歸檔失敗不通知提交者（內部處理）
    const c = await analyzed();
    await call('review_submit', { submitter: 'alice', fileId: c.fid, observedSha256: c.r.sha256 });
    await call('decision_claim', { reviewer: 'rev', fileId: c.fid, decision: 'approve' });
    await call('archive_finish', { fileId: c.fid, ok: false, error: 'encrypt_failed', finalCategory: 'CONTRACT', finalNeedEncrypt: true });
    assert.equal(await sql(`SELECT count(*) FROM routa.notifications WHERE file_id='${c.fid}'`), '0');
  });

  await t.test('通知分頁：總覽各取最近幾則、篩選與分頁、只標記實際顯示的為已讀', async () => {
    await sql("DELETE FROM routa.notifications");
    // 直接建立 7 則退回、2 則歸檔（時間由舊到新）
    await sql(`INSERT INTO routa.notifications (recipient, kind, message, created_at)
      SELECT 'alice', CASE WHEN g <= 7 THEN 'rejected' ELSE 'archived' END, '第' || g || '則', now() - make_interval(mins => 100 - g)
        FROM generate_series(1, 9) g`);
    const ov = await call('inbox', { user: 'alice', size: 3 });
    assert.equal(ov.filter, 'overview');
    assert.deepEqual(ov.summary, { unread: 9, rejected: 7, archived: 2, total: 9 });
    assert.equal(ov.items.filter((i) => i.kind === 'rejected').length, 3);
    assert.equal(ov.items.filter((i) => i.kind === 'archived').length, 2);
    assert.equal(ov.hasMore, false);
    // 只有顯示過的 5 則變已讀，另外 4 則退回仍未讀
    assert.equal(await sql("SELECT count(*) FROM routa.notifications WHERE read_at IS NULL"), '4');
    const p1 = await call('inbox', { user: 'alice', filter: 'rejected', size: 3, page: 1 });
    assert.deepEqual(p1.items.map((i) => i.message), ['第7則', '第6則', '第5則']);
    assert.equal(p1.hasMore, true);
    const p3 = await call('inbox', { user: 'alice', filter: 'rejected', size: 3, page: 3 });
    assert.deepEqual(p3.items.map((i) => i.message), ['第1則']);
    assert.equal(p3.hasMore, false);
    assert.ok(p3.items[0].unread);
    const all2 = await call('inbox', { user: 'alice', filter: 'all', size: 4, page: 2 });
    assert.deepEqual(all2.items.map((i) => i.message), ['第5則', '第4則', '第3則', '第2則']);
    // 不合法的參數：篩選錯誤回 400；頁碼不是數字用第 1 頁；筆數上限 20、非數字用預設 5
    assert.equal((await call('inbox', { user: 'alice', filter: 'x' })).http, 400);
    const d = await call('inbox', { user: 'alice', filter: 'archived', page: 'abc', size: '999' });
    assert.equal(d.page, 1);
    assert.equal(d.size, 20);
    assert.equal((await call('inbox', { user: 'alice', size: 'x' })).size, 5);
  });

  await t.test('事件紀錄不含原始檔名', async () => {
    assert.equal(await sql(`SELECT count(*) FROM routa.events WHERE detail::text LIKE '%未命名01%'`), '0');
  });

  await t.test('routa.call 只允許白名單函式', async () => {
    await assert.rejects(sql(`SELECT routa.call('maintenance', '${Buffer.from('{}').toString('base64')}')`));
  });
});

test('V2 取消、重試及預覽權限', {skip}, async()=>{
  const {fid:fileId,r}=await analyzed();
  const a={fileId,submitter:'alice'};
  assert.equal((await call('cancel_analysis',{fileId,submitter:'bob'})).http,404);
  assert.equal((await call('preview_lookup',{fileId,reviewer:'rev'})).http,404);
  for(let i=0;i<2;i++)assert.equal((await call('cancel_analysis',a)).action,'clean');
  assert.equal((await call('review_submit',{...a,observedSha256:r.sha256})).http,410);
  assert.equal((await call('cancel_analysis',{...a,cleaned:true})).body.cleaned,true);
  assert.equal((await call('cancel_analysis',a)).body.cleaned,true);
  assert.equal(await sql("select result is null and internal is null from routa.cases where file_id='"+fileId+"'"),'t');
  const other=await analyzed(), id=other.fid;
  await call('review_submit',{fileId:id,submitter:'alice',observedSha256:other.r.sha256});
  assert.equal((await call('cancel_analysis',{fileId:id,submitter:'alice'})).http,409);
  assert.equal((await call('preview_lookup',{fileId:id,reviewer:'alice'})).http,403);
  assert.equal((await call('preview_lookup',{fileId:id,reviewer:'rev'})).sha256,other.r.sha256);
});
test('T11 同案送審與取消互斥',{skip},async()=>{
  const {fid:fileId,r}=await analyzed();
  const a={fileId,submitter:'alice'};
  const [c,s]=await Promise.all([call('cancel_analysis',a),call('review_submit',{...a,observedSha256:r.sha256})]);
  assert.ok(c.action==='clean'&&s.http===410 || c.http===409&&s.http===200);
});
