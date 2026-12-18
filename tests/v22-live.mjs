// Isolated workflow emulator, actual local Ollama, PostgreSQL, 7-Zip and Chromium OPFS.
// Use only a dedicated empty test database with alice and rev fixture accounts.
import {chromium} from '../apps/web/node_modules/playwright/index.mjs';
import {Emulator,loadWorkflow} from '../apps/on-prem/tests/workflows/emulator.mjs';
import {ad,meeting,salary,contract,examples} from './samples.mjs';
import {execFileSync} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,existsSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
const dbUrl=process.env.ROUTA_TEST_DB_URL,sevenZip=process.env.ROUTA_7Z;
assert.equal(new URL(dbUrl).pathname,'/routa_v22_probe');
assert.ok(sevenZip);
const sql=q=>execFileSync('psql',[dbUrl,'-XAtq','-c',q],{encoding:'utf8'}).trim();
assert.equal(sql('SELECT count(*) FROM routa.cases'), '0');
const tmp=mkdtempSync(join(tmpdir(),'routa22-')),filesDir=join(tmp,'files'),pwFile=join(tmp,'pw');
for(const folder of ['archive','work','logs','staging'])mkdirSync(join(filesDir,folder),{recursive:true});
const password=randomBytes(22).toString('hex');
writeFileSync(pwFile,password,{mode:0o600});
const sha=b=>createHash('sha256').update(b).digest('hex');
const opts={dbUrl,filesDir,pwFile,sevenZip,env:{ROUTA_OLLAMA_URL:'http://host.docker.internal:11434',ROUTA_TEXT_MODEL:'qwen3:4b',ROUTA_DESK_JSON:'1'},
  ollama:async body=>{
    assert.equal(body.model,'qwen3:4b');
    const r=await fetch('http://127.0.0.1:11434/api/generate',{method:'POST',body:JSON.stringify({...body,stream:false}),signal:AbortSignal.timeout(350000)});
    const data=await r.json();
    assert.ok(r.ok&&data.done&&data.response);
    console.log('Ollama',data.model,Math.round(data.total_duration/1e6),'ms');
    return data.response;
  }};
const endpoints={
  '/api/analyze':['api-analyze','接收分析請求'],
  '/api/review':['api-review','接收送審請求'],
  '/api/cancel-analysis':['api-review','取消未送審案件'],
  '/review-desk':['review-desk','開啟審核台'],
  '/review-desk/preview':['review-desk','預覽待審副本'],
  '/review-desk/decision':['review-desk','送出審核決定']};
