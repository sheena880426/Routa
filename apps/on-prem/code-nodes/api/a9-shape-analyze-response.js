// 整理分析回應：成功回應再檢查一次欄位、型別與 requestId
const r = $input.first().json.r;
const ctx = $('判斷登記結果').first().json.ctx;
if (!r || !r.http || !r.body) return [{ json: core.error('INTERNAL_ERROR') }];
if (r.http === 200 && core.validateAnalyzeResponse(r.body, ctx.requestId).length) return [{ json: core.error('INTERNAL_ERROR') }];
return [{ json: { http: r.http, body: r.body } }];
