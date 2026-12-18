const r=$input.first().json.r;
if(r?.action!=='preview') return [{json:{next:'respond',...(r?.http?r:core.error('INTERNAL_ERROR'))}}];
core.assertShellSafe(r);
return [{json:{next:'read',...r}}];
