# Routa ｜ 智慧文件分類與安全歸檔

**V2.2.1 · 地端 AI 課堂專題**　使用者可以在同一份清單整理本機文件，或將需要正式留存的文件交給審核人員。

兩份會議紀錄，一份討論彩排，一份涉及調薪。兩份都能歸入「會議紀錄」，但正式歸檔時，需要的保護程度不同。Routa 讓使用者預覽內容、調整分類，再決定文件的去向。

```mermaid
flowchart TD
  A[選擇本機資料夾] --> B[規則分類與敏感提醒]
  B --> C[確認本機分類]
  B --> D[選擇性地端 AI 分析]
  D --> E[採用或修改建議]
  E --> F[複核、清除未送審副本、驗證來源]
  F --> C
  C --> G[指定搬移與復原]
  D --> H[單筆或批次送審]
  H --> I[逐件預覽與審核]
  I --> J[核准後依政策加密歸檔]
  I --> K[附理由退回並隔離]
```

## 三分鐘成果展示

[下載單檔展示頁 HTML](https://github.com/sheena880426/Routa/raw/refs/heads/main/Routa-showcase.html) · [查看檔案](./Routa-showcase.html)

下載後用瀏覽器開啟即可查看整合流程圖和兩段內嵌影片，無須啟動 Docker 或 Ollama。

- **一般整理（14 秒）**　指定搬移、重新整理後恢復工作與復原檔案。
- **AI 分析與安全送審（36 秒）**　批次採用和修改分類、送審前預覽、核准與退回。

影片使用合成文件與 V2.2.1 介面，第二段使用模擬的 AI 與審核 API。

## 主要功能

- 瀏覽器讀取文件，支援規則分類、OCR、批次操作和搬移復原。從資料夾匯入時，同一分頁重新整理後可在 24 小時內選回原資料夾，驗證內容後恢復已保存進度。
- 地端 AI 提供分類與敏感程度建議。可以採用、修改、取消本次結果或送審。僅在使用者確認後移動原件。
- 審核台提供文字節錄或支援格式的圖片預覽。核准時按政策處理歸檔副本，退回時必須填寫原因。文字節錄可能缺少版面及簽章。
- Node.js 與 Docker Compose 自動準備 PostgreSQL、四條 n8n 工作流和服務憑證。整合入口與審核台使用分開的測試身分。

## 在本機試用

**只使用合成資料。** 準備 Git、Node.js 24 或相容版本、Docker Desktop（包含 Compose）、Ollama 與桌面版 Chrome 或 Edge。先啟動 Docker 和 Ollama。首次準備需要網路及足夠空間下載模型與映像。

```sh
git clone https://github.com/sheena880426/Routa.git
cd Routa
ollama pull qwen3:4b
ollama pull qwen3.5:4b
node integration/run.mjs prepare
node tests/samples.mjs
node integration/run.mjs start
```

已附建置完成的網頁。樣本指令會產生獨立的 Routa-demo 資料夾及四份 SHA-256。請用「選擇資料夾」載入該資料夾。

| 用途 | 本機網址 | 帳號 | 密碼存放位置 |
|---|---|---|---|
| 一般視窗 | http://127.0.0.1:8790/ | test-alice | `.local/test-alice` |
| 無痕視窗 | http://127.0.0.1:8790/review-desk | test-reviewer | `.local/test-reviewer` |

停止請執行 `node integration/run.mjs stop`。下次啟動只需執行 `node integration/run.mjs start`。已裝過同名 Docker 專案 routa-v2 的使用者請保留原始目錄、.local 與資料卷。不要在新目錄重新產生舊案件使用的密碼。

> **安全範圍**　限本機課堂測試。入口使用 HTTP Basic，僅綁定 127.0.0.1，請勿將連接埠對外公開。AI 分析會建立地端暫存副本。個人整理不加密原件，正式歸檔加密也不等於傳輸或暫存加密。請勿上傳 .local、資料卷、真實文件或密碼截圖。

## 版本與驗收

| 版本 | 主要變化 |
|---|---|
| V1.0 | Web 與地端流程串接、部署自動化 |
| V2.0 | AI 分類採用、未送審案件結束與審核預覽 |
| V2.1 | 批次採用及送審，逐件審核 |
| V2.2 | 指定搬移、恢復工作與操作按鈕調整 |
| V2.2.1 | 修正 AI 分析後的全選及跨頁選取 |

Mac 實測從兩份待搬移文件中只移動一份，重新整理並恢復工作後成功復原。四份合成檔的 SHA-256 均與原始樣本相同。另一輪核准合約後驗證 7zAES 加密與解密內容，退回的會議紀錄進入隔離區。這些結果驗證了指定案例的檔案完整性，無法據此推算 AI 分類準確率。

## 開發與測試

```sh
cd apps/web
npm ci
npm run build
npm test
cd ../on-prem
npm run check
npm test
cd ../..
node tests/protection.mjs
```

瀏覽器回歸可在 apps/web 安裝 Playwright 的 Chromium，再從根目錄執行 `node tests/select-all.mjs` 與 `node tests/v2.mjs`。這兩項使用模擬 API。資料庫測試會清空測試資料表，只能使用獨立的拋棄式資料庫。

## 團隊分工

| 範圍 | 工作內容 |
|---|---|
| [Web](apps/web/src) | 文件讀取、OCR、規則分類、敏感提醒與搬移復原基礎 |
| [地端](apps/on-prem) | Ollama、n8n、PostgreSQL、案件管理、審核及加密歸檔基礎 |
| [系統整合](integration) | 產品流程設計、部署自動化、跨模組安全判斷、AI 建議採用、批次操作、進度恢復及 [驗收測試](tests) |

本專題由團隊共同完成，整合階段使用 Codex 協助實作與回歸測試。此為整理後的公開快照。第三方元件及授權見 [Web 元件清單](apps/web/vendor/README.md)，PDF.js 與相關資源的授權亦隨建置嵌入網頁。
