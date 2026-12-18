// Stage one is a suggestion. Stage two requires an explicit user choice.
const allBox=document.querySelector('#select-all');
const batchMsg=document.querySelector('#batch-message');
const canChoose=f=>!f.job&&(!f.moveResult||f.moveResult.restored);
const stageBusy=()=>movingFiles||pickingFolder||!!remainingFiles /* secure-busy */;
const chosen=()=>importedFiles.filter(f=>canChoose(f)&&f.checked);
const choiceName={rule:'已接受規則',format:'依副檔名整理',manual:'手動分類'};
function resultFor(file){
  const base=classify(file);
  const format=base.unmatched?(base.formatHint||categoryByExtension.get(base.extension)||''):'';
  const alerts=file.status==='reading'||file.acknowledged===base.category?[]:(file.riskCache??=scanRisk(file));
  const high=alerts.some(a=>a.hard),risks=alerts.map(a=>a.label);
  const issue=file.status!=='ready'?readStatus[file.status]:base.conflict?'分類衝突':file.media&&!file.mediaChecked?'影音內容未檢查':'';
  let final=base;
  if(!issue&&!risks.length&&!protectedFile(file)){
    if(file.choice==='format'&&format)final={extension:base.extension,category:format,reason:'依副檔名 .'+base.extension+' 整理',ruleSource:'manual-format'};
    if(file.choice==='manual'&&file.manualCategory)final={extension:base.extension,category:file.manualCategory,reason:'使用者手動指定',ruleSource:'manual'};
  }
  return {file,name:file.name,status:file.status,...(file.moveResult?.classification??final),base,format,risks,alerts,high,issue};
}
function eligible(r,mode){
  if(!canChoose(r.file)||protectedFile(r.file)||r.risks.length||r.issue||r.file.status!=='ready')return false;
  if(mode==='manual')return true;
  if(mode==='format')return r.base.unmatched===true&&!!r.format;
  return mode==='rule'&&r.base.category!==pending&&['custom','builtin'].includes(r.base.ruleSource);
}
function selectionCell(row,f){
  const box=document.createElement('input');
  box.type='checkbox';box.checked=!!f.checked;
  if(typeof readyAI==='function'&&readyAI(f)){
    box.checked=!!f.aiChecked;box.disabled=stageBusy();
    box.setAttribute('aria-label','選取 AI 結果 '+displayName(f.name));
    box.onchange=()=>{f.aiChecked=box.checked;refreshBatch()};
    row.insertCell().append(box);return;
  }
  if(f.moveResult?.moved){
    box.checked=!!f.undoChecked;box.disabled=stageBusy()||protectedFile(f);
    box.setAttribute('aria-label','復原 '+displayName(f.name));
    box.onchange=()=>{f.undoChecked=box.checked;refreshBatch()};
    row.insertCell().append(box);return;
  }
  box.setAttribute('aria-label','選取 '+displayName(f.name));
  box.disabled=!canChoose(f)||stageBusy();
  box.onchange=()=>{f.checked=box.checked;refreshBatch()};
  row.insertCell().append(box);
}
function markRisk(cell,r){
  if(!r.risks.length)return;
  const detail=add(cell,'details','','risk-label'+(r.high?' high':''));
  const summary=add(detail,'summary',r.high?'高風險':'中風險');
  summary.title='查看觸發原因';
  detail.open=!!r.file.expanded;
  detail.ontoggle=()=>{if(detail.isConnected)r.file.expanded=detail.open};
  for(const a of r.alerts){
    const item=document.createElement('div');
    item.textContent=a.where+' · '+a.label;detail.append(item);
  }
  if(r.status==="ready"&&!r.base.conflict&&canChoose(r.file)&&!protectedFile(r.file)){
    const ok=document.createElement('button');
    ok.type='button';ok.className='secondary acknowledge';
    ok.textContent=r.high?'人工確認後繼續分類':'確認已核對';
    const locked=()=>movingFiles||pickingFolder /* secure-busy */;
    ok.disabled=locked();
    ok.onclick=()=>{
      const now=resultFor(r.file);
      if(locked()||!canChoose(r.file)||protectedFile(r.file)||now.base.conflict||now.status!=='ready'||!now.risks.length)return;
      if(now.high&&!confirm('「'+displayName(r.name)+'」涉及 '+now.risks.join('、')+'。\n請核對原檔及存放權限。確認已人工複核，允許這一份繼續分類？此操作不會加密或搬移。'))return;
      r.file.reviewedHigh=now.high;
      r.file.acknowledged=now.base.category;r.file.choice=null;r.file.checked=false;
      const next=resultFor(r.file);
      batchMsg.textContent='已確認 1 份，尚未搬移。'+(next.format?'可依副檔名整理為「'+next.format+'」。':next.base.unmatched?'請選擇處理方式。':'可接受規則分類「'+next.category+'」。');
      renderResults();
    };
    detail.append(ok);
  }

}
function decide(mode,subset=null){
  if(stageBusy())return;
  let accepted=0,blocked=0;
  for(const r of subset||records){
    const f=r.file;
    if((!subset&&!f.checked)||!canChoose(f))continue;
    f.checked=false;
    if(eligible(r,mode)){f.manualCategory=null;f.choice=mode;accepted++}
    else {blocked++}
  }
  batchMsg.textContent=choiceName[mode]+' '+accepted+' 份。'+(blocked?'另有 '+blocked+' 份不適用，維持原先選擇。':'')+'尚未搬移。';
  renderResults();
}
document.querySelector('#accept-rule').onclick=()=>decide('rule');
document.querySelector('#by-format').onclick=()=>decide('format');

function pendingTargets(){
  const selected=chosen().length;
  return records.filter(({file:f})=>canChoose(f)&&(!selected||f.checked)&&['rule','format','manual'].includes(f.choice));
}
function undoTargets(){
  const moved=records.filter(r=>r.file.moveResult?.moved&&!protectedFile(r.file));
  return moved.some(r=>r.file.undoChecked)?moved.filter(r=>r.file.undoChecked):moved;
}
document.querySelector('#cancel-pending').onclick=()=>{
  const list=pendingTargets();
  if(stageBusy()||!list.length||!confirm('取消 '+list.length+' 份待搬移決定？檔案會留在原位。'))return;
  for(const {file} of list){file.choice=null;file.manualCategory=null;file.checked=false}
  batchMsg.textContent='已取消 '+list.length+' 份待搬移決定。';
  renderResults();
};
