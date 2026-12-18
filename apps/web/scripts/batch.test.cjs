const {chromium}=require('playwright'),assert=require('node:assert/strict');
(async()=>{
 const {start}=await import('./local.mjs');
 const b=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined});
 const demo=await start({demo:true,port:0});
 try{
 const p=await b.newPage({viewport:{width:1350,height:1020}});
 p.setDefaultTimeout(5000);
 await p.goto(demo.url);
 const errors=[];p.on('pageerror',e=>errors.push(e.message));
 const run=fn=>p.evaluate(fn);
 const choose=name=>p.getByLabel('選取 '+name,{exact:true}).check();
 const ready=()=>run(()=>records.filter(isMovable).map(r=>r.name).sort());
 await run(async()=>{
  const dir=await navigator.storage.getDirectory();
  for(const [name,content] of [['發票.txt','測試資料'],['活動文案.txt','春日活動'],['人事清冊.txt','姓名：王小明，薪資：50000'],['發票_合約.txt','測試'],['匯款.txt','戶名：王小明，帳號：12345678'],['會員.txt','test@example.org'],['損壞.docx','broken'],['報價單.txt','測試報價']]){
   const handle=await dir.getFileHandle(name,{create:true});const w=await handle.createWritable();await w.write(content);await w.close();
  }
  window.showDirectoryPicker=async()=>dir;await selectFolder();await readingQueue;
 });
 assert.deepEqual(await ready(),[]);
 assert.equal(await run(()=>records.filter(r=>r.risks.length).length),3);
 assert.equal(await run(()=>records.find(r=>r.name==='活動文案.txt').category),'待確認');
 assert.match(await p.locator('tr').filter({hasText:'活動文案.txt'}).locator('.rule-result').innerText(),/副檔名建議：文件/);
 assert.match(await p.locator('tr').filter({hasText:'人事清冊.txt'}).locator('.rule-result').textContent(),/僅供參考/);
 await p.click('[data-group=risk]');await p.click('#select-results');assert.equal(await p.locator('#file-rows input:checked').count(),3);
 assert.equal(await p.isDisabled('#by-format'),true);
 assert.deepEqual(await ready(),[]);
 assert.equal(await p.locator('.destination .format-hint').count(),0);
 assert.equal(await p.locator('tr').filter({hasText:'發票_合約.txt'}).locator('.format-hint').count(),0);

 await p.click('nav button:first-child');await run(()=>pickMatching(r=>r.name==='發票.txt'));
 assert.equal(await p.isDisabled('#by-format'),true);
 assert.equal(await p.isDisabled('#analyze'),false);
 assert.equal(await p.locator('tr').filter({hasText:'報價單.txt'}).locator('.format-hint').count(),0);
 await p.check('#select-all');
 assert.equal(await p.innerText('#accept-rule'),'接受規則分類 (2)');
 assert.equal(await p.innerText('#by-format'),'依副檔名整理 (1)');
 if(process.env.SHOT)await p.locator('.results').screenshot({path:'docs/choices.png'});
 await p.click('#accept-rule');
 assert.deepEqual(await ready(),['報價單.txt','發票.txt']);
 await choose('報價單.txt');p.once('dialog',d=>d.accept());await p.click('#cancel-pending');
 await p.check('#select-all');await p.click('#by-format');
 assert.equal(await run(()=>records.find(r=>r.name==='發票.txt').file.choice),'rule');
 assert.equal(await run(()=>records.find(r=>r.name==='報價單.txt').file.choice),null);
 assert.deepEqual(await ready(),['活動文案.txt','發票.txt']);
 assert.equal(demo.mock.calls.length,0);
 if(process.env.SHOT)await p.locator('.results').screenshot({path:'docs/batch.png'});
 await p.click('#move-files');await p.click('#start-move');await p.waitForFunction(()=>!movingFiles);
 assert.deepEqual(await run(()=>records.filter(r=>r.file.moveResult?.moved).map(r=>r.category).sort()),['文件','發票']);
 await p.click('[data-group=moved]');p.once('dialog',d=>d.accept());await p.click('#undo-moves');await p.waitForFunction(()=>!movingFiles);
 assert.deepEqual(await ready(),[]);
 assert.equal(await run(()=>records.filter(r=>r.file.moveResult?.restored).length),2);
 await choose('活動文案.txt');await p.click('#by-format');
 await choose('活動文案.txt');p.once('dialog',d=>d.accept());await p.click('#analyze');await p.waitForFunction(()=>!sending);
 assert.deepEqual(await ready(),[]);
 assert.equal(demo.mock.calls.length,1);
 assert.equal(demo.mock.calls[0].webCategory,'PENDING');
 await p.reload();
 await run(async()=>{
  addFiles(Array.from({length:100},(_,i)=>new File([i%10===0?'0912999888':'一般內容'],'sample'+i+'.txt')));
  await readingQueue;
 });
 await p.click('#select-results');await p.click('#by-format');
 assert.equal(await run(()=>records.filter(r=>r.file.choice==='format').length),90);
 assert.equal(await run(()=>records.filter(r=>r.risks.length&&!r.file.choice).length),10);
 await p.click('#select-results');p.once('dialog',d=>d.accept());await p.click('#cancel-pending');
 assert.equal(await run(()=>records.filter(r=>r.file.choice).length),0);
 assert.equal(demo.mock.calls.length,1);
 await p.goto(process.env.ROUTA_TEST_LITE_HTTP==='1'?demo.url+'lite':require('node:url').pathToFileURL(require('node:path').resolve('public/index.html')).href);
 await run(async()=>{addFiles(['合約.txt','空白名稱.txt','發票_合約.txt','檔案.abc'].map(n=>new File(['測試'],n)));await readingQueue});
 assert.equal(await p.locator('.rule-result .format-hint').count(),1);
 assert.equal(await p.locator('.destination .format-hint').count(),0);
 await p.check('#select-all');await p.click('#by-format');
 assert.deepEqual(await run(()=>records.map(r=>r.category)),['合約','文件','待確認','待確認']);
 console.log('PASS Lite/Secure fallback only for unmatched, conflict and unknown extension excluded, mixed decisions retained');
 console.log('PASS 100 selections: 90 format approvals, 10 sensitive blocked, cancel all, no extra API calls');
 assert.deepEqual(errors,[]);
 console.log('PASS batch: explicit choices, no automatic format fallback, salary/account/email/conflict/read error blocks, mixed move/undo, AI lock, original webCategory');
 }finally{await b.close();demo.server.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
