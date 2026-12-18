// 單元測試：lib/routa-core.js（不需 n8n、Ollama、資料庫）
// 執行：node --test tests/unit/
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createRoutaCore } = require('../../lib/routa-core.js');
const core = createRoutaCore(crypto);

const H = { 'x-routa-client': 'secure-web', 'x-routa-user': 'alice' };
const one = (name, size = 100) => ({ binaries: { file: { fileName: name } }, sizes: { file: size } });

test('analyze 請求驗證：合法請求', () => {
  const r = core.validateAnalyzeRequest({ headers: H, body: { requestId: 'r01', webCategory: '待確認' }, ...one('未命名01.docx') });
  assert.equal(r.ok, true);
  assert.equal(r.extension, 'docx');
  assert.equal(r.route, 'office');
  assert.equal(r.submitter, 'alice');
});

test('analyze 請求驗證：錯誤對應 B1 第 5 節', () => {
  const base = { requestId: 'r01', webCategory: '合約' };
  const v = (o) => core.validateAnalyzeRequest({ headers: H, body: base, ...one('a.txt'), ...o }).response;
  assert.deepEqual(v({ headers: { 'x-routa-user': 'alice' } }).body.code, 'INVALID_REQUEST');
  assert.equal(v({ headers: { 'x-routa-client': 'secure-web' } }).http, 401);
  assert.equal(v({ headers: { ...H, 'x-routa-user': 'bad user!' } }).http, 403);
  assert.equal(v({ body: { webCategory: '合約' } }).http, 400);
  assert.equal(v({ body: { requestId: 'r 01', webCategory: '合約' } }).http, 400);
  assert.equal(v({ body: { requestId: 'r01', webCategory: '  ' } }).http, 400);
  assert.equal(v({ binaries: {}, sizes: {} }).http, 400);
  assert.equal(v({ binaries: { a: { fileName: 'a.txt' }, b: { fileName: 'b.txt' } }, sizes: { a: 1, b: 1 } }).http, 400);
  assert.equal(v(one('big.txt', 10485761)).body.code, 'FILE_TOO_LARGE');
  assert.equal(v(one('ok.txt', 10485760)), undefined); // 剛好 10 MiB 可以
  assert.equal(v(one('a.exe')).body.code, 'UNSUPPORTED_TYPE');
  assert.equal(v(one('noext')).body.code, 'UNSUPPORTED_TYPE');
  assert.equal(v(one('a.txt', 0)).http, 400);
});

test('檔名只保留名稱，不含路徑與控制字元', () => {
  assert.equal(core.cleanFileName('..\\..\\x/合約\u0007.docx'), '合約.docx');
  assert.equal(core.extensionOf('report.TXT'), 'txt');
  assert.equal(core.extensionOf('.bashrc'), '');
});

test('S3 檔名提示：修正 agenda、就診紀錄誤判，NDA 依詞界命中', () => {
  assert.equal(core.filenameHint('agenda.pdf'), null);          // 原本 nda 子字串誤判 CONTRACT
  assert.equal(core.filenameHint('就診紀錄.pdf'), null);         // 原本泛詞「紀錄」誤判 MEETING
  assert.equal(core.filenameHint('NDA_2026.pdf'), 'CONTRACT');
  assert.equal(core.filenameHint('每週會議紀錄.txt'), 'MEETING');
  assert.equal(core.filenameHint('未命名01.docx'), null);
  // 工程變更通知歸技術規格與設計；英文依詞界，economy 不會誤判成 eco
  assert.equal(core.filenameHint('ECN-2026-031_主機板料號變更.pdf'), 'SPEC');
  assert.equal(core.filenameHint('ECR_Rev2.docx'), 'SPEC');
  assert.equal(core.filenameHint('工程變更通知單.xlsx'), 'SPEC');
  assert.equal(core.filenameHint('economy_report.pdf'), 'RECORD');
  assert.equal(core.filenameHint('cvs-export.csv'), null);       // cv 不再以子字串命中
});

