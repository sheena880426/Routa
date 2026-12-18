-- Routa 方案 B｜案件狀態資料庫（PostgreSQL 16）
-- 對應 B1 v1.1：S2 保存分析結果、S5 身分與重送、T3 去重、T7 過期與改檔
--
-- 設計原則
--   1. 所有狀態轉換都寫成 SQL 函式，n8n 只呼叫函式，不自己組 UPDATE。
--      一個函式就是一個交易，唯一性與並行由資料庫保證，重啟後仍有效。
--   2. 函式一律接收一個 jsonb 參數、回傳 jsonb。n8n 以 base64 傳入，避免逗號與引號問題。
--   3. 回傳 http 與 body 時，n8n 直接照回應；回傳 action 時，n8n 繼續下一步。
--
-- 可重複執行：CREATE OR REPLACE / IF NOT EXISTS。

CREATE SCHEMA IF NOT EXISTS routa;

-- ── 使用者與角色 ───────────────────────────────────────────────
-- 身分由同源入口驗證後以 X-Routa-User 轉交；這裡只決定此身分能做什麼。
CREATE TABLE IF NOT EXISTS routa.users (
  user_id    text PRIMARY KEY CHECK (user_id ~ '^[A-Za-z0-9._@-]{1,128}$'),
  role       text NOT NULL CHECK (role IN ('submitter', 'reviewer')),
  active     boolean NOT NULL DEFAULT true,
  is_test    boolean NOT NULL DEFAULT false,   -- 測試身分，正式環境應為 0 筆
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ── 設定 ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS routa.settings (
  key   text PRIMARY KEY,
  value text NOT NULL
);
INSERT INTO routa.settings (key, value) VALUES
  ('unsubmitted_ttl_hours', '24'),     -- 未送審副本保留時間
  ('analyzing_stale_seconds', '600'),  -- 分析中超過此秒數視為中斷，可由同一 requestId 接續
  ('approving_stale_seconds', '3600')  -- 歸檔中超過此秒數轉為待對帳
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION routa.setting_int(k text) RETURNS integer
LANGUAGE sql STABLE AS $$ SELECT value::integer FROM routa.settings WHERE key = k $$;

-- ── 案件 ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS routa.cases (
  file_id          uuid PRIMARY KEY,
  submitter        text NOT NULL REFERENCES routa.users (user_id),
  request_id       text NOT NULL CHECK (request_id ~ '^[A-Za-z0-9._:-]{1,128}$'),
  content_sha256   text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  original_name    text NOT NULL,           -- 受控中繼資料，不用作路徑
  extension        text NOT NULL CHECK (extension ~ '^[a-z0-9]{1,10}$'),
  size_bytes       bigint NOT NULL CHECK (size_bytes > 0),
  web_category     text NOT NULL,
  status           text NOT NULL CHECK (status IN (
                     'analyzing', 'analyzed', 'failed', 'file_changed', 'expired',
                     'pending_review', 'approving', 'archived', 'rejected',
                     'archive_failed', 'needs_reconcile')),
  attempts         integer NOT NULL DEFAULT 1,
  last_error       text,
  result           jsonb,   -- 對外回應（B1 第 3 節欄位），重試時原樣回傳
  internal         jsonb,   -- 內部細類、個資、保護理由等，不對外
  analyzing_since  timestamptz,
  expires_at       timestamptz,             -- 只有未送審才有期限；送審後清空
  review_submitted_at timestamptz,
  decided_by       text REFERENCES routa.users (user_id),
  decided_at       timestamptz,
  decision         text CHECK (decision IN ('approve', 'reject')),
  reviewer_category text,                   -- 審核者選的內部細類；NULL 表示不修改
  final_category   text,
  final_need_encrypt boolean,
  archive_path     text,
  archive_sha256   text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (submitter, request_id)            -- B1 第 5 節：同一提交者與 requestId 唯一
);
CREATE INDEX IF NOT EXISTS cases_status_idx ON routa.cases (status);
-- 既有資料庫升級用（CREATE TABLE IF NOT EXISTS 不會補欄位）
ALTER TABLE routa.cases ADD COLUMN IF NOT EXISTS reviewer_category text;
-- 舊案件無 Web 證據時視同要求保護。
ALTER TABLE routa.cases ADD COLUMN IF NOT EXISTS protection_required boolean NOT NULL DEFAULT true;
-- 審核者的說明（退回時必填）。存入前已由 n8n 遮蔽個資樣式
ALTER TABLE routa.cases ADD COLUMN IF NOT EXISTS decision_note text;

-- ── 站內通知：退回或歸檔後通知提交者（不寄 Email，內容不離開本機）──
CREATE TABLE IF NOT EXISTS routa.notifications (
  id         bigserial PRIMARY KEY,
  recipient  text NOT NULL REFERENCES routa.users (user_id),
  file_id    uuid,
  kind       text NOT NULL CHECK (kind IN ('rejected', 'archived')),
  message    text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at    timestamptz
);
CREATE INDEX IF NOT EXISTS notifications_recipient_idx ON routa.notifications (recipient, created_at DESC);

-- 一個案件最多一份正式歸檔（T3）
CREATE UNIQUE INDEX IF NOT EXISTS cases_archive_path_uq ON routa.cases (archive_path)
  WHERE archive_path IS NOT NULL;

-- ── 事件紀錄（只用 ID，不記原始檔名、全文、密碼、核准網址）──────
CREATE TABLE IF NOT EXISTS routa.events (
  id       bigserial PRIMARY KEY,
  file_id  uuid,
  at       timestamptz NOT NULL DEFAULT now(),
  event    text NOT NULL,
  actor    text,
  detail   jsonb
);
CREATE INDEX IF NOT EXISTS events_file_idx ON routa.events (file_id, at);

CREATE OR REPLACE FUNCTION routa.log(fid uuid, ev text, who text, d jsonb DEFAULT NULL)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO routa.events (file_id, event, actor, detail) VALUES (fid, ev, who, d)
$$;

-- ── 共用：錯誤回應 ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION routa.err(http integer, code text, retryable boolean)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('http', http,
           'body', jsonb_build_object('code', code, 'retryable', retryable))
$$;

-- ── 身分檢查 ───────────────────────────────────────────────────
-- 回傳 NULL 表示通過；否則回傳錯誤回應
CREATE OR REPLACE FUNCTION routa.check_user(uid text, need_role text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE u routa.users;
BEGIN
  IF uid IS NULL OR uid = '' THEN
    RETURN routa.err(401, 'UNAUTHENTICATED', false);
  END IF;
  SELECT * INTO u FROM routa.users WHERE user_id = uid;
  IF NOT FOUND OR NOT u.active THEN
    RETURN routa.err(403, 'FORBIDDEN', false);
  END IF;
  IF need_role = 'reviewer' AND u.role <> 'reviewer' THEN
    RETURN routa.err(403, 'FORBIDDEN', false);
  END IF;
  RETURN NULL;
END $$;

-- ══════════════════════════════════════════════════════════════
-- ① 分析開始：登記請求並決定要新做、接續、回放還是拒絕
-- 輸入：submitter, requestId, sha256, originalName, extension, sizeBytes, webCategory, newFileId
-- 回傳：{action:'new'|'resume', fileId} 或 {http, body}
-- ══════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION routa.analyze_begin(p jsonb) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  deny jsonb;
  c routa.cases;
  inserted uuid;
  stale integer := routa.setting_int('analyzing_stale_seconds');
  protect boolean := (p->'protectionRequired') IS DISTINCT FROM 'false'::jsonb;
BEGIN
  deny := routa.check_user(p->>'submitter');
  IF deny IS NOT NULL THEN RETURN deny; END IF;

  INSERT INTO routa.cases (file_id, submitter, request_id, content_sha256, original_name,
                           extension, size_bytes, web_category, protection_required, status, analyzing_since)
  VALUES ((p->>'newFileId')::uuid, p->>'submitter', p->>'requestId', p->>'sha256',
          p->>'originalName', p->>'extension', (p->>'sizeBytes')::bigint,
          p->>'webCategory', protect, 'analyzing', now())
  ON CONFLICT (submitter, request_id) DO NOTHING
  RETURNING file_id INTO inserted;

  IF inserted IS NOT NULL THEN
    PERFORM routa.log(inserted, 'analyze_started', p->>'submitter');
    RETURN jsonb_build_object('action', 'new', 'fileId', inserted);
  END IF;

  -- 已有同一 requestId：鎖住該列再判斷，避免兩個重試同時接續
  SELECT * INTO c FROM routa.cases
   WHERE submitter = p->>'submitter' AND request_id = p->>'requestId'
   FOR UPDATE;

  IF c.content_sha256 <> p->>'sha256'
     OR c.original_name <> p->>'originalName'
     OR c.web_category <> p->>'webCategory'
     OR c.protection_required <> protect
     OR (protect AND c.result->'needEncrypt' = 'false'::jsonb) THEN
    PERFORM routa.log(c.file_id, 'request_conflict', p->>'submitter');
    RETURN routa.err(409, 'REQUEST_CONFLICT', false);
  END IF;

  IF c.status = 'analyzing' AND c.analyzing_since > now() - make_interval(secs => stale) THEN
    RETURN routa.err(409, 'IN_PROGRESS', true);
  END IF;

  IF c.status IN ('analyzing', 'failed') THEN
    -- 中斷或暫時失敗：用原 fileId 接續
    UPDATE routa.cases SET status = 'analyzing', analyzing_since = now(),
           attempts = attempts + 1, last_error = NULL, updated_at = now()
     WHERE file_id = c.file_id;
    PERFORM routa.log(c.file_id, 'analyze_resumed', p->>'submitter');
    RETURN jsonb_build_object('action', 'resume', 'fileId', c.file_id);
  END IF;

  IF c.status = 'expired'
     OR (c.status = 'analyzed' AND c.expires_at IS NOT NULL AND c.expires_at < now()) THEN
    RETURN routa.err(410, 'FILE_EXPIRED', false);
  END IF;

  IF c.status = 'file_changed' THEN
    RETURN routa.err(409, 'FILE_CHANGED', false);
  END IF;

  -- 已分析完成（含已送審、已結案）：回原結果，不重建
  RETURN jsonb_build_object('http', 200, 'body', c.result);
END $$;

-- ② 分析完成：只有 analyzing 能轉為 analyzed
CREATE OR REPLACE FUNCTION routa.analyze_complete(p jsonb) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  fid uuid := (p->>'fileId')::uuid;
  ttl integer := routa.setting_int('unsubmitted_ttl_hours');
  n integer;
BEGIN
  UPDATE routa.cases
     SET status = 'analyzed', result = p->'result', internal = p->'internal',
         analyzing_since = NULL, expires_at = now() + make_interval(hours => ttl),
         updated_at = now()
   WHERE file_id = fid AND status = 'analyzing';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 0 THEN
    RETURN routa.err(500, 'INTERNAL_ERROR', false);
  END IF;
  PERFORM routa.log(fid, 'analyzed', NULL, jsonb_build_object(
    'category', p->'result'->>'category', 'sensitivity', p->'result'->>'sensitivity',
    'needEncrypt', p->'result'->'needEncrypt'));
  RETURN jsonb_build_object('http', 200, 'body', p->'result');
END $$;

-- ③ 分析失敗：可重試的錯誤保留案件，讓同一 requestId 接續
CREATE OR REPLACE FUNCTION routa.analyze_fail(p jsonb) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE fid uuid := (p->>'fileId')::uuid;
BEGIN
  UPDATE routa.cases SET status = 'failed', last_error = p->>'code',
         analyzing_since = NULL, updated_at = now()
   WHERE file_id = fid AND status = 'analyzing';
  PERFORM routa.log(fid, 'analyze_failed', NULL, jsonb_build_object('code', p->>'code'));
  RETURN routa.err(COALESCE((p->>'http')::integer, 503), COALESCE(p->>'code', 'AI_UNAVAILABLE'),
                   COALESCE((p->>'retryable')::boolean, true));
END $$;

-- ══════════════════════════════════════════════════════════════
-- ④ 送審查詢：決定是否要核對暫存雜湊
-- 輸入：submitter, fileId
-- 回傳：{action:'verify', fileId, extension, sha256} 或 {http, body}
-- ══════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION routa.review_lookup(p jsonb) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE deny jsonb; c routa.cases;
BEGIN
  deny := routa.check_user(p->>'submitter');
  IF deny IS NOT NULL THEN RETURN deny; END IF;

  SELECT * INTO c FROM routa.cases WHERE file_id = (p->>'fileId')::uuid;
  -- 不是自己的案件一律當作查無，不透露存在與否
  IF NOT FOUND OR c.submitter <> p->>'submitter' THEN
    RETURN routa.err(404, 'FILE_NOT_FOUND', false);
  END IF;
  RETURN routa.review_decide_status(c);
END $$;

-- 依狀態回應；analyzed 回傳 verify，其他直接回 HTTP
CREATE OR REPLACE FUNCTION routa.review_decide_status(c routa.cases) RETURNS jsonb
LANGUAGE plpgsql AS $$
BEGIN
  IF c.status = 'pending_review' THEN
    RETURN jsonb_build_object('http', 200,
      'body', jsonb_build_object('fileId', c.file_id, 'status', 'pending_review'));
  ELSIF c.status IN ('approving', 'archived', 'rejected', 'archive_failed', 'needs_reconcile') THEN
    RETURN routa.err(409, 'CASE_CLOSED', false);
  ELSIF c.status = 'expired'
     OR (c.status = 'analyzed' AND c.expires_at < now()) THEN
    RETURN routa.err(410, 'FILE_EXPIRED', false);
  ELSIF c.status = 'file_changed' THEN
    RETURN routa.err(409, 'FILE_CHANGED', false);
  ELSIF c.status = 'analyzing' THEN
    RETURN routa.err(409, 'IN_PROGRESS', true);
  ELSIF c.status = 'failed' THEN
    RETURN routa.err(404, 'FILE_NOT_FOUND', false);
  ELSIF c.status = 'analyzed' THEN
    IF (c.result->>'needEncrypt') IS NULL THEN
      RETURN routa.err(500, 'INTERNAL_ERROR', false);
    END IF;
    RETURN jsonb_build_object('action', 'verify', 'fileId', c.file_id,
      'extension', c.extension, 'sha256', c.content_sha256);
  END IF;
  RETURN routa.err(500, 'INTERNAL_ERROR', false);
END $$;

-- ⑤ 送審提交：帶入剛算出的暫存雜湊，鎖列後原子轉為 pending_review
-- 輸入：submitter, fileId, observedSha256（檔案不存在時為 null）
CREATE OR REPLACE FUNCTION routa.review_submit(p jsonb) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE deny jsonb; c routa.cases; r jsonb;
BEGIN
  deny := routa.check_user(p->>'submitter');
  IF deny IS NOT NULL THEN RETURN deny; END IF;

  SELECT * INTO c FROM routa.cases WHERE file_id = (p->>'fileId')::uuid FOR UPDATE;
  IF NOT FOUND OR c.submitter <> p->>'submitter' THEN
    RETURN routa.err(404, 'FILE_NOT_FOUND', false);
  END IF;

  r := routa.review_decide_status(c);
  IF r->>'action' IS NULL THEN RETURN r; END IF;   -- 狀態已變（例如並行送審已成功）

  IF p->>'observedSha256' IS NULL THEN
    UPDATE routa.cases SET status = 'expired', expires_at = NULL, updated_at = now()
     WHERE file_id = c.file_id;
    PERFORM routa.log(c.file_id, 'staging_missing', p->>'submitter');
    RETURN routa.err(410, 'FILE_EXPIRED', false);
  END IF;

  IF p->>'observedSha256' <> c.content_sha256 THEN
    UPDATE routa.cases SET status = 'file_changed', updated_at = now()
     WHERE file_id = c.file_id;
    PERFORM routa.log(c.file_id, 'staging_hash_mismatch', p->>'submitter');
    RETURN routa.err(409, 'FILE_CHANGED', false);
  END IF;

  UPDATE routa.cases SET status = 'pending_review', review_submitted_at = now(),
         expires_at = NULL, updated_at = now()   -- 待審中不套用未送審清理
   WHERE file_id = c.file_id;
  PERFORM routa.log(c.file_id, 'review_submitted', p->>'submitter');
  RETURN jsonb_build_object('http', 200,
    'body', jsonb_build_object('fileId', c.file_id, 'status', 'pending_review'));
END $$;

-- ══════════════════════════════════════════════════════════════
-- ⑥ 審核台：列出待審案件（審核者才能看）
-- ══════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION routa.pending_list(p jsonb) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE deny jsonb;
BEGIN
  deny := routa.check_user(p->>'reviewer', 'reviewer');
  IF deny IS NOT NULL THEN RETURN deny; END IF;
  RETURN jsonb_build_object('http', 200, 'cases', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'fileId', file_id, 'submitter', submitter, 'originalName', original_name,
      'webCategory', web_category, 'submittedAt', review_submitted_at,
      'category', result->>'category', 'reason', result->>'reason',
      'sensitivity', result->>'sensitivity', 'needEncrypt', result->'needEncrypt',
      'internalCategory', internal->>'internalCategory',
      'needsReview', internal->'needsReview') ORDER BY review_submitted_at)
    FROM routa.cases WHERE status = 'pending_review'), '[]'::jsonb));
