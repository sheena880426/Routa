// 迷你 n8n 執行器：只為測試本專案產生的 workflow，不是 n8n。
//
// 用途：在沒有 n8n 的環境，依 workflow JSON 的真實連線逐節點執行，驗證膠水程式、
// 分流、錯誤輸出、SQL 函式與殼層腳本串起來的行為。
//   - Code 節點：執行 JSON 內嵌的真實程式（$input、$()、$env、this.helpers）
//   - Postgres：呼叫真實測試資料庫（psql）
//   - Execute Command：執行真實 container-scripts（/opt/routa → repo，/files → 暫存資料夾）
//   - Read/Write Files：真實讀寫暫存資料夾
//   - HTTP Request（Ollama）、Extract From File（PDF）：由測試提供模擬
// 與真 n8n 的差異（例如 multipart 解析、憑證、逾時）需在整合測試確認，見 README。
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const exec = promisify(execFile);
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

export function loadWorkflow(file) {
  return JSON.parse(readFileSync(join(root, 'workflows', file), 'utf8'));
}

export class Emulator {
  // opts: { dbUrl, filesDir, env, ollama(body) → string|throw, pdf(buffer) → text|throw, sevenZip, pwFile }
  constructor(workflow, opts) {
    this.wf = workflow;
    this.opts = opts;
    this.byName = Object.fromEntries(workflow.nodes.map((n) => [n.name, n]));
    this.trace = [];
  }

