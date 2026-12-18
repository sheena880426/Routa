// Run only with the dedicated classroom n8n volume and no live n8n process.
// Secrets travel on stdin, never as command arguments or workflow exports.
import {readFileSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
const {credentials,workflows}=JSON.parse(readFileSync(0,'utf8'));
function cli(...args){
  execFileSync('n8n',args,{stdio:['ignore','inherit','inherit']});
}
for(const [type,items] of [['credentials',credentials],['workflow',workflows]]){
  const path='/bootstrap/'+type+'.json';
  writeFileSync(path,JSON.stringify(items),{mode:0o600});
  cli('import:'+type,'--input='+path);
}
for(const wf of workflows)cli('publish:workflow','--id='+wf.id);
