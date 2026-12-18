const r = $input.first().json.r;
if (r?.action !== 'clean') return [{json:{next:'respond',...(r?.http ? r : core.error('INTERNAL_ERROR'))}}];
core.assertShellSafe(r);
return [{json:{next:'clean',fileId:r.fileId,extension:r.extension}}];