  mapPath(p) {
    return p.replace(/^\/files\//, this.opts.filesDir + '/');
  }

  // 計算 n8n 運算式：'=...{{ expr }}...'
  evalParam(value, ctx) {
    if (typeof value !== 'string' || !value.startsWith('=')) return value;
    const src = value.slice(1);
    const whole = src.match(/^\{\{([\s\S]*)\}\}$/);
    const run = (expr) => new Function('$json', '$', '$env', `return (${expr});`)(ctx.$json, ctx.$, ctx.$env);
    if (whole && !whole[1].includes('}}')) return run(whole[1]);
    return src.replace(/\{\{([\s\S]*?)\}\}/g, (_, e) => String(run(e)));
  }

  makeCtx(item) {
    const runs = this.runs;
    const $ = (name) => {
      if (!this.byName[name]) throw new Error(`Referenced node doesn't exist: ${name}`);
      const out = runs.get(name);
      return {
        isExecuted: Boolean(out),
        first: () => { if (!out) throw new Error(`Node '${name}' hasn't been executed`); return out[0]; },
        all: () => out || [],
      };
    };
    return { $json: item?.json ?? {}, $, $env: this.opts.env || {} };
  }

  async runNode(node, items) {
    const p = node.parameters;
    const ctx = this.makeCtx(items[0]);
    switch (node.type) {
      case 'n8n-nodes-base.code': {
        const fn = new AsyncFunction('$input', '$', '$env', 'require', '$execution', p.jsCode);
        const helpers = { getBinaryDataBuffer: async (i, key) => {
          const b = items[i]?.binary?.[key];
          if (!b) throw new Error(`no binary ${key}`);
          return b.data;
        } };
        const $input = { first: () => items[0], all: () => items };
        const req = (m) => { if (m === 'crypto') return crypto; throw new Error(`Cannot find module '${m}'`); };
        const out = await fn.call({ helpers }, $input, ctx.$, ctx.$env, req, { id: 'emu' });
        return [out.map((o) => ({ json: o.json ?? {}, binary: o.binary }))];
      }
      case 'n8n-nodes-base.switch': {
        const outputs = p.rules.values.map(() => []);
        for (const it of items) {
          const c = this.makeCtx(it);
          const idx = p.rules.values.findIndex((r) => {
            const cond = r.conditions.conditions[0];
            return this.evalParam(cond.leftValue, c) === cond.rightValue;
          });
          if (idx >= 0) outputs[idx].push(it);
        }
        return outputs;
      }
      case 'n8n-nodes-base.postgres': {
        let q = this.evalParam(p.query, ctx);
        if (p.options?.queryReplacement) {
          const v = this.evalParam(p.options.queryReplacement, ctx);
          if (!/^[A-Za-z0-9+/=]*$/.test(v)) throw new Error('emulator: 參數必須是 base64');
          q = q.replace('$1', `'${v}'`);
        }
        if (this.opts.dbDown || this.opts.dbDownNodes?.includes(node.name)) throw new Error('connect ECONNREFUSED');
        const { stdout } = await exec('psql', [this.opts.dbUrl, '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-c', q]);
        return [[{ json: { r: JSON.parse(stdout.trim()) } }]];
      }
      case 'n8n-nodes-base.executeCommand': {
        const cmd = this.evalParam(p.command, ctx)
          .replaceAll('/opt/routa/', join(root, 'container-scripts') + '/')
          .replaceAll('/files/', this.opts.filesDir + '/');
        try {
          const { stdout, stderr } = await exec('sh', ['-c', cmd], { env: { ...process.env,
            ROUTA_FILES: this.opts.filesDir, ROUTA_7Z: this.opts.sevenZip, ROUTA_PW_FILE: this.opts.pwFile, ...(this.opts.execEnv || {}) } });
          return [[{ json: { exitCode: 0, stdout: stdout.trim(), stderr } }]];
        } catch (e) {
          throw new Error(`Command failed: ${e.stderr || e.message}`);
        }
      }
      case 'n8n-nodes-base.readWriteFile': {
        if (p.operation === 'write') {
          const path = this.mapPath(this.evalParam(p.fileName, ctx));
          const key = this.evalParam(p.dataPropertyName, ctx);
          if (this.opts.writeFails) throw new Error('ENOSPC: no space left on device');
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, items[0].binary[key].data);
          return [[{ json: { fileName: path }, binary: items[0].binary }]];
        }
        const path = this.mapPath(this.evalParam(p.fileSelector, ctx));
        const data = readFileSync(path);
        return [[{ json: {}, binary: { [p.options.dataPropertyName]: { data, fileName: path.split('/').pop() } } }]];
      }
      case 'n8n-nodes-base.extractFromFile': {
        const text = await this.opts.pdf(items[0].binary[p.binaryPropertyName].data);
        return [[{ json: { text } }]];
      }
      case 'n8n-nodes-base.httpRequest': {
        const body = JSON.parse(this.evalParam(p.jsonBody, ctx));
        const url = this.evalParam(p.url, ctx);
        this.lastOllama = { url, body };
        const response = await this.opts.ollama(body);
        return [[{ json: { model: body.model, response, done: true } }]];
      }
      case 'n8n-nodes-base.respondToWebhook': {
        const o = p.options;
        const headers = Object.fromEntries(o.responseHeaders.entries.map((e) => [e.name.toLowerCase(), this.evalParam(e.value, ctx)]));
        const raw = this.evalParam(p.responseBody, ctx);
        this.response = { status: Number(this.evalParam(o.responseCode, ctx)), headers, raw,
          body: p.respondWith === 'json' || (headers['content-type'] || '').startsWith('application/json') ? JSON.parse(raw) : raw };
        return [items];
      }
      case 'n8n-nodes-base.webhook':
      case 'n8n-nodes-base.scheduleTrigger':
        return [items];
      default:
        throw new Error(`emulator: 不支援的節點 ${node.type}`);
    }
  }

  // 從觸發節點開始依連線執行（v1 執行順序：單一項目、一次只走一條分支）
  async run(triggerName, inputItems) {
    this.runs = new Map();
    this.response = null;
    const queue = [[triggerName, inputItems]];
    let steps = 0;
    while (queue.length) {
      if (++steps > 200) throw new Error('emulator: 步驟過多，可能有迴圈');
      const [name, items] = queue.shift();
      const node = this.byName[name];
      let outputs;
      try {
        outputs = await this.runNode(node, items);
      } catch (e) {
        if (node.onError !== 'continueErrorOutput') {
          this.trace.push(`${name} ✗ ${e.message}`);
          this.error = { node: name, message: e.message };
          return this;   // 真 n8n：未處理錯誤，Webhook 回 500，由入口轉成 B1 格式
        }
        outputs = [[], items.map((it) => ({ json: { ...it.json, error: e.message } }))];
      }
      this.runs.set(name, outputs.find((o) => o.length) || []);
      this.trace.push(name);
      const conns = this.wf.connections[name]?.main || [];
      outputs.forEach((out, idx) => {
        if (!out.length) return;
        for (const c of conns[idx] || []) queue.push([c.node, out]);
      });
    }
    return this;
  }
}
