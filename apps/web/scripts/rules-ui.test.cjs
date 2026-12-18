const {chromium}=require('playwright');
const assert=require('node:assert/strict');
(async()=>{
const {start}=await import('./local.mjs');
const b=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined});
const d=await start({port:0,demo:true});
try{
const p=await b.newPage({viewport:{width:1350,height:1120}});
p.setDefaultTimeout(4000);
p.on('pageerror',e=>console.log(e.message));
await p.goto(d.url);await p.click('#manage');
const visible=()=>p.locator('#rule-list li:visible strong').allTextContents();
assert.deepEqual(await visible(),['發票','報價單','採購單']);
assert.equal(await p.locator('#rule-extensions').count(),0);
if(process.env.SHOT)await p.locator('#rule-panel').screenshot({path:'docs/rules.png'});
await p.click('#toggle-rules');
assert.deepEqual(await visible(),['發票','報價單','採購單','合約','會議紀錄']);
await p.click('#toggle-rules');
await p.fill('#rule-keyword','薪資');await p.fill('#rule-category','員工薪資表');
assert.equal(await p.locator('#formats').count(),0);
await p.click('#save-rule');
assert.equal(await p.evaluate(()=>classify({name:'薪資.txt',status:'ready',content:''}).category),'員工薪資表');
await p.evaluate(()=>{
 const a=customRules.slice();
 a.splice(1,0,{category:'發票',nameTerms:[],extensions:[],contentTerms:['統一發票','買受人']});
 a.splice(4,0,{category:'收據',nameTerms:['收據','receipt'],extensions:[],contentTerms:[]});
 a.push({category:'收據',nameTerms:['公司收據'],extensions:['pdf'],contentTerms:[]});
 localStorage.setItem(storageKey,JSON.stringify(a));localStorage.removeItem(storageKey+'-b4');
});
await p.reload();
assert.deepEqual(await p.evaluate(()=>[customRules.length,customRules.at(-1).nameTerms[0],JSON.parse(localStorage.getItem(storageKey+'-before-b4')).length]),[7,'公司收據',9]);
console.log('PASS 3 visible, 5 presets, expand/collapse, no extension editor, B3 migration and backup');
}finally{await b.close();d.server.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
