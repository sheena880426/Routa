// Only against a disposable classroom project. Chromium OPFS is new for each run.
import {chromium} from '../apps/web/node_modules/playwright/index.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {ad,contract,salary,meeting,examples} from './samples.mjs';
import {secret,compose} from '../integration/setup.mjs';
const base='http://127.0.0.1:8790';
const sha=b=>createHash('sha256').update(b).digest('hex');
const exec=(service,...args)=>execFileSync('docker',['compose','exec','-T',service,...args],{encoding:'utf8'}).trim();
const sql=q=>exec('postgres','psql','-U','routa','-d','routa','-XAtq','-c',q);
const uuid=id=>{assert.match(id,/^[0-9a-f-]{36}$/);return id;};
const state=id=>sql("select status from routa.cases where file_id='"+uuid(id)+"'");
const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined});
const network=[],errors=[];
async function session(username){
  const ctx=await browser.newContext({httpCredentials:{username,password:secret(username),origin:base},viewport:{width:1536,height:960}});
  await ctx.route('**/*',r=>{
    const url=r.request().url();
    if(/^https?:/.test(url)&&!url.startsWith(base+'/')){errors.push('external');return r.abort();}
    if(url.startsWith(base+'/api/'))network.push(url.slice(base.length));
    return r.continue();
  });
  const page=await ctx.newPage();
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(12000);
  page.on('dialog',d=>d.accept());
  return page;
}
try{
  const p=await session('test-alice'), desk=await session('test-reviewer');
  const row=name=>p.locator('#file-rows tr').filter({hasText:name});
  const select=name=>p.getByLabel('選取 '+name,{exact:true}).check();
  const idle=()=>p.waitForFunction(()=>!sending&&!remainingFiles&&!movingFiles,null,{timeout:435000});
  const job=name=>p.evaluate(n=>importedFiles.find(f=>f.name===n).job,name);
  async function clickAction(name){
    await row(name).locator('td:last-child button.secondary').click();
    await idle();
    return job(name);
  }
  async function analyze(name){
    await select(name);
    await p.click('#analyze');
    await idle();
    const j=await job(name);
    console.log(name,j.requestId,j.webCategory,'Web保護',j.protectionRequired,j.state,j.answer);
    return j;
  }
  async function submit(name){
    const j=await clickAction(name);
    assert.equal(j.state,'待審核');
    assert.equal(state(j.fileId),'pending_review');
    return j.fileId;
  }
  const digest=name=>p.evaluate(async name=>{
    const f=await (await sourceFolder.getFileHandle(name)).getFile();
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await f.arrayBuffer())),n=>n.toString(16).padStart(2,'0')).join('');
  },name);
  async function decide(id,action,category){
    await desk.goto(base+'/review-desk');
    const tr=desk.locator('tr[data-file-id="'+uuid(id)+'"]');
    if(category)await tr.locator('select').selectOption(category);
    if(action==='reject')await tr.locator('input').fill('合成案例，退回補件');
    await tr.locator('[data-decision='+action+']').click();
    await tr.locator('.msg').filter({hasText:'完成'}).waitFor({timeout:305000});
    console.log(id,await tr.locator('.msg').innerText());
    assert.equal(state(id),action==='approve'?'archived':'rejected');
  }
  async function restore(name,id){
    const hash=exec('n8n','sh','-ec','test ! -f /files/staging/'+uuid(id)+'.'+name.split('.').pop()+
      ' && 7zz e -so -p"$(cat /run/secrets/routa_archive_password)" /files/archive/*/'+id+'.*.7z | sha256sum');
    assert.equal(hash.split(' ')[0],sha(examples[name]));
    assert.equal(await digest(name),sha(examples[name]));
    console.log('T5 7-Zip 解密相符，暫存清除，來源保留',id,hash);
  }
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
  const move=async()=>{
    await select(ad);await p.click('#by-format');await p.click('#move-files');await p.click('#start-move');await idle();
    assert.equal(await p.evaluate(()=>records.filter(r=>r.file.moveResult?.moved).length),1);
    await p.click('[data-group=moved]');
  };
  const undo=async()=>{await p.click('#undo-moves');await idle();await p.click('nav button:first-child');};
  await move();await undo();
  assert.deepEqual(network,[]);
  for(const [name,bytes] of Object.entries(examples))assert.equal(await digest(name),sha(bytes));
  console.log('T1 一般整理與復原，四檔相符，API 0');
  // Separate run so the interruption cannot interfere with other tests.
  if(process.argv.includes('--interrupt')){
    let down;
    compose(['stop','n8n']);
    try{down=await analyze(ad);}finally{compose(['start','n8n']);}
    assert.equal(down.next,'analyze');
    assert.match(down.state,/503/);
    assert.equal(await digest(ad),sha(examples[ad]));
    assert.equal(await p.evaluate(()=>records.filter(isMovable).length),0);
    for(let i=0;i<60;i++){
      if((await desk.goto(base+'/review-desk')).ok())break;
      await sleep(2000);
    }
    const retry=await clickAction(ad);
    assert.equal(retry.requestId,down.requestId);
    assert.equal(retry.state,'待送審');
    assert.equal(sql("select count(*) from routa.cases where request_id='"+uuid(retry.requestId)+"'"),'1');
    assert.equal(await digest(ad),sha(examples[ad]));
    console.log('T6 重試相同 ID，僅一案，來源相符',retry.requestId,retry.fileId);
    const count=network.length;
    await p.evaluate(n=>put(n,'合成變動'),ad);
    assert.match((await clickAction(ad)).state,/變動/);
    assert.equal(network.length,count);
    console.log('T7 改檔阻擋，沒有送審請求');
    const secretCase=await analyze(contract);
    assert.equal(secretCase.answer.category,'CONTRACT');
    assert.equal(secretCase.answer.sensitivity,'機密');
    const changed=await submit(contract);
    await decide(changed,'approve','MEETING');
    await restore(contract,changed);
    assert.equal(sql("select final_category,final_need_encrypt from routa.cases where file_id='"+uuid(changed)+"'"),'MEETING|t');
    console.log('T3 核准將機密合約改成 MEETING，仍加密',changed);
  }else{
    const c=await analyze(contract);
    assert.equal(c.state,'待送審');
    assert.deepEqual(network,['/api/analyze']);
    assert.equal(state(c.fileId),'analyzed');
    assert.ok((await row(contract).innerText()).includes(c.answer.reason));
    await p.locator('.results').screenshot({path:'evidence/analysis.png'});
    console.log('T2 原列回填、未自動送審，合約判對',c.answer.category==='CONTRACT');
    const fid=await submit(contract);
    const statuses=await p.evaluate(async fileId=>{
      async function post(path,client,body){
        const res=await fetch(path,{method:'POST',headers:{'X-Routa-Client':client,'Content-Type':'application/json',
          'X-Routa-User':'test-reviewer','X-Routa-Gateway-Token':'invalid'},body:JSON.stringify(body)});
        return res.status;
      }
      return [await post('/api/review','secure-web',{fileId}),
        await post('/review-desk/decision','routa-review-desk',{fileId,decision:'approve'}),
        await post('/api/review','invalid',{fileId}),(await fetch('/review-desk')).status];
    },fid);
    assert.deepEqual(statuses,[200,403,403,403]);
    assert.equal(sql("select count(*) from routa.events where event='review_submitted' and file_id='"+fid+"'"),'1');
    console.log('T4 重送、偽造核准、錯誤 client、越權讀取',statuses,'待審事件 1');
    await decide(fid,'approve','CONTRACT');await restore(contract,fid);
    const s=await analyze(salary),m=await analyze(meeting);
    assert.equal(s.answer.needEncrypt,true);
    assert.equal(m.answer.needEncrypt,false);
    const sid=await submit(salary),mid=await submit(meeting);
    await desk.goto(base+'/review-desk');
    await desk.screenshot({path:'evidence/desk.png',fullPage:true});
    await decide(sid,'approve','MEETING');await restore(salary,sid);
    await decide(mid,'reject');
    assert.equal(exec('n8n','sh','-ec','test -f /files/quarantine/rejected/'+mid+'.txt && find /files/archive -name "'+mid+'.*"'),'');
    console.log('T3 薪資保護',s.answer.needEncrypt,'一般會議加密',m.answer.needEncrypt,'T5 退回無成品');
    await p.reload();
    await p.evaluate(async()=>{
      const dir=await navigator.storage.getDirectory();
      window.showDirectoryPicker=async()=>dir;
      await selectFolder();await readingQueue;
    });
    await move();
    await p.evaluate(async n=>{
      const w=await (await sourceFolder.getFileHandle(n,{create:true})).createWritable();
      await w.write('原位占用');await w.close();
    },ad);
    await undo();
    assert.equal(await digest(ad),sha('原位占用'));
    assert.equal(await p.evaluate(()=>records.filter(r=>r.file.moveResult?.moved).length),1);
    await p.reload();
    const file=(name,data)=>({name,buffer:Buffer.from(data),mimeType:'text/plain'});
    await p.setInputFiles('#file-input',[file('不支援.xyz','合成'),file('同名.txt','會議：決議調整日期'),file('同名.txt','甲方與乙方簽訂合約。')]);
    await idle();
    assert.match((await analyze('不支援.xyz')).state,/415/);
    for(const box of await p.getByLabel('選取 同名.txt',{exact:true}).all())await box.check();
    await p.click('#analyze');await idle();
    const duplicate=await p.evaluate(()=>importedFiles.slice(1).map(f=>[f.job.fileId,f.job.requestId]));
    assert.notEqual(uuid(duplicate[0][0]),uuid(duplicate[1][0]));
    assert.notEqual(duplicate[0][1],duplicate[1][1]);
    console.log('T7 占用未覆蓋、415 後同名獨立',duplicate);
  }
  assert.deepEqual(errors,[]);
  console.log('頁面外連 0，瀏覽器錯誤 0，未實體斷網');
}finally{await browser.close();}