END $$;

-- ⑦ 審核決定：只有 pending_review 能被決定一次（連點、兩人同時按都只有一次成功）
-- 輸入：reviewer, fileId, decision('approve'|'reject'), category（內部代碼或 null）, note
-- 回傳：{action:'approve'|'reject', case:{...}} 或 {http, body}
CREATE OR REPLACE FUNCTION routa.decision_claim(p jsonb) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE deny jsonb; c routa.cases; d text := p->>'decision';
BEGIN
  deny := routa.check_user(p->>'reviewer', 'reviewer');
  IF deny IS NOT NULL THEN RETURN deny; END IF;
  IF d NOT IN ('approve', 'reject') THEN
    RETURN routa.err(400, 'INVALID_REQUEST', false);
  END IF;

  SELECT * INTO c FROM routa.cases WHERE file_id = (p->>'fileId')::uuid FOR UPDATE;
  IF NOT FOUND THEN RETURN routa.err(404, 'FILE_NOT_FOUND', false); END IF;
  IF c.status <> 'pending_review' THEN
    RETURN routa.err(409, 'CASE_CLOSED', false);
  END IF;

  UPDATE routa.cases
     SET status = CASE WHEN d = 'approve' THEN 'approving' ELSE 'rejected' END,
         decision = d, decided_by = p->>'reviewer', decided_at = now(),
         reviewer_category = NULLIF(p->>'category', ''),
         decision_note = NULLIF(p->>'note', ''), updated_at = now()
   WHERE file_id = c.file_id;
  PERFORM routa.log(c.file_id, 'decision_' || d, p->>'reviewer',
    jsonb_build_object('category', p->>'category', 'hasNote', COALESCE(p->>'note', '') <> ''));
  IF d = 'reject' THEN
    INSERT INTO routa.notifications (recipient, file_id, kind, message)
    VALUES (c.submitter, c.file_id, 'rejected',
            format('「%s」已被審核者退回。原因：%s', c.original_name, COALESCE(NULLIF(p->>'note', ''), '（未填寫）')));
    PERFORM routa.log(c.file_id, 'submitter_notified', NULL, jsonb_build_object('kind', 'rejected'));
  END IF;

  RETURN jsonb_build_object('action', d, 'case', jsonb_build_object(
    'fileId', c.file_id, 'extension', c.extension, 'sha256', c.content_sha256,
    'result', c.result, 'internal', c.internal,
    'reviewerCategory', NULLIF(p->>'category', '')));
