// Routa 方案 B｜地端共用核心（B1 v1.1）
//
// 這個檔案是唯一來源：
//   - Node.js 測試直接 require 它
//   - scripts/build-workflows.mjs 會把它原樣嵌入每個 n8n Code 節點
// 所以這裡不能 require 任何套件，只能用參數傳入的 crypto。
// 修改後請執行 `node scripts/build-workflows.mjs` 重新產生 workflow，並跑 `npm test`。

function createRoutaCore(crypto) {
  'use strict';

  // ── 常數 ─────────────────────────────────────────────────────
  const LIMITS = {
    maxFileBytes: 10485760,       // B1 第 3 節聯調上限 10 MiB
    modelHeadChars: 2000,         // 送模型：前段
    modelTailChars: 1000,         // 送模型：末段（個資常在文末簽名、聯絡資訊）
    extractCapChars: 200000,      // 擷取上限；超過即視為截斷、無法排除風險
    reasonMaxChars: 60,
    noteMaxChars: 200,            // 審核者說明（退回原因）
    lowConfidence: 0.7,
  };

  // 本版支援格式與分析路徑（B1：先驗收 TXT、DOCX、PNG，其餘沿用 v0.8 支援格式）
  const ROUTES = {
    txt: 'text', md: 'text', csv: 'text',
    pdf: 'pdf',
    docx: 'office', xlsx: 'office', pptx: 'office',
    png: 'image', jpg: 'image', jpeg: 'image', webp: 'image', gif: 'image', bmp: 'image',
  };

  const EXTERNAL_CATEGORIES = ['CONTRACT', 'INVOICE', 'MEETING', 'OTHER'];
  // 內部細類（電腦製造業）：文件階層參考 ISO 9001 一至四階（制度、程序、規格、紀錄）
  // 「所屬單位」不放在這裡，由上傳者或來源資料夾決定，不交給 AI 猜。
  const INTERNAL_CATEGORIES = ['CONTRACT', 'INVOICE', 'HR', 'MEETING', 'POLICY', 'PROCEDURE', 'SPEC', 'RECORD', 'CODE', 'PHOTO', 'OTHER'];
  // 舊代碼對應：v1 的 DESIGN 併入 SPEC（舊案件、舊模型輸出仍可處理）
  const LEGACY_CATEGORIES = { DESIGN: 'SPEC' };
  const SENSITIVITIES = ['機密', '內部', '未知'];
  const CATEGORY_NAMES = {
    CONTRACT: '合約與協議', INVOICE: '財務與採購單據', HR: '人事與個資', MEETING: '會議紀錄',
    POLICY: '管理制度與章程', PROCEDURE: '程序書與作業指導書', SPEC: '技術規格與設計', RECORD: '表單與品質紀錄',
    CODE: '程式碼與韌體', PHOTO: '一般照片', OTHER: '待人工判斷',
  };
  // 內部細類的基本敏感度（S3：只作基準，個資與不確定性會往上調）
  const BASE_SENSITIVITY = {
    CONTRACT: '機密', INVOICE: '機密', HR: '機密', MEETING: '內部',
    POLICY: '內部', PROCEDURE: '內部', RECORD: '內部', PHOTO: '內部',
    SPEC: '機密',   // 產品規格、圖面、BOM 屬營業秘密
    CODE: '機密',   // 原始碼、韌體屬營業秘密
    OTHER: '未知',
  };
  const normalizeCategory = (c) => LEGACY_CATEGORIES[c] || c;
  // B1 第 3 節：CONTRACT、INVOICE、OTHER 預設加密；HR 對外為 OTHER，也加密
  const ENCRYPT_BY_DEFAULT = ['CONTRACT', 'INVOICE', 'OTHER', 'HR'];

  const ERRORS = {
    INVALID_REQUEST: [400, false], UNAUTHENTICATED: [401, false], FORBIDDEN: [403, false],
    FILE_NOT_FOUND: [404, false], IN_PROGRESS: [409, true], REQUEST_CONFLICT: [409, false],
    FILE_CHANGED: [409, false], CASE_CLOSED: [409, false], FILE_EXPIRED: [410, false],
    FILE_TOO_LARGE: [413, false], UNSUPPORTED_TYPE: [415, false],
    AI_UNAVAILABLE: [503, true], SERVICE_UNAVAILABLE: [503, true], INTERNAL_ERROR: [500, false],
  };

  function error(code) {
    const [http, retryable] = ERRORS[code] || ERRORS.INTERNAL_ERROR;
    return { http, body: { code: ERRORS[code] ? code : 'INTERNAL_ERROR', retryable } };
  }

  // ── 小工具 ───────────────────────────────────────────────────
  const RE = {
    requestId: /^[A-Za-z0-9._:-]{1,128}$/,
    userId: /^[A-Za-z0-9._@-]{1,128}$/,
    uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    ext: /^[a-z0-9]{1,10}$/,
    sha256: /^[0-9a-f]{64}$/,
  };

  function header(headers, name) {
    if (!headers) return undefined;
    const v = headers[name] ?? headers[name.toLowerCase()];
    return Array.isArray(v) ? v[0] : v;
  }

  function sha256Hex(buffer) {
    return crypto.createHash('sha256').update(buffer).digest('hex');
  }

  function newFileId() {
    return crypto.randomUUID();
  }

  // 只保留檔名本身（去掉路徑與控制字元），作為受控中繼資料；永遠不拿來當路徑
  function cleanFileName(name) {
    const base = String(name ?? '').split(/[\\/]/).pop();
    return base.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 255);
  }

  function extensionOf(name) {
    const lower = cleanFileName(name).toLowerCase();
    const i = lower.lastIndexOf('.');
    const ext = i > 0 ? lower.slice(i + 1) : '';
    return RE.ext.test(ext) ? ext : '';
  }

  function toBase64Json(obj) {
    return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');
  }

  // ── 請求驗證 ─────────────────────────────────────────────────
  // 身分：同源入口驗證登入後以 X-Routa-User 轉交（入口須先移除外來的同名標頭）
  function checkCommonHeaders(headers, expectedClient) {
    if (header(headers, 'x-routa-client') !== expectedClient) return error('INVALID_REQUEST');
    const user = header(headers, 'x-routa-user');
    if (!user) return error('UNAUTHENTICATED');
    if (!RE.userId.test(user)) return error('FORBIDDEN');
    return null;
  }

  // binaries：{ 欄位名: { fileName, mimeType, fileSize? } }，sizes：{ 欄位名: bytes }
  function validateAnalyzeRequest({ headers, body, binaries, sizes }) {
    const bad = checkCommonHeaders(headers, 'secure-web');
    if (bad) return { ok: false, response: bad };

    const keys = Object.keys(binaries || {});
    const requestId = body?.requestId;
    const webCategory = body?.webCategory;
    if (keys.length !== 1
        || typeof requestId !== 'string' || !RE.requestId.test(requestId)
        || typeof webCategory !== 'string' || !webCategory.trim() || webCategory.length > 64) {
      return { ok: false, response: error('INVALID_REQUEST') };
    }

    const key = keys[0];
    const fileName = cleanFileName(binaries[key].fileName);
    const size = Number(sizes?.[key]);
    if (!fileName || !Number.isFinite(size) || size <= 0) {
      return { ok: false, response: error('INVALID_REQUEST') };
    }
    if (size > LIMITS.maxFileBytes) return { ok: false, response: error('FILE_TOO_LARGE') };

    const extension = extensionOf(fileName);
    if (!ROUTES[extension]) return { ok: false, response: error('UNSUPPORTED_TYPE') };

    return {
      ok: true,
      submitter: header(headers, 'x-routa-user'),
      requestId,
      webCategory: webCategory.trim(),
      // Only an explicit multipart false with a compatible Web category can opt out.
      protectionRequired: body.protectionRequired !== 'false' || !['MEETING','PENDING'].includes(webCategory),
      binaryKey: key,
      originalName: fileName,
      extension,
      route: ROUTES[extension],
      sizeBytes: size,
    };
  }

  function validateReviewRequest({ headers, body }) {
    const bad = checkCommonHeaders(headers, 'secure-web');
    if (bad) return { ok: false, response: bad };
    const keys = body && typeof body === 'object' ? Object.keys(body) : [];
    if (keys.length !== 1 || typeof body.fileId !== 'string' || !RE.uuid.test(body.fileId)) {
      return { ok: false, response: error('INVALID_REQUEST') };
    }
    return { ok: true, submitter: header(headers, 'x-routa-user'), fileId: body.fileId };
  }

  function validateDecisionRequest({ headers, body }) {
    const bad = checkCommonHeaders(headers, 'routa-review-desk');
    if (bad) return { ok: false, response: bad };
    const b = body || {};
    const category = b.category === undefined || b.category === null || b.category === '' ? null : normalizeCategory(b.category);
    const note = b.note === undefined || b.note === null ? '' : b.note;
    if (typeof b.fileId !== 'string' || !RE.uuid.test(b.fileId)
        || !['approve', 'reject', 'retry'].includes(b.decision)
        || (category !== null && !INTERNAL_CATEGORIES.includes(category))
        || typeof note !== 'string' || note.length > 500) {
      return { ok: false, response: error('INVALID_REQUEST') };
    }
    // 說明會通知提交者並存檔：先遮蔽個資樣式；退回必須寫原因
    const cleanNote = sanitizeText(note, LIMITS.noteMaxChars);
    if (b.decision === 'reject' && !cleanNote) return { ok: false, response: error('INVALID_REQUEST') };
    return { ok: true, reviewer: header(headers, 'x-routa-user'), fileId: b.fileId, decision: b.decision, category, note: cleanNote };
  }

  // ── 檔名提示（S3：英文依詞界、移除泛詞；Secure 只當提示，不略過內容分析）──
  const FILENAME_RULES = [
    { code: 'CONTRACT', zh: ['合約', '契約', '保密協議', '工作說明書'], en: ['contract', 'agreement', 'nda', 'sow'] },
    { code: 'HR', zh: ['履歷', '人事', '薪資', '身分證'], en: ['resume', 'cv', 'payroll'] },
    { code: 'INVOICE', zh: ['發票', '收據', '報價單', '採購單', '請款單'], en: ['invoice', 'receipt', 'quotation', 'po'] },
    { code: 'MEETING', zh: ['會議紀錄', '會議記錄', '會議'], en: ['meeting', 'minutes'] },
    { code: 'POLICY', zh: ['管理辦法', '章程', '品質手冊', '規章', '政策'], en: ['policy', 'manual', 'charter'] },
    { code: 'PROCEDURE', zh: ['程序書', '作業指導書', '作業流程', '標準作業'], en: ['sop', 'procedure', 'wi'] },
    { code: 'SPEC', zh: ['規格書', '規格', '圖面', '設計稿', '測試規範', '工程變更', '設計變更'], en: ['spec', 'specification', 'bom', 'drawing', 'datasheet', 'design', 'ecn', 'ecr', 'eco'] },
    { code: 'RECORD', zh: ['檢驗報告', '測試報告', '稽核報告', '紀錄表', '記錄表', '檢查表'], en: ['report', 'checklist', 'record'] },
  ];

  function filenameHint(name) {
    const lower = cleanFileName(name).toLowerCase().replace(/\.[a-z0-9]{1,10}$/, '');
    const words = lower.split(/[^a-z0-9]+/).filter(Boolean);
    for (const r of FILENAME_RULES) {
      if (r.zh.some((k) => lower.includes(k)) || r.en.some((k) => words.includes(k))) return r.code;
    }
    return null;
  }

  // ── 個資與敏感詞（本機全文掃描，補模型只看部分內容的缺口）────────
  const PII_PATTERNS = [
    ['national_id', /(?<![A-Za-z0-9])[A-Z][12489]\d{8}(?!\d)/],
    ['mobile', /(?<!\d)09\d{2}[-\s]?\d{3}[-\s]?\d{3}(?!\d)/],
    ['email', /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/],
    ['bank_account', /(帳號|帳戶)[^\d\n]{0,6}\d[\d-]{8,}/],
    ['salary', /(薪資|月薪|年薪|薪水|調薪|底薪|salary|payroll)/i],
    ['health', /(病歷|就診|診斷|處方|病史)/],
  ];

  function scanSensitive(text) {
    const kinds = [];
    for (const [kind, re] of PII_PATTERNS) if (re.test(text)) kinds.push(kind);
    return { found: kinds.length > 0, kinds };
  }

  // 把個資樣式遮掉，確保 reason、審核說明不含原值
  function sanitizeText(text, maxChars) {
    let s = String(text ?? '').replace(/[\u0000-\u001f\u007f<>]/g, ' ');
    s = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[已遮蔽]')
      .replace(/[A-Z][12489]\d{8}/g, '[已遮蔽]')
      .replace(/\d[\d,\-\s]{4,}\d/g, '[已遮蔽]');
    return s.replace(/\s+/g, ' ').trim().slice(0, maxChars);
  }
  const sanitizeReason = (text) => sanitizeText(text, LIMITS.reasonMaxChars);

  // ── 模型輸入 ─────────────────────────────────────────────────
  function sampleForModel(fullText) {
    const t = String(fullText ?? '');
    const { modelHeadChars: h, modelTailChars: tl } = LIMITS;
    if (t.length <= h + tl) return { sample: t, partial: false };
    return { sample: t.slice(0, h) + '\n……（中略）……\n' + t.slice(-tl), partial: true };
  }

  // 分類說明（電腦製造業）。RULES 放在內容前，OUTPUT 放在內容後
  const PROMPT_RULES = [
    `category 只能是以下代碼之一：${INTERNAL_CATEGORIES.join('、')}。`,
    'CONTRACT=合約或協議（保密協議 NDA、工作說明書 SOW、採購合約；雙方約定權利義務，通常有簽署欄）、',
    'INVOICE=財務與採購單據（發票、收據、報價單、採購單、請款單）、HR=人事或個資（履歷、薪資、員工資料）、MEETING=會議紀錄、',
    'POLICY=管理制度與章程（品質手冊、管理辦法、公司政策；說明原則與權責）、',
    'PROCEDURE=程序書或作業指導書（SOP、WI、開發或品管流程；描述步驟與流程，例如 ECN 的申請與簽核步驟）、',
    'SPEC=技術規格與設計（產品規格書、工程圖面、BOM、測試規範、設計稿、工程變更通知 ECN/ECR/ECO；說明變更了哪些設計或料號）、',
    'RECORD=表單與紀錄（檢驗報告、測試報告、稽核紀錄、已填寫的表單）、',
    'CODE=程式碼或韌體、PHOTO=一般照片、OTHER=無法判斷。',
    'containsPersonalData：內容有姓名配合身分證、電話、地址、薪資、病歷、帳號等可識別個人的資料時為 true。',
    'reason 只寫判斷依據，不可抄錄任何個資原值。',
  ];
  const PROMPT_OUTPUT = [
    '只回傳 JSON，格式：',
    '{"category":"代碼","confidence":0到1的數字,"reason":"20字內中文理由","containsPersonalData":true或false}',
  ];

  function buildTextModelBody(model, sample, note) {
    return {
      model,
      system: '你是檔案分類助手，只能回傳 JSON，不要任何其他文字。',
      // 刻意不放檔名：Secure 依內容判斷，避免檔名主導結果
      prompt: ['請依內容判斷這個檔案屬於哪一類。', ...PROMPT_RULES,
        `內容${note || ''}：`, sample || '（無）', ...PROMPT_OUTPUT].join('\n'),
      format: 'json', stream: false, think: false, options: { temperature: 0.1 },
    };
  }

  function buildImageModelBody(model, base64) {
    return {
      model,
      system: '你是檔案分類助手，只能回傳 JSON，不要任何其他文字。',
      prompt: ['請判斷這張圖片屬於哪一類檔案。', ...PROMPT_RULES, ...PROMPT_OUTPUT].join('\n'),
      images: [base64],
      format: 'json', stream: false, think: false, options: { temperature: 0.1 },
    };
  }

  // ── 模型輸出（T6：缺欄、型別錯誤一律視為不完整，不猜）──────────
  function parseModelResponse(raw) {
    const problems = [];
    let obj = null;
    try {
      obj = JSON.parse(String(raw ?? '').replace(/```json|```/g, '').trim());
    } catch (e) {
      problems.push('not_json');
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      if (!problems.length) problems.push('not_object');
      return { complete: false, problems };
    }
    if (typeof obj.category === 'string') obj.category = normalizeCategory(obj.category.trim().toUpperCase());
    if (!INTERNAL_CATEGORIES.includes(obj.category)) problems.push('category');
    if (typeof obj.confidence !== 'number' || !(obj.confidence >= 0 && obj.confidence <= 1)) problems.push('confidence');
    if (typeof obj.reason !== 'string' || !obj.reason.trim()) problems.push('reason');
    if (typeof obj.containsPersonalData !== 'boolean') problems.push('containsPersonalData');
    return {
      complete: problems.length === 0,
      problems,
      category: INTERNAL_CATEGORIES.includes(obj.category) ? obj.category : null,
      confidence: typeof obj.confidence === 'number' ? obj.confidence : null,
      reason: typeof obj.reason === 'string' ? obj.reason : '',
      containsPersonalData: typeof obj.containsPersonalData === 'boolean' ? obj.containsPersonalData : null,
    };
  }

  // ── 分類映射與保護政策（S4：分析與核准共用，只升不降）────────
  function toExternalCategory(internal) {
    return EXTERNAL_CATEGORIES.includes(internal) ? internal : 'OTHER';
  }

  const RANK = { 內部: 0, 未知: 1, 機密: 2 };
  function maxSensitivity(...values) {
    return values.filter((v) => v in RANK).sort((a, b) => RANK[b] - RANK[a])[0] || '未知';
  }

  // 輸入：sensitivity、containsPersonalData（true/false/null）、internalCategory、previous
  function protectionPolicy({ sensitivity, containsPersonalData, internalCategory, previous, protectionRequired }) {
    const reasons = [];
    const prev = previous || {};
    if (protectionRequired !== false) reasons.push('web_or_unknown');
    const sens = maxSensitivity(sensitivity, prev.sensitivity);
    if (sens === '機密') reasons.push('sensitivity_confidential');
    if (sens === '未知') reasons.push('sensitivity_unknown');
    if (containsPersonalData !== false || prev.containsPersonalData === true) reasons.push('personal_data_or_unknown');
    if (ENCRYPT_BY_DEFAULT.includes(internalCategory)) reasons.push('category_policy');
    if (ENCRYPT_BY_DEFAULT.includes(toExternalCategory(internalCategory)) && !reasons.includes('category_policy')) reasons.push('category_policy');
    if (prev.needEncrypt === true) reasons.push('previous_requirement');
    return { sensitivity: sens, needEncrypt: reasons.length > 0, reasons };
  }

  // ── 分析結論 ─────────────────────────────────────────────────
  // input: { requestId, fileId, route, parsed, text:{chars, partial, capped, extractFailed}, localScan, webCategory, originalName }
  function decideAnalysis(input) {
    const { parsed, text = {}, localScan = { found: false, kinds: [] } } = input;
    const unknownReasons = [];
    if (!parsed || !parsed.complete) unknownReasons.push('model_incomplete');
    if (text.extractFailed) unknownReasons.push('extract_failed');   // 圖片讀取失敗也算
    if (input.route !== 'image') {
      if (!text.chars) unknownReasons.push('no_text');
      if (text.capped) unknownReasons.push('text_truncated');
    }

    // 讀不到內容時模型只能猜，分類一律 OTHER 優先複核
    const blind = unknownReasons.includes('no_text') || unknownReasons.includes('extract_failed');
    const internalCategory = parsed && parsed.complete && !blind ? parsed.category : 'OTHER';
    const category = toExternalCategory(internalCategory);
    const personal = localScan.found ? true
      : parsed && parsed.complete ? parsed.containsPersonalData : null;

    let sensitivity;
    if (unknownReasons.length) sensitivity = '未知';
    else if (personal === true || BASE_SENSITIVITY[internalCategory] === '機密') sensitivity = '機密';
    else sensitivity = BASE_SENSITIVITY[internalCategory] || '未知';
    // 已知機密不因資訊不足而降級
    if (localScan.found) sensitivity = '機密';

    const protectionRequired = input.protectionRequired !== false ||
      !['PENDING','MEETING'].includes(input.webCategory) || input.route === 'image' ||
      text.partial === true || localScan.found !== false || !input.localScan ||
      (parsed?.confidence ?? 0) < LIMITS.lowConfidence;
    const policy = protectionPolicy({ sensitivity, containsPersonalData: personal, internalCategory, protectionRequired });

    const parts = [];
    if (protectionRequired) parts.push('保留加密，請複核');
    if (parsed && parsed.complete) parts.push(sanitizeReason(parsed.reason));
    if (localScan.kinds.includes('salary')) parts.push('內容涉及薪資');
    else if (localScan.found) parts.push('內容含個人資料樣式');
    if (unknownReasons.length) parts.push('內容不完整，需人工複核');
    const reason = sanitizeReason(parts.filter(Boolean).join('；')) || '無法判斷，需人工複核';

    const needsReview = protectionRequired || unknownReasons.length > 0 || category === 'OTHER'
      || !parsed || !parsed.complete || (parsed.confidence ?? 0) < LIMITS.lowConfidence;

    return {
      result: {
        requestId: input.requestId,
        fileId: input.fileId,
        category,
        suggestedCategory: internalCategory,
        reason,
        sensitivity: policy.sensitivity,
        needEncrypt: policy.needEncrypt,
      },
      internal: {
        internalCategory,
        protectionRequired,
        containsPersonalData: personal,
        localScanKinds: localScan.kinds,
        unknownReasons,
        modelProblems: parsed ? parsed.problems : ['no_model_output'],
        confidence: parsed ? parsed.confidence : null,
        partialToModel: Boolean(text.partial),
        encryptReasons: policy.reasons,
        needsReview,
        webCategory: input.webCategory,
        filenameHint: input.originalName ? filenameHint(input.originalName) : null,
      },
    };
  }

  // 核准後重算（S4）：審核者改類只能維持或升級保護
  function finalDecision(caseRow, reviewerCategory) {
    const internal = caseRow.internal || {};
    const result = caseRow.result || {};
    const finalInternal = normalizeCategory(reviewerCategory || internal.internalCategory || 'OTHER');
    const policy = protectionPolicy({
      sensitivity: BASE_SENSITIVITY[finalInternal] || '未知',
      containsPersonalData: internal.containsPersonalData ?? null,
      internalCategory: finalInternal,
      protectionRequired: internal.protectionRequired !== false || result.needEncrypt !== false,
      previous: {
        needEncrypt: result.needEncrypt,
        sensitivity: result.sensitivity,
        containsPersonalData: internal.containsPersonalData,
      },
    });
    return {
      finalInternalCategory: finalInternal,
      finalCategory: toExternalCategory(finalInternal),
      categoryChangedFrom: reviewerCategory && reviewerCategory !== internal.internalCategory ? internal.internalCategory : null,
      sensitivity: policy.sensitivity,
      needEncrypt: policy.needEncrypt,
      reasons: policy.reasons,
    };
  }

  // ── 對外回應自我檢查（送出前最後一道；不合法就改回 500）──────────
  function validateAnalyzeResponse(body, expectedRequestId) {
    const problems = [];
    if (!body || typeof body !== 'object') return ['not_object'];
    if (typeof body.requestId !== 'string' || !body.requestId) problems.push('requestId');
    if (expectedRequestId !== undefined && body.requestId !== expectedRequestId) problems.push('requestId_mismatch');
    if (typeof body.fileId !== 'string' || !body.fileId) problems.push('fileId');
    if (body.suggestedCategory !== undefined && (!INTERNAL_CATEGORIES.includes(body.suggestedCategory) ||
        toExternalCategory(body.suggestedCategory) !== body.category)) problems.push('suggestedCategory');
    if (!EXTERNAL_CATEGORIES.includes(body.category)) problems.push('category');
    if (typeof body.reason !== 'string' || !body.reason.trim()) problems.push('reason');
    if (!SENSITIVITIES.includes(body.sensitivity)) problems.push('sensitivity');
    if (typeof body.needEncrypt !== 'boolean') problems.push('needEncrypt');
    if ((body.sensitivity === '機密' || body.sensitivity === '未知') && body.needEncrypt !== true) problems.push('protection');
    if (['CONTRACT', 'INVOICE', 'OTHER'].includes(body.category) && body.needEncrypt !== true) problems.push('protection');
    return problems;
  }

  // ── 審核台 HTML（全部跳脫，內容當純文字）──────────────────────
  function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function renderReviewDesk(cases, decisionUrl) {
    const options = ['<option value="">不修改</option>']
      .concat(INTERNAL_CATEGORIES.map((c) => `<option value="${c}">${c} ${escapeHtml(CATEGORY_NAMES[c])}</option>`)).join('');
    const rows = cases.map((c) => `
      <tr data-file-id="${escapeHtml(c.fileId)}">
        <td><code>${escapeHtml(c.fileId)}</code></td>
        <td>${escapeHtml(c.originalName)}<br><small>提交者 ${escapeHtml(c.submitter)}</small><br><button data-preview>預覽文件</button></td>
        <td>${escapeHtml(c.category)}（細類 ${escapeHtml(c.internalCategory)}）<br><small>Web：${escapeHtml(c.webCategory)}</small></td>
        <td>${escapeHtml(c.sensitivity)}／${c.needEncrypt ? '加密' : '不加密'}${c.needsReview ? '<br><strong>優先複核</strong>' : ''}</td>
        <td>${escapeHtml(c.reason)}</td>
        <td><select name="category">${options}</select><br>
            <input name="note" maxlength="500" placeholder="備註（退回必填）"><br>
            <button data-decision="approve">核准</button> <button data-decision="reject">退回</button>
            <div class="msg"></div></td>
      </tr>`).join('');
    return `<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8">
<meta name="referrer" content="no-referrer"><title>Routa 審核台</title>
<style>body{font-family:system-ui,sans-serif;margin:24px}table{border-collapse:collapse;width:100%}
td,th{border:1px solid #ccc;padding:8px;vertical-align:top;text-align:left}code{font-size:12px}
body{color:#172940;background:#f4f7fb}table,dialog{background:white}button,select,input{font:inherit;margin:4px 2px;padding:6px 9px;border:1px solid #aac1d6;border-radius:7px}button{cursor:pointer;color:#1152a0;background:#edf5ff}button:disabled{opacity:.55}button[data-decision=approve]{color:white;background:#135bb9}button[data-decision=reject]{color:#992721;background:#fff3ef}dialog{width:min(700px,85vw);border:0;border-radius:14px;padding:24px}dialog::backdrop{background:#132641aa}dialog h2{overflow-wrap:anywhere}dialog section{white-space:pre-wrap;overflow-wrap:anywhere;max-height:58vh;overflow:auto;line-height:1.8}dialog img{max-width:100%;max-height:55vh}
.msg{margin-top:4px;color:#555}</style></head><body>
<h1>Routa 審核台</h1>
<p>依 fileId 核准、改類或退回。改類不會解除加密要求；最終保護由地端重算。共 ${cases.length} 筆待審。</p>
<table><thead><tr><th>fileId</th><th>檔案</th><th>建議分類</th><th>敏感性</th><th>理由</th><th>決定</th></tr></thead>
<tbody>${rows || '<tr><td colspan="6">目前沒有待審案件</td></tr>'}</tbody></table>
<dialog id="preview"><button id="close-preview" style="float:right">關閉</button><h2></h2><section aria-live="polite"></section></dialog>
<script>
const dialog=document.getElementById('preview'), viewer=dialog.querySelector('section');
document.getElementById('close-preview').onclick=()=>dialog.close();
let generation=0;
dialog.onclose=()=>{generation++;viewer.replaceChildren()};
document.querySelectorAll('[data-preview]').forEach(btn=>btn.onclick=async()=>{
  const row=btn.closest('tr'), fileId=row.dataset.fileId, seq=++generation;
  dialog.querySelector('h2').textContent=row.cells[1].firstChild.textContent;
  viewer.textContent='正在核對暫存副本…';
  dialog.showModal();
  try{
    const response=await fetch('/review-desk/preview',{method:'POST',cache:'no-store',credentials:'same-origin',
      headers:{'Content-Type':'application/json','X-Routa-Client':'routa-review-desk'},body:JSON.stringify({fileId})});
    const data=await response.json();
    if(seq!==generation)return;
    if(!response.ok||data.fileId!==fileId)throw Error();
    if(data.image && ['image/png','image/jpeg','image/bmp','image/gif','image/webp'].includes(data.mime)){
      const img=new Image();
      img.alt='圖片預覽';
      img.onerror=()=>{if(seq===generation)viewer.textContent='圖片無法顯示，請退回確認。'};
      img.src='data:'+data.mime+';base64,'+data.image;
      viewer.replaceChildren(img);
    }else viewer.textContent=data.text?'文字節錄 · 最多 4,000 字，可能缺少版面、表格或簽章。\\n\\n'+data.text:'沒有可讀文字或圖片超過 4 MiB，請退回確認。';
  }catch{if(seq===generation)viewer.textContent='無法核對副本或案件已結束，請勿核准，重新整理後確認。'}
});
document.querySelectorAll('button[data-decision]').forEach(function (btn) {
  btn.addEventListener('click', async function () {
    var tr = btn.closest('tr'); var msg = tr.querySelector('.msg');
    if(btn.dataset.decision==='reject'&&!tr.querySelector('input').value.trim()){
      msg.textContent='請填寫退回原因';tr.querySelector('input').focus();return;
    }
    tr.querySelectorAll('button').forEach(function (b) { b.disabled = true; });
    var body = { fileId: tr.dataset.fileId, decision: btn.dataset.decision,
      category: tr.querySelector('select').value || null, note: tr.querySelector('input').value };
    try {
      var res = await fetch(${JSON.stringify(decisionUrl)}, { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-Routa-Client': 'routa-review-desk' },
        body: JSON.stringify(body) });
      var data = await res.json();
      if(!res.ok && data.code==='INVALID_REQUEST'){
        msg.textContent='請確認分類與備註，退回原因不可空白';
        tr.querySelectorAll('button').forEach(b=>b.disabled=false);return;
      }
      msg.textContent = res.ok ? ('完成：' + data.status) : ('失敗：' + data.code);
    } catch (e) { msg.textContent = '連線失敗，請重新整理後確認狀態'; }
  });
});
</script></body></html>`;
  }

  // ── 殼層參數檢查（Execute Command 只接受驗證過的值）─────────────
  function assertShellSafe({ fileId, extension, category }) {
    if (fileId !== undefined && !RE.uuid.test(fileId)) throw new Error('unsafe fileId');
    if (extension !== undefined && !RE.ext.test(extension)) throw new Error('unsafe extension');
    if (category !== undefined && !INTERNAL_CATEGORIES.includes(category)) throw new Error('unsafe category');
    return true;
  }

  return {
    LIMITS, ROUTES, EXTERNAL_CATEGORIES, INTERNAL_CATEGORIES, SENSITIVITIES, CATEGORY_NAMES, BASE_SENSITIVITY, RE,
    normalizeCategory,
    error, header, sha256Hex, newFileId, cleanFileName, extensionOf, toBase64Json,
    validateAnalyzeRequest, validateReviewRequest, validateDecisionRequest,
    filenameHint, scanSensitive, sanitizeReason, sanitizeText, sampleForModel,
    buildTextModelBody, buildImageModelBody, parseModelResponse,
    toExternalCategory, maxSensitivity, protectionPolicy, decideAnalysis, finalDecision,
    validateAnalyzeResponse, escapeHtml, renderReviewDesk, assertShellSafe,
  };
}

if (typeof module !== 'undefined' && module.exports) module.exports = { createRoutaCore };
