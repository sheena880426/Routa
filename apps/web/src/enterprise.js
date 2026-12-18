// Keep matching pure so a trial never changes the active rules or decisions.
const codes=new Set(['inv','po','qt','nda','sop','mom','rfq','srs']);
function wordIn(stem,word){
  const key=word.toLowerCase();
  if(codes.has(key))return new RegExp('(?:^|[^a-z0-9])'+key+'(?=$|[^a-z])','i').test(stem);
  if(/^[a-z]+(?:[ _-][a-z]+)+$/.test(key))return new RegExp('(?:^|[^a-z])'+key.replace(/[ _-]/g,'[ _-]+')+'(?![a-z])','i').test(stem);
  return stem.includes(key);
}
function minimum(rule){
 const n=rule.contentTerms?.length||0;
 return Math.min(n,Number(rule.minimum)||n);
}
function ruleHits(stem,content,status,extension,rules){
 const found=[];
 for(const r of rules){
   const names=r.nameTerms.filter(t=>wordIn(stem,t));
   if(r.nameTerms.length&&!names.length||r.extensions.length&&!r.extensions.includes(extension))continue;
   const terms=r.contentTerms||[];
   if(!terms.length&&!names.length)continue;
   const matched=status==='ready'?terms.filter(t=>content.includes(normalizeContent(t))):[];
   if(matched.length<minimum(r))continue;
   found.push({...r,names,matched});
 }
 return found;
}
// Ignore a generic hit only when a more specific document title contains it.
const specificTitles=['商業發票','commercial invoice','保密合約','保密契約','租賃契約','租賃合約','買賣契約','買賣合約','lease agreement','sale agreement','non disclosure agreement','交易對帳單','成交對帳單','trade statement','系統測試報告','食材驗收單','工地材料驗收單','工程驗收紀錄','銷售訂單','客戶訂單','建物買賣契約'];
function resolveTitles(hits,stem){
 let remaining=stem.replace(/[_-]/g,' ');
 const titles=hits.flatMap(h=>h.names||[]).map(t=>t.toLowerCase()).filter(t=>specificTitles.includes(t));
 for(const title of titles)remaining=remaining.replaceAll(title,' ');
 return hits.filter(h=>!h.names?.length||h.names.some(t=>titles.includes(t.toLowerCase())||!titles.some(full=>full.includes(t.toLowerCase()))||wordIn(remaining,t)));
}
const packKey=storageKey+'-packs';
let packs=[];
try{packs=JSON.parse(localStorage.getItem(packKey)||'[]')}catch{showStorageError()}
const packMenu=el('pack-menu');
function listPacks(){
 packMenu.replaceChildren(new Option('我的範本（'+packs.length+'）',''));
 packs.forEach((pack,i)=>packMenu.add(new Option(pack.name,String(i))));
 packMenu.onchange();
}
packMenu.onchange=()=>{
 el('pack-use').disabled=el('pack-delete').disabled=el('pack-test').disabled=!packMenu.value;
 el('pack-info').textContent=packMenu.value?packs[packMenu.value].rules.map(r=>r.category).filter((x,i,a)=>a.indexOf(x)===i).join('、'):'';
};
function persistPacks(next){
 try{localStorage.setItem(packKey,JSON.stringify(next));packs=next;listPacks();return true}
 catch{showStorageError();return false}
}
el('pack-save').onclick=()=>{
 const name=el('pack-name').value.trim();
 if(!name||!customRules.length){el('pack-info').textContent='請輸入名稱，並先加入至少一條規則。';return}
 if(packs.some(p=>p.name===name)&&!confirm('覆蓋同名的範本組合？'))return;
 if(persistPacks([...packs.filter(p=>p.name!==name),{name,rules:structuredClone(customRules)}])){
   el('pack-name').value='';packMenu.value=String(packs.length-1);packMenu.onchange();
 }
};
el('pack-delete').onclick=()=>{
 if(packMenu.value&&confirm('刪除此範本組合？目前套用的規則不受影響。'))persistPacks(packs.filter((_,i)=>i!==Number(packMenu.value)));
};
listPacks();
function sameRule(x,y){
 return x.category===y.category&&equalTerms(x.extensions,y.extensions)&&equalTerms(x.nameTerms,y.nameTerms)&&equalTerms(x.contentTerms||[],y.contentTerms||[])&&minimum(x)===minimum(y);
}
function additions(list){
 const next=[];
 for(const r of list)if(!customRules.some(x=>sameRule(x,r))&&!next.some(x=>sameRule(x,r)))next.push(r);
 return next;
}
function appendRules(list,target){
 const next=additions(list);
 if(next.length){customRules.push(...structuredClone(next));applyRules()}
 el(target).textContent='已加入 '+next.length+' 條，略過 '+(list.length-next.length)+' 條重複規則。';
}
el('pack-use').onclick=()=>appendRules(packs[packMenu.value].rules,'pack-info');
el('pack-test').onclick=()=>trial([...customRules,...additions(packs[packMenu.value].rules)]);
const trialDialog=el('trial');
function trial(rules){
 let matches=0,conflicts=0,fresh=0,changed=0,checked=0;
 const body=el('trial-list');body.replaceChildren();
 for(const f of importedFiles){
   if(f.status!=='ready'||!canChoose(f)||protectedFile(f))continue;
   checked++;
   const before=classify(f),after=classify(f,rules);
   if(after.conflict)conflicts++;
   else if(!after.unmatched)matches++;
   if(before.unmatched&&!after.unmatched&&!after.conflict)fresh++;
   if(before.category===after.category&&before.reason===after.reason)continue;
   changed++;
   const item=add(body,'li',displayName(f.name));
   add(item,'small',(before.conflict?'分類衝突':before.category)+' → '+(after.conflict?after.reason:after.category));
 }
 el('trial-report').textContent=checked?'試算 '+checked+' 份　可分類 '+matches+' 份　分類衝突 '+conflicts+' 份　新增可辨識 '+fresh+' 份':'請先匯入可讀取的檔案。';
 el('trial-heading').textContent='分類或依據有變動的檔案（'+changed+'）';
 trialDialog.showModal();
}
function termsOf(text){
 const seen=new Set();
 return text.split(/[,，、]+/).map(t=>t.trim()).filter(t=>{
   const k=normalizeContent(t);
   if(!k||seen.has(k))return false;
   seen.add(k);return true;
 });
}
function draft(){
 const prior=customRules[editingIndex],extensions=prior?.extensions||[];
 const nameTerms=termsOf(ruleKeyword.value),contentTerms=termsOf(ruleContent.value),category=ruleCategory.value.trim();
 const rule={nameTerms,contentTerms,category,extensions,minimum:el('min-terms').value};
 let error='';
 if(!category||category===pending||!validFolderName(category))error='請輸入可作為資料夾的分類名稱。';
 else if(!nameTerms.length&&!contentTerms.length&&!extensions.length)error='請至少輸入一個檔名或內文關鍵字。';
 else if(customRules.some((x,i)=>i!==editingIndex&&sameRule(x,rule)))error='已經有相同規則。';
 ruleError.textContent=error;ruleError.hidden=!error;
 return error?null:rule;
}
el('test-rule').onclick=()=>{
 const rule=draft();if(!rule)return;
 const copy=customRules.slice();copy[editingIndex??copy.length]=rule;trial(copy);
};
function equalTerms(a,b){return a.length===b.length&&a.every(t=>b.some(u=>normalizeContent(t)===normalizeContent(u)))}
function templateRules(){
 const choices=templateCatalog.get(templateGroup.value)||[];
 const result=[];
 for(const box of el('checks').querySelectorAll('input:checked')){
   const [category,nameTerms,...sets]=choices[Number(box.value)];
   if(templateMode.value!=='content')result.push({category,nameTerms,contentTerms:[],extensions:[]});
   if(templateMode.value!=='name')for(const contentTerms of sets)result.push({category,nameTerms:[],contentTerms,extensions:[],minimum:el('template-min').value});
 }
 return result;
}
function renderTemplatePreview(){
 const rules=templateRules(),next=additions(rules);
 templateMode.disabled=!templateGroup.value;el('template-min').disabled=templateMode.disabled||templateMode.value==='name';
 addTemplate.disabled=el('test-template').disabled=!next.length;
 templatePreview.hidden=!rules.length;
 templatePreview.textContent=rules.length?'可加入 '+next.length+' 條，略過 '+(rules.length-next.length)+' 條重複規則。':'';
 if(el('checks').querySelectorAll('input:checked').length===1)for(const r of rules)add(templatePreview,'small',describeRule(r.nameTerms,[],r.contentTerms,r.minimum));
}
for(const [label,entries] of Object.entries(templateGroups)){
 const g=add(templateGroup,'optgroup','');g.label=label;
 for(const name of Object.keys(entries))g.append(new Option(name,name));
}
templateGroup.onchange=()=>{
 const choices=templateCatalog.get(templateGroup.value)||[];
 templateSelect.replaceChildren(new Option('請選擇',''));templateSelect.disabled=!choices.length;
 const checks=el('checks');checks.replaceChildren();el('bulk').hidden=!choices.length;
 const note=el('shared-note');
 const shared=({財務:'請款單、費用報銷單、發票、收據',業務:'銷售訂單',物流業:'出貨單'})[templateGroup.value];
 note.hidden=!shared;
 note.textContent=shared?shared+' 已集中在「一般常用」。':'';
 choices.forEach(([category,names,...sets],index)=>{
   templateSelect.add(new Option(category,String(index)));
   const label=add(checks,'label',''),box=add(label,'input','');box.type='checkbox';box.value=index;
   label.append(category);label.title=names.join('、')+' ／ '+sets.map(s=>s.join('、')).join(' 或 ')+' · '+standards[codeFor(category)][0];
 });
 el('added').textContent='';renderTemplatePreview();
};
function checkTemplates(which){
 for(const b of el('checks').querySelectorAll('input'))b.checked=which==='all'||which===b.value;
 renderTemplatePreview();
}
el('all-templates').onclick=()=>{templateSelect.value='';checkTemplates('all')};
el('none-templates').onclick=()=>{templateSelect.value='';checkTemplates('')};
el('checks').onchange=()=>{templateSelect.value='';renderTemplatePreview()};
templateSelect.onchange=()=>checkTemplates(templateSelect.value);
templateMode.onchange=el('template-min').onchange=renderTemplatePreview;
el('test-template').onclick=()=>trial([...customRules,...additions(templateRules())]);
addTemplate.onclick=()=>appendRules(templateRules(),'added');
