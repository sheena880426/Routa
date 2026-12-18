// 準備文字分類請求：整理 txt／pdf／office 的文字，全文掃描個資，送模型的內容取前段＋末段
const ctx = $('判斷登記結果').first().json.ctx;
const item = $input.first();
const OFFICE_CAP_BYTES = 600001; // 與 container-scripts/routa-files.sh 一致
let raw = '';
let extractFailed = false;
let capped = false;

if (item.json.error !== undefined) {
  extractFailed = true; // 上游節點走錯誤輸出
} else if (ctx.route === 'text') {
  raw = (await this.helpers.getBinaryDataBuffer(0, 'data')).toString('utf8');
} else if (ctx.route === 'pdf') {
  raw = String(item.json.text ?? '');
} else if (ctx.route === 'office') {
  const out = String(item.json.stdout ?? '');
  if (out.startsWith('{"ok":false')) extractFailed = true;
  else { capped = Buffer.byteLength(out, 'utf8') >= OFFICE_CAP_BYTES; raw = out; }
}

let full = raw
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/\s+/g, ' ')
  .trim();
if (full.length > core.LIMITS.extractCapChars) { full = full.slice(0, core.LIMITS.extractCapChars); capped = true; }

const localScan = core.scanSensitive(full);
const { sample, partial } = core.sampleForModel(full);
let model = 'qwen3:4b';
try { model = $env.ROUTA_TEXT_MODEL || model; } catch (e) { /* 環境變數不可讀時用預設 */ }
const note = !full ? '（擷取不到文字）' : partial ? '（只節錄前段與末段）' : '';
return [{ json: {
  text: { chars: full.length, partial, capped, extractFailed },
  localScan,
  ollamaBody: core.buildTextModelBody(model, sample, note),
} }];
