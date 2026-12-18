// 固定模型回應（B1 第 6 節 T2：與真實模型測試分開報告）
// 依「內容」段落關鍵字回答；刻意在會議紀錄回 containsPersonalData=false，
// 用來驗證地端本機全文掃描會把薪資等敏感內容補成機密。
export const M = (o) => JSON.stringify({ confidence: 0.9, reason: '依內容判斷', containsPersonalData: false, ...o });

export function fixedModel(body) {
  if (body.images) return M({ category: 'PHOTO', reason: '一般照片' });
  // 只看「內容」段落，不看提示詞本身（提示詞的分類說明也含「會議」等字）
  const p = (body.prompt.match(/\n內容[^\n]*：\n([\s\S]*)\n只回傳 JSON/) || [])[1] || '';
  if (p.includes('MOCK_MISSING_FIELDS')) return '{"category":"MEETING"}';
  if (p.includes('MOCK_BAD_TYPES')) return '{"category":"MEETING","confidence":"0.9","reason":"r","containsPersonalData":"false"}';
  if (p.includes('甲方') && p.includes('乙方')) return M({ category: 'CONTRACT', reason: '含雙方權利義務條款' });
  if (p.includes('會議')) return M({ category: 'MEETING', reason: '會議議題與決議' });
  if (p.includes('人事資料')) return M({ category: 'HR', reason: '人事資料', containsPersonalData: true });
  if (p.includes('活動')) return M({ category: 'OTHER', reason: '行銷文案', confidence: 0.6 });
  return M({ category: 'OTHER', reason: '無法判斷', confidence: 0.2 });
}