END $$;

-- ⑦-b 重新歸檔（對帳）：歸檔失敗或逾時的案件，由審核者觸發重跑。
-- 歸檔腳本可重跑且不覆寫，所以重跑最多仍只有一份正式檔。
CREATE OR REPLACE FUNCTION routa.reconcile_claim(p jsonb) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE deny jsonb; c routa.cases;
BEGIN
  deny := routa.check_user(p->>'reviewer', 'reviewer');
  IF deny IS NOT NULL THEN RETURN deny; END IF;
  SELECT * INTO c FROM routa.cases WHERE file_id = (p->>'fileId')::uuid FOR UPDATE;
  IF NOT FOUND THEN RETURN routa.err(404, 'FILE_NOT_FOUND', false); END IF;
  IF c.status NOT IN ('archive_failed', 'needs_reconcile') THEN
    RETURN routa.err(409, 'CASE_CLOSED', false);
  END IF;
  UPDATE routa.cases SET status = 'approving', decided_at = now(), updated_at = now()
   WHERE file_id = c.file_id;
  PERFORM routa.log(c.file_id, 'reconcile_started', p->>'reviewer');
  RETURN jsonb_build_object('action', 'approve', 'case', jsonb_build_object(
    'fileId', c.file_id, 'extension', c.extension, 'sha256', c.content_sha256,
    'result', c.result, 'internal', c.internal, 'reviewerCategory', c.reviewer_category));
