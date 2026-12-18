// 退回：不產生正式檔，暫存移到 quarantine/rejected 分區保存
const a = $('判斷審核決定').first().json;
return [{ json: { http: 200, body: { fileId: a.fileId, status: 'rejected' } } }];
