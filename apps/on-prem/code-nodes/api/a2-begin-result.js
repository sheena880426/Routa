// 判斷登記結果：新請求或接續 → 處理；已完成 → 回原結果；其他 → 錯誤回應
const r = $input.first().json.r;
const prev = $('驗證分析請求').first();
const ctx = prev.json.ctx;
if (r && (r.action === 'new' || r.action === 'resume')) {
  core.assertShellSafe({ fileId: r.fileId, extension: ctx.extension });
  return [{ json: { next: 'process', ctx: { ...ctx, fileId: r.fileId } }, binary: prev.binary }];
}
if (r && r.http === 200) {
  if ((ctx.protectionRequired && !r.body?.needEncrypt) || core.validateAnalyzeResponse(r.body, ctx.requestId).length) return [{ json: { next: 'respond', ...core.error('INTERNAL_ERROR') } }];
  return [{ json: { next: 'respond', http: 200, body: r.body } }];
}
if (r && r.http && r.body) return [{ json: { next: 'respond', http: r.http, body: r.body } }];
return [{ json: { next: 'respond', ...core.error('INTERNAL_ERROR') } }];
