// Read-only verification. Only a known UUID reaches the container. No plaintext is written.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
const [id,source]=process.argv.slice(2);
if(!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)||!source)
  throw Error('用法：node integration/verify.mjs <fileId> <合成原檔路徑>');
const original=createHash('sha256').update(readFileSync(resolve(source))).digest('hex');
process.chdir(fileURLToPath(new URL('../',import.meta.url)));
const run=(...args)=>execFileSync('docker',['compose','-f','compose.yaml','-p','routa-v2','exec','-T',...args],{encoding:'utf8'}).trim();
const row=run('postgres','psql','-U','routa','-d','routa','-XAtq','-c',
  "SELECT status,final_need_encrypt,content_sha256 FROM routa.cases WHERE file_id='"+id+"'");
const [state,encrypted,saved]=row.split('|');
if(state!=='archived')throw Error(state||'查無案件');
const hash=run('n8n','sh','-ec',`
  set -o pipefail
  set -- /files/archive/*/${id}.*
  test "$#" = 1 && test -f "$1" || exit 1
  if [ "${encrypted}" = t ]; then
    7zz e -so -p"$(cat /run/secrets/routa_archive_password)" "$1" | sha256sum
  else
    sha256sum "$1"
  fi`).split(' ')[0];
console.log(id,state,encrypted==='t'?'加密':'未加密');
console.log(['原檔 '+original,'登記 '+saved,'還原 '+hash].join('\n'));
if(original!==saved||original!==hash)throw Error('雜湊不一致');
console.log('三者相符');