test('本機全文掃描：個資只在末段也能找到', () => {
  const text = '一般內容。'.repeat(2000) + '聯絡人手機 0912-345-678';
  assert.equal(core.scanSensitive(text).found, true);
  assert.deepEqual(core.scanSensitive('本週討論調薪幅度').kinds, ['salary']);
  assert.equal(core.scanSensitive('活動時間與地點公告').found, false);
  assert.ok(core.scanSensitive('身分證 A123456789').kinds.includes('national_id'));
});

test('送模型的內容：前段加末段，並標出只給部分', () => {
  const s = core.sampleForModel('前'.repeat(5000) + '末尾簽名');
  assert.equal(s.partial, true);
  assert.ok(s.sample.endsWith('末尾簽名'));
  assert.equal(core.sampleForModel('短文').partial, false);
});

test('T6 模型輸出：缺欄、型別錯誤、非 JSON 都是不完整', () => {
  assert.equal(core.parseModelResponse('{"category":"MEETING","confidence":0.9,"reason":"r","containsPersonalData":false}').complete, true);
  assert.deepEqual(core.parseModelResponse('{"category":"MEETING"}').problems, ['confidence', 'reason', 'containsPersonalData']);
  assert.ok(core.parseModelResponse('{"category":"MEETING","confidence":"0.9","reason":"r","containsPersonalData":"false"}').problems.includes('containsPersonalData'));
  assert.deepEqual(core.parseModelResponse('not json').problems, ['not_json']);
  assert.deepEqual(core.parseModelResponse('[1]').problems, ['not_object']);
  assert.ok(core.parseModelResponse('{"category":"SALES","confidence":1,"reason":"r","containsPersonalData":false}').problems.includes('category'));
});

const model = (o) => core.parseModelResponse(JSON.stringify({ confidence: 0.9, reason: '依內容判斷', containsPersonalData: false, ...o }));
const decide = (o) => core.decideAnalysis({ requestId: 'r01', fileId: 'f01', route: 'text', webCategory: 'PENDING', protectionRequired: false,
  text: { chars: 500, partial: false, capped: false, extractFailed: false }, localScan: { found: false, kinds: [] }, ...o });

test('T2 會議紀錄含薪資：機密且加密，即使模型說沒有個資', () => {
  const r = decide({ parsed: model({ category: 'MEETING' }), localScan: core.scanSensitive('會議討論薪資調整') }).result;
  assert.equal(r.category, 'MEETING');
  assert.equal(r.sensitivity, '機密');
  assert.equal(r.needEncrypt, true);
  assert.match(r.reason, /薪資/);
  assert.deepEqual(core.validateAnalyzeResponse(r, 'r01'), []);
});

test('一般會議紀錄：內部、不加密', () => {
  const r = decide({ parsed: model({ category: 'MEETING' }) }).result;
  assert.deepEqual([r.sensitivity, r.needEncrypt], ['內部', false]);
});

test('B1 分類映射：HR、PHOTO 等對外為 OTHER，且加密', () => {
  const d = decide({ parsed: model({ category: 'HR' }) });
  assert.equal(d.result.category, 'OTHER');
  assert.equal(d.internal.internalCategory, 'HR');
  assert.equal(d.result.needEncrypt, true);
  assert.equal(decide({ parsed: model({ category: 'CONTRACT' }) }).result.needEncrypt, true);
  assert.equal(decide({ parsed: model({ category: 'INVOICE' }) }).result.needEncrypt, true);
  const photo = decide({ route: 'image', parsed: model({ category: 'PHOTO' }), text: {} }).result;
  assert.deepEqual([photo.category, photo.needEncrypt], ['OTHER', true]);
});

test('T6 保守處理：空白、截斷、擷取失敗、模型缺欄都標未知並加密', () => {
  for (const o of [
    { text: { chars: 0 } },
    { text: { chars: 9000, capped: true } },
    { text: { chars: 10, extractFailed: true } },
    { parsed: core.parseModelResponse('{"category":"MEETING"}') },
    { parsed: null },
  ]) {
    const d = decide({ parsed: model({ category: 'MEETING' }), ...o });
    assert.equal(d.result.sensitivity, '未知', JSON.stringify(o));
    assert.equal(d.result.needEncrypt, true);
    assert.equal(d.internal.needsReview, true);
    assert.deepEqual(core.validateAnalyzeResponse(d.result), []);
  }
});