END $$;

-- ⑧ 歸檔結果：只有 approving 能結案
-- 輸入：fileId, ok, finalCategory, finalNeedEncrypt, archivePath, archiveSha256, error
CREATE OR REPLACE FUNCTION routa.archive_finish(p jsonb) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE fid uuid := (p->>'fileId')::uuid; n integer;
BEGIN
  IF (p->>'ok')::boolean THEN
    UPDATE routa.cases SET status = 'archived', final_category = p->>'finalCategory',
           final_need_encrypt = (p->>'finalNeedEncrypt')::boolean,
           archive_path = p->>'archivePath', archive_sha256 = p->>'archiveSha256',
           updated_at = now()
     WHERE file_id = fid AND status IN ('approving', 'needs_reconcile');
  ELSE
    UPDATE routa.cases SET status = 'archive_failed', final_category = p->>'finalCategory',
           final_need_encrypt = (p->>'finalNeedEncrypt')::boolean,
           last_error = p->>'error', updated_at = now()
     WHERE file_id = fid AND status IN ('approving', 'needs_reconcile');
  END IF;
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM routa.log(fid, CASE WHEN (p->>'ok')::boolean THEN 'archived' ELSE 'archive_failed' END,
    NULL, jsonb_build_object('error', p->>'error', 'encrypted', p->'finalNeedEncrypt'));
  IF n = 1 AND (p->>'ok')::boolean THEN
    INSERT INTO routa.notifications (recipient, file_id, kind, message)
    SELECT submitter, file_id, 'archived',
           format('「%s」已核准%s並歸檔（分類 %s）', original_name,
                  CASE WHEN (p->>'finalNeedEncrypt')::boolean THEN '、AES-256 加密' ELSE '' END,
                  p->>'finalCategory')
      FROM routa.cases WHERE file_id = fid;
    PERFORM routa.log(fid, 'submitter_notified', NULL, jsonb_build_object('kind', 'archived'));
  END IF;
  RETURN jsonb_build_object('updated', n = 1);
