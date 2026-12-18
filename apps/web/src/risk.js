// Local evidence only. Never send a candidate elsewhere for verification.
function nationalId(id){
  const n=10+'ABCDEFGHJKLMNPQRSTUVXYWZIO'.indexOf(id[0].toUpperCase());
  const digits=String(n)+id.slice(1);
  return [...digits].reduce((sum,d,i)=>sum+Number(d)*Number('19876543211'[i]),0)%10===0;
}
function cardNumber(s){
  const digits=s.replace(/\D/g,'');
  if(!/^[2-6]\d{12,18}$/.test(digits)||/^(\d)\1+$/.test(digits))return false;
  let sum=0;
  for(let i=digits.length-1,double=false;i>=0;i--,double=!double){
    const n=Number(digits[i])*(double?2:1);
    sum+=n>9?n-9:n;
  }
  return sum%10===0;
}
function plausibleSecret(value){
  return value.length>=8&&!/^(?:your|insert|replace|example|placeholder|dummy|sample|process\.env|undefined|null|填入|請輸入|[x*]{5})/i.test(value)&&
    !/^(.)(?:\1)+$/.test(value);
}
const signals=[
  ['手機號碼',false,/(?<!\d)(?:09|\+?886[ -]?9)\d{2}[ -]?\d{3}[ -]?\d{3}(?!\d)/g],
  ['電子郵件',false,/[\w.+-]{1,64}@[\w.-]{1,190}\.[a-z]{2,24}/gi],
  ['身分證或居留證號',true,/(?<![a-z0-9])[a-z][1289]\d{8}(?!\d)/gi,nationalId],
  ['卡號',true,/(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/g,cardNumber],
  ['程式憑證',true,/(?:sk-|gh[pousr]_|github_pat_|AIza|AKIA)[\w-]{12,}|bearer\s+[\w./+=-]{12,}|-----BEGIN [\w ]{0,32}PRIVATE KEY-----[\s\S]+?(?:-----END [\w ]{0,32}PRIVATE KEY-----|$)/gi],
  ['金鑰或權杖',true,/(?:api[_ -]?key|access[_ -]?key|token|secret|金鑰)["']?\s*[:=]\s*["']?([\w./+=-]{8,})/gi,(_,value)=>plausibleSecret(value)],
  ['密碼值',true,/(?:password|passwd|密碼)["']?\s*[:=]\s*["']?([^\s,;"'，}\]]{4,})/gi,(_,v)=>plausibleSecret(v)&&/[a-z0-9]/i.test(v)&&!/[()]/.test(v)]
];
const fields=[
 ['薪資與姓名',/員工姓名|姓名|員工|人員|name/i,/薪資|薪水|本薪|實領金額|實發金額|薪酬|底薪|月薪|年薪|獎金|薪俸|salary|payroll/i,/(?:\d{1,3}(?:,\d{3})+|\d{3,})(?:\.\d+)?/,true],
 ['戶名與銀行帳號',/戶名|姓名|account holder/i,/帳號|帳戶|賬號|銀行帳|bank.?account/i,/(?:\d[ -]?){6,20}/,true],
 ['姓名與地址',/姓名|聯絡人|收件人|name/i,/地址|住址|address/i,/.{2,60}(?:路|街|巷|段|區|村|鄉).{0,28}\d+號/,false],
 ['帳號與密碼',/帳號|用戶名|account|user(?:name)?/i,/密碼|password|passwd/i,/[^\s,"'，;:]{4,}/,true]
];
// Keep empty columns and quoted CSV amounts aligned with their headers.
function tableSeparator(line){
 return line.includes('|')?'|':line.includes('\t')?'\t':line.includes(';')?';':line.includes(',')?',':'';
}
function tableCells(line,sep){
 if(!sep)return line.trim().split(/\s{2,}/);
 const cells=[];let part='',quoted=false;
 for(let i=0;i<line.length;i++){
   const ch=line[i];
   if(ch==='"'&&(!part.trim()||quoted)){
     if(quoted&&line[i+1]==='"'){part+='"';i++}
     else quoted=!quoted;
   }else if(ch===sep&&!quoted){cells.push(part.trim());part=''}
   else part+=ch;
 }
 cells.push(part.trim());return cells;
}
function pairedEvidence(text,hit){
  // Evaluate labels with values and column headings with populated rows.
  let headers=[],headerSeparator='';
  text=text.replace(/((?:姓名|戶名|聯絡人|收件人|帳號) *[:=] *[^\r\n]{2,40})\r?\n(?= *(?:薪資|薪水|本薪|實領金額|實發金額|月薪|地址|住址|銀行帳號|帳號|密碼) *[:=])/g,'$1,');
  const person=/^(?!姓名|薪資|帳號|戶名|範例|員工|年度|公司|個人|調整|教學|範本|測試|申請|說明|制度|欄位|地址)(?:[\p{Script=Han}]{2,5}|[a-z]+(?: [a-z]+){0,3})$/iu;
  const password=v=>/^[\w!.$%+@-]{4,}$/.test(v)&&!/^(?:password|passwd|your|example|placeholder|xxxx|null|undefined)/i.test(v);
  const real=(v,pass)=>pass?/^[\w.@+-]{2,80}$/.test(v)&&!/^帳號|username$/i.test(v):person.test(v);
  for(const line of text.split(/\r?\n/)){
    if(line==='【工作表】'){headers=[];continue}
    if(!line.trim())continue;
    if(!headers.length&&!/薪|實領金額|實發金額|獎金|銀行|帳|賬|地址|住址|密碼|salary|payroll|account|address|passw/i.test(line))continue;
    // A note may contain a different delimiter. Parse data using its header's separator.
    const sep=headers.length?headerSeparator:tableSeparator(line);
    const cells=tableCells(line,sep);
    for(const [type,a,b,pattern,hard] of headers){
      if(real(cells[a]||'',type==='帳號與密碼')&&(type==='帳號與密碼'?password(cells[b]||''):pattern.test(cells[b]||'')||(type==='薪資與姓名'&&/^\d{1,3}$/.test(cells[b]||'')&&/^\d{3}$/.test(cells[b+1]||''))))hit(type,hard);
    }
    const next=[];
    for(const [type,who,what,pattern,hard] of fields){
      if(!what.test(line))continue;
      const pass=type==='帳號與密碼';
      const preferred=pass?/^(?:帳號|用戶名|使用者帳號|username|account)$/i:/^(?:(?:員工|人員|客戶|中文|收件人|聯絡人)?姓名|戶名|收件人|聯絡人|(?:employee |full )?name|account holder)$/i;
      const exact=cells.findIndex(v=>preferred.test(v));
      const a=exact>=0?exact:cells.findIndex(v=>who.test(v)&&!/編號|代碼|工號|ID$|序號/i.test(v));
      if(a>=0&&cells[a].length<16){
        for(const [b,title] of cells.entries()){
          if(a!==b&&title.length<16&&what.test(title)&&!/編號|日期|月份|年度|類別/.test(title))next.push([type,a,b,pattern,hard]);
        }
      }
      const name=line.match(new RegExp('(?:'+who.source+')["\\x27]?\\s*[:=]?\\s*["\\x27]?([\\p{Script=Han}]{2,5}|[a-z0-9@._+-]{2,80})','iu'))?.[1];
      const before=line.match(new RegExp('(?:^|[\\s,|_])([\\p{Script=Han}]{2,4})[\\s,_|]*(?:'+what.source+')','iu'))?.[1];
      const val=line.split(what,2)[1]?.replace(/^["'\s:=_$￥元NT.]*/i,'')||'';
      if((real(name||'',pass)||(!pass&&real(before||'',false)))&&
          (pass?password(val.split(/[\s,;"'}]/)[0]):pattern.test(val.slice(0,80))))hit(type,hard);
    }
    if(next.length){headers=next;headerSeparator=sep}
  }
}
function inspectText(raw,where,mask=false){
  const found=new Map();
  const hit=(label,hard,paired=false)=>found.set(label,{where,label:'疑似'+label,hard,paired});
  let s=raw.normalize('NFKC');
  if(/薪|實領金額|實發金額|獎金|銀行|帳|賬|地址|住址|密碼|salary|payroll|account|address|passw/i.test(s)){
    pairedEvidence(s,(label,hard)=>hit(label,hard,true));
    if(mask&&found.size)return '偵測到成組的敏感資料，已隱藏內文。請在原始檔案中核對。';
  }
  for(const [label,hard,re,valid] of signals){
    if(mask)s=s.replace(re,(value,group)=>!valid||valid(value,group)?'••••••':value);
    else for(const m of s.matchAll(re)){
      if(!valid||valid(m[0],m[1])){hit(label,hard);break}
    }
  }
  return mask?s:[...found.values()];
}
function maskPreview(text){return inspectText(text,'內文',true)}
function scanRisk(f){
  return [...inspectText(displayName(f.name),'檔名'),...inspectText(f.rawText||f.preview||f.content||'','內文')];
}
