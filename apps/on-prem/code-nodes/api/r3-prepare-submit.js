// 準備送審：帶入剛算出的暫存雜湊（檔案不存在為 null），由資料庫原子判斷
const look = $('判斷案件狀態').first().json;
let observed = null;
try {
  const o = JSON.parse(String($input.first().json.stdout || '').trim());
  if (o.exists === true && core.RE.sha256.test(o.sha256)) observed = o.sha256;
  else if (o.exists !== false) throw new Error('unexpected hash output');
} catch (e) {
  return [{ json: { next: 'respond', ...core.error('INTERNAL_ERROR') } }];
}
return [{ json: { next: 'submit',
  dbArg: core.toBase64Json({ submitter: look.submitter, fileId: look.fileId, observedSha256: observed }) } }];