END $$;

-- ⑧-b 提交者的通知：最新 20 則，回傳後把未讀標為已讀
CREATE OR REPLACE FUNCTION routa.inbox(p jsonb) RETURNS jsonb
LANGUAGE plpgsql AS $$
-- filter：overview（預設；被退回、已歸檔各取最近 size 則）、rejected、archived、all（後三種可分頁）
-- size 1–20（預設 5），page 從 1 開始。只把這次實際回傳的通知標成已讀。
DECLARE
  deny jsonb; uid text := p->>'user';
  f text := COALESCE(NULLIF(p->>'filter', ''), 'overview');
  sz integer := CASE WHEN p->>'size' ~ '^[0-9]{1,3}$' THEN LEAST(GREATEST((p->>'size')::integer, 1), 20) ELSE 5 END;
  pg integer := CASE WHEN p->>'page' ~ '^[0-9]{1,6}$' THEN GREATEST((p->>'page')::integer, 1) ELSE 1 END;
  summary jsonb; items jsonb; ids bigint[]; total integer;
BEGIN
  deny := routa.check_user(uid);
  IF deny IS NOT NULL THEN RETURN deny; END IF;
  IF f NOT IN ('overview', 'rejected', 'archived', 'all') THEN
    RETURN routa.err(400, 'INVALID_REQUEST', false);
  END IF;

  SELECT jsonb_build_object(
           'unread',   count(*) FILTER (WHERE read_at IS NULL),
           'rejected', count(*) FILTER (WHERE kind = 'rejected'),
           'archived', count(*) FILTER (WHERE kind = 'archived'),
           'total',    count(*))
    INTO summary FROM routa.notifications WHERE recipient = uid;

  WITH base AS (
    SELECT n.*,
           row_number() OVER (PARTITION BY n.kind ORDER BY n.created_at DESC, n.id DESC) AS rk_kind,
           row_number() OVER (ORDER BY n.created_at DESC, n.id DESC) AS rk_all
      FROM routa.notifications n WHERE n.recipient = uid
  ), pick AS (
    SELECT * FROM base
     WHERE (f = 'overview' AND rk_kind <= sz)
        OR (f = 'all' AND rk_all > (pg - 1) * sz AND rk_all <= pg * sz)
        OR (f IN ('rejected', 'archived') AND kind = f AND rk_kind > (pg - 1) * sz AND rk_kind <= pg * sz)
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', k.id, 'fileId', k.file_id, 'kind', k.kind, 'message', k.message,
           'at', to_char(k.created_at AT TIME ZONE 'Asia/Taipei', 'MM-DD HH24:MI'),
           'unread', k.read_at IS NULL,
           'fileName', c.original_name, 'category', c.final_category,
           'encrypted', c.final_need_encrypt, 'note', c.decision_note)
           ORDER BY k.created_at DESC, k.id DESC), '[]'::jsonb),
         array_agg(k.id)
    INTO items, ids
    FROM pick k LEFT JOIN routa.cases c ON c.file_id = k.file_id;

  total := CASE f WHEN 'rejected' THEN (summary->>'rejected')::integer
                  WHEN 'archived' THEN (summary->>'archived')::integer
                  ELSE (summary->>'total')::integer END;

  UPDATE routa.notifications SET read_at = now()
   WHERE id = ANY(COALESCE(ids, '{}')) AND read_at IS NULL;

  RETURN jsonb_build_object('http', 200, 'filter', f, 'page', pg, 'size', sz,
           'hasMore', f <> 'overview' AND total > pg * sz, 'summary', summary, 'items', items);
