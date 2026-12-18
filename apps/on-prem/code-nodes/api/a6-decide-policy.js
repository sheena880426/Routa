// 判斷與保護政策：解析模型輸出，依 B1 第 3 節決定分類、敏感性與加密；送出前自我檢查
const ctx = $('判斷登記結果').first().json.ctx;
const prep = $('準備文字分類請求').isExecuted
  ? $('準備文字分類請求').first().json
  : $('準備圖片分類請求').first().json;
const parsed = core.parseModelResponse($input.first().json.response);
const d = core.decideAnalysis({
  requestId: ctx.requestId, fileId: ctx.fileId, route: ctx.route, parsed,
  text: prep.text, localScan: prep.localScan, webCategory: ctx.webCategory, protectionRequired: ctx.protectionRequired, originalName: ctx.originalName,
});
if (core.validateAnalyzeResponse(d.result, ctx.requestId).length) {
  return [{ json: { next: 'fail', dbArg: core.toBase64Json({ fileId: ctx.fileId, code: 'INTERNAL_ERROR', http: 500, retryable: false }) } }];
}
return [{ json: { next: 'complete', dbArg: core.toBase64Json({ fileId: ctx.fileId, result: d.result, internal: d.internal }) } }];
