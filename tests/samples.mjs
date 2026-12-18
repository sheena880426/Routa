import {fixtures} from '../apps/on-prem/tests/fixtures/make-fixtures.mjs';
import {mkdirSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
export const [ad,contract,salary,meeting]=['活動文案.txt','未命名01.docx','每週會議紀錄.txt','一般會議紀錄.txt'];
const fx=fixtures();
export const examples={[ad]:fx[ad],[contract]:fx[contract],[salary]:fx[salary],
  [meeting]:Buffer.from('每週會議紀錄。議題：活動場地及流程安排。決議：下週三進行彩排，場地採用一樓教室。')};
if(process.argv[1]===fileURLToPath(import.meta.url)){
  const dir='Routa-demo-'+Date.now();
  mkdirSync(dir);
  console.log(dir);
  for(const [name,bytes] of Object.entries(examples)){
    writeFileSync(join(dir,name),bytes,{flag:'wx'});
    console.log(createHash('sha256').update(bytes).digest('hex'),name);
  }
}