END $$;

-- ⑨ 定期維護：過期、逾時、待對帳。回傳要清理暫存的 fileId
ALTER TABLE routa.cases ADD COLUMN IF NOT EXISTS cancel_started_at timestamptz;
ALTER TABLE routa.cases ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;

CREATE OR REPLACE FUNCTION routa.maintenance() RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  expired jsonb; stale_a integer; stale_r integer;
BEGIN
  WITH x AS (
    UPDATE routa.cases SET status = 'expired', updated_at = now(), expires_at = NULL
     WHERE (status IN ('analyzed', 'failed', 'file_changed')
            OR (status='expired' AND cancel_started_at IS NOT NULL AND cancelled_at IS NULL AND expires_at IS NOT NULL))
       AND COALESCE(expires_at, updated_at + make_interval(hours => routa.setting_int('unsubmitted_ttl_hours'))) < now()
    RETURNING file_id, extension)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('fileId', file_id, 'extension', extension)), '[]')
    INTO expired FROM x;

  UPDATE routa.cases SET status = 'failed', last_error = 'STALE_ANALYZING',
         analyzing_since = NULL, updated_at = now()
   WHERE status = 'analyzing'
     AND analyzing_since < now() - make_interval(secs => routa.setting_int('analyzing_stale_seconds'));
  GET DIAGNOSTICS stale_a = ROW_COUNT;

  UPDATE routa.cases SET status = 'needs_reconcile', updated_at = now()
   WHERE status = 'approving'
     AND decided_at < now() - make_interval(secs => routa.setting_int('approving_stale_seconds'));
  GET DIAGNOSTICS stale_r = ROW_COUNT;

  INSERT INTO routa.events (event, detail) VALUES ('maintenance', jsonb_build_object(
    'expired', jsonb_array_length(expired), 'staleAnalyzing', stale_a, 'toReconcile', stale_r));
  RETURN jsonb_build_object('cleanup', expired, 'staleAnalyzing', stale_a, 'toReconcile', stale_r);
