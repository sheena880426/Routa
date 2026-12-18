const el=id=>document.getElementById(id);
function add(parent,tag,text,cls=''){
  const child=document.createElement(tag);
  child.className=cls;child.textContent=text;parent.append(child);return child;
}
function action(parent,label,fn,cls='link',disabled=false){
  const b=add(parent,'button',label,cls);b.type='button';b.disabled=disabled;b.onclick=fn;return b;
}
// One pass, literal + signs, malformed sequences and path/control bytes stay literal.
// File handles, API and CSV always use the original name.
function displayName(name){
  if(!name.includes('%'))return name;
  return name.replace(/(?:%[\da-f]{2})+/gi,part=>{
    try{
      const value=decodeURIComponent(part);
      return /[\/\\\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(value)?part:value;
    }catch{return part}
  });
}
const icons={
 file:'M6 2h8l5 5v15H6z M14 2v6h5',
 folder:'M2 6a2 2 0 012-2h6l2 3h8a2 2 0 012 2v9a2 2 0 01-2 2H4a2 2 0 01-2-2z',
 shield:'M12 2l9 4v6q0 6-9 10-9-4-9-10V6z M8 12l3 3 5-6',
 search:'M17 10a7 7 0 11-14 0 7 7 0 0114 0 M15 15l6 6',
 sliders:'M2 6h5m4 0h11M2 12h12m4 0h4M2 18h5m4 0h11M7 6a2 2 0 104 0 2 2 0 10-4 0M14 12a2 2 0 104 0 2 2 0 10-4 0M7 18a2 2 0 104 0 2 2 0 10-4 0',
 download:'M12 3v12m-5-5 5 5 5-5M3 15v5h18v-5',
 info:'M22 12a10 10 0 11-20 0 10 10 0 1120 0M9 9a3 3 0 116 0c0 3-3 2-3 5m0 3h.01',
 pencil:'M4 16L16 4l4 4L8 20l-5 1zM13 7l4 4'
};
function icon(node,key){
  node.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+icons[key]+'"/></svg>';
}
document.querySelectorAll('[data-icon]').forEach(node=>icon(node,node.dataset.icon));
el('help').onclick=()=>el('guide').showModal();
for(const b of document.querySelectorAll('.close'))b.onclick=()=>b.closest('dialog').close();
el('fold').onclick=()=>{
  el('source').hidden=!el('source').hidden;el('fold').textContent=el('source').hidden?'﹀':'⌃';
  el('fold').setAttribute('aria-expanded',String(!el('source').hidden));
};
el('expand').onclick=()=>{el('expand').textContent=document.body.classList.toggle('wide')?'展開側欄':'收合側欄'};
el('manage').onclick=()=>el('manager').showModal();
el('new-rule').onclick=()=>{resetEditor();el('manage').click();ruleKeyword.focus()};
let expandedRules=false;
el('more-rules').onclick=()=>{expandedRules=!expandedRules;renderShortRules()};
function renderShortRules(){
  const panel=el('short-rules');panel.replaceChildren();
  customRules.slice(0,expandedRules?undefined:3).forEach((r,i)=>{
    const div=add(panel,'div','','shortcut');
    add(div,'b',i+1);
    const info=add(div,'span',r.category);
    add(info,'small',[...r.nameTerms,...(r.contentTerms||[]),...r.extensions].join('、'));
    const edit=action(div,'',()=>{el('manage').click();ruleList.querySelector('[data-action="edit"][data-index="'+i+'"]').click()});
    edit.setAttribute('aria-label','修改 '+r.category);icon(edit,'pencil');
  });
  el('more-rules').hidden=customRules.length<=3;
  el('more-rules').textContent=expandedRules?'收合規則 ︿':'顯示更多規則 ﹀';
}
const groupsPanel=el('groups');
let filterGroup='',pageNo=1,filtered=[],visible=[];
const groupNames={'':'全部',rule:'規則建議',format:'副檔名建議',unknown:'無法判斷',risk:'安全複核',ready:'待搬移',preview:'已接受預覽',moved:'已搬移',exception:'處理異常',ai:'AI 處理',reading:'讀取中',issue:'搬移異常'};
function groupOf(r){
  const f=r.file;
  if(f.moveResult?.moved)return 'moved';
  if(f.moveResult&&!f.moveResult.restored)return 'issue';
  if(f.job||protectedFile(f))return 'ai';
  if(f.status==='reading')return 'reading';

  if(r.risks.length)return 'risk';
  if(r.issue)return 'exception';
  if(f.choice)return f.handle?'ready':'preview';
  return eligible(r,'rule')?'rule':eligible(r,'format')?'format':'unknown';
}
function resetSelection(){
  for(const f of importedFiles)f.checked=f.undoChecked=f.aiChecked=false;
}
function clearView(){
  resetSelection();filterGroup='';pageNo=1;el('find').value='';el('filter').value='';batchMsg.textContent='';
}
function openGroup(key){
  clearView();filterGroup=key;paintTable();el('table-wrap').scrollTop=0;
}
document.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>openGroup(b.dataset.go));
function match(r,q,k){
  return (!q||r.name.toLowerCase().includes(q)||displayName(r.name).toLowerCase().includes(q))&&
    (!k||(k==='high'?r.high:k==='conflict'?r.base.conflict:k==='medium'?r.risks.length&&!r.high:k==='media'?r.file.media:!['ready','reading'].includes(r.status)));
}
function paintTable(changed){
  const q=el('find').value.trim().toLowerCase(),k=el('filter').value;
  const counts={'':records.length};let high=0;
  for(const r of records){
    const key=groupOf(r);counts[key]=(counts[key]||0)+1;
    if(key==='risk'&&r.high)high++;
  }
  if(filterGroup&&!counts[filterGroup]){filterGroup='';pageNo=1}
  el('table-wrap').classList.toggle('no-ai',!records.some(r=>r.file.job));
  el('clear-list').disabled=stageBusy()||!records.length;
  el('total').textContent=records.length;el('ready').textContent=counts.ready||0;
  el('risk-card').hidden=!counts.risk;el('risk-total').textContent=counts.risk||0;
  el('risk-split').textContent='高 '+high+' · 中 '+((counts.risk||0)-high);
  groupsPanel.replaceChildren();
  for(const [key,name] of Object.entries(groupNames)){
    if(key&&!counts[key])continue;
    const b=action(groupsPanel,name,()=>openGroup(key),filterGroup===key?'active':'');
    b.dataset.group=key;b.setAttribute('aria-pressed',String(filterGroup===key));add(b,'span',counts[key]);
  }
  filtered=records.filter(r=>(!filterGroup||filterGroup===groupOf(r))&&match(r,q,k));
  const size=Number(el('size').value),pages=Math.max(1,Math.ceil(filtered.length/size));
  pageNo=Math.min(pageNo,pages);
  const start=(pageNo-1)*size;
  visible=filtered.slice(start,start+size);
  const oldRows=new Map(Array.from(rows.children,tr=>[tr.sourceEntry,tr]));
  const next=visible.map(r=>changed&&r.file!==changed&&oldRows.has(r.file)?oldRows.get(r.file):resultRow(r));
  if(changed&&next.length===rows.children.length&&next.every((tr,i)=>tr.sourceEntry===rows.children[i].sourceEntry)){
    next.forEach((tr,i)=>{if(rows.children[i]!==tr)rows.children[i].replaceWith(tr)});
  }else rows.replaceChildren(...next);
  el('table-wrap').hidden=!visible.length;el('empty').hidden=!!visible.length;
  el('empty').textContent=records.length?'沒有符合篩選的檔案':'選擇資料夾或拖曳檔案，開始分類';
  el('range').textContent='第 '+(visible.length?start+1:0)+'–'+(start+visible.length)+' 筆，共 '+filtered.length+' 筆';
  const nav=el('pages');nav.replaceChildren();
  const jump=n=>{pageNo=n;paintTable();el('table-wrap').scrollTop=0};
  action(nav,'‹',()=>jump(pageNo-1),'link',pageNo===1);
  let previous=0;
  for(let i=1;i<=pages;i++){
    if(i!==1&&i!==pages&&Math.abs(i-pageNo)>2)continue;
    if(previous&&i>previous+1)add(nav,'span','…');
    action(nav,i,()=>jump(i),i===pageNo?'primary':'link');previous=i;
  }
  action(nav,'›',()=>jump(pageNo+1),'link',pageNo===pages);
  refreshBatch();
}
el('find').oninput=el('filter').onchange=()=>{resetSelection();pageNo=1;batchMsg.textContent='';paintTable()};
el('size').onchange=()=>{pageNo=1;paintTable()};
function askAI(files){
  if(!stageBusy()&&files.length&&typeof runJobs==='function'&&confirm('傳送 '+files.length+' 份原檔進行本機 AI 分析？地端將建立暫存副本，未送審預設 24 小時後可清理。每份上限 10 MiB。送出後將鎖定同名檔案的一般搬移。'))runJobs(files,'analyze');
}
const isUndo=r=>r.file.moveResult?.moved&&!protectedFile(r.file);
// Each batch action has its own checkbox state. Never select pending AI
// cases into the ordinary move queue, including on mixed or paginated lists.
function selectionScope(list){
  const ordinary=[],ai=[],undo=[];
  for(const r of list){
    if(canChoose(r.file))ordinary.push(r);
    else if(typeof readyAI==='function'&&readyAI(r.file))ai.push(r);
    else if(isUndo(r))undo.push(r);
  }
  const groups=[
    {rows:ordinary,key:'checked',name:'一般文件'},
    {rows:ai,key:'aiChecked',name:'待送審'},
    {rows:undo,key:'undoChecked',name:'可復原'}
  ];
  const active=groups.filter(g=>g.rows.length);
  const scope=active.find(g=>g.rows.some(r=>r.file[g.key]))||
    active.find(g=>filtered.some(r=>r.file[g.key]))||active[0]||groups[0];
  return {...scope,mixed:active.length>1};
}
function markRows(list,state){
  if(stageBusy())return;
  const {rows,key}=selectionScope(list);
  for(const r of rows)r.file[key]=state;
  paintTable();
}
allBox.onchange=()=>markRows(visible,allBox.checked);
el('select-results').onclick=()=>markRows(filtered,true);
el('reset-selection').onclick=()=>{resetSelection();paintTable()};
function pickMatching(fn){
  if(stageBusy())return;
  resetSelection();markRows(filtered.filter(fn),true);
}
function restart(list){
  for(const {file:f} of list)if(canChoose(f)){f.choice=null;f.manualCategory=null;f.checked=false}
  batchMsg.textContent='已重新開放分類。';renderResults();
}
function refreshBatch(){
  if(typeof warnIfNeeded==="function")warnIfNeeded();
  const busy=stageBusy(), n=chosen().length,u=records.filter(r=>r.file.undoChecked).length;
  if(typeof refreshAI==='function')refreshAI(busy);
  const page=selectionScope(visible),scope=selectionScope(filtered);
  const count=page.rows.filter(r=>r.file[page.key]).length;
  allBox.checked=count>0&&count===page.rows.length;
  allBox.indeterminate=count>0&&!allBox.checked;
  allBox.disabled=busy||!page.rows.length;
  allBox.title=(allBox.checked?'取消勾選本頁':'全選本頁')+page.name+' ('+page.rows.length+')';
  const selectResults=el('select-results');
  selectResults.disabled=busy||!scope.rows.length;
  selectResults.textContent='全選篩選結果'+(scope.mixed?'・'+scope.name:'')+' ('+scope.rows.length+')';
  selectResults.title='跨頁選取符合篩選的'+scope.name+'，僅勾選，不執行操作';
  el('decisions').hidden=!n&&!u;
  el('picked').textContent='已選 '+(n+u)+' 份'+(u?'（復原 '+u+' 份）':'');
  for(const b of el('decisions').querySelectorAll('button'))b.disabled=busy;
  for(const [id,mode,label] of [['accept-rule','rule','接受規則分類'],['by-format','format','依副檔名整理']]){
    const b=el(id),num=records.filter(r=>r.file.checked&&eligible(r,mode)).length;
    b.hidden=!num;b.disabled=busy||!num;b.textContent=label+' ('+num+')';
  }
  if(el('analyze'))el('analyze').hidden=!n;
  const undo=undoTargets().length;
  undoButton.textContent='復原已搬移 ('+undo+')';
  undoButton.hidden=!undo||(!u&&filterGroup!=='moved');
  undoButton.disabled=busy||!!n;
  const cancel=el('cancel-pending'),cancelCount=pendingTargets().length;
  cancel.textContent='取消待搬移 ('+cancelCount+')';
  cancel.disabled=busy||!cancelCount||!!u;
  const total=records.filter(isMovable).length;
  const mixed=u||records.some(r=>r.file.aiChecked);
  el('foot').hidden=!total&&!records.some(r=>r.file.choice&&canChoose(r.file));
  el('move-count').textContent=total&&mixed?'請先取消 AI 或復原勾選':total?'待搬移 '+total+' 份':'僅預覽 · 請用「選擇資料夾」搬移';
  const countMove=moveTargets().length;
  moveButton.textContent=(n?'搬移已勾選':'確認搬移全部')+' ('+countMove+')';
  moveButton.disabled=busy||!countMove||!!mixed;
  moveButton.title=mixed?'請先取消復原或 AI 結果勾選':n?'只搬移勾選且已確認分類的文件':'包含所有分頁的待搬移文件';
  const panel=el('scope-actions');panel.replaceChildren();
  if(n||u||busy||!filtered.length||!filterGroup)return;
  const subset=filtered.filter(r=>canChoose(r.file));
  if(!subset.length)return;
  const amount=' ('+subset.length+')';
  if(['rule','format'].includes(filterGroup)){
    action(panel,(filterGroup==='rule'?'全部接受':'依副檔名整理')+amount,()=>decide(filterGroup,subset),'primary');
  }
  if(['rule','format','unknown'].includes(filterGroup)){
    if(el('analyze'))action(panel,'AI 分析'+amount,()=>askAI(subset.map(r=>r.file)),'secondary');
  }
}
function resultRow(record){
  const r=record,f=r.file,key=groupOf(r),row=document.createElement('tr');
  row.sourceEntry=f;selectionCell(row,f);
  const fileCell=row.insertCell(),title=add(fileCell,'div','','filename');
  const ext=r.extension.toLowerCase();
  const types={docx:'W',doc:'W',xlsx:'X',xls:'X',pdf:'PDF',png:'IMG',jpg:'IMG',jpeg:'IMG',pptx:'P',mp4:'▶',gs:'GS'};
  const glyph=add(title,'span',Object.hasOwn(types,ext)?types[ext]:ext.toUpperCase().slice(0,3)||'—','file-symbol');
  glyph.dataset.ext=ext;
  const display=displayName(f.name);
  const name=action(title,display,()=>showExtract(f),'extract-open');
  name.title='查看內文';
  const meta=add(fileCell,'div',readStatus[f.status],'metadata');
  if(f.status==='ready')action(meta,'預覽文件',()=>showExtract(f),'preview-file');
  const rule=row.insertCell();rule.className='rule-result';
  const suggestion=r.base.unmatched&&r.format&&!f.choice&&!f.job;
  const label=f.job?.webLabel|| (suggestion?'副檔名建議：'+r.format:r.category===pending?'無法判斷':r.category||'—');
  const details=add(rule,'details','');
  add(details,'summary',label,suggestion?'format-hint':'');
  add(details,'small',r.reason||'讀取中');
  if(el('analyze'))add(details,'small','送分析 · '+policyText(submission(f).webCategory));
  if(f.choice==='manual'||(f.job&&f.job.webLabel!==r.base.category))add(details,'small','原分類 · '+r.base.category);
  if(r.risks.length||r.issue)add(details,'small','僅供參考');
  const review=row.insertCell();markRisk(review,r);
  if(f.reviewedHigh&&!r.risks.length)add(review,'small','已人工複核');
  row.insertCell();
  const state=row.insertCell();
  const tag=key==='exception'?r.issue:({rule:'待接受',format:'待接受',ready:'待搬移',risk:'待複核',ai:'安全處理',preview:'僅預覽'}[key]||groupNames[key]);
  add(state,'span',f.job?.state||tag,'tag '+key);
  if(['issue','moved','ready'].includes(key)){
    const path=destinationStatus(r).replaceAll(f.name,()=>display);
    if(key==='issue'||(key==='moved'&&!path.startsWith('已移動')))add(state,'small',path);
    else {
      const loc=add(state,'details','');
      add(loc,'summary','位置');add(loc,'small',path);
    }
  }
  if(r.issue&&key!=='exception'&&f.status!=='reading')add(state,'small',r.issue);
  if(f.status==='error'&&f.method)add(state,'small',f.method);
  if(f.job?.error)state.classList.add('warn');
  const ops=row.insertCell();
  /* secure-row */
  if(key==='rule'||key==='format')action(ops,key==='rule'?'接受分類':'依副檔名',()=>decide(key,[r]),'link',stageBusy());
  if(key==='ready'||key==='preview')action(ops,'取消',()=>restart([r]),'link',stageBusy());
  if(eligible(r,'manual'))action(ops,'手動分類',()=>manualOpen(r),'link manual',stageBusy());
  if(f.media&&!f.mediaChecked&&!r.base.conflict&&canChoose(f)&&!protectedFile(f)){
    action(ops,'核對影音',()=>{
      if(confirm('只讀取影音基本資訊。已自行核對此檔案的聲音和畫面？')){f.mediaChecked=true;renderResults()}
    },'link media-check',stageBusy());
  }
  readActions(ops,f);
  if(key==='moved'&&!protectedFile(f))action(ops,'復原',()=>{
    if(confirm('將「'+display+'」復原至來源資料夾？'))void undoMovedFiles([r]);
  },'link',stageBusy());
  return row;
}
let manualFile;
const manualStandard=el('manual-standard');
el('standard-field').hidden=!el('analyze');
for(const [code,[name]] of Object.entries(standards))manualStandard.add(new Option(name+' · '+code,code));
function manualHint(){
 el('manual-policy').textContent=policyText(manualStandard.value||codeFor(el('manual-name').value));
}
manualStandard.onchange=manualHint;
el('manual-name').oninput=manualHint;
function manualOpen(r){
  if(stageBusy()||!eligible(resultFor(r.file),'manual'))return;
  manualFile=r.file;
  el('learn').checked=false;el('learn-key').value='';el('learn-fields').hidden=true;
  el('manual-file').textContent=displayName(r.name);
  el('manual-error').textContent='';
  const names=new Set([...customRules.map(x=>x.category),...categoryByExtension.values(),...records.map(x=>x.category)]);
  el('categories').replaceChildren(...[...names].filter(x=>x&&x!==pending).map(x=>new Option(x,x)));
  el('manual-name').value=manualFile.manualCategory||'';
  manualStandard.value=manualFile.choice==='manual'?manualFile.manualStandard||'':'';manualHint();
  el('manual-dialog').showModal();el('manual-name').focus();
}
el('learn').onchange=()=>{el('learn-fields').hidden=!el('learn').checked};
function learningRule(){
 const category=el('manual-name').value.trim(),key=el('learn-key').value.trim();
 const fail=msg=>{el('manual-error').textContent=msg;return null};
 if(!category||category===pending||!validFolderName(category))return fail('請輸入有效的分類名稱。');
 if(!key||/[,，、]/.test(key)||!wordIn(fileNameParts(displayName(manualFile.name)).stem.toLowerCase(),key))return fail('請填寫目前檔名中出現的一個關鍵字。');
 const r={category,nameTerms:[key],extensions:[],contentTerms:[]};
 if(!additions([r]).length)return fail('已有相同規則，請取消勾選。');
 el('manual-error').textContent='';return r;
}
el('learn-test').onclick=()=>{const rule=learningRule();if(rule)trial([...customRules,rule])};
el('manual-form').onsubmit=e=>{
  e.preventDefault();
  const f=manualFile,value=el('manual-name').value.trim();
  if(!value||value===pending||!validFolderName(value)){el('manual-error').textContent='請輸入可用的資料夾名稱。';return}
  if(stageBusy()||!importedFiles.includes(f)||!eligible(resultFor(f),'manual')){el('manual-error').textContent='目前無法變更分類。';return}
  if(el('learn').checked){
    const rule=learningRule();if(!rule)return;
    if(classify(f,[...customRules,rule]).conflict){el('manual-error').textContent='新規則和既有分類衝突。請取消勾選，或先修改原規則。';return}
    customRules.push(rule);applyRules();
    if(!eligible(resultFor(f),'manual')){el('manual-dialog').close();batchMsg.textContent='已建立規則，分類變更後請重新複核。';return}
  }
  f.manualStandard=manualStandard.value;f.manualCategory=value;f.choice='manual';f.checked=false;
  el('manual-dialog').close();renderResults();
  batchMsg.textContent='已指定「'+value+'」，尚未搬移。';
};
el('manual-dialog').onclose=()=>manualFile=null;
el('more-manage').onclick=()=>el('manage').click();
document.addEventListener('click',e=>{if(!el('more').querySelector('summary').contains(e.target))el('more').open=false});
document.addEventListener('keydown',e=>{if(e.key==='Escape')el('more').open=false});
el('clear-list').onclick=()=>{
  if(stageBusy()||!records.length)return;
  if(!confirm('確定清空清單？不會刪除或復原硬碟上的檔案。清空後無法再復原已搬移的檔案，送審紀錄也會從畫面移除。'))return;
  clearView();importedFiles.length=0;sourceFolder=null;createdFolders.clear();
  localMeter.reset();if(typeof jobMeter!=='undefined')jobMeter.reset();
  el('ring').style.setProperty('--pct','0%');el('ring').textContent='0%';el('idle').hidden=false;
  directoryStatus.textContent='';notice.textContent='';renderResults();
};
