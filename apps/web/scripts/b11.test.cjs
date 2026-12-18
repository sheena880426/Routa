const assert=require('node:assert/strict'),{chromium}=require('playwright'),X=require('../vendor/excel.js');
(async()=>{
 const {start}=await import('./local.mjs'),demo=await start({demo:true,port:0});
 const b=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined});
 try{
 const p=await b.newPage({viewport:{width:1440,height:950}}),errors=[];
 p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(4500);
 await p.goto(demo.url);
 const run=fn=>p.evaluate(fn);
 const list=await run(()=>[...templateCatalog.values()].flat().map(([n])=>[n,codeFor(n),standardMap[codeFor(n)].includes(n)]));
 assert.equal(list.length,170);assert.equal(new Set(list.map(x=>x[0])).size,169);assert.ok(list.every(x=>x[2]));
 await p.click('#manage');await p.selectOption('#template-group','一般常用');
 for(const [name,sample] of [['請款單','請款金額 付款期限'],['費用報銷單','報銷人 報銷金額'],['銷售訂單','訂購數量 客戶訂單編號'],['出貨單','出貨單號 收貨地址']]){
  await p.selectOption('#rule-template',{label:name});await p.selectOption('#template-min','all');
  assert.equal(await p.evaluate(s=>classify({name:'T.txt',status:'ready',content:normalizeContent(s)},templateRules()).category,sample),name);
 }
 console.log('PASS 170 mappings, 169 labels, 4 independent alternate conditions');
 await p.reload();
 const book=X.utils.book_new();
 X.utils.book_append_sheet(book,X.utils.aoa_to_sheet([['員工編號','部門','姓名','薪資'],['001',null,'王小明',45000]]),'Sheet1');
 const rows=['員工編號,姓名,薪資\n001,王小明,45000','薪資,員工編號,姓名\n"45,000",001,王小明','員工編號,姓名,薪資\n,,','薪資,電話,帳號,密碼','員工編號,員工姓名,月薪\n001,王小明,45000'];
 const files=rows.map((s,i)=>({name:i+'.csv',mimeType:'text/csv',buffer:Buffer.from(s)}));
 for(const ext of ['xls','xlsx'])files.push({name:'範例.'+ext,mimeType:'application/octet-stream',buffer:Buffer.from(X.write(book,{bookType:ext,type:'array'}))});
 await p.setInputFiles('#file-input',files);await run(()=>readingQueue);
 assert.deepEqual(await run(()=>records.map(r=>r.high)),[true,true,false,false,true,true,true]);
 for(const i of [0,1,4,5,6]){
  await p.evaluate(i=>showExtract(importedFiles[i]),i);
  const text=await p.innerText('#extract-dialog pre');assert.match(text,/已隱藏/);assert.doesNotMatch(text,/王小明|45000/);await p.click('#extract-dialog button');await p.waitForFunction(()=>document.querySelector('#extract-dialog pre').textContent==='');
 }
 console.log('PASS CSV, quoted amounts, swapped columns, XLS/XLSX blank cells, masking and empty headers');
 await p.reload();
 await run(async()=>{addFiles([new File(['sample'],'發票.txt')]);await readingQueue});
 await p.click('.manual');await p.fill('#manual-name','自選資料夾');await p.selectOption('#manual-standard','HR');
 assert.match(await p.innerText('#manual-policy'),/機密/);
 if(process.env.SHOT)await p.screenshot({path:'docs/B11.png'});
 await p.click('#manual-form .primary');
 await p.locator('#file-rows input').first().check();p.once('dialog',d=>d.accept());await p.click('#analyze');await p.waitForFunction(()=>!sending);
 assert.equal(demo.mock.calls[0].webCategory,'HR');assert.equal(await run(()=>importedFiles[0].job.answer.category),'OTHER');
 assert.doesNotMatch(await p.innerText('#file-rows'),/分類不同|請優先複核/);assert.match(await p.innerText('#file-rows'),/自選資料夾/);
 await p.reload();
 const keys=await run(async()=>{
 const keys=Object.keys(standards);
 addFiles(keys.map(k=>new File(['sample'],k+'.txt')));await readingQueue;
 importedFiles.forEach((f,i)=>{f.choice='manual';f.manualCategory=standards[keys[i]][0]});
 await runJobs(importedFiles,'analyze');return keys;
 });
 assert.equal(keys.length,12);assert.deepEqual(demo.mock.calls.slice(1).map(c=>c.webCategory),keys);
 assert.ok(await run(()=>importedFiles.every(f=>f.job.next==='review')));
 assert.equal(demo.mock.pending.size,0);
 await p.reload();
 demo.mock.overrides.push((send,c)=>send(200,{requestId:c.requestId,fileId:'unsafe',category:'MEETING',sensitivity:'內部',reason:'test',needEncrypt:false}));
 await run(async()=>{addFiles([new File(['sample'],'合約.txt')]);await readingQueue;await runJobs(importedFiles,'analyze')});
 assert.match(await run(()=>importedFiles[0].job.state),/阻擋/);
 assert.deepEqual(errors,[]);console.log('PASS all 12 request codes, B1 response family, manual override, protection downgrade blocked',b.version());
 } finally{await b.close();demo.server.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
