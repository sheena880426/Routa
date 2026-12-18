// 模型服務不可用：503 可重試，案件保留讓同一 requestId 接續
const ctx = $('判斷登記結果').first().json.ctx;
return [{ json: { dbArg: core.toBase64Json({ fileId: ctx.fileId, code: 'AI_UNAVAILABLE', http: 503, retryable: true }) } }];
