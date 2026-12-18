const {fileId,extension}=$('確認預覽權限').first().json;
const doc=$input.first().json;
let text=doc.error?'':String(extension==='pdf'?doc.text||'':doc.stdout||'');
if(text.startsWith('{"ok":false'))text='';
text=text.trim().slice(0,4000).replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');
return [{json:{http:200,body:{fileId,text}}}];
