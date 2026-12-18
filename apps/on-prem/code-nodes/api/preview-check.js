const {headers={},body}=$input.first().json;
const reviewer=core.header(headers,'x-routa-user');
if (!core.RE.userId.test(reviewer||'') || core.header(headers,'x-routa-client')!=='routa-review-desk' ||
    !core.RE.uuid.test(body?.fileId||'') || typeof body.fileId!=='string') {
  return [{json:{next:'respond',...core.error('INVALID_REQUEST')}}];
}
return [{json:{next:'lookup',dbArg:core.toBase64Json({fileId:body.fileId,reviewer})}}];
