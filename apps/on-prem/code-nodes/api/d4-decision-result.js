// 判斷審核決定：核准時由地端重算最終保護（S4，只升不降），並驗證殼層參數
const r = $input.first().json.r;
if (r && r.action === 'reject') {
  core.assertShellSafe({ fileId: r.case.fileId, extension: r.case.extension });
  return [{ json: { next: 'reject', fileId: r.case.fileId, extension: r.case.extension } }];
}
if (r && r.action === 'approve') {
  const c = r.case;
  const final = core.finalDecision(c, c.reviewerCategory || null);
  core.assertShellSafe({ fileId: c.fileId, extension: c.extension, category: final.finalInternalCategory });
  if (!core.RE.sha256.test(c.sha256)) throw new Error('invalid stored hash');
  return [{ json: { next: 'approve', fileId: c.fileId, extension: c.extension, sha256: c.sha256, final } }];
}
if (r && r.http && r.body) return [{ json: { next: 'respond', http: r.http, body: r.body } }];
return [{ json: { next: 'respond', ...core.error('INTERNAL_ERROR') } }];