END $$;

-- ── base64 輸入的包裝（給 n8n Postgres 節點用，參數只有一個不含逗號的字串）──
-- Cancel and review contend for the same row. An expired case cannot be
-- submitted, even if cleanup failed between claiming and acknowledging it.
CREATE OR REPLACE FUNCTION routa.cancel_analysis(p jsonb) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE c routa.cases; uid text := p->>'submitter';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM routa.users WHERE user_id=uid AND role='submitter' AND active) THEN
    RETURN routa.err(403,'FORBIDDEN',false);
  END IF;
  SELECT * INTO c FROM routa.cases WHERE file_id=(p->>'fileId')::uuid AND submitter=uid FOR UPDATE;
  IF NOT FOUND THEN RETURN routa.err(404,'FILE_NOT_FOUND',false); END IF;
  IF c.status NOT IN ('analyzed','expired') OR c.review_submitted_at IS NOT NULL THEN
    RETURN routa.err(409,'CASE_CLOSED',false);
  END IF;
  IF c.cancelled_at IS NULL THEN
    IF c.cancel_started_at IS NULL THEN
      UPDATE routa.cases SET status='expired', cancel_started_at=now(), updated_at=now(),
        -- One fallback cleanup if the client disconnects before confirmation.
        expires_at=now()+interval '15 minutes', result=NULL, internal=NULL
        WHERE file_id=c.file_id;
      PERFORM routa.log(c.file_id,'cancel_started',uid);
    END IF;
    IF c.cancel_started_at IS NULL OR (p->>'cleaned') IS DISTINCT FROM 'true' THEN
      RETURN jsonb_build_object('action','clean','fileId',c.file_id,'extension',c.extension);
    END IF;
    UPDATE routa.cases SET cancelled_at=now(), updated_at=now(), expires_at=NULL WHERE file_id=c.file_id;
    PERFORM routa.log(c.file_id,'analysis_cancelled',uid);
  END IF;
  RETURN jsonb_build_object('http',200,'body',jsonb_build_object('fileId',c.file_id,'status','cancelled','cleaned',true));
