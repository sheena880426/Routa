const {chromium}=require('playwright');
const assert=require('node:assert/strict');
(async()=>{
 const {start}=await import('./local.mjs');
 const b=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined});
 const d=await start({port:0,demo:true});
 try{
 const p=await b.newPage({viewport:{width:1440,height:1000}});
 await p.goto(d.url);
 await p.evaluate(()=>{
   const original=readContent;
   window.calls=[];window.peak=0;let count=0;
   readContent=async(f,e,x)=>{
     calls.push(f.name);peak=Math.max(peak,++count);
     try{
       if(f.name==='合約.txt'&&calls.length===2){e.status='error';return}
       if(f.name==='收據.txt')await new Promise(r=>window.finishRead=r);
       await original(f,e,x);
     }finally{count--}
   };
   addFiles(['發票.txt','合約.txt','收據.txt'].map(n=>new File(['test'],n)));
 });
 await p.waitForFunction(()=>window.finishRead);
 const meter=p.locator('#read-progress');
 assert.match(await meter.innerText(),/2 \/ 3 份/);
 assert.match(await meter.innerText(),/預估剩餘/);
 assert.match(await p.locator('#file-rows tr').first().innerText(),/已讀取/);
 assert.match(await p.locator('#file-rows tr').last().innerText(),/讀取中/);
 if(process.env.SHOT)await p.locator('.results').screenshot({path:process.env.SHOT});
 await p.evaluate(()=>{finishRead();return readingQueue});
 assert.match(await meter.innerText(),/讀取結束/);
 await p.getByText('重試讀取',{exact:true}).click();
 await p.evaluate(()=>readingQueue);
 assert.deepEqual(await p.evaluate(()=>[peak,...calls]),[1,'發票.txt','合約.txt','收據.txt','合約.txt']);
 assert.match(await meter.innerText(),/成功 1/);
 let go;
 const m=d.mock;
 m.overrides.push(send=>send(503,{code:'AI_UNAVAILABLE',retryable:true}));
 m.overrides.push((send,c)=>new Promise(resolve=>{go=()=>{send(200,{requestId:c.requestId,fileId:'f2',category:'OTHER',reason:'test',needEncrypt:true,sensitivity:'未知'});resolve()}}));
 await p.check('#select-all');p.once('dialog',d=>d.accept());await p.click('#analyze');
 await p.waitForFunction(()=>document.querySelector('#job-progress progress').value===1);
 assert.match(await p.locator('#job-progress').innerText(),/預估剩餘/);
 for(let i=0;!go&&i<100;i++)await new Promise(r=>setTimeout(r,20));
 go();await p.waitForFunction(()=>!sending);
 assert.match(await p.locator('#job-progress').innerText(),/失敗 1/);
 await p.getByText('重試分析',{exact:true}).click();await p.waitForFunction(()=>!sending);
 assert.equal(m.calls.length,4);assert.equal(m.calls[3].requestId,m.calls[0].requestId);
 console.log('PASS: single file at a time, live rows, local and analysis ETA, retry failed file only, retain request ID');
 }finally{await b.close();d.server.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
