// 驗證命令列測試客戶端本身：對模擬伺服器跑一次 --mode fixed，T1–T7 應全數通過、T8 待整合。
// 需要 ROUTA_TEST_DB_URL（專用測試資料庫）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startEmulatedServer } from './emulated-server.mjs';

const exec = promisify(execFile);
const DB = process.env.ROUTA_TEST_DB_URL;
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const STUB = join(root, 'tests', 'scripts', 'stub-7zz.sh');

test('命令列測試客戶端：對模擬伺服器全數通過', { skip: !DB ? 'ROUTA_TEST_DB_URL 未設定' : false, timeout: 120000 }, async () => {
  chmodSync(STUB, 0o755);
  await exec('psql', [DB, '-XAtq', '-c', 'TRUNCATE routa.notifications, routa.events, routa.cases, routa.users CASCADE']);
  await exec('psql', [DB, '-XAtq', '-f', join(root, 'tests', 'client', 'test-users.sql')]);
  const base = mkdtempSync(join(tmpdir(), 'routa-cli-'));
  const files = join(base, 'files');
  for (const d of ['staging', 'archive', 'work', 'logs']) mkdirSync(join(files, d), { recursive: true });
  writeFileSync(join(base, 'pw'), 'TestPassword1234');
  const token = 'local-selftest-token';
  // 模擬伺服器像 n8n 一樣以 HTTP 呼叫 Ollama 位址（由客戶端啟動的 11436 模擬服務回答）
  const ollamaUrl = 'http://127.0.0.1:11436';
  const ollama = async (body) => {
    const r = await fetch(`${ollamaUrl}/api/generate`, { method: 'POST', body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return (await r.json()).response;
  };
  const { server, port } = await startEmulatedServer({ token, emuOpts: {
    dbUrl: DB, filesDir: files, sevenZip: STUB, pwFile: join(base, 'pw'), env: { ROUTA_OLLAMA_URL: ollamaUrl }, ollama, pdf: async () => '' } });
  let out = '';
  try {
    const r = await exec('node', [join(root, 'tests', 'client', 'routa-api-test.mjs'), '--mode', 'fixed', '--db', 'url', '--files', 'local'], {
      cwd: root, timeout: 110000, env: { ...process.env, ROUTA_BASE_URL: `http://127.0.0.1:${port}`, ROUTA_TEST_GATEWAY_TOKEN: token,
        ROUTA_MOCK_OLLAMA_PORT: '11436', ROUTA_FILES: files, ROUTA_7Z: STUB, ROUTA_PW_FILE: join(base, 'pw') } });
    out = r.stdout;
  } catch (e) {
    out = (e.stdout || '') + (e.stderr || '');
    assert.fail(out);
  } finally {
    server.close();
  }
  for (const id of ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7']) assert.match(out, new RegExp(`✓ ${id} `), out);
  const report = readFileSync(out.match(/報告：(.+)/)[1].trim(), 'utf8');
  assert.match(report, /\| T8 \| .* \| 待整合 \|/);
  assert.doesNotMatch(report, /王小明|48,000|TestPassword/);
});