test('已知機密不因內容不完整降級為未知', () => {
  const d = decide({ text: { chars: 9000, capped: true }, parsed: model({ category: 'MEETING' }), localScan: core.scanSensitive('調薪') });
  assert.equal(d.result.sensitivity, '機密');
});

test('reason 不含個資原值', () => {
  const r = decide({ parsed: model({ category: 'HR', reason: '員工 A123456789 電話 0912345678 的資料' }) }).result.reason;
  assert.doesNotMatch(r, /A123456789|0912345678/);
  assert.ok(r.length <= 60);
});

test('S4 改類不降級：HR→MEETING 維持加密', () => {
  const analysed = decide({ parsed: model({ category: 'HR', containsPersonalData: true }) });
  const f = core.finalDecision(analysed, 'MEETING');
  assert.equal(f.needEncrypt, true);
  assert.equal(f.sensitivity, '機密');
  assert.equal(f.categoryChangedFrom, 'HR');
});

test('S4 改類升級：一般會議改合約須加密', () => {
  const analysed = decide({ parsed: model({ category: 'MEETING' }) });
  assert.equal(analysed.result.needEncrypt, false);
  const f = core.finalDecision(analysed, 'CONTRACT');
  assert.deepEqual([f.finalCategory, f.needEncrypt], ['CONTRACT', true]);
  assert.equal(core.finalDecision(analysed, null).needEncrypt, false);
});

test('對外回應自我檢查會擋住違反保護條件的結果', () => {
  const ok = { requestId: 'r01', fileId: 'f01', category: 'MEETING', reason: 'x', sensitivity: '內部', needEncrypt: false };
  assert.deepEqual(core.validateAnalyzeResponse(ok, 'r01'), []);
  assert.ok(core.validateAnalyzeResponse({ ...ok, sensitivity: '機密' }).includes('protection'));
  assert.ok(core.validateAnalyzeResponse({ ...ok, category: 'CONTRACT' }).includes('protection'));
  assert.ok(core.validateAnalyzeResponse({ ...ok, needEncrypt: 'false' }).includes('needEncrypt'));
  assert.ok(core.validateAnalyzeResponse(ok, 'r02').includes('requestId_mismatch'));
});

test('review 與審核決定的請求驗證', () => {
  const id = crypto.randomUUID();
  assert.equal(core.validateReviewRequest({ headers: H, body: { fileId: id } }).ok, true);
  assert.equal(core.validateReviewRequest({ headers: H, body: { fileId: id, approve: true } }).response.http, 400);
  assert.equal(core.validateReviewRequest({ headers: H, body: { fileId: 'f01' } }).response.http, 400);
  const RH = { 'x-routa-client': 'routa-review-desk', 'x-routa-user': 'rev' };
  assert.equal(core.validateDecisionRequest({ headers: RH, body: { fileId: id, decision: 'approve' } }).ok, true);
  assert.equal(core.validateDecisionRequest({ headers: RH, body: { fileId: id, decision: 'approve', category: 'SALES' } }).ok, false);
  assert.equal(core.validateDecisionRequest({ headers: H, body: { fileId: id, decision: 'approve' } }).ok, false);
});

test('審核台 HTML 會跳脫檔名並顯示 fileId', () => {
  const id = crypto.randomUUID();
  const html = core.renderReviewDesk([{ fileId: id, originalName: '<img src=x onerror=alert(1)>.txt', submitter: 'a',
    category: 'OTHER', internalCategory: 'HR', webCategory: '待確認', sensitivity: '機密', needEncrypt: true, reason: 'r', needsReview: true }], '/x');
  assert.ok(html.includes(id));
  assert.ok(!html.includes('<img src=x'));
});

