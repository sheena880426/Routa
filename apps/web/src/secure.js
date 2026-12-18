// Per-import state. A duplicate selection must never bypass protection during this session.
const lockedNames = new Map();
const protectedFile = f => lockedNames.has(f.name.toLowerCase());
const analyzeButton = document.querySelector('#analyze');

const labels=Object.fromEntries(['CONTRACT','INVOICE','MEETING','OTHER'].map(k=>[k,standards[k][0]]));
let sending = false;
const jobMeter=makeMeter('job-progress','AI 分析');
function line(cell, value, style='') {
  const div = document.createElement('div');
  div.className = style;
  div.textContent = value;
  cell.append(div);
}
// Snapshot both the original classification and the manual choice before locking.
function protectionRequired(f, choice) {
  const original=classify(f);
  const permitsMeeting=code=>['PENDING','MEETING'].includes(code);
  return !permitsMeeting(codeFor(original.category)) || !permitsMeeting(choice.webCategory) ||
    (choice.webLabel && !permitsMeeting(codeFor(choice.webLabel))) ||
    (f.riskCache??scanRisk(f)).length>0 || f.status!=='ready' || !!f.media || !!original.conflict;
}
function secureRow(row,r) {
  const {file:f,base:{category,reason}}=r;
  const j=f.job,a=j?.answer;
  const ai=row.cells[4];
  if (a) {
    line(ai,standards[a.suggestedCategory||a.category][0],'strong');
    line(ai,a.reason,'sub');
    const expected=standards[j.webCategory][1];
    if(expected&&expected!==a.category)line(ai,'分類不同，請優先複核','warn');
    else if(f.status!=='ready'||f.media||a.sensitivity==='未知'||j.webCategory==='OTHER'||(!expected&&a.category==='OTHER'))line(ai,'請優先複核','warn');
    line(ai,a.sensitivity + (a.needEncrypt ? ' · 須加密' : ' · 未要求加密'), a.needEncrypt ? 'warn':'sub');
  }
  const state = row.cells[5];
  if (j?.fileId) line(state,'ID ' + j.fileId,'sub');
  if (j?.next) {
    const action = document.createElement('button');
    action.className='secondary';
    action.disabled = !!remainingFiles || sending || movingFiles || pickingFolder;
    action.textContent = j.error ? '重試' + (j.next==='review'?'送審':'分析') : '送出安全審核';
    action.onclick = () => runJobs([f],j.next);
    row.cells[6].append(action);
  }
  localButtons(row.cells[6],f);
  if(j)row.cells[6].classList.add('ai-ops');
}
const messages = {
  400:'請檢查欄位',401:'請重新登入',403:'沒有權限',404:'查無案件',409:'資料衝突，請核對案件',
  410:'暫存過期，請重選檔案分析',413:'超過 10 MiB',415:'地端不支援此格式，請選文字、PDF、Office 新格式或圖片',500:'請先核對案件',503:'服務暫時無法使用'
};
const fault = (message,retry=false) => Object.assign(new Error(message),{retry,known:true});
const nonempty = s => typeof s === 'string' && s.trim().length > 0;
async function post(kind,body) {
  const headers = {'X-Routa-Client':'secure-web'};
  if (kind!=='analyze') headers['Content-Type']='application/json';
  let response, data;
  try {
    response = await fetch('/api/'+kind,{method:'POST',headers,body,mode:'same-origin',credentials:'same-origin',
      redirect:'error',cache:'no-store',signal:AbortSignal.timeout(kind==='analyze'?420000:30000)});
    if (!/^application\/json\b/i.test(response.headers.get('content-type')||'')) throw fault('回應格式異常，請核對案件');
    data = await response.json();
  } catch (e) {
    if (e.known) throw e;
    if (e instanceof SyntaxError) throw fault('無效 JSON，請核對案件');
    throw fault('連線失敗或逾時，結果未確認',true);
  }
  if (response.status !== 200) {
    const code = data?.code;
    const retry = data?.retryable === true && (response.status===503 || (response.status===409 && code==='IN_PROGRESS'));
    const hint = new Map([['IN_PROGRESS','分析中，稍後重試'],['CASE_CLOSED','案件已結案'],['FILE_CHANGED','文件變動，請重選分析']]);
    throw fault(response.status+' · '+(hint.get(code)||messages[response.status]||'請核對案件'),retry);
  }
  return data;
}
async function processOne(f,kind) {
  const j = f.job;
  f.aiChecked=false;
  j.next = null;
  j.error = false;
  j.state = kind==='review' ? '送審中' : '分析中';
  updateRow(f);
  try {
    if (f.size > 10485760) throw fault('413 · 超過 10 MiB');
    const current = f.handle ? await f.handle.getFile() : f.source;
    if (!sameRevision(current,f)) throw fault('文件已變動，請重選分析');
    const hash = await crypto.subtle.digest('SHA-256',await current.arrayBuffer());
    const fingerprint = Array.from(new Uint8Array(hash)).join(',');
    if (j.hash && fingerprint!==j.hash) throw fault('文件已變動，請重選分析');
    j.hash = fingerprint;
    if (kind==='review') {
      const result = await post(kind,JSON.stringify({fileId:j.fileId}));
      if (result?.fileId!==j.fileId || result?.status!=='pending_review') throw fault('送審結果未確認，請核對案件');
      j.state='待審核';
    } else {
      const form = new FormData();
      form.append('file',current,f.name);
      form.append('requestId',j.requestId);
      form.append('webCategory',j.webCategory);
      form.append('protectionRequired',String(j.protectionRequired));
      const a = await post(kind,form);
      if (a?.requestId!==j.requestId || !nonempty(a.fileId) || !nonempty(a.reason) ||
          (a.suggestedCategory!==undefined && (typeof a.suggestedCategory!=='string'||!Object.hasOwn(standards,a.suggestedCategory)||
           standards[a.suggestedCategory][1]!==a.category)) ||
          typeof a.category!=='string' || !Object.hasOwn(labels,a.category) ||
          !['內部','機密','未知'].includes(a.sensitivity) || typeof a.needEncrypt!=='boolean' ||
          (!a.needEncrypt && (a.category!=='MEETING' || a.sensitivity!=='內部' ||
           j.protectionRequired || protectionRequired(f,j))) ||
          importedFiles.some(other => other!==f && other.job?.fileId===a.fileId)) throw fault('回應或保護設定異常，已阻擋送審');
      Object.assign(j,{answer:a,fileId:a.fileId,state:'待送審',next:'review'});
    }
  } catch(e) {
    j.error=true;
    j.state=e.known ? e.message : '無法核對來源，請重新選檔';
    j.next=e.retry ? kind : null;
  }
}
async function runJobs(files,kind) {
  if (remainingFiles || !kind || sending || movingFiles || pickingFolder || !files.length) return;
  files=files.filter(f=>importedFiles.includes(f)&&!f.moveResult?.moved&&(kind==='analyze'?!f.job||f.job.next===kind:f.job?.next===kind));
  if(!files.length)return;
  batchMsg.textContent='';
  sending=true;
  jobMeter.begin(files.length,(files[0].job?.error?'重試':'')+(kind==='review'?'送審':'AI 分析'));
  try {
    // Snapshot every manual choice before locking any same-name file.
    const snapshots=new Map(files.map(f=>{
      const choice=submission(f);
      return [f,{...choice,protectionRequired:protectionRequired(f,choice)}];
    }));
    for (const f of files) {
      if (!f.job) {
        f.checked=false;
        for(const other of importedFiles)if(other.name.toLowerCase()===f.name.toLowerCase())other.choice=null;
        const lockKey=f.name.toLowerCase();
        lockedNames.set(lockKey,(lockedNames.get(lockKey)||0)+1);
        f.job={state:'排隊中',requestId:crypto.randomUUID(),...snapshots.get(f),next:'analyze'};
      }
    }
    renderResults();
    for (const f of files){
      jobMeter.active((kind==='review'?'送審中 · ':'分析中 · ')+displayName(f.name));
      await processOne(f,kind);
      jobMeter.finish(f.job.error?'error':'ok');
      updateRow(f);
      await allowPaint();
    }
  } finally { sending=false; renderResults(); }
}
analyzeButton.onclick = () => askAI(chosen());
