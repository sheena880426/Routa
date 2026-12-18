const {chromium}=require('playwright'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
(async()=>{
 const {start}=await import('./local.mjs');
 const b=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined});
 const demo=await start({demo:true,port:0});
 try{
 const p=await b.newPage({viewport:{width:1350,height:1010}});
 p.setDefaultTimeout(6000);
 const errors=[];p.on('pageerror',e=>errors.push(e.message));
 const run=fn=>p.evaluate(fn);
 const ok=async id=>{p.once('dialog',d=>d.accept());await p.click(id);await p.waitForFunction(()=>!movingFiles)};
 const row=name=>p.locator('#file-rows tr').filter({hasText:name});
 await p.goto(demo.url);
 await run(async()=>{
   addFiles('json js gs html css py xml yaml yml log srt vtt'.split(' ').map(ext=>new File(['{"text":"會議紀錄"}'],'a.'+ext)));
   await readingQueue;
 });
 assert.equal(await run(()=>records.filter(r=>r.category==='會議紀錄'&&!r.risks.length).length),12);
 assert.equal(await p.locator('.risk-label,[data-group=risk],#pick-risk:visible,#review-count:visible').count(),0);
 await p.reload();
 await run(async()=>{
  addFiles([['手機講義.json','{"text":"帳號及密碼教學"}'],['金鑰.gs','const API_KEY = "TestTokenA42mock";'],['資料.json','{"phone":"0912-999-888"}'],['合約手機.gs','function foo(){}'],['財務.json','{"data":"銀行帳號：12345678"}'],['發票_合約.txt','x'],['資產.txt','員工薪資明細']].map(([n,v])=>new File([v],n)));await readingQueue;
 });
 assert.equal(await run(()=>records.filter(r=>r.high).length),1);
 assert.equal(await p.locator('.acknowledge').count(),2);
 await row('金鑰.gs').locator('.extract-open').click();
 assert.doesNotMatch(await p.innerText('#extract-dialog pre'),/TestTokenA42mock/);
 await p.click('#extract-dialog button');
 for(const name of ['手機講義.json','合約手機.gs']){
  assert.equal(await row(name).locator('.risk-label').count(),0);
  
  
 }
 assert.equal(await run(()=>chosen().length),0);
 assert.equal(await run(()=>records.filter(r=>r.file.choice).length),0);
 await p.check('#select-all');await p.click('#accept-rule');await p.check('#select-all');await p.click('#by-format');
 assert.deepEqual(await run(()=>records.filter(r=>r.file.choice).map(r=>r.category)),['資料檔','合約','資料檔','文件']);
 console.log('PASS 12 text formats, quiet clean state, keyword suppression, blocking, masking, original decisions');
 await p.reload();
 await run(async()=>{
  const d=await navigator.storage.getDirectory();
  window.write=async(dir,n,v)=>{const h=await dir.getFileHandle(n,{create:true});const w=await h.createWritable();await w.write(v);await w.close()};
  window.names=async dir=>{const a=[];for await(const n of dir.keys())a.push(n);return a.sort()};
  await d.getDirectoryHandle('合約',{create:true});
  for(const n of ['發票1.txt','發票2.txt','合約.txt','報價單.txt'])await write(d,n,'test');
  window.showDirectoryPicker=async()=>d;await selectFolder();await readingQueue;
 });
 await p.click('[data-group=rule]');await p.click('#scope-actions .primary');
 await p.getByLabel('選取 發票1.txt').check();await ok('#cancel-pending');
 assert.equal(await run(()=>records.filter(isMovable).length),3);
 await p.click('[data-group=rule]');await p.click('#scope-actions .primary');
 assert.equal(await run(()=>records.filter(isMovable).length),4);
 if(process.env.SHOT)await p.locator('.results').screenshot({path:'docs/b8.png'});
 await p.click('#move-files');await p.click('#start-move');await p.waitForFunction(()=>!movingFiles);
 assert.deepEqual(await run(()=>names(sourceFolder)),['發票','合約','報價單'].sort());
 await run(async()=>write(await sourceFolder.getDirectoryHandle('報價單'),'留存.txt','x'));
 await p.getByLabel('復原 發票1.txt').check();await ok('#undo-moves');
 assert.equal(await run(()=>records.filter(r=>r.file.moveResult?.moved).length),3);
 assert.deepEqual(await run(async()=>names(await sourceFolder.getDirectoryHandle('發票'))),['發票2.txt']);
 await p.click('[data-group=moved]');await ok('#undo-moves');
 assert.deepEqual(await run(()=>names(sourceFolder)),['發票1.txt','發票2.txt','合約.txt','報價單.txt','合約','報價單'].sort());
 assert.deepEqual(await run(async()=>names(await sourceFolder.getDirectoryHandle('報價單'))),['留存.txt']);
 console.log('PASS partial cancellation, direct folders, partial + all undo, protected existing and nonempty directories');
 await p.reload();
 const media=['mp4','mov','mp3','wav'].map(ext=>{
  const video=['mp4','mov'].includes(ext);
  const args=video?['-i','color=size=160x120:duration=1','-c:v','libx264','-movflags','frag_keyframe+empty_moov']:['-i','sine=duration=1'];
  return {name:'clip.'+ext,mimeType:video?'video/mp4':'audio/'+ext,buffer:execFileSync('ffmpeg',['-loglevel','error','-f','lavfi',...args,'-f',ext,'pipe:1'])};
 });
 await p.setInputFiles('#file-input',media);await run(()=>readingQueue);
 console.log(await run(()=>records.map(r=>[r.name,r.file.method])));
 assert.equal(await run(()=>records.filter(r=>r.file.media&&r.issue&&!r.risks.length&&!eligible(r,'format')).length),4);
 p.once('dialog',d=>d.accept());await row('clip.mp4').locator('.media-check').click();
 assert.equal(await run(()=>records.filter(r=>eligible(r,'format')).length),1);
 await p.reload();
 await run(async()=>{
  const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle('large',{create:true});
  const data=new Uint8Array(11*1048576+44),v=new DataView(data.buffer);
  const str=(pos,t)=>data.set(new TextEncoder().encode(t),pos);
  str(0,'RIFF');v.setUint32(4,data.length-8,true);str(8,'WAVEfmt ');v.setUint32(16,16,true);
  v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,44100,true);v.setUint32(28,88200,true);
  v.setUint16(32,2,true);v.setUint16(34,16,true);str(36,'data');v.setUint32(40,data.length-44,true);
  const put=async(d,n,x)=>{const h=await d.getFileHandle(n,{create:true}),w=await h.createWritable();await w.write(x);await w.close()};
  await put(dir,'music.wav',data);await put(dir,'發票.txt','original');
  await put(await dir.getDirectoryHandle('發票',{create:true}),'發票.txt','keep');
  window.showDirectoryPicker=async()=>dir;await selectFolder();await readingQueue;
 });
 p.once('dialog',d=>d.accept());await row('music.wav').locator('.media-check').click();
 await p.click('[data-group=rule]');await p.click('#scope-actions .primary');await p.click('[data-group=format]');await p.click('#scope-actions .primary');
 await p.click('#move-files');await p.click('#start-move');await p.waitForFunction(()=>!movingFiles);
 assert.deepEqual(await run(()=>records.filter(r=>r.file.moveResult?.moved).map(r=>r.name)),['music.wav']);
 assert.equal(await run(async()=>await (await (await (await sourceFolder.getDirectoryHandle('發票')).getFileHandle('發票.txt')).getFile()).text()),'keep');
 await p.click('[data-group=moved]');await ok('#undo-moves');
 assert.equal(await run(async()=>(await (await sourceFolder.getFileHandle('music.wav')).getFile()).size),11*1048576+44);
 console.log('PASS 11 MiB WAV local move + restore, duplicate target preserved');
 assert.deepEqual(errors,[]);
 assert.equal(demo.mock.calls.length,0);
 console.log('PASS media metadata, explicit individual review, no automatic AI');
 }finally{await b.close();demo.server.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
