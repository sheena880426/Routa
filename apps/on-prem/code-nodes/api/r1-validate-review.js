// 驗證送審請求：只接受 {"fileId":"..."}，不接受核准、免加密或儲存位置
const item = $input.first();
const v = core.validateReviewRequest({ headers: item.json.headers || {}, body: item.json.body });
if (!v.ok) return [{ json: { next: 'respond', ...v.response } }];
return [{ json: { next: 'lookup', submitter: v.submitter, fileId: v.fileId,
  dbArg: core.toBase64Json({ submitter: v.submitter, fileId: v.fileId }) } }];
