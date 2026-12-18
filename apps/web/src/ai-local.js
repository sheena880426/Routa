// A proposal never moves a file. After server cleanup the existing queue
// still requires a separate, explicit filesystem confirmation.
function readyAI(f){
  return f.job?.next==='review' && !!f.job.answer && !f.job.error;
}
function localBlock(f){
  if(!sourceFolder||!f.handle)return '請用「選擇資料夾」載入以搬移';
  if(resultFor(f).issue)return '請先處理讀取異常或分類衝突';
  if(lockedNames.get(f.name.toLowerCase())!==1)return '同名案件尚未結束';
  return '';
}
function proposal(f){
  const {answer:a}=f.job,code=a.suggestedCategory||a.category;
  const risks=scanRisk(f);
  return {f,job:f.job,code,folder:code==='OTHER'?'':standards[code][0],
    risks, high:a.needEncrypt||risks.some(x=>x.hard)};
}
function localButtons(ops,f){
  if(readyAI(f)){
    const why=localBlock(f);
    const adopt=action(ops,'採用 AI 分類',()=>planLocal([f]),'link adopt-ai',stageBusy()||!!why);
    if(why)adopt.title=why;
    action(ops,'取消本次結果',()=>{
      if(!stageBusy() && readyAI(f) && confirm('取消「'+displayName(f.name)+'」的本次結果？將結束未送審案件並清除地端暫存副本。原件不會移動。'))
        void finishLocal([{f,job:f.job}]);
    },'link cancel-ai',stageBusy());
  }else if(f.job?.retryLocal){
    action(ops,'重試清理',()=>finishLocal([{f,job:f.job,...f.job.retryLocal}]),'link retry-clean',stageBusy());
  }
}
function planLocal(files){
  if(stageBusy())return;
  const plans=files.filter(f=>readyAI(f)&&!localBlock(f)).map(proposal);
  if(!plans.length)return;
  const dlg=add(document.body,'dialog','','ai-plan');
  dlg.id='ai-plan'; dlg.onclose=()=>dlg.remove();
  add(dlg,'h2','採用 AI 分類 · '+plans.length+' 份');
  add(dlg,'p','確認後將結束未送審案件、清除地端副本並加入待搬移。仍需按「確認搬移」才會移動原件。本機整理不會加密。','muted');
  const list=add(dlg,'div','','plan-list');
  for(const item of plans){
    const {f,job,code,risks,high}=item;
    const box=add(list,'section');
    add(box,'strong',displayName(f.name));
    action(box,'預覽文件',()=>showExtract(f),'preview-file');
    add(box,'p',standards[code][0]+' · '+job.answer.reason);
    const field=add(box,'label','目的資料夾 ');
    const input=add(field,'input','');
    input.value=item.folder;input.maxLength=120;input.placeholder='請自行填寫分類';
    const preview=add(box,'small','');
    input.oninput=()=>{item.folder=input.value.trim();preview.textContent='預覽　'+sourceFolder.name+' / '+(item.folder||'…')+' / '+f.name};
    input.oninput();item.field=input;
    if(risks.length||high){
      const label=add(box,'label','','warn');
      item.ack=add(label,'input','');item.ack.type='checkbox';
      label.append(' 已核對原件及存放權限 · '+(risks.map(r=>r.label).join('、')||'歸檔須加密'));
    }
  }
  const msg=add(dlg,'p','','warn');msg.role='alert';
  const buttons=add(dlg,'div','','result-actions');
  action(buttons,'返回',()=>dlg.close());
  if(plans.length===1)action(buttons,'改為送審',()=>{dlg.close();void runJobs([plans[0].f],'review')},'secondary');
  action(buttons,'確認加入待搬移',()=>{
    for(const p of plans){
      if(!p.folder||p.folder===pending||!validFolderName(p.folder)){
        msg.textContent='請輸入有效的資料夾名稱。';p.field.focus();return;
      }
      if(p.ack&&!p.ack.checked){msg.textContent='請逐筆確認安全提醒。';p.ack.focus();return}
    }
    if(plans.some(p=>p.high)&&!confirm('包含需保護的文件。已逐筆複核並同意以原始格式整理？本機原件不會加密。'))return;
    dlg.close();
    void finishLocal(plans.map(({f,job,folder,code,risks,high})=>({f,job,folder,code,risks,high})));
  },'primary');
  dlg.showModal();
}
async function unchangedAI(f,j){
  const current=f.handle?await f.handle.getFile():f.source;
  if(!sameRevision(current,f))return false;
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',await current.arrayBuffer()));
  return digest.join(',')===j.hash;
}
async function releaseAnalysis(plan){
  const {f,job:j,folder}=plan;
  if(f.job!==j||!importedFiles.includes(f)||(!readyAI(f)&&!j.retryLocal))return false;
  f.aiChecked=false;
  if(folder && !j.retryLocal){
    let unchanged=false;
    try{unchanged=!localBlock(f)&&await unchangedAI(f,j)}catch{}
    if(!unchanged){j.state='來源變動，請取消本次結果並重選';return false}
  }
  const {code,risks,high}=plan;
  j.next=null;j.retryLocal={folder,code,risks,high};j.state='清理暫存中';j.error=false;updateRow(f);
  try{
    const r=await post('cancel-analysis',JSON.stringify({fileId:j.fileId}));
    if(r.fileId!==j.fileId||r.status!=='cancelled'||r.cleaned!==true)throw fault('未確認清理結果');
  }catch(e){
    j.error=true;j.state=e.known?e.message:'清理結果未確認';
    if(e.known&&e.message.startsWith('409')){j.retryLocal=null;j.state='案件狀態已變更，請至審核台確認'}
    return false;
  }
  j.retryLocal=null;
  let safe=false;
  try{
    safe=await unchangedAI(f,j) && (!folder || (!localBlock(f)&&JSON.stringify(scanRisk(f))===JSON.stringify(plan.risks)));
  }catch{}
  const key=f.name.toLowerCase(),count=lockedNames.get(key);
  if(count===1)lockedNames.delete(key);else lockedNames.set(key,count-1);
  f.choice=f.manualCategory=f.manualStandard=f.acknowledged=null;
  f.reviewedHigh=f.checked=false;
  if(!safe){
    f.job={state:'案件已結束，來源變動或不可讀，請重選資料夾',error:true};
    return false;
  }
  f.job=null;
  if(folder){
    f.acknowledged=classify(f).category;f.reviewedHigh=plan.high;
    f.manualCategory=folder;f.manualStandard=codeFor(folder);
    f.choice='manual';f.aiDigest=j.hash;
  }
  return true;
}
async function finishLocal(plans){
  if(stageBusy())return;
  sending=true;
  let count=0;
  try{
    renderResults();
    for(const p of plans)if(await releaseAnalysis(p))count++;
  }finally{
    sending=false;
    batchMsg.textContent=(plans[0].folder?'加入待搬移 ':'取消結果 ')+count+' 份。'+(count<plans.length?'另有 '+(plans.length-count)+' 份未完成，請查看原列。':'')+'原件尚未移動。';
    renderResults();
  }
}

