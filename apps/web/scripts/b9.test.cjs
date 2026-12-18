const {chromium}=require('playwright'), assert=require('node:assert/strict');
(async()=>{
 const {start}=await import('./local.mjs'),demo=await start({demo:true,port:0});
 const b=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined});
 try{
  const p=await b.newPage({viewport:{width:1440,height:900}});
  p.setDefaultTimeout(5000);
  const errors=[];p.on('pageerror',e=>errors.push(e.message));
  await p.goto(demo.url);
  const run=fn=>p.evaluate(fn);
  assert.equal(await run(()=>el('directory-status').textContent),'');
  assert.deepEqual(await run(()=>['%E7%94%9C+%20%41.gs','100%.txt','%E0%AA.txt','A%2520B.txt','A%2FB.txt'].map(displayName)),['甜+ A.gs','100%.txt','%E0%AA.txt','A%20B.txt','A%2FB.txt']);
  await run(async()=>{
    const d=await navigator.storage.getDirectory();
    window.rawName=encodeURIComponent('甜點店智慧庫存管理平台')+'_Code (1).gs';
    const h=await d.getFileHandle(rawName,{create:true});const w=await h.createWritable();
    await w.write('function main(){}');await w.close();
    window.showDirectoryPicker=async()=>d;await selectFolder();await readingQueue;
  });
  assert.equal(await p.innerText('.filename .extract-open'),'甜點店智慧庫存管理平台_Code (1).gs');
  assert.equal(await run(()=>directoryStatus.textContent),'');
  await p.fill('#find','甜點店');assert.equal(await p.locator('#file-rows tr').count(),1);
  await p.fill('#find','%E7%94%9C');assert.equal(await p.locator('#file-rows tr').count(),1);
  await p.click('#file-rows td:last-child button');await p.click('#move-files');await p.click('#start-move');
  await p.waitForFunction(()=>!movingFiles);
  assert.equal(await run(async()=>await (await (await (await sourceFolder.getDirectoryHandle('程式碼')).getFileHandle(rawName)).getFile()).text()),'function main(){}');
  p.once('dialog',d=>d.accept());await p.click('#file-rows td:last-child button');await p.waitForFunction(()=>!movingFiles);
  assert.equal(await run(async()=>(await sourceFolder.getFileHandle(rawName)).name===rawName),true);
  console.log('PASS decoding, fallback, original/decoded search, original names preserved through actual move and undo');
  await p.reload();
  await run(async()=>{
    const orig=readContent;readContent=async(f,e,x)=>{if(f.name==='last.txt')await new Promise(r=>window.resumeRead=r);return orig(f,e,x)};
    addFiles([['手機講義.txt','0912-999-888'],['薪資明細.csv','姓名,薪資\n王小明,52000'],['發票_合約.txt','conflict'],['broken.docx','bad'],['last.txt','end']].map(([name,data])=>new File([data],name)));
  });
  await p.waitForFunction(()=>window.resumeRead);
  const row=name=>p.locator('#file-rows tr').filter({hasText:name});
  await row('手機講義').locator('.risk-label summary').click();await row('手機講義').locator('.acknowledge').click();
  assert.equal(await run(()=>records[0].risks.length),0);
  await run(()=>{resumeRead();return readingQueue});
  assert.equal(await p.locator('.acknowledge').count(),1);
  await row('薪資明細').locator('.risk-label summary').click();
  p.once('dialog',d=>d.dismiss());await row('薪資明細').locator('.acknowledge').click();
  assert.equal(await run(()=>records[1].high),true);
  p.once('dialog',d=>d.accept());await row('薪資明細').locator('.acknowledge').click();
  assert.equal(await run(()=>records[1].risks.length),0);
  assert.equal(await run(()=>records[1].file.choice),null);
  assert.equal(await run(()=>records.filter(r=>r.issue).length),2);
  console.log('PASS live medium review, high double confirmation and cancel, unreadable and conflict remain blocked');
  await p.reload();
  await run(async()=>{
    const names=['會議紀錄.txt','手機講義.txt','薪資明細.csv','報價單.txt','採購單.txt','合約.md','電子發票.txt','活動文案.txt','租賃契約.txt','甜點店智慧庫存_Code.gs'];
    const d=await (await navigator.storage.getDirectory()).getDirectoryHandle('demo',{create:true});
    for(let i=0;i<66;i++){
      const name=i===9?encodeURIComponent(names[i]):names[i]||((i<30?'會議紀錄':i<55?'春季企劃':'合約')+'-'+i+'.txt');
      const h=await d.getFileHandle(name,{create:true}),w=await h.createWritable();
      await w.write(i===1?'0912-999-888':i===2?'姓名,薪資\n王小明,52000':'測試文件'.repeat(i*40+100));await w.close();
    }
    window.showDirectoryPicker=async()=>d;await selectFolder();await readingQueue;
    const order=importedFiles.slice().sort((a,b)=>[...names,displayName(a.name)].indexOf(displayName(a.name))-[...names,displayName(b.name)].indexOf(displayName(b.name)));
    importedFiles.splice(0,66,...order);renderResults();
    decide('rule',records.filter(r=>eligible(r,'rule')).slice(0,15));batchMsg.textContent='';
  });
  assert.equal(await p.locator('#file-rows tr').count(),10);
  assert.equal(await run(()=>[...groupsPanel.querySelectorAll('span')].slice(1).reduce((n,s)=>n+Number(s.textContent),0)),66);
  assert.equal(await p.innerText('#ready'),'15');
  if(process.env.SHOT)await p.screenshot({path:'docs/B9.1.png'});
  await p.check('#select-all');assert.equal(await run(()=>chosen().length),10);
  await p.locator('#pages button').filter({hasText:/^2$/}).click();await p.check('#select-all');
  assert.equal(await run(()=>chosen().length),20);
  await p.click('#reset-selection');await p.click('#select-results');assert.equal(await run(()=>chosen().length),66);
  await p.fill('#find','春季');await p.click('#select-results');assert.equal(await run(()=>chosen().length),25);
  await p.click('#by-format');assert.equal(await run(()=>records.filter(r=>r.name.includes('春季')&&r.file.choice==='format').length),25);
  await p.click('nav button:first-child');await p.selectOption('#filter','high');assert.equal(await p.locator('#file-rows tr').count(),1);
  await p.selectOption('#filter','');await p.click('#manage');await p.click('#manager .close');await p.click('#help');await p.click('#guide .close');
  for(const width of [1366,1280,1536]){
    await p.setViewportSize({width,height:768});
    assert.equal(await run(()=>document.body.scrollWidth<=innerWidth&&el('foot').getBoundingClientRect().bottom<=innerHeight+1),true);
  }
  assert.equal(demo.mock.calls.length,0);assert.deepEqual(errors,[]);
  console.log('PASS 10 per page, counts, cross-page selection, scoped filters, inactive AI, desktop layout');
 } finally {await b.close();demo.server.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
