import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';
import {createRoutaCore} from '../apps/on-prem/lib/routa-core.js';

const core=createRoutaCore(crypto);
const source=fs.readFileSync(new URL('../apps/web/src/secure.js',import.meta.url),'utf8');
const baseline=process.argv.includes('--baseline');
const cases=[
  ['C1','MEETING','MEETING',{},false],
  ['C2','HR','MEETING',{},true],
  ['C3','MEETING','MEETING',{riskCache:['salary']},true],
  ['C4','MEETING','MEETING',{status:'locked'},true],
  ['C5','HR','HR',{},true],
  ['C6','PENDING','CONTRACT',{},true],
  ['人工改類','MEETING','MEETING',{original:'HR'},true],
  ['手動人事標籤','MEETING','MEETING',{label:'HR'},true],
  ['媒體','PENDING','MEETING',{media:true},true],
  ['衝突','PENDING','MEETING',{conflict:true},true],
  ['偽造免加密','MEETING','MEETING',{riskCache:['salary'],bad:true},true]
];
for(const [id,webCategory,category,changes,encrypt] of cases){
  if(baseline&&!id.startsWith('C'))continue;
  const f={name:'x.txt',source:new File(['合成文件'],'x.txt'),status:'ready',riskCache:[],...changes};
  const ctx=vm.createContext({document:{querySelector:()=>({})},makeMeter:()=>({begin(){},active(){},finish(){}}),
    standards: Object.fromEntries(core.INTERNAL_CATEGORIES.map(k=>[k,[k,core.toExternalCategory(k)]])),
    FormData,crypto,Uint8Array,AbortSignal,importedFiles:[f],updateRow(){},renderResults(){},allowPaint(){},
    remainingFiles:0,movingFiles:false,pickingFolder:false,batchMsg:{},displayName:x=>x,
    sameRevision:()=>true,submission:()=>({webCategory,webLabel:changes.label}),codeFor:x=>x,
    classify:()=>({category:f.original||webCategory,conflict:f.conflict})});
  let decision,field;
  vm.runInContext(source,ctx);
  ctx.post=async(kind,form)=>{
    const body=Object.fromEntries(form);
    field=body.protectionRequired;
    const v=core.validateAnalyzeRequest({headers:{'x-routa-client':'secure-web','x-routa-user':'test-alice'},body,
      binaries:{file:{fileName:f.name}},sizes:{file:f.source.size}});
    assert.ok(v.ok);
    const parsed=core.parseModelResponse(JSON.stringify({category,confidence:0.95,reason:'合成案例',containsPersonalData:false}));
    decision=core.decideAnalysis({...v,parsed,fileId:crypto.randomUUID(),text:{chars:12},localScan:core.scanSensitive('一般內容')});
    return f.bad?{...decision.result,needEncrypt:false}:decision.result;
  };
  await ctx.runJobs([f],'analyze');
  const {result,internal}=decision;
  const final=core.finalDecision(decision,'MEETING');
  console.log(id,webCategory,'→',result.category,'Web要求',field,'分析加密',result.needEncrypt,'改會議後',final.needEncrypt,f.job.state);
  if(baseline){
    assert.equal(f.job.error,['C2','C3','C4'].includes(id));
    continue;
  }
  assert.equal(field,String(encrypt&&id!=='C6'));
  assert.equal(result.needEncrypt,encrypt);
  assert.equal(final.needEncrypt,encrypt);
  if(id==='C4')assert.equal(internal.needsReview,true);
  assert.equal(result.category,category==='HR'?'OTHER':category);
  assert.equal(f.job.next,f.bad?null:'review');
  if(f.bad)assert.match(f.job.state,/阻擋/);
}
