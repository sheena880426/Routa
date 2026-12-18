// One live meter per stage. Counts include unsuccessful attempts.
function makeMeter(id,title){
  const panel=document.createElement('section');
  panel.className='meter';panel.id=id;panel.hidden=true;
  panel.innerHTML='<div class="meter-header"><strong></strong><span class="count"></span><span class="estimate"></span></div><progress></progress><div class="meter-footer"><span class="active-file"></span><span class="summary" role="status"></span></div>';
  document.querySelector('#meters').append(panel);
  const el=q=>panel.querySelector(q);
  const bar=el('progress');
  let started,total=0,done=0,failed=0,skipped=0,timer;
  function draw(){
    const seconds=(performance.now()-started)/1000;
    const left=total-done;
    const pct=left?Math.floor(done/total*100):100;
    bar.max=total;bar.value=done;
    el('.count').textContent=done+' / '+total+' 份';
    const duration=s=>s<1?'不到 1 秒':s<60?Math.ceil(s)+' 秒':Math.floor(Math.ceil(s)/60)+' 分 '+Math.ceil(s)%60+' 秒';
    el('.estimate').textContent=!left?'':!done?'正在估算剩餘時間…':'預估剩餘 '+duration(seconds/done*left);
    el('.summary').textContent='成功 '+(done-failed-skipped)+'　失敗 '+failed+(skipped?'　略過 '+skipped:'');
    panel.classList.toggle('warning',failed>0);
    const ring=document.getElementById('ring');
    ring.style.setProperty('--pct',pct+'%');ring.textContent=left?pct+'%':failed||skipped?'!':'✓';
    document.getElementById('idle').hidden=true;
    for(const meter of document.querySelectorAll('.meter'))meter.hidden=meter!==panel;
    if(!left){
      clearInterval(timer);
      el('strong').textContent=(id==='read-progress'?'讀取':bar.getAttribute('aria-label'))+(failed||skipped?'結束':'完成');
      el('.active-file').textContent=failed?'處理結束，請檢查失敗項目':skipped?'已結束，部分檔案無法擷取內文':'處理完成';
    }
  }
  return {
    reset(){ clearInterval(timer);panel.hidden=true;done=total=0; },
    begin(n,label=title){
      if(!n)return;
      if(total===done){
        total=done=failed=skipped=0;started=performance.now();
        panel.hidden=false;el('strong').textContent=label;bar.setAttribute('aria-label',label);
        el('.active-file').textContent='準備中';
        timer=setInterval(draw,1000);
      }
      total+=n;draw();
    },
    active(text){el('.active-file').textContent=text},
    finish(outcome){done++;if(outcome==='error')failed++;if(outcome==='skip')skipped++;draw()}
  };
}
const localMeter=makeMeter('read-progress','本機讀取');
let lastPaint=0;
async function allowPaint(){
  if(performance.now()-lastPaint>45){
    await new Promise(resolve=>setTimeout(resolve,0));
    lastPaint=performance.now();
  }
}
function readActions(cell,f){
  if(!['error','locked'].includes(f.status)||f.moveResult?.moved)return;
  const button=document.createElement('button');
  button.className='read-again';button.textContent='重試讀取';
  button.disabled=!!remainingFiles||movingFiles||pickingFolder||(f.method==='超過 10 MiB') /* secure-busy */;
  button.onclick=()=>{
    if(remainingFiles||movingFiles||pickingFolder||!importedFiles.includes(f)||f.status==='reading' /* secure-busy */)return;
    enqueueReads([{entry:f,file:f.source,extension:fileNameParts(displayName(f.name)).extension,retry:true}]);
  };
  cell.append(button);
}
// Keep imports in the original sequential queue, including additional drops.
function enqueueReads(batch){
  if(!batch.length){renderResults();return}
  localMeter.begin(batch.length,batch[0].retry?'重試讀取':'本機讀取');
  for(const {entry,supported} of batch){
    if(supported!==false)Object.assign(entry,{riskCache:null,mediaChecked:false,acknowledged:false,reviewedHigh:false,rawText:"",media:false,choice:null,status:'reading',content:'',preview:'',method:''});
  }
  remainingFiles+=batch.length;
  renderResults();
  readingQueue=readingQueue.then(async()=>{
    for(const {file,entry,extension,retry,supported} of batch){
      localMeter.active((imageFormats.has(extension)?'圖片辨識 · ':'讀取中 · ')+displayName(file.name));
      try{
        if(retry&&entry.handle){
          const latest=await entry.handle.getFile();
          if(!sameRevision(latest,entry))throw Error('來源已變更，請重新選檔');
          entry.source=latest;
        }
        if(supported!==false)await readContent(entry.source,entry,extension);
      }catch(e){entry.status='error';entry.method='請確認來源或重新選檔'}
      remainingFiles--;
      localMeter.finish(entry.status==='ready'?'ok':['unsupported','empty'].includes(entry.status)?'skip':'error');
      updateRow(entry);
      if(remainingFiles)await allowPaint();
    }
    renderResults();
    notice.textContent=remainingFiles?'尚有 '+remainingFiles+' 份待處理':'讀取完成，分類結果已更新';
  });
}
