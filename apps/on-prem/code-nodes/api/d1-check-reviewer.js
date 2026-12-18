// 開啟審核台：需要入口轉交的身分；是否為審核者由資料庫判斷
const user = core.header($input.first().json.headers || {}, 'x-routa-user');
if (!user) return [{ json: { next: 'respond', ...core.error('UNAUTHENTICATED') } }];
if (!core.RE.userId.test(user)) return [{ json: { next: 'respond', ...core.error('FORBIDDEN') } }];
return [{ json: { next: 'list', dbArg: core.toBase64Json({ reviewer: user }) } }];
