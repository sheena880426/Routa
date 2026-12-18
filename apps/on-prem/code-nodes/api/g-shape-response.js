// 整理回應：資料庫函式回傳的 {http, body} 直接作為 HTTP 回應
const r = $input.first().json.r;
if (r && r.http && r.body) return [{ json: { http: r.http, body: r.body } }];
return [{ json: core.error('INTERNAL_ERROR') }];
