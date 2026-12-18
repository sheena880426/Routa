// 驗證分析請求：標頭、欄位、單一檔案、大小與格式；算內容雜湊
const item = $input.first();
const binaries = item.binary || {};
const sizes = {};
let buffer = null;
for (const key of Object.keys(binaries)) {
  buffer = await this.helpers.getBinaryDataBuffer(0, key);
  sizes[key] = buffer.length;
}
const v = core.validateAnalyzeRequest({ headers: item.json.headers || {}, body: item.json.body || {}, binaries, sizes });
if (!v.ok) return [{ json: { next: 'respond', ...v.response } }];

const sha256 = core.sha256Hex(buffer);
const ctx = {
  submitter: v.submitter, requestId: v.requestId, webCategory: v.webCategory, protectionRequired: v.protectionRequired, binaryKey: v.binaryKey,
  originalName: v.originalName, extension: v.extension, route: v.route, sizeBytes: v.sizeBytes, sha256,
};
const dbArg = core.toBase64Json({
  submitter: ctx.submitter, requestId: ctx.requestId, sha256, originalName: ctx.originalName,
  extension: ctx.extension, sizeBytes: ctx.sizeBytes, webCategory: ctx.webCategory, protectionRequired: ctx.protectionRequired, newFileId: core.newFileId(),
});
return [{ json: { next: 'begin', ctx, dbArg }, binary: item.binary }];