test('殼層參數只接受驗證過的值', () => {
  assert.ok(core.assertShellSafe({ fileId: crypto.randomUUID(), extension: 'docx', category: 'CONTRACT' }));
  assert.throws(() => core.assertShellSafe({ fileId: 'x"; rm -rf /' }));
  assert.throws(() => core.assertShellSafe({ extension: 'tx t' }));
  assert.throws(() => core.assertShellSafe({ category: 'A;B' }));
});

test('錯誤格式固定為 code 字串加 retryable 布林', () => {
  assert.deepEqual(core.error('AI_UNAVAILABLE'), { http: 503, body: { code: 'AI_UNAVAILABLE', retryable: true } });
  assert.deepEqual(core.error('NOPE').body.code, 'INTERNAL_ERROR');
});

test('讀不到內容時分類一律 OTHER，不採用模型猜測', () => {
  const d = decide({ text: { chars: 0 }, parsed: model({ category: 'MEETING' }) });
  assert.deepEqual([d.result.category, d.internal.internalCategory, d.result.sensitivity], ['OTHER', 'OTHER', '未知']);
  const img = decide({ route: 'image', text: { extractFailed: true }, parsed: model({ category: 'PHOTO' }) });
  assert.deepEqual([img.result.category, img.result.sensitivity, img.result.needEncrypt], ['OTHER', '未知', true]);
});

// ── 電腦製造業分類（2026-12-15）────────────────────────────────
test('製造業內部細類：11 類，對外仍只有 B1 的 4 類', () => {
  assert.deepEqual(core.INTERNAL_CATEGORIES, ['CONTRACT', 'INVOICE', 'HR', 'MEETING', 'POLICY', 'PROCEDURE', 'SPEC', 'RECORD', 'CODE', 'PHOTO', 'OTHER']);
  for (const c of core.INTERNAL_CATEGORIES) {
    assert.ok(core.CATEGORY_NAMES[c], c);
    assert.ok(core.BASE_SENSITIVITY[c], c);
    assert.ok(core.EXTERNAL_CATEGORIES.includes(core.toExternalCategory(c)), c);
  }
  assert.equal(core.toExternalCategory('PROCEDURE'), 'OTHER');
  assert.equal(core.toExternalCategory('SPEC'), 'OTHER');
});

test('製造業檔名提示', () => {
  assert.equal(core.filenameHint('08. 系統產品開發流程-程序書.pdf'), 'PROCEDURE');
  assert.equal(core.filenameHint('SOP-0012 SMT 作業指導書.docx'), 'PROCEDURE');
  assert.equal(core.filenameHint('Smart_Array_SOW_Rev_1_0.pdf'), 'CONTRACT');
  assert.equal(core.filenameHint('NB-X15 BOM v3.xlsx'), 'SPEC');
  assert.equal(core.filenameHint('品質手冊 2026.pdf'), 'POLICY');
  assert.equal(core.filenameHint('出貨檢驗報告 1203.pdf'), 'RECORD');
  assert.equal(core.filenameHint('agenda.pdf'), null);
});

test('規格與程式碼屬營業秘密：機密並加密；程序書對外 OTHER 也加密', () => {
  const spec = decide({ parsed: model({ category: 'SPEC' }) }).result;
  assert.deepEqual([spec.category, spec.sensitivity, spec.needEncrypt], ['OTHER', '機密', true]);
  const code = decide({ parsed: model({ category: 'CODE' }) }).result;
  assert.deepEqual([code.sensitivity, code.needEncrypt], ['機密', true]);
  const proc = decide({ parsed: model({ category: 'PROCEDURE' }) });
  assert.deepEqual([proc.result.category, proc.result.sensitivity, proc.result.needEncrypt, proc.internal.internalCategory], ['OTHER', '內部', true, 'PROCEDURE']);
});

