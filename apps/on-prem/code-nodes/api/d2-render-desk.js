// 產生審核頁：每筆顯示 fileId，審核者依 fileId 核准、改類或退回
const r = $input.first().json.r;
if (!r || r.http !== 200) {
  const e = r && r.http && r.body ? r : core.error('INTERNAL_ERROR');
  return [{ json: { http: e.http, body: e.body } }];
}
let url = '/review-desk/decision';
try { url = $env.ROUTA_REVIEW_DECISION_URL || url; } catch (e) { /* 用預設 */ }
// n8n sandboxes HTML webhooks. The integrated gateway renders this trusted template
// at the same origin so the existing decision buttons can use relative URLs.
if ($env.ROUTA_DESK_JSON === '1') {
  return [{json:{http:200,body:{html:core.renderReviewDesk(r.cases, '/review-desk/decision')}}}];
}
return [{ json: { http: 200, contentType: 'text/html; charset=utf-8', payload: core.renderReviewDesk(r.cases, url) } }];
