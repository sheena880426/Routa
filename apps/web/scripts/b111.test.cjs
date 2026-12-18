const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
const samples=[
 '員工編號,姓名,本薪\n001,王小明,45000',
 '姓名,實領金額\n王小明,"45,000"',
 '員工編號,姓名,薪資,備註\n001,王小明,45000,"台北;測試"',
 '姓名,備註,月薪\n王小明,"註記|測試",45000',
 '備註,姓名,薪資\n"台北;註記,測試",王小明,45000',
 '姓名;本薪\n王小明;45,000',
 '姓名：王小明\n實領金額：45000',
 '姓名,本薪,實領金額\n王小明,,45000',
 '姓名,本薪,實領金額\n,,',
 '本薪與實領金額計算方式',
 '員工編號,本薪\n001,45000',
 '發票號碼,實領金額\nAB00000001,45000'
];
(async()=>{
 const {start}=await import('./local.mjs');
 const b=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined});
 const demo=await start({port:0,demo:true});
 try{
 for(const url of [demo.url,process.env.ROUTA_TEST_LITE_HTTP==='1'?demo.url+'lite':pathToFileURL(require('node:path').resolve('public/index.html')).href]){
  const page=await b.newPage();page.setDefaultTimeout(5000);
  await page.goto(url);
  await page.setInputFiles('#file-input',samples.map((s,i)=>({name:'test'+i+'.csv',mimeType:'text/csv',buffer:Buffer.from(s)})));
  await page.evaluate(()=>readingQueue);
  const flags=await page.evaluate(()=>records.map(r=>r.high));
  assert.deepEqual(flags,samples.map((s,i)=>i<8));
  for(let i=0;i<8;i++){
   await page.evaluate(i=>showExtract(importedFiles[i]),i);
   const preview=await page.textContent('#extract-dialog pre');
   assert.match(preview,/已隱藏/);assert.doesNotMatch(preview,/王小明|45,?000/);
   await page.click('#extract-dialog button');await page.waitForFunction(()=>!document.querySelector('#extract-dialog pre').textContent);
  }
  assert.equal(demo.mock.calls.length,0);
  await page.reload();
  await page.evaluate(async()=>{addFiles([new File(['測試'],'發票.txt')]);await readingQueue});
  await page.click('.rule-result summary');
  assert.equal((await page.innerText('.rule-result')).includes('INVOICE'),url===demo.url);
  console.log('PASS',url===demo.url?'Secure':'Lite','8 protected payroll samples, 4 negatives, masking, category display, no auto-send');
  await page.close();
 }
 }finally{await b.close();demo.server.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
