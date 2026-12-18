const {chromium}=require('playwright'),assert=require('node:assert/strict');
(async()=>{
 const {start}=await import('./local.mjs'),demo=await start({demo:true,port:0});
 const b=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined});
 try{
 const p=await b.newPage();p.setDefaultTimeout(5000);
 const errors=[];p.on('pageerror',e=>errors.push(e.message));
 await p.goto(demo.url);
 const run=fn=>p.evaluate(fn);
 const samples=[
  ['資策會生成式AI_手機複習講義.pdf',0],['員工薪資明細.xlsx',0],['銀行帳號及密碼教學',0],
  ['姓名,薪資\n,',0],['姓名  ｜  薪資\n王小明  ｜  50000',2],['姓名：王小明，薪資：50,000',2],
  ['戶名：王小明，銀行帳號：1234567890',2],['姓名：王小明，地址：桃園市中山路12號',1],
  ['帳號：jane，密碼：ab8!12',2],['API_KEY = "YOUR_API_KEY"',0],['token=abc9Xy8z012345',2],
  ['A123456789',2],['A123456788',0],['4242-4242-4242-4242',2],['4242-4242-4242-4241',0],
  ['0912-345-678',1],['test@example.org',1],['薪資,帳號,密碼,電話',0],['員工薪資2026.xlsx',0],['姓名：王小明\n薪資：52000',2],['帳號,密碼\nuser_name,password',0],['戶名：王小明\n銀行帳號：1234567890',2]
 ];
 const actual=await p.evaluate(xs=>xs.map(([s])=>Math.max(0,...inspectText(s,'內文').map(v=>v.hard?2:1))),samples);
 assert.deepEqual(samples.filter(([,expected],i)=>expected!==actual[i]),[]);
 console.log('PASS evidence matrix',samples.length);
 await run(async()=>{
  customRules.length=0;customRules.push({category:'專案',nameTerms:['甜點店'],contentTerms:[],extensions:[]});
  addFiles(['發票','甜點店','電話%30%39%31%32%33%34%35%36%37%38','講義'].map(n=>new File(['姓名,薪資\n,'],encodeURIComponent(n).replaceAll('%25','%')+'.txt')));
  await readingQueue;
 });
 assert.deepEqual(await run(()=>records.map(r=>[r.base.ruleSource||'',groupOf(r)])),[['builtin','rule'],['custom','rule'],['','risk'],['','format']]);
 assert.equal(await p.locator('.metadata').first().innerText(),'已讀取');
 assert.equal(await p.isVisible('th:nth-child(5)'),false);
 assert.equal(await p.innerText('#ring'),'✓');
 assert.doesNotMatch(await p.innerText('body'),/模擬版|保留原位|B9/);
 assert.equal(await p.locator('.topline h2').innerText(),'分類結果');
 assert.equal(await p.locator('tr').filter({hasText:'電話'}).locator('.manual').count(),0);
 console.log('PASS decoded builtin, custom, risk, hidden AI and tidy labels');
 await p.reload();
 await run(async()=>{
  const d=await navigator.storage.getDirectory();window.raw=encodeURIComponent('發票')+'.txt';
  const w=await (await d.getFileHandle(raw,{create:true})).createWritable();await w.write('test');await w.close();
  window.showDirectoryPicker=async()=>d;await selectFolder();await readingQueue;
 });
 const manual=async value=>{await p.click('.manual');await p.fill('#manual-name',value);await p.click('#manual-form .primary')};
 await manual('../bad');assert.ok(await p.innerText('#manual-error'));await p.click('#manual-dialog .close');
 await manual('專案');assert.equal(await run(()=>records[0].category),'專案');
 await p.getByRole('button',{name:'取消',exact:true}).click();
 assert.equal(await run(()=>records[0].category),'發票');
 await manual('專案');await p.click('#move-files');await p.click('#start-move');await p.waitForFunction(()=>!movingFiles);
 assert.equal(await run(async()=> (await (await sourceFolder.getDirectoryHandle('專案')).getFileHandle(raw)).name===raw),true);
 p.once('dialog',d=>d.accept());await p.getByRole('button',{name:'復原',exact:true}).click();await p.waitForFunction(()=>!movingFiles);
 assert.equal(await run(()=>records[0].category),'發票');
 await p.click('#more summary');await p.click('#more-manage');await p.click('#manager .close');
 for(const accept of [false,true]){
  await p.click('#more summary');p.once('dialog',d=>accept?d.accept():d.dismiss());await p.click('#clear-list');
  assert.equal(await run(()=>records.length),accept?0:1);
 }
 assert.equal(await run(async()=>await (await (await (await navigator.storage.getDirectory()).getFileHandle(raw)).getFile()).text()),'test');
 assert.deepEqual(errors,[]);assert.equal(demo.mock.calls.length,0);
 console.log('PASS manual folder validation, cancel, move, undo, menu, clear confirmation and source preservation');
 }finally{await b.close();demo.server.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