test('舊代碼 DESIGN 自動對應 SPEC（模型輸出、審核改類、舊案件）', () => {
  assert.equal(core.parseModelResponse('{"category":"DESIGN","confidence":0.8,"reason":"r","containsPersonalData":false}').category, 'SPEC');
  assert.equal(core.parseModelResponse('{"category":"procedure","confidence":0.8,"reason":"r","containsPersonalData":false}').category, 'PROCEDURE');
  const RH = { 'x-routa-client': 'routa-review-desk', 'x-routa-user': 'rev' };
  assert.equal(core.validateDecisionRequest({ headers: RH, body: { fileId: crypto.randomUUID(), decision: 'approve', category: 'DESIGN' } }).category, 'SPEC');
  const old = { internal: { internalCategory: 'DESIGN', containsPersonalData: false }, result: { needEncrypt: true, sensitivity: '內部' } };
  assert.equal(core.finalDecision(old, null).finalInternalCategory, 'SPEC');
  assert.doesNotThrow(() => core.assertShellSafe({ category: core.finalDecision(old, null).finalInternalCategory }));
});

test('改類到程序書仍保留加密；會議紀錄改成規格會升級為機密', () => {
  const contract = decide({ parsed: model({ category: 'CONTRACT' }) });
  assert.equal(core.finalDecision(contract, 'PROCEDURE').needEncrypt, true);
  const meeting = decide({ parsed: model({ category: 'MEETING' }) });
  const f = core.finalDecision(meeting, 'SPEC');
  assert.deepEqual([f.sensitivity, f.needEncrypt], ['機密', true]);
});

test('模型提示詞包含全部分類，且分類說明在內容之前、輸出格式在內容之後', () => {
  const p = core.buildTextModelBody('m', '內文樣本', '').prompt;
  for (const c of core.INTERNAL_CATEGORIES) assert.ok(p.includes(c + '='), c);
  assert.ok(p.indexOf('PROCEDURE=') < p.indexOf('內文樣本'));
  assert.ok(p.indexOf('只回傳 JSON') > p.indexOf('內文樣本'));
  assert.ok(core.buildImageModelBody('m', 'x').prompt.includes('只回傳 JSON'));
});

test('退回必須寫原因；原因會遮蔽個資樣式並限制長度', () => {
  const RH = { 'x-routa-client': 'routa-review-desk', 'x-routa-user': 'rev' };
  const id = crypto.randomUUID();
  assert.equal(core.validateDecisionRequest({ headers: RH, body: { fileId: id, decision: 'reject' } }).ok, false);
  assert.equal(core.validateDecisionRequest({ headers: RH, body: { fileId: id, decision: 'reject', note: '   ' } }).ok, false);
  const v = core.validateDecisionRequest({ headers: RH, body: { fileId: id, decision: 'reject', note: '缺簽核頁<b>，請洽 0912-345-678 或 a@b.com，身分證 A123456789' } });
  assert.equal(v.ok, true);
  assert.doesNotMatch(v.note, /0912|a@b\.com|A123456789|<b>/);
  assert.ok(core.validateDecisionRequest({ headers: RH, body: { fileId: id, decision: 'reject', note: '長'.repeat(450) } }).note.length <= 200);
  assert.equal(core.validateDecisionRequest({ headers: RH, body: { fileId: id, decision: 'approve' } }).ok, true);
});

test('僅明確 false、分類相容且內容可核對時允許一般會議免加密', () => {
  for (const value of [undefined, null, false, '', 'FALSE', 'true', ['false'], 'false']) {
    const body = {requestId:'abc', webCategory:'MEETING', protectionRequired:value};
    const v = core.validateAnalyzeRequest({headers:H, body, ...one('a.txt')});
    assert.equal(v.protectionRequired, value !== 'false');
    const d = decide({...v, parsed:model({category:'MEETING'})});
    assert.equal(d.result.needEncrypt, value !== 'false');
    assert.equal(core.finalDecision(d, null).needEncrypt, value !== 'false');
  }
  for (const patch of [{webCategory:'HR'}, {text:{chars:3200,partial:true}}, {route:'image'}, {protectionRequired:undefined}]) {
    assert.ok(decide({parsed:model({category:'MEETING'}),...patch}).result.needEncrypt);
  }
});
