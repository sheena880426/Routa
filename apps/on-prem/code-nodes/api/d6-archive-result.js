// 整理歸檔結果：腳本輸出不合法、或加密狀態與政策不符，一律視為失敗
const a = $('判斷審核決定').first().json;
let out;
try { out = JSON.parse(String($input.first().json.stdout || '').trim()); } catch (e) { out = { ok: false, error: 'bad_script_output' }; }
const ok = out.ok === true && typeof out.archivePath === 'string'
  && core.RE.sha256.test(out.archiveSha256 || '') && out.encrypted === a.final.needEncrypt;
const error = ok ? null : (out.error || 'encryption_mismatch');
return [{ json: { ok, error, dbArg: core.toBase64Json({
  fileId: a.fileId, ok, finalCategory: a.final.finalInternalCategory, finalNeedEncrypt: a.final.needEncrypt,
  archivePath: ok ? out.archivePath : null, archiveSha256: ok ? out.archiveSha256 : null, error,
}) } }];
