// Only a pending case, with bytes matching the original digest, can be displayed.
const {fileId,extension,sha256}=$('確認預覽權限').first().json;
const item=$input.first();
const fail=()=>[{json:{next:'respond',...core.error('FILE_CHANGED')}}];
if(!item.binary?.data)return fail();
const bytes=await this.helpers.getBinaryDataBuffer(0,'data');
if(crypto.createHash('sha256').update(bytes).digest('hex')!==sha256)return fail();
const route=core.ROUTES[extension];
if (route==='office'||route==='pdf')return [{json:{next:route,fileId,extension},binary:item.binary}];
const body={fileId};
if(route==='text')body.text=bytes.toString('utf8').trim().slice(0,4000);
else if(route==='image' && bytes.length<=4*1024*1024){
  body.mime='image/'+(extension==='jpg'?'jpeg':extension);
  body.image=bytes.toString('base64');
}
return [{json:{next:'respond',http:200,body}}];
