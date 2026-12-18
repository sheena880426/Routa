import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,existsSync,readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {compose,database,prepare,provision,secret} from './setup.mjs';

const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
const base='http://127.0.0.1:8790';
const models=['qwen3:4b','qwen3.5:4b'];
const local='http://127.0.0.1:11434/api/tags';
const workflows='apps/on-prem/workflows/';
const marker='.local/installed';
const hash=createHash('sha256');
for(const f of readdirSync(workflows).sort().filter(n=>/^routa-(api-analyze|api-review|review-desk|maintenance)\.v1\.json$/.test(n)))
  hash.update(readFileSync(workflows+f));
const revision=hash.digest('hex');

async function verify(){
  const names=JSON.parse(docker('compose','exec','-T','n8n','node','-e',
    "if(process.env.ROUTA_OLLAMA_URL!=='http://host.docker.internal:11434')throw Error('Unexpected Ollama endpoint');fetch(process.env.ROUTA_OLLAMA_URL+'/api/tags',{signal:AbortSignal.timeout(8000)}).then(r=>r.json()).then(d=>console.log(JSON.stringify(d.models.map(m=>m.name))))"));
  if(!models.every(m=>names.includes(m)))throw Error('n8n 無法確認主機模型');
  const active=docker('compose','exec','-T','n8n','n8n','list:workflow','--active=true','--onlyId').split(/\r?\n/);
  for(let i=0;i<4;i++)if(!active.includes('RoutaClassFlow0'+i))throw Error('缺少工作流，請執行 prepare');
  const user='test-reviewer';
  const headers={Authorization:'Basic '+Buffer.from(user+':'+secret(user)).toString('base64')};
  for(let i=0;i<60;i++){
    try{
      const r=await fetch(base+'/review-desk',{headers,signal:AbortSignal.timeout(5000)});
      if(r.ok&&(await r.text()).includes('Routa 審核台'))return;
    }catch{}
    await sleep(2000);
  }
  throw Error('審核台未就緒，請檢查 n8n、憑證及資料庫');
}

async function run(action){
  if(!['prepare','start','stop'].includes(action))throw Error('用法：node integration/run.mjs prepare|start|stop');
  docker('info','--format','{{.ServerVersion}}');
  if(action==='stop')return compose(['stop']);
  if(action==='prepare'){
    if(!existsSync('.local') && docker('volume','ls','-q','--filter','label=com.docker.compose.project=routa-v2'))
      throw Error('已有課堂資料卷，請先找回原 .local，不可重設密碼');
    prepare();
    if(process.argv.includes('--reuse-images')){
      for(const name of ['postgres:16-alpine','node:24-alpine','alpine:3.23','routa-class-n8n:2.49.8'])
        docker('image','inspect','--format','{{.Id}}',name);
    }else{
      compose(['pull','postgres','gateway','init-files']);
      compose(['build','n8n']);
    }
    database();
    provision();
    writeFileSync(marker,revision);
    console.log('準備完成，請啟動 Ollama 再執行 start');
    return;
  }
  if(!existsSync(marker)||readFileSync(marker,'utf8')!==revision)throw Error('請先執行 node integration/run.mjs prepare');
  const tags=await fetch(local,{signal:AbortSignal.timeout(8000)}).then(r=>r.json());
  for(const name of models)if(!tags.models.some(m=>m.name===name))throw Error('請先執行 ollama pull '+name);
  compose(['up','-d','--no-build','--pull','never']);
  try{await verify();}catch(e){compose(['stop','gateway']);throw e;}
  console.log('一般分類整理、AI 智慧分析與安全送審（test-alice）',base+'/');
  console.log('請用另一個瀏覽器工作階段開啟審核台（test-reviewer）',base+'/review-desk');
}
try{await run(process.argv[2]);}catch(err){
  console.error('Routa 啟停失敗。請確認 Docker Desktop、Ollama 和 README。',err.message);
  process.exitCode=1;
}
