// 準備圖片分類請求：圖片轉 base64 交給視覺模型
const item = $input.first();
let extractFailed = false;
let base64 = '';
if (item.json.error !== undefined) extractFailed = true;
else base64 = (await this.helpers.getBinaryDataBuffer(0, 'data')).toString('base64');
let model = 'qwen3.5:4b';
try { model = $env.ROUTA_IMAGE_MODEL || model; } catch (e) { /* 用預設 */ }
return [{ json: {
  text: { chars: 0, partial: false, capped: false, extractFailed },
  localScan: { found: false, kinds: [] },
  ollamaBody: core.buildImageModelBody(model, base64),
} }];
