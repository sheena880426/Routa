import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const root = new URL('../', import.meta.url);
const pdfRoot = dirname(require.resolve('pdfjs-dist/package.json'));
const readPdf = (name, encoding) => readFile(join(pdfRoot, name), encoding);
const encode = async name => (await readPdf(name)).toString('base64');

async function bundles(directory, include) {
  const names = (await readdir(join(pdfRoot, directory))).filter(include);
  return Object.fromEntries(await Promise.all(names.map(async name => [name, await encode(join(directory, name))])));
}

const licenses = ['LICENSE', 'cmaps/LICENSE', 'standard_fonts/LICENSE_FOXIT', 'standard_fonts/LICENSE_LIBERATION'];
const pdf = {
  module: await encode('build/pdf.min.mjs'),
  worker: await encode('build/pdf.worker.min.mjs'),
  resources: {
    cMapUrl: await bundles('cmaps', name => name.endsWith('.bcmap')),
    standardFontDataUrl: await bundles('standard_fonts', name => /\.(ttf|pfb)$/.test(name))
  },
  licenses: Object.fromEntries(await Promise.all(licenses.map(async name => [name, await readPdf(name, 'utf8')])))
};

const template = await readFile(new URL('src/index.template.html', root), 'utf8');
const catalog = JSON.parse(await readFile(new URL('src/rule-templates.json', root), 'utf8'));
const inlineJson = value => JSON.stringify(value).replaceAll('<', '\\u003c');
const readerFiles = {office:'src/office-worker.js',...Object.fromEntries(['core','worker','ocr','excel','word'].map(k=>[k,'vendor/'+k+'.js'])),chi_tra:'vendor/chi_tra.traineddata.gz',eng:'vendor/eng.traineddata.gz'};
const bundlesLocal={};
for(const [key,path] of Object.entries(readerFiles)) bundlesLocal[key]=(await readFile(new URL(path,root))).toString('base64');
const readers=await readFile(new URL('src/readers.js',root),'utf8');
const progressSource=await readFile(new URL('src/progress.js',root),'utf8');
const batchSource=(await readFile(new URL('src/risk.js',root),'utf8'))+'\n'+await readFile(new URL('src/batch.js',root),'utf8');
const controls=await readFile(new URL('src/controls.html',root),'utf8');
const css=await readFile(new URL('src/workspace.css',root),'utf8');
const workspace=await readFile(new URL('src/workspace.js',root),'utf8');
const enterprise=await readFile(new URL('src/enterprise.js',root),'utf8');
const standards=await readFile(new URL('src/standards.js',root),'utf8');
const mapping=JSON.parse(await readFile(new URL('src/standard-map.json',root),'utf8'));
const page = template
  .replace('__STANDARDS__',()=>standards.replace('__MAPPING__',()=>inlineJson(mapping)))
  .replace('__ENTERPRISE__',()=>enterprise)
  .replace('__STYLE__',()=>css)
  .replace('__WORKSPACE__',()=>workspace)
  .replace('__BATCH__',()=>batchSource)
  .replace('__CONTROLS__',()=>controls)
  .replace('__PROGRESS__',()=>progressSource)
  .replace('__EXTRACTORS__',()=>readers)
  .replace('__EMBEDDED_READERS__',()=>inlineJson(bundlesLocal))
  .replace('__OFFLINE_PDF__', () => inlineJson(pdf))
  .replace('__RULE_TEMPLATES__', () => inlineJson(catalog));

await mkdir(new URL('public/', root), { recursive: true });
await writeFile(new URL('public/index.html', root), page);

const logic = (await Promise.all(['secure.js','ai-local.js','recovery.js'].map(name=>readFile(new URL('src/'+name,root),'utf8')))).join('\n');

const secure = page
  .replace('/* save-work */','saveWork();')
  .replace('重新載入後不保留紀錄','以資料夾匯入可在原分頁恢復已保存的進度')
  .replace('重新載入後不保留復原紀錄','請確認進度已保存再重新整理')
  .replace("default-src 'none';","default-src 'none'; connect-src 'self';")
  .replaceAll('本機檔案內容分類','Routa ｜ 智慧文件分類')
  .replace('本機處理・檔案不上傳','Secure · 本機送審')
  .replace('選檔或拖曳只會預覽與匯出','選檔或拖曳可預覽、匯出及送分析')
  .replace('拖入檔案可預覽與匯出','拖入檔案可預覽、匯出及送分析')
  .replace('<!-- analyze-control -->','<button class="primary" id="analyze">AI 智慧分析</button>')
  .replace('<!-- analyze-help -->','<p class="muted">一般分類整理不呼叫 AI。按「AI 智慧分析」並確認後，逐份傳送勾選檔案的副本至本機，每檔上限 10 MiB。本機暫存副本供分析與送審，未送審預設 24 小時後可清理。可採用 AI 分類、取消本次結果或送出安全審核。最終結果請至審核台確認。</p>')
  .replace('const protectedFile = file => false; /* policy */','')
  .replace('/* secure-logic */',()=>logic)
  .replaceAll('/* secure-busy */','|| sending')
  .replace('/* secure-folder */', "if (sending || movingFiles || (importedFiles.some(f=>f.job) && !confirm('切換資料夾將清除本頁分析紀錄，不會撤銷送審。繼續？'))) return;")
  .replace('/* reset-jobs */','jobMeter.reset();')

  .replace('/* secure-row */','secureRow(row,record);');
for (const marker of ['secureRow(row,record);', 'id="select-all"', 'id="analyze"', "connect-src 'self'", 'const lockedNames']) {
  if (!secure.includes(marker)) throw Error('Missing Secure template slot: '+marker);
}
await mkdir(new URL('secure/',root),{recursive:true});
await writeFile(new URL('secure/index.html',root),secure);
