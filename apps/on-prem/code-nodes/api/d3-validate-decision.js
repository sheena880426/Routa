// 驗證審核決定：approve／reject；retry 用於歸檔失敗或待對帳的案件
const item = $input.first();
const v = core.validateDecisionRequest({ headers: item.json.headers || {}, body: item.json.body });
if (!v.ok) return [{ json: { next: 'respond', ...v.response } }];
return [{ json: {
  next: 'claim',
  fn: v.decision === 'retry' ? 'reconcile_claim' : 'decision_claim',
  dbArg: core.toBase64Json({ reviewer: v.reviewer, fileId: v.fileId, decision: v.decision, category: v.category, note: v.note }),
} }];
