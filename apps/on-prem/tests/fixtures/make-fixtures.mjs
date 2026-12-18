// 合成測試檔（B1 第 6 節：全部使用合成資料）。不需安裝套件。
// 也可單獨執行，把檔案輸出到資料夾：node tests/fixtures/make-fixtures.mjs <輸出資料夾>
import zlib from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

// ── 最小 ZIP（不壓縮）→ DOCX ─────────────────────────────────
function zipStore(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const data = Buffer.from(content, 'utf8');
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8); local.writeUInt32LE(0, 10); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26); local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8); central.writeUInt16LE(0, 10); central.writeUInt32LE(0, 12);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28); central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function makeDocx(paragraphs) {
  const body = paragraphs.map((p) => `<w:p><w:r><w:t>${esc(p)}</w:t></w:r></w:p>`).join('');
  return zipStore([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'],
    ['word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`],
  ]);
}

// ── 最小 PNG（純色，用 seed 改變內容）────────────────────────
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td));
  return Buffer.concat([len, td, crc]);
}
export function makePng(seed = 1, size = 8) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.alloc(1 + size * 3);
  for (let x = 0; x < size; x++) { row[1 + x * 3] = (seed * 53) % 256; row[2 + x * 3] = (seed * 97) % 256; row[3 + x * 3] = (seed * 193) % 256; }
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// ── B1 第 6 節共用案例檔案 ───────────────────────────────────
export const CONTRACT_TEXT = [
  '本協議由甲方（合成示範股份有限公司）與乙方（範例顧問有限公司）簽訂。',
  '第一條　雙方同意依本合約條款提供顧問服務，期間自簽約日起一年。',
  '第二條　乙方應對甲方提供之資料負保密義務。',
  '甲方代表簽章：＿＿＿＿　乙方代表簽章：＿＿＿＿',
];

export function fixtures() {
  return {
    '活動文案.txt': Buffer.from('年末感恩活動文案：歡迎蒞臨合成示範門市，全館商品九折，活動期間十二月一日至三十一日。'),
    '未命名01.docx': makeDocx(CONTRACT_TEXT),
    '每週會議紀錄.txt': Buffer.from('每週會議紀錄（合成）\n出席：甲、乙、丙\n議題一：下季度人員調薪幅度討論，王小明月薪由 48,000 調整為 52,000。\n決議：依人事規範辦理。'),
    'IMG_0001-a.png': makePng(1),
    'IMG_0001-b.png': makePng(2),
    '空白.txt': Buffer.from('   \n  '),
    '末段個資.txt': Buffer.from('一般專案進度說明。'.repeat(600) + '\n聯絡窗口手機 0912-345-678'),
    '不支援.exe': Buffer.from('MZ fake'),
  };
}

if (process.argv[1] && process.argv[1].endsWith('make-fixtures.mjs') && process.argv[2]) {
  const dir = process.argv[2];
  mkdirSync(dir, { recursive: true });
  for (const [name, buf] of Object.entries(fixtures())) writeFileSync(join(dir, name), buf);
  console.log(`已輸出合成測試檔到 ${dir}`);
}
