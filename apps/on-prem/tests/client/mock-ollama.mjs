// 固定回應的 Ollama 模擬服務（只在測試時啟動，不打包、不取代真實 Ollama）
//   node tests/client/mock-ollama.mjs            預設 127.0.0.1:11435
//   ROUTA_MOCK_OLLAMA_PORT=11436 node tests/client/mock-ollama.mjs
// 使用時把 .env 的 ROUTA_OLLAMA_URL 改為 http://host.docker.internal:11435 並執行 docker compose up -d
// 測完改回 11434。workflow 不會自動切換到這裡（B1：真實服務故障不得自動改用模擬）。
import http from 'node:http';
import { fixedModel } from '../fixtures/fixed-model.mjs';

export function startMockOllama(port = Number(process.env.ROUTA_MOCK_OLLAMA_PORT || 11435), host = '127.0.0.1') {
  const state = { calls: 0, down: false };
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/api/generate') { res.writeHead(404).end(); return; }
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      state.calls++;
      if (state.down) { res.writeHead(503, { 'Content-Type': 'application/json' }).end('{"error":"mock down"}'); return; }
      let body;
      try { body = JSON.parse(raw); } catch { res.writeHead(400).end(); return; }
      res.writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ model: body.model, response: fixedModel(body), done: true }));
    });
  });
  return new Promise((resolve) => server.listen(port, host, () => resolve({ server, state, port })));
}

if (process.argv[1] && process.argv[1].endsWith('mock-ollama.mjs')) {
  const { port } = await startMockOllama();
  console.log(`固定回應 Ollama 模擬服務：http://127.0.0.1:${port}/api/generate（Ctrl+C 結束）`);
}
