// 資料庫不可用：503 可重試（狀態未確認，不能回成功）
return [{ json: { next: 'respond', ...core.error('SERVICE_UNAVAILABLE') } }];
