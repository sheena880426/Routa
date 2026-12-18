// Synthetic requests through the real gateway. C3/C4 differ only on the Web side.
// No review submissions or archive writes.
import {secret} from '../integration/setup.mjs';
import {examples,meeting,contract} from './samples.mjs';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
const origin='http://127.0.0.1:8790';
const user='test-alice';
const token='Basic '+Buffer.from(user+':'+secret(user)).toString('base64');
async function analyze(name,file,webCategory,protect,requestId=randomUUID()){
  const form=new FormData();
  form.append('file',new Blob([file]),name);
  form.append('requestId',requestId);
  form.append('webCategory',webCategory);
  form.append('protectionRequired',String(protect));
  const res=await fetch(origin+'/api/analyze',{method:'POST',body:form,
    headers:{origin,authorization:token,'X-Routa-Client':'secure-web'},signal:AbortSignal.timeout(420000)});
  const data=await res.json();
  return {status:res.status,data};
}
for(const [id,category,required,name,file] of [
  ['C1','MEETING',false,meeting,examples[meeting]],
  ['C2','HR',true,meeting,examples[meeting]],
  ['C3','MEETING',true,meeting,examples[meeting]],
  ['C4','MEETING',true,meeting,examples[meeting]],
  ['C5','HR',true,'人事資料.txt','員工人事資料表。以下欄位為姓名、部門、職稱、員工編號、到職日與薪資。'],
  ['C6','PENDING',false,contract,examples[contract]],
]){
  const {status,data}=await analyze(name,file,category,required);
  console.log(id,category,required,status,JSON.stringify(data));
  assert.equal(status,200);
  if(required)assert.ok(data.needEncrypt);
  if(id==='C1'||id==='C2'){
    const retry=await analyze(name,file,category,!required,data.requestId);
    console.log(id,'變更旗標',retry.status,retry.data);
    // HR is always protected, even if a client tries to opt out.
    if(id==='C1')assert.equal(retry.status,409);
    else assert.equal(retry.data.needEncrypt,true);
  }
}
