// [Web label, B1 response family, default protection]. Never grant permission here.
const standards={
 PENDING:['待確認',null,'由 AI 判斷'],
 CONTRACT:['合約與協議','CONTRACT','機密・加密'],
 INVOICE:['財務與採購單據','INVOICE','機密・加密'],
 HR:['人事與個資','OTHER','機密・加密'],
 MEETING:['會議紀錄','MEETING','內部・無敏感資料時可不加密'],
 POLICY:['管理制度與章程','OTHER','內部・加密'],
 PROCEDURE:['程序書與作業指導書','OTHER','內部・加密'],
 SPEC:['技術規格與設計','OTHER','機密・加密'],
 RECORD:['表單與品質紀錄','OTHER','內部・加密'],
 CODE:['程式碼與韌體','OTHER','機密・加密'],
 PHOTO:['一般照片','OTHER','內部・加密'],
 OTHER:['其他','OTHER','未知・加密']
};
const standardMap=__MAPPING__;
const aliases={HR:['員工資料','履歷','薪資表','員工薪資表','薪資單','薪資明細','員工基本資料'],CODE:['原始碼','韌體','程式碼','韌體說明'],POLICY:['品質手冊','管理辦法','資訊安全政策','資安政策'],PROCEDURE:['SOP','WI','作業指導書'],SPEC:['產品規格書','工程變更單','BOM','設計圖'],PHOTO:['設備照片','產線照片','活動照片'],CONTRACT:['授權合約','NDA'],MEETING:['設計審查會議'],RECORD:['8D 報告']};
const categoryIndex=new Map();
for(const [key,[name]] of Object.entries(standards)){
 for(const n of [name,key,...standardMap[key],...(aliases[key]||[])])categoryIndex.set(n.toUpperCase(),key);
}
function codeFor(name){return categoryIndex.get((name||'').trim().toUpperCase())||'PENDING'}
function submission(f){
 if(f.job)return f.job;
 const manual=f.choice==='manual'&&f.manualCategory;
 const webLabel=manual||classify(f).category||pending;
 const webCategory=(manual&&f.manualStandard)||codeFor(webLabel);
 return {webCategory,webLabel};
}
function policyText(code){
 const [name,,policy]=standards[code];
 return name+' ('+code+') · 預設'+policy;
}
