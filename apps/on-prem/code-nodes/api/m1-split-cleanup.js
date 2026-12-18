// 定期維護：只清理資料庫判定過期、且未送審的暫存
const r = $input.first().json.r;
const list = (r && Array.isArray(r.cleanup)) ? r.cleanup : [];
return list
  .filter((c) => core.RE.uuid.test(c.fileId) && core.RE.ext.test(c.extension))
  .map((c) => ({ json: { fileId: c.fileId, extension: c.extension } }));
