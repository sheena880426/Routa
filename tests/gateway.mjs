import assert from 'node:assert/strict';
import {secret} from '../integration/setup.mjs';
const base='http://127.0.0.1:8790';
const user='test-alice',rev='test-reviewer';
function authorization(u){return 'Basic '+Buffer.from(u+':'+secret(u)).toString('base64');}
async function check(path,status,headers={},body,method=body?'POST':'GET'){
  const r=await fetch(base+path,{method,headers,body});
  const data=await r.json();
  console.log(method,path,status,data.code);
  assert.equal(r.status,status);
  assert.equal(typeof data.retryable,'boolean');
}
const web={origin:base,authorization:authorization(user),'x-routa-client':'secure-web','content-type':'application/json'};
await check('/',401);
await check('/review-desk',403,web);
await check('/review-desk/preview',403,web,'{}');
await check('/api/cancel-analysis',403,{...web,authorization:authorization(rev)},'{}');
await check('/review-desk/decision',403,{...web,'x-routa-client':'routa-review-desk','x-routa-user':rev},'{}');
await check('/api/review',403,{...web,authorization:authorization(rev)},'{}');
await check('/api/review',403,{...web,origin:'https://example.invalid'},'{}');
await check('/api/review',403,{...web,'x-routa-client':'other'},'{}');
await check('/api/review',400,web,'{"fileId":"invalid","needEncrypt":false}');
await check('/api/analyze',404,web);
await check('/webhook/routa/analyze',404,web,'{}');
for(const size of [10485761,11534337]){
  const form=new FormData();
  form.append('file',new Blob([Buffer.alloc(size)]),'big.txt');
  form.append('webCategory','PENDING');form.append('requestId',crypto.randomUUID());form.append('protectionRequired','false');
  const h={...web};delete h['content-type'];
  await check('/api/analyze',413,h,form);
}
