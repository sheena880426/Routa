// 歸檔結果寫不進資料庫：正式檔可能已產生，記一筆待對帳（只有 fileId），維護流程會把案件轉為 needs_reconcile
const a = $('判斷審核決定').first().json;
const line = JSON.stringify({ time: new Date().toISOString(), event: 'needs_reconcile', fileId: a.fileId, reason: 'db_unavailable' }) + '\n';
return [{ json: { next: 'reconcile', fileId: a.fileId, line64: Buffer.from(line, 'utf8').toString('base64') } }];
