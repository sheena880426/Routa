// Only a completed folder checkpoint from this tab can be reopened. No file
// contents, OCR, model explanations, credentials or automatic network replay.
const recoveryKey='routa.work.v1',workTTL=24*3600000;
const workBar=document.createElement('div');
workBar.id='work-status';workBar.role='status';
document.querySelector('#batch-message').before(workBar);
let workDb,workEpoch=0,recovering=false,workActive=false,savePending=false;
function workStore(){
  if(!workDb)workDb=new Promise((resolve,reject)=>{
    const request=indexedDB.open('routa-local-work',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('checkpoints');
    request.onerror=()=>reject(request.error);
    request.onsuccess=()=>resolve(request.result);
  });
  return workDb;
}
async function transactWork(fn){
  const db=await workStore();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('checkpoints','readwrite');
    const request=fn(tx.objectStore('checkpoints'));
    tx.oncomplete=()=>resolve(request?.result);
    tx.onabort=()=>reject(tx.error);
  });
}
function forgetWork(){
  const key=sessionStorage.getItem(recoveryKey);
  sessionStorage.removeItem(recoveryKey);
  if(key)void transactWork(store=>store.delete(key)).catch(()=>{});
}
function warnLeaving(event){
  event.preventDefault();event.returnValue=true;
}
function warnIfNeeded(){
  const warn=recovering||sending||movingFiles||remainingFiles||savePending||importedFiles.some(f=>
    f.choice||f.moveResult?.moved||f.checked||f.aiChecked||f.undoChecked||f.job?.next||f.job?.retryLocal);
  window[warn?'addEventListener':'removeEventListener']('beforeunload',warnLeaving);
}
function workMessage(msg){workBar.textContent=msg}
const workHashes=new WeakMap();
function workHash(file){
  if(!workHashes.has(file))workHashes.set(file,fingerprint(file).catch(e=>{workHashes.delete(file);throw e}));
  return workHashes.get(file);
}
function savedJob(j){
  if(!j)return;
  const {fileId,requestId,state,next,error,hash,webLabel,webCategory,protectionRequired,answer,retryLocal}=j;
  const saved={fileId,requestId,state,next,error,hash,webLabel,webCategory,protectionRequired};
  if(answer){
    const {category,suggestedCategory,needEncrypt,sensitivity}=answer;
    saved.answer={category,suggestedCategory,needEncrypt,sensitivity,reason:'已恢復分類，請預覽原件核對'};
  }
  if(retryLocal)saved.retryLocal={folder:retryLocal.folder,code:retryLocal.code,high:retryLocal.high};
  return saved;
}
async function saveWork(){
  warnIfNeeded();
  if(recovering||pickingFolder)return;
  if(!importedFiles.length&&!workActive)return;
  const epoch=++workEpoch;
  savePending=false;
  try{
    // Invalidate old decisions before starting a new operation. An interrupted
    // request must not turn into a fresh submit or an obsolete undo on reload.
    forgetWork();
    workActive=!!importedFiles.length;
    if(!workActive){workMessage('');return}
    if(!sourceFolder||importedFiles.some(f=>!f.handle)){
      workMessage('選檔或拖曳僅限本頁。用「選擇資料夾」可保存進度。');return;
    }
    if(stageBusy()){workMessage('處理中，請勿重新整理');return}
    savePending=true;warnIfNeeded();workMessage('正在保存本次工作…');
    const folder=sourceFolder,files=[];
    for(const f of importedFiles){
      const {name,choice,manualCategory,manualStandard,aiDigest,reviewedHigh,moveResult:m}=f;
      const moved=m?.moved?{category:m.classification.category,signature:m.undo.signature,
        folder:m.undo.categoryFolder,owned:createdFolders.has(m.classification.category)}:null;
      const signature=moved?.signature||await workHash(f.source);
      if(epoch!==workEpoch)return;
      files.push({name,signature,moved,choice,manualCategory,manualStandard,aiDigest,
        reviewedHigh,base:classify(f).category,status:f.status,
        job:savedJob(f.job),failed:!!m&&!m.moved&&!m.restored});
    }
    const key=crypto.randomUUID();
    await transactWork(s=>s.put({folder,files,until:Date.now()+workTTL},key));
    if(epoch!==workEpoch){await transactWork(s=>s.delete(key));return}
    sessionStorage.setItem(recoveryKey,key);
    workMessage('進度已保存 · 本分頁重新整理後可恢復（24 小時內）');
  }catch{
    if(epoch===workEpoch)workMessage('進度未保存，請勿重新整理。請確認瀏覽器儲存權限及檔案狀態。');
  }finally{
    if(epoch===workEpoch){savePending=false;warnIfNeeded()}
  }
}
async function resumeWork(snapshot){
  if(recovering||stageBusy()||importedFiles.length)return;
  recovering=true;pickingFolder=true;renderResults();
  const {folder,files}=snapshot;
  try{
    const selected=await window.showDirectoryPicker({mode:'read'});
    if(!await selected.isSameEntry(folder))throw Error();
    if(await selected.queryPermission({mode:'read'})!=='granted'||snapshot.until<Date.now())throw Error();
    const originals=[],handles=new Map(),moves=new Map();
    for(const item of files){
      const {name,moved,signature}=item;
      let dir=selected;
      if(moved){
        if(!validFolderName(moved.category))throw Error();
        dir=await selected.getDirectoryHandle(moved.category);
        if(!await dir.isSameEntry(moved.folder))throw Error();
        try{await selected.getFileHandle(name);throw Error()}catch(e){if(e.name!=='NotFoundError')throw e}
        moves.set(name,dir);
      }
      const h=await dir.getFileHandle(name),file=await h.getFile();
      if(await workHash(file)!==signature)throw Error();
      originals.push(file);handles.set(name,h);
    }
    // Re-read the originals with the regular parsers and risk rules. Never
    // restore a checkbox, implicitly approve a warning or write during restore.
    sourceFolder=selected;createdFolders.clear();lockedNames.clear();
    pickingFolder=false;
    addFiles(originals,handles);
    pickingFolder=true;
    await readingQueue;
    let skipped=0;
    for(let i=0;i<files.length;i++){
      const f=importedFiles[i],item=files[i],{job,moved}=item;
      if(moved){
        const categoryFolder=moves.get(f.name),category=moved.category;
        if(moved.owned)createdFolders.set(category,categoryFolder);
        f.moveResult={moved:true,classification:{category,extension:fileNameParts(f.name).extension,
          reason:'已恢復搬移紀錄',ruleSource:'manual'},message:'已移動：'+selected.name+'/'+category+'/'+f.name,
          undo:{categoryFolder,signature:moved.signature}};
      }else if(job){
        f.job=job;
        const key=f.name.toLowerCase();
        lockedNames.set(key,(lockedNames.get(key)||0)+1);
        if(job.retryLocal)job.retryLocal.risks=scanRisk(f);
      }else if(item.failed){
        f.moveResult={message:'上次搬移未完成，請檢查來源及目的地'};
      }else if(item.choice){
        if(f.status!==item.status||classify(f).category!==item.base||resultFor(f).issue||scanRisk(f).length){
          skipped++;continue;
        }
        f.manualCategory=item.manualCategory;f.manualStandard=item.manualStandard;
        f.choice=item.choice;f.aiDigest=item.aiDigest;f.reviewedHigh=!!item.reviewedHigh;
        if(!isMovable(resultFor(f))){f.choice=null;skipped++}
      }
    }
    workActive=true;
    directoryStatus.textContent='已恢復 '+files.length+' 份。案件為上次狀態，送審後請至審核台確認。'+
      (skipped?'另有 '+skipped+' 份需重新複核分類。':'');
  }catch{
    if(importedFiles.length){importedFiles.length=0;sourceFolder=null;createdFolders.clear();lockedNames.clear()}
    directoryStatus.textContent='尚未恢復。請確認原資料夾、讀取權限及檔案內容，來源或搬移目的地變動時會停止。';
  }finally{
    recovering=false;pickingFolder=false;renderResults();
  }
}
async function offerWork(){
  try{
    const key=sessionStorage.getItem(recoveryKey);
    const snapshot=await transactWork(store=>{
      const cursor=store.openCursor();
      cursor.onsuccess=()=>{const c=cursor.result;if(c){if(c.value.until<=Date.now())c.delete();c.continue()}};
      return key?store.get(key):null;
    });
    if(!key||!snapshot||snapshot.until<=Date.now()||workEpoch||importedFiles.length)return;
    workMessage('找到上次工作。請重選原資料夾，驗證後才會載入。');
    const resume=action(workBar,'恢復上次工作',()=>resumeWork(snapshot),'primary');
    resume.id='resume-work';
    action(workBar,'捨棄紀錄',()=>{
      if(!recovering&&!stageBusy()&&confirm('捨棄本分頁進度與復原紀錄？不會變更檔案或撤銷案件。')){
        forgetWork();workMessage('');directoryStatus.textContent='';
      }
    },'link');
  }catch{if(!workActive)workMessage('此瀏覽器無法使用本機進度保存。')}
}
window.addEventListener('DOMContentLoaded',offerWork,{once:true});
