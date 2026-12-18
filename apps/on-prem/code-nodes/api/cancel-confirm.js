const output = $input.first().json;
let cleaned = false;
try { cleaned = !output.error && JSON.parse(output.stdout).ok === true; } catch {}
if (!cleaned) return [{json:{next:'respond',...core.error('SERVICE_UNAVAILABLE')}}];
const {fileId,submitter} = $('驗證取消請求').first().json;
return [{json:{next:'finish',dbArg:core.toBase64Json({fileId,submitter,cleaned:true})}}];