const origin='http://127.0.0.1:8790',browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
let requests=0;
const ids={};
async function session(user){
  const p=await browser.newPage({viewport:{width:1520,height:1020}});
  p.setDefaultTimeout(10000);
  p.on('dialog',d=>d.accept());
  await p.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname;
    if(url.origin!==origin)return route.abort();
    if(path==='/')return route.fulfill({contentType:'text/html',body:readFileSync('apps/web/secure/index.html')});
    if(!endpoints[path])return route.abort();
    requests++;
    const [wf,start]=endpoints[path],e=new Emulator(loadWorkflow('routa-'+wf+'.v1.json'),opts);
    const item={json:{headers:{'x-routa-user':user,'x-routa-client':req.headers()['x-routa-client']}}};
    let name;
    if(path==='/api/analyze'){
      const form=await new Response(req.postDataBuffer(),{headers:req.headers()}).formData();
      const {file,...body}=Object.fromEntries(form);name=file.name;
      item.json.body=body;item.binary={file:{data:Buffer.from(await file.arrayBuffer()),fileName:name,mimeType:file.type}};
    }else if(req.method()==='POST')item.json.body=req.postDataJSON();
    await e.run(start,[item]);
    const {status,body}=e.response;
    console.log(path,status,name||'',body.category||'',body.sensitivity||'',body.needEncrypt??'',body.status||body.code||'');
    if(name)ids[name]=body.fileId;
    if(path==='/review-desk')return route.fulfill({contentType:'text/html',status,body:body.html});
    return route.fulfill({status,json:body});
  });
  return p;
}
try{
const p=await session('alice'),desk=await session('rev');
await p.goto(origin);
await p.evaluate(async files=>{
  const dir=await navigator.storage.getDirectory();
  for(const [name,bytes] of files){
    const h=await dir.getFileHandle(name,{create:true}),w=await h.createWritable();
    await w.write(new Uint8Array(bytes));await w.close();
  }
  window.showDirectoryPicker=async()=>dir;
  await selectFolder();await readingQueue;
},Object.entries(examples).map(([n,b])=>[n,[...b]]));
const idle=()=>p.waitForFunction(()=>!sending&&!movingFiles&&!remainingFiles&&!recovering&&!savePending,null,{timeout:800000});
await p.click('#select-results');await p.click('#analyze');await idle();
assert.equal(await p.locator('.adopt-ai').count(),4);
console.log('PASS 四份分析完成');
const restore=async()=>{
  await idle();
  const calls=requests;
  await p.reload();await p.waitForSelector('#resume-work');
  await p.evaluate(()=>{window.showDirectoryPicker=()=>navigator.storage.getDirectory()});
  await p.click('#resume-work');await idle();
  assert.equal(await p.evaluate(()=>records.length),4);
  assert.equal(requests,calls);
};
await restore();
for(const n of [ad,meeting])await p.getByLabel('選取 AI 結果 '+n,{exact:true}).check();
await p.getByText('批次採用 AI 分類',{exact:true}).click();
for(const [n,folder] of [[ad,'行銷活動'],[meeting,'專案會議']]){
  const sec=p.locator('#ai-plan section').filter({hasText:n});
  await sec.locator('input').first().fill(folder);
  for(const b of await sec.locator('[type=checkbox]').all())await b.check();
}
await p.getByText('確認加入待搬移',{exact:true}).click();await idle();
assert.equal(await p.evaluate(()=>records.filter(isMovable).length),2);
for(const n of [ad,meeting]){
  assert.equal(sql("select cancelled_at is not null from routa.cases where file_id='"+ids[n]+"'"),'t');
  assert.ok(!existsSync(join(filesDir,'staging',ids[n]+'.txt')));
}
await p.getByLabel('選取 '+meeting,{exact:true}).check();
await p.click('#move-files');assert.equal(await p.locator('#move-list li').count(),1);
await p.click('#start-move');await restore();
assert.equal(await p.evaluate(()=>records.filter(r=>r.file.moveResult?.moved).length),1);
await p.click('[data-group=moved]');await p.click('#undo-moves');await idle();await p.click('nav button:first-child');
for(const [n,b] of Object.entries(examples)){
  const data=await p.evaluate(async n=>[...new Uint8Array(await (await (await sourceFolder.getFileHandle(n)).getFile()).arrayBuffer())],n);
  assert.equal(sha(Buffer.from(data)),sha(b));
}
console.log('PASS 批次採用、兩筆清理、指定搬移、恢復工作、復原後四檔 SHA-256 一致');
await p.getByText('全選待送審 (2)',{exact:true}).click();await p.getByText('批次送審',{exact:true}).click();
await p.locator('#ai-review').getByText('確認送審').click();await restore();
assert.equal(sql("select count(*) from routa.cases where status='pending_review'"),'2');
await desk.goto(origin+'/review-desk');
for(const [n,action,expected] of [[salary,'reject','rejected'],[contract,'approve','archived']]){
  const tr=desk.locator('tr[data-file-id="'+ids[n]+'"]');
  await tr.locator('[data-preview]').click();
  await desk.locator('#preview section').filter({hasText:n===salary?/48,000/:/合約|協議/}).waitFor();
  await desk.click('#close-preview');
  const btn=tr.locator('[data-decision='+action+']');
  if(n===salary){
    await btn.click();await tr.getByText('請填寫退回原因').waitFor();
    await tr.locator('input').fill('合成驗收，請補件');
  }
  await btn.click();await tr.locator('.msg').filter({hasText:expected}).waitFor();
}
const archived=readdirSync(join(filesDir,'archive'),{recursive:true}).filter(n=>n.endsWith('.7z'));
assert.equal(archived.length,1);
const file=join(filesDir,'archive',archived[0]);
assert.ok(file.endsWith(ids[contract]+'.docx.7z'));
const z=(...args)=>execFileSync(sevenZip,args,{stdio:['ignore','pipe','pipe']});
const listing=z('l','-slt','-p'+password,file).toString();
assert.match(listing,/7zAES/);assert.match(listing,/Encrypted = \+/);
const digest=sha(z('e','-so','-p'+password,file));
assert.equal(digest,sha(examples[contract]));
assert.equal(sql("select content_sha256 from routa.cases where status='archived'"),digest);
assert.equal(sha(readFileSync(join(filesDir,'quarantine','rejected',ids[salary]+'.txt'))),sha(examples[salary]));
assert.equal(readdirSync(join(filesDir,'staging')).length,0);
assert.equal(sql("select count(*) from routa.cases where status='pending_review'"),'0');
console.log('PASS 批次送審、重整無重送、兩筆預覽、空白退回攔截、退回隔離 SHA-256 一致、暫存清空、待審歸零');
console.log('PASS 合約 7zAES / Encrypted = + / 原檔、登記與解密 SHA-256 一致',digest);
}finally{await browser.close()}
