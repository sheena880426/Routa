const {chromium}=require('playwright'),assert=require('node:assert/strict');
(async()=>{
 const {start}=await import('./local.mjs'),demo=await start({demo:true,port:0});
 const b=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined});
 try{
 const p=await b.newPage({viewport:{width:1440,height:980}});p.setDefaultTimeout(4500);
 const errors=[];p.on('pageerror',e=>errors.push(e.message));
 await p.goto(demo.url);
 const run=fn=>p.evaluate(fn),click=id=>p.click('#'+id),select=(id,x)=>p.selectOption('#'+id,x);
 const categories=()=>run(()=>records.map(r=>r.category));
 await run(async()=>{
  addFiles([['ABC付款通知.txt','test'],['報告.txt','買受人 銷售額'],['發票_收據.txt','test'],['收據.txt','test'],['REPORT.txt','test'],['PO-2026.txt','test']].map(([name,v])=>new File([v],name)));await readingQueue;
 });
 assert.deepEqual(await categories(),['待確認','待確認','發票','待確認','待確認','採購單']);
 await click('manage');await select('template-group','一般常用');
 await click('all-templates');assert.equal(await p.locator('#checks :checked').count(),15);
 await click('none-templates');assert.equal(await p.locator('#checks :checked').count(),0);
 await p.locator('#checks input').nth(0).check();await p.locator('#checks input').nth(7).check();
 if(process.env.SHOT)await p.screenshot({path:'docs/B10.png'});
 await click('test-template');assert.match(await p.innerText('#trial-report'),/分類衝突 1 份.*新增可辨識 2 份/);
 assert.equal(await run(()=>loadRules().length),5);await p.click('#trial .close');await click('add-template');
 assert.equal(await run(()=>loadRules().length),8);assert.ok(await p.isDisabled('#add-template'));
 assert.deepEqual(await categories(),['待確認','發票','待確認','收據','待確認','採購單']);
 await p.click('.pack summary');await p.fill('#pack-name','財務組');await click('pack-save');
 await p.reload();await click('manage');await p.click('.pack summary');await select('pack-menu','0');
 await p.click('#rule-list [data-action=delete]');assert.equal(await run(()=>customRules.length),7);
 await click('pack-use');assert.equal(await run(()=>customRules.length),8);
 await click('pack-use');assert.equal(await run(()=>customRules.length),8);
 console.log('PASS batch selection, deduplication, non-mutating preview, saved combinations and reload');
 await run(async()=>{addFiles([new File(['甲,乙'],'ABC付款通知.txt'),new File(['甲,乙,丙'],'表單.txt')]);await readingQueue});
 await p.fill('#rule-category','內部表單');await p.fill('#rule-content','甲,乙,丙,丁');await select('min-terms','3');
 await click('test-rule');assert.match(await p.innerText('#trial-report'),/新增可辨識 1 份/);await p.click('#trial .close');
 await click('save-rule');assert.deepEqual(await categories(),['待確認','內部表單']);
 await p.click('#manager .close');await p.locator('.manual').first().click();await p.fill('#manual-name','繳款通知');
 await p.check('#learn');await p.fill('#learn-key','付款通知');await click('learn-test');
 assert.match(await p.innerText('#trial-report'),/新增可辨識 1 份/);await p.click('#trial .close');
 await p.click('#manual-form .primary');assert.equal(await run(()=>records[0].file.choice),'manual');
 await p.reload();
 assert.equal(await run(()=>classify({name:'付款通知2.pdf'}).category),'繳款通知');
 assert.deepEqual(await run(()=>{
  const list=[...customRules,...[...templateCatalog.values()].flat().map(([category,nameTerms])=>({category,nameTerms,extensions:[],contentTerms:[]}))];
  return ['INV2026','PO-01','REPORT','MOM_26','NDA_01','RFQ-01','SOP_01','QT_02','SPORT','商業發票','租賃契約','發票_商業發票','發票_合約'].map(n=>classify({name:n+'.txt'},list).category);
 }),['發票','採購單','待確認','會議紀錄','保密協議','詢價單','作業程序','報價單','待確認','商業發票','租賃契約','待確認','待確認']);
 assert.deepEqual(errors,[]);assert.equal(demo.mock.calls.length,0);
 console.log('PASS threshold, manual learning, code boundaries, specific titles and independent conflicts');
 }finally{await b.close();demo.server.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
