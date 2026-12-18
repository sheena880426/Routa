// 歸檔後處理：紀錄成功才清暫存；失敗保留來源；紀錄寫不進去 → 待對帳
const a = $('判斷審核決定').first().json;
const res = $('整理歸檔結果').first().json;
const r = $input.first().json.r;
if (!r || r.updated !== true) {
  const line = JSON.stringify({ time: new Date().toISOString(), event: 'needs_reconcile', fileId: a.fileId, reason: 'finish_not_recorded' }) + '\n';
  return [{ json: { next: 'reconcile', fileId: a.fileId, line64: Buffer.from(line, 'utf8').toString('base64') } }];
}
if (!res.ok) {
  return [{ json: { next: 'respond', http: 500, body: { code: 'INTERNAL_ERROR', retryable: false, fileId: a.fileId, status: 'archive_failed' } } }];
}
return [{ json: { next: 'clean', fileId: a.fileId, extension: a.extension } }];
