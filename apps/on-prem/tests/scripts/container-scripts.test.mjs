// 測試 container-scripts/*.sh 的流程控制（S6、S7、T3）
// 使用假 7-Zip，不驗證真正的 AES-256；真實 7-Zip 驗證見 tests/anomaly-tests.sh 與整合測試。
// 執行：node --test tests/scripts/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ARCHIVE = join(root, 'container-scripts', 'routa-archive.sh');
const FILESH = join(root, 'container-scripts', 'routa-files.sh');
const STUB = join(root, 'tests', 'scripts', 'stub-7zz.sh');
chmodSync(STUB, 0o755);

function setup(content = '合成合約內容 甲方 乙方') {
  const dir = mkdtempSync(join(tmpdir(), 'routa-'));
  for (const d of ['staging', 'archive', 'work']) mkdirSync(join(dir, d));
  writeFileSync(join(dir, 'pw'), 'TestPassword1234');
  const fid = crypto.randomUUID();
  const buf = Buffer.from(content);
  writeFileSync(join(dir, 'staging', `${fid}.txt`), buf);
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  return { dir, fid, sha };
}

function run(script, args, dir, extraEnv = {}) {
  const out = execFileSync('sh', [script, ...args], {
    env: { ...process.env, ROUTA_FILES: dir, ROUTA_7Z: STUB, ROUTA_PW_FILE: join(dir, 'pw'), ...extraEnv },
  }).toString().trim();
  return out.startsWith('{') ? JSON.parse(out) : out;
}

test('加密歸檔：驗證成功才發布，工作區清空，暫存保留給 n8n 依紀錄結果清理', () => {
  const { dir, fid, sha } = setup();
  const r = run(ARCHIVE, [fid, 'txt', 'CONTRACT', '1', sha], dir);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.encrypted, true);
  assert.equal(r.archivePath, join(dir, 'archive', 'CONTRACT', `${fid}.txt.7z`));
  assert.ok(existsSync(r.archivePath));
  assert.deepEqual(readdirSync(join(dir, 'work')), []);
  assert.ok(existsSync(join(dir, 'staging', `${fid}.txt`)));
});

test('不加密歸檔：複製並驗證雜湊', () => {
  const { dir, fid, sha } = setup('一般會議');
  const r = run(ARCHIVE, [fid, 'txt', 'MEETING', '0', sha], dir);
  assert.equal(r.ok, true);
  assert.equal(r.archiveSha256, sha);
});

test('T3 重跑不產生第二份成品', () => {
  const { dir, fid, sha } = setup();
  const a = run(ARCHIVE, [fid, 'txt', 'CONTRACT', '1', sha], dir);
  const b = run(ARCHIVE, [fid, 'txt', 'CONTRACT', '1', sha], dir);
  assert.equal(b.ok, true);
  assert.equal(b.alreadyArchived, true);
  assert.equal(b.archiveSha256, a.archiveSha256);
  assert.equal(readdirSync(join(dir, 'archive', 'CONTRACT')).length, 1);
});

test('暫存被改動：拒絕歸檔，不產生正式檔，暫存保留', () => {
  const { dir, fid } = setup();
  const r = run(ARCHIVE, [fid, 'txt', 'CONTRACT', '1', 'a'.repeat(64)], dir);
  assert.deepEqual(r, { ok: false, error: 'source_hash_mismatch' });
  assert.ok(!existsSync(join(dir, 'archive', 'CONTRACT')));
  assert.ok(existsSync(join(dir, 'staging', `${fid}.txt`)));
});

for (const [op, error] of [['a', 'encrypt_failed'], ['t', 'verify_failed'], ['e', 'verify_failed']]) {
  test(`模擬 7-Zip ${op} 失敗（磁碟滿或損壞）：${error}，不發布、不遺失來源`, () => {
    const { dir, fid, sha } = setup();
    const r = run(ARCHIVE, [fid, 'txt', 'CONTRACT', '1', sha], dir, { STUB_FAIL: op });
    assert.deepEqual(r, { ok: false, error });
    assert.ok(!existsSync(join(dir, 'archive', 'CONTRACT', `${fid}.txt.7z`)));
    assert.ok(existsSync(join(dir, 'staging', `${fid}.txt`)));
    assert.deepEqual(readdirSync(join(dir, 'work')), []);
  });
}

test('正式檔已存在但內容不符：拒絕覆寫', () => {
  const { dir, fid, sha } = setup();
  mkdirSync(join(dir, 'archive', 'CONTRACT'));
  const dest = join(dir, 'archive', 'CONTRACT', `${fid}.txt.7z`);
  writeFileSync(dest, 'someone else');
  const r = run(ARCHIVE, [fid, 'txt', 'CONTRACT', '1', sha], dir);
  assert.deepEqual(r, { ok: false, error: 'dest_exists_mismatch' });
  assert.equal(readFileSync(dest, 'utf8'), 'someone else');
});

test('密碼檔不存在：不歸檔', () => {
  const { dir, fid, sha } = setup();
  const r = run(ARCHIVE, [fid, 'txt', 'CONTRACT', '1', sha], dir, { ROUTA_PW_FILE: join(dir, 'nope') });
  assert.deepEqual(r, { ok: false, error: 'password_unavailable' });
});

test('參數注入一律拒絕', () => {
  const { dir, sha } = setup();
  assert.equal(run(ARCHIVE, ['x"; touch /tmp/pwned; "', 'txt', 'CONTRACT', '1', sha], dir).error, 'bad_file_id');
  assert.equal(run(ARCHIVE, [crypto.randomUUID(), '../x', 'CONTRACT', '1', sha], dir).error, 'bad_extension');
  assert.equal(run(ARCHIVE, [crypto.randomUUID(), 'txt', '../../etc', '1', sha], dir).error, 'bad_category');
  assert.equal(run(FILESH, ['hash', '../../etc/passwd', 'txt'], dir).error, 'bad_file_id');
});

test('routa-files.sh：hash、clean、quarantine', () => {
  const { dir, fid, sha } = setup();
  assert.deepEqual(run(FILESH, ['hash', fid, 'txt'], dir), { exists: true, sha256: sha });
  assert.deepEqual(run(FILESH, ['hash', crypto.randomUUID(), 'txt'], dir), { exists: false });
  assert.equal(run(FILESH, ['quarantine', fid, 'txt', 'rejected'], dir).ok, true);
  assert.ok(existsSync(join(dir, 'quarantine', 'rejected', `${fid}.txt`)));
  assert.ok(!existsSync(join(dir, 'staging', `${fid}.txt`)));
  const s2 = setup();
  assert.equal(run(FILESH, ['clean', s2.fid, 'txt'], s2.dir).ok, true);
  assert.ok(!existsSync(join(s2.dir, 'staging', `${s2.fid}.txt`)));
  assert.equal(run(FILESH, ['quarantine', s2.fid, 'txt', 'other'], s2.dir).error, 'bad_kind');
});

test('歸檔腳本的分類白名單與 lib 一致', async () => {
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  const { createRoutaCore } = require('../../lib/routa-core.js');
  const cats = createRoutaCore(crypto).INTERNAL_CATEGORIES;
  const src = readFileSync(ARCHIVE, 'utf8');
  assert.match(src, new RegExp(`\\^\\(${cats.join('\\|')}\\)\\$`));
  const { dir, fid, sha } = setup();
  assert.equal(run(ARCHIVE, [fid, 'txt', 'PROCEDURE', '1', sha], dir).ok, true);
  assert.equal(run(ARCHIVE, [crypto.randomUUID(), 'txt', 'DESIGN', '1', sha], dir).error, 'bad_category');
});