END $$;

CREATE OR REPLACE FUNCTION routa.preview_lookup(p jsonb) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE c routa.cases; deny jsonb;
BEGIN
  deny := routa.check_user(p->>'reviewer','reviewer');
  IF deny IS NOT NULL THEN RETURN deny; END IF;
  SELECT * INTO c FROM routa.cases WHERE file_id=(p->>'fileId')::uuid AND status='pending_review';
  IF NOT FOUND THEN RETURN routa.err(404,'FILE_NOT_FOUND',false); END IF;
  RETURN jsonb_build_object('action','preview','fileId',c.file_id,'extension',c.extension,'sha256',c.content_sha256);
END $$;

CREATE OR REPLACE FUNCTION routa.call(fn text, b64 text) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE arg jsonb := convert_from(decode(b64, 'base64'), 'UTF8')::jsonb; r jsonb;
BEGIN
  IF fn NOT IN ('analyze_begin', 'analyze_complete', 'analyze_fail', 'review_lookup',
                'review_submit', 'pending_list', 'decision_claim', 'reconcile_claim',
                'archive_finish', 'inbox', 'preview_lookup', 'cancel_analysis') THEN
    RAISE EXCEPTION 'unknown function %', fn;
  END IF;
  EXECUTE format('SELECT routa.%I($1)', fn) INTO r USING arg;
  RETURN r;
END $$;
