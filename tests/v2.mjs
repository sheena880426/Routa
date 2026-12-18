// Real UI and OPFS. Network responses are deliberately simulated.
import {chromium} from '../apps/web/node_modules/playwright/index.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import crypto from 'node:crypto';
import {createRoutaCore} from '../apps/on-prem/lib/routa-core.js';
import {ad,contract,salary,meeting,examples} from './samples.mjs';
const base='http://127.0.0.1:8790';
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined});
const errors=[],network=[],cancels=[],reviews=[];
let lose=true,failReview=false;
try{
  const p=await browser.newPage({viewport:{width:1536,height:960}});
  p.setDefaultTimeout(5000);
  let warnings=0;
  p.on('dialog',d=>{if(d.type()==='beforeunload')warnings++;return d.accept()});
  p.on('pageerror',e=>{console.error(e);errors.push(e.message)});
  await p.route('**/*',async r=>{
    const req=r.request(),url=req.url();
    if(url===base+'/')return r.fulfill({contentType:'text/html',body:readFileSync('apps/web/secure/index.html')});
    network.push(url);
    if(url===base+'/api/analyze'){
      const form=await new Response(req.postDataBuffer(),{headers:req.headers()}).formData();
      const name=form.get('file').name;
      const category=name===contract?'CONTRACT':name===ad?'OTHER':'MEETING';
      return r.fulfill({json:{fileId:crypto.randomUUID(),requestId:form.get('requestId'),category,
        suggestedCategory:name===ad?'SPEC':category,reason:'模擬建議',sensitivity:name===meeting?'內部':'機密',needEncrypt:name!==meeting}});
    }
    if(url===base+'/api/cancel-analysis'){
      const {fileId}=req.postDataJSON();cancels.push(fileId);
      if(lose){lose=false;return r.abort()}
      return r.fulfill({json:{fileId,status:'cancelled',cleaned:true}});
    }
    if(url===base+'/api/review'){
      const {fileId}=req.postDataJSON();reviews.push(fileId);
      if(failReview){failReview=false;return r.fulfill({status:503,json:{retryable:true}})}
      return r.fulfill({json:{fileId,status:'pending_review'}});
    }
    errors.push(url);return r.abort();
  });
  const row=name=>p.locator('#file-rows tr').filter({hasText:name});
  const select=name=>p.getByLabel('選取 '+name,{exact:true}).check();
  const idle=()=>p.waitForFunction(()=>!sending&&!remainingFiles&&!movingFiles,null,{timeout:435000});
  const job=name=>p.evaluate(n=>importedFiles.find(f=>f.name===n).job,name);
  const digest=name=>p.evaluate(async name=>{
    const f=await (await sourceFolder.getFileHandle(name)).getFile();
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await f.arrayBuffer())),n=>n.toString(16).padStart(2,'0')).join('');
  },name);
  await p.goto(base+'/');
  console.log('Chromium',browser.version(),'隔離 OPFS');
  await p.evaluate(async files=>{
    const dir=await navigator.storage.getDirectory();
    window.put=async(name,data)=>{
      const h=await dir.getFileHandle(name,{create:true}),w=await h.createWritable();
      await w.write(data);await w.close();
    };
    for(const [name,bytes] of files)await put(name,new Uint8Array(bytes));
    window.showDirectoryPicker=async()=>dir;
    await selectFolder();await readingQueue;
  },Object.entries(examples).map(([name,buf])=>[name,[...buf]]));
  for(const [name,bytes] of Object.entries(examples)){
    assert.equal(await digest(name),sha(bytes));console.log('SHA-256',name,sha(bytes));
  }
  const analyze=async(...names)=>{for(const name of names)await select(name);await p.click('#analyze');await idle()};
  const button=text=>p.locator('#ai-plan').getByText(text,{exact:true}).click();
  const confirmPlan=async()=>{await button('確認加入待搬移');await idle()};
  await analyze(meeting);
  await row(meeting).locator('.adopt-ai').click();
  await button('返回');
  assert.equal(network.length,1);
  await row(meeting).locator('.adopt-ai').click();
  await p.locator('#ai-plan input').first().fill('專案會議');
  await confirmPlan();
  assert.equal(await p.evaluate(()=>records.filter(isMovable).length),0);
  await row(meeting).locator('.retry-clean').click();await idle();
  assert.equal(cancels.length,2);assert.equal(cancels[0],cancels[1]);
  await p.click('#move-files');await p.click('#start-move');await idle();
  assert.equal(await p.evaluate(()=>records.find(r=>r.file.moveResult?.moved)?.category),'專案會議');
  await p.click('[data-group=moved]');await p.click('#undo-moves');await idle();await p.click('nav button:first-child');
  assert.equal(await digest(meeting),sha(examples[meeting]));
  console.log('PASS T9/T10/T12 採用、返回、遺失回應重試、搬移及復原 SHA-256');
  await analyze(contract);
  await row(contract).locator('.adopt-ai').click();
  await button('改為送審');await idle();
  assert.equal(reviews.length,1);assert.equal(cancels.length,2);
  const desk=await browser.newPage(), fileId=reviews[0];
  desk.setDefaultTimeout(5000);
  await desk.route('**/*',r=>r.request().url().endsWith('/preview')?
    r.fulfill({json:{fileId,text:'合約 <img src=x>'}}):
    r.fulfill({contentType:'text/html',body:createRoutaCore(crypto).renderReviewDesk([{fileId,originalName:contract}],'/review-desk/decision')}));
  await desk.goto(base+'/review-desk');await desk.click('[data-preview]');
  await desk.getByText('合約 <img src=x>').waitFor();
  assert.equal(await desk.locator('#preview img').count(),0);
  await desk.click('#close-preview');await desk.click('[data-decision=reject]');
  await desk.getByText('請填寫退回原因').waitFor();
  console.log('PASS 改送審、文字安全預覽及退回必填');
  await analyze(ad);
  await row(ad).locator('.adopt-ai').click();
  assert.match(await p.locator('#ai-plan input').first().inputValue(),/技術/);
  await button('返回');await row(ad).locator('.cancel-ai').click();await idle();
  assert.equal(await job(ad),null);
  assert.equal(await digest(ad),sha(examples[ad]));
  await analyze(salary);
  await p.evaluate(n=>put(n,'更新後的內容'),salary);
  await row(salary).locator('.adopt-ai').click();
  await confirmPlan();await p.locator('#ai-plan input[type=checkbox]').check();await confirmPlan();
  assert.match((await job(salary)).state,/來源變動/);assert.equal(cancels.length,3);
  console.log('PASS 細分類、取消、風險複核、來源更動中止');
  await p.reload();
  await p.evaluate(async files=>{
    const dir=await navigator.storage.getDirectory();
    for(const [name,data] of files){
      const h=await dir.getFileHandle(name,{create:true}),w=await h.createWritable();
      await w.write(new Uint8Array(data));await w.close();
    }
    window.showDirectoryPicker=async()=>dir;
    await selectFolder();await readingQueue;
  },Object.entries(examples).map(([n,b])=>[n,[...b]]));
  await analyze(ad,meeting,contract,salary);
  const pickAI=name=>p.getByLabel('選取 AI 結果 '+name,{exact:true}).check();
  await row(ad).locator('.preview-file').click();
  await p.click('#extract-dialog button');
  if(process.env.ROUTA_SHOT)await row(meeting).screenshot({path:process.env.ROUTA_SHOT});
  await pickAI(ad);await pickAI(meeting);
  await p.getByText('批次採用 AI 分類',{exact:true}).click();
  assert.equal(await p.locator('#ai-plan section').count(),2);
  await p.locator('#ai-plan .preview-file').first().click();
  await p.click('#extract-dialog button');
  assert.equal(await p.locator('#ai-plan').isVisible(),true);
  for(const ack of await p.locator('#ai-plan input[type=checkbox]').all())await ack.check();
  await confirmPlan();
  assert.equal(await p.evaluate(()=>records.filter(isMovable).length),2);
  const checkpoint=async()=>p.waitForFunction(()=>document.querySelector('#work-status').textContent.startsWith('進度已保存'),null,{timeout:6500});
  const reopen=async()=>{
    await checkpoint();await p.reload();
    await p.locator('#resume-work').waitFor();
    assert.equal(await p.evaluate(()=>records.length),0);
    await p.evaluate(()=>{window.showDirectoryPicker=()=>navigator.storage.getDirectory()});
  };
  const resume=async()=>{
    await p.click('#resume-work');
    await p.waitForFunction(()=>!recovering&&!!records.length,null,{timeout:6500});
    await checkpoint();
  };
  const oldId=(await job(contract)).fileId;
  const calls=network.length;
  await reopen();
  await p.evaluate(()=>{window.showDirectoryPicker=async()=>{throw new DOMException('denied','NotAllowedError')}});
  await p.click('#resume-work');
  await p.getByText(/尚未恢復/).waitFor();
  assert.equal(await p.evaluate(()=>records.length),0);
  await p.evaluate(()=>{window.showDirectoryPicker=()=>navigator.storage.getDirectory()});
  await resume();
  assert.equal((await job(contract)).fileId,oldId);
  assert.equal(await p.evaluate(()=>records.filter(isMovable).length),2);
  console.log('PASS 權限拒絕、重新選取、恢復分類與原案件 ID');
  await select(meeting);
  await p.click('#move-files');
  assert.equal(await p.locator('#move-list li').count(),1);
  assert.match(await p.innerText('#move-list'),/一般會議紀錄/);
  await p.click('#start-move');await idle();
  assert.equal(await p.evaluate(()=>records.filter(r=>r.file.moveResult?.moved).length),1);
  assert.equal(await digest(ad),sha(examples[ad]));
  await reopen();await resume();
  assert.equal(await p.evaluate(()=>records.filter(isMovable).length),1);
  assert.equal(await p.evaluate(()=>records.filter(r=>r.file.moveResult?.moved).length),1);
  assert.equal(network.length,calls);
  console.log('PASS 只搬移勾選項，重新整理後可接續搬移及復原，沒有重送 API');
  await p.click('#move-files');await p.click('#start-move');await idle();
  assert.equal(await p.evaluate(()=>records.filter(r=>r.file.moveResult?.moved).length),2);
  await p.click('[data-group=moved]');await p.click('#undo-moves');await idle();await p.click('nav button:first-child');
  for(const [n,b] of Object.entries(examples))assert.equal(await digest(n),sha(b));
  console.log('PASS V2.1 勾選兩份、批次採用、搬移及復原，四份雜湊相同');
  await p.getByText('全選待送審 (2)',{exact:true}).click();
  const send=()=>p.getByText('批次送審',{exact:true}).click();
  await send();await p.locator('#ai-review').getByText('返回').click();
  assert.equal(reviews.length,1);
  await send();failReview=true;
  await p.locator('#ai-review').getByText('確認送審').click();await idle();
  assert.equal(reviews.length,3);assert.notEqual(reviews[1],reviews[2]);
  assert.match(await p.locator('#batch-message').textContent(),/成功 1 份/);
  await p.getByText('重試送審',{exact:true}).click();await idle();
  assert.equal(reviews.length,4);assert.equal(reviews[3],reviews[1]);
  console.log('PASS V2.1 送審預覽返回、部分失敗、只重送失敗案件');
  const before=network.length;
  await reopen();await resume();
  assert.equal((await job(contract)).state,'待審核');
  assert.equal((await job(contract)).next,null);
  assert.equal(network.length,before);
  await reopen();
  await p.evaluate(async n=>{
    const d=await navigator.storage.getDirectory(),h=await d.getFileHandle(n),w=await h.createWritable();
    await w.write('變動');await w.close();
  },ad);
  await p.click('#resume-work');await p.getByText(/尚未恢復/).waitFor();
  assert.equal(await p.evaluate(()=>records.length),0);
  await p.getByText('捨棄紀錄',{exact:true}).click();
  assert.equal(await p.evaluate(()=>sessionStorage.getItem(recoveryKey)),null);
  assert.ok(warnings>0);
  console.log('PASS 已送審案件保持鎖定、來源變動拒絕恢復、捨棄紀錄、離開警告');
  assert.deepEqual(errors,[]);
}finally{await browser.close()}
