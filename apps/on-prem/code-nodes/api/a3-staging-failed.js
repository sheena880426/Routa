// 暫存寫入失敗（例如磁碟滿）：標記失敗，保留案件讓同一 requestId 之後接續
const ctx = $('判斷登記結果').first().json.ctx;
return [{ json: { dbArg: core.toBase64Json({ fileId: ctx.fileId, code: 'INTERNAL_ERROR', http: 500, retryable: false }) } }];
