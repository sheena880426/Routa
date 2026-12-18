import {readFileSync, writeFileSync, mkdirSync, existsSync, chmodSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
process.chdir(fileURLToPath(new URL('../',import.meta.url)));
// Only use the dedicated classroom Compose project.
process.env.COMPOSE_PROJECT_NAME='routa-v2';
process.env.COMPOSE_FILE='compose.yaml';
export function compose(args,input){
  execFileSync('docker',['compose',...args],{input,stdio:[input?'pipe':'inherit','inherit','inherit']});
}
export const secret=k=>readFileSync('.local/'+k,'utf8').trim();
export function prepare(){
  if(!existsSync('.local')){
    mkdirSync('.local',{mode:0o700});
    for(const key of ['token','db','archive','test-alice','test-reviewer']){
      const file='.local/'+key;
      writeFileSync(file,randomBytes(key.startsWith('test-')?12:32).toString('hex'),{flag:'wx'});
      // Parent is private. The individual Docker secret mounts must be readable as node.
      chmodSync(file,0o644);
    }
  }
  for(const k of ['token','db','archive','test-alice','test-reviewer']){
    if(!/^[a-f0-9]{24,64}$/.test(secret(k)))throw Error('Invalid .local/'+k);
  }
}
export function database(){
  compose(['up','-d','--wait','postgres']);
  const sql=readFileSync('apps/on-prem/db/schema.sql','utf8')+
    "\nINSERT INTO routa.users(user_id,role,is_test) VALUES ('test-alice','submitter',true),('test-reviewer','reviewer',true) ON CONFLICT DO NOTHING;";
  compose(['exec','-T','postgres','psql','-q','-U','routa','-d','routa','-v','ON_ERROR_STOP=1','-1'],sql);
}
export function provision(){
  const credentials=[
    {id:'RoutaClassHeader',name:'Routa Class Header',type:'httpHeaderAuth',data:{name:'X-Routa-Gateway-Token',value:secret('token')}},
    {id:'RoutaClassDB0001',name:'Routa Class DB',type:'postgres',data:{host:'postgres',database:'routa',user:'routa',password:secret('db'),port:5432,ssl:'disable'}}
  ];
  const workflows=['api-analyze','api-review','review-desk','maintenance'].map((file,i)=>{
    const wf=JSON.parse(readFileSync('apps/on-prem/workflows/routa-'+file+'.v1.json','utf8'));
    wf.id='RoutaClassFlow0'+i;
    for(const node of wf.nodes){
      const c={'n8n-nodes-base.webhook':credentials[0],'n8n-nodes-base.postgres':credentials[1]}[node.type];
      if(c)node.credentials={[c.type]:{id:c.id,name:c.name}};
    }
    return wf;
  });
  compose(['stop','gateway','n8n']);
  compose(['run','--rm','--no-deps','-T','--entrypoint','node','-v','./integration/provision.mjs:/provision.mjs:ro',
    'n8n','/provision.mjs'],JSON.stringify({credentials,workflows}));
}
