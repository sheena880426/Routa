// 判斷案件狀態：可送審 → 核對暫存雜湊；其他 → 直接回應
const r = $input.first().json.r;
const req = $('驗證送審請求').first().json;
if (r && r.action === 'verify') {
  core.assertShellSafe({ fileId: r.fileId, extension: r.extension });
  return [{ json: { next: 'verify', fileId: r.fileId, extension: r.extension, submitter: req.submitter } }];
}
if (r && r.http && r.body) return [{ json: { next: 'respond', http: r.http, body: r.body } }];
return [{ json: { next: 'respond', ...core.error('INTERNAL_ERROR') } }];