// Keep analyzed files out of the ordinary move and analysis selections.
function refreshAI(busy){
  let bar=el('ai-actions');
  if(!bar){
    bar=document.createElement('div');bar.id='ai-actions';el('decisions').before(bar);
  }
  bar.replaceChildren();
  const ready=filtered.map(r=>r.file).filter(readyAI);
  bar.hidden=!ready.length;
  if(!ready.length)return;
  const picked=ready.filter(f=>f.aiChecked),n=picked.length;
  const complete=n===ready.length;
  action(bar,complete?'取消勾選 AI 結果':'全選待送審 ('+ready.length+')',()=>{
    for(const f of ready)f.aiChecked=!complete;
    paintTable();
  },'link',busy);
  add(bar,'strong','已選 AI 結果 '+n+' 份');
  const blocked=picked.filter(localBlock).length;
  action(bar,'批次採用 AI 分類',()=>planLocal(picked),'secondary',busy||!n||!!blocked);
  action(bar,'批次送審',()=>planReview(picked),'primary',busy||!n);
  if(blocked)add(bar,'small',blocked+' 份無法搬移，請取消勾選或查看該列採用按鈕提示。','warn');
}
function planReview(files){
  if(stageBusy()||!files.length||!files.every(readyAI))return;
  const dlg=add(document.body,'dialog','','ai-plan');
  dlg.id='ai-review';dlg.onclose=()=>dlg.remove();
  add(dlg,'h2','批次送審 · '+files.length+' 份');
  add(dlg,'p','逐件送交審核人員預覽及決定。送審後無法改為本機整理，原件不會移動。','muted');
  const list=add(dlg,'div','','plan-list');
  for(const f of files){
    const a=f.job.answer,box=add(list,'section');
    add(box,'strong',displayName(f.name));
    action(box,'預覽文件',()=>showExtract(f),'preview-file');
    add(box,'p',[standards[a.suggestedCategory||a.category][0],a.sensitivity,a.needEncrypt?'須加密':'未要求加密'].join(' · '),a.needEncrypt?'warn':'');
  }
  const footer=add(dlg,'div','','result-actions');
  action(footer,'返回',()=>dlg.close());
  action(footer,'確認送審',async()=>{
    dlg.close();
    if(stageBusy()||!files.every(readyAI))return;
    await runJobs(files,'review');
    const sent=files.filter(f=>f.job?.state==='待審核').length;
    batchMsg.textContent='送審成功 '+sent+' 份。'+(sent===files.length?'':'另有 '+(files.length-sent)+' 份未確認，請查看原列，僅重試失敗案件。');
  },'primary');
  dlg.showModal();
}
