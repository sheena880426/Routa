// 測試客戶端的自我驗證用：以 HTTP 包裝模擬執行器，讓 routa-api-test.mjs 走真實的
// fetch、multipart 與 JSON。不是正式服務，不可用於部署，真實環境請直接測 n8n。
import http from 'node:http';
import { Emulator, loadWorkflow } from '../workflows/emulator.mjs';

const ROUTES = {
  'POST /webhook/routa/analyze': ['routa-api-analyze.v1.json', '接收分析請求'],
  'POST /webhook/routa/review': ['routa-api-review.v1.json', '接收送審請求'],
  'GET /webhook/routa/review-desk': ['routa-review-desk.v1.json', '開啟審核台'],
  'POST /webhook/routa/review-decision': ['routa-review-desk.v1.json', '送出審核決定'],
};

export function startEmulatedServer({ port = 0, token, emuOpts }) {
  const server = http.createServer(async (req, res) => {
    try {
      const route = ROUTES[`${req.method} ${req.url}`];
      if (!route) { res.writeHead(404).end(); return; }
      // n8n Header Auth：值不符時 n8n 回 403（非 B1 格式，正式環境由入口擋下）
      if (req.headers['x-routa-gateway-token'] !== token) { res.writeHead(403).end('Authorization data is wrong!'); return; }
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const raw = Buffer.concat(chunks);
      const headers = { ...req.headers };
      let body = {};
      const binary = {};
      const ct = headers['content-type'] || '';
      if (ct.startsWith('multipart/form-data')) {
        const form = await new Request('http://x', { method: 'POST', headers: { 'content-type': ct }, body: raw }).formData();
        for (const [k, v] of form.entries()) {
          if (typeof v === 'string') body[k] = v;
          else binary[k] = { data: Buffer.from(await v.arrayBuffer()), fileName: v.name, mimeType: v.type };
        }
      } else if (ct.startsWith('application/json')) {
        try { body = JSON.parse(raw.toString('utf8')); } catch { body = raw.toString('utf8'); }
      }
      const emu = new Emulator(loadWorkflow(route[0]), emuOpts);
      await emu.run(route[1], [{ json: { headers, body }, binary: Object.keys(binary).length ? binary : undefined }]);
      if (!emu.response) { res.writeHead(500).end(JSON.stringify({ message: 'Error in workflow', trace: emu.trace })); return; }
      const h = { ...emu.response.headers };
      if (!h['content-type']) h['content-type'] = 'application/json; charset=utf-8';
      res.writeHead(emu.response.status, h).end(emu.response.raw);
    } catch (e) {
      res.writeHead(500).end(JSON.stringify({ message: e.message }));
    }
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}
