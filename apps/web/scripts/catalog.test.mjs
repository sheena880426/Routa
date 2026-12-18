import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const catalog = JSON.parse(await readFile(new URL('../src/rule-templates.json', import.meta.url), 'utf8'));

test('170 templates across 32 groups, with independent alternative conditions', () => {
  assert.equal(Object.keys(catalog['依產業']).length, 17);
  assert.equal(Object.keys(catalog['依部門']).length, 14);
  assert.equal(catalog['通用']['一般常用'].length,15);
  const all=Object.values(catalog).flatMap(Object.values).flat();
  assert.equal(all.length,170);
  assert.equal(new Set(all.map(x=>JSON.stringify(x))).size,170);
  assert.equal(all.filter(r=>r.length===4).length,4);
  for (const [group, rules] of Object.entries({ ...catalog['通用'], ...catalog['依產業'], ...catalog['依部門'] })) {
    assert.equal(rules.length,({財務:6,業務:4,物流業:4,法務:6,一般常用:15})[group]||5,group);
    assert.equal(new Set(rules.map(([category]) => category)).size, rules.length, group);
    for (const [category, names, content] of rules) {
      assert.ok(category && names.length && content.length >= 2, group);
      assert.ok([...names, ...content].every(term => term.trim()), category);
    }
  }
});

test('the standalone deployment contains the current catalog and prohibits network connections', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const data = html.match(/<script id="rule-template-data" type="application\/json">(.+)<\/script>/);
  assert.deepEqual(JSON.parse(data[1]), catalog);
  assert.match(html, /default-src 'none'/);
  assert.doesNotMatch(html, /\bconnect-src\b/);
  assert.match(html, /<script id="offline-pdf" type="application\/json">\{"module":/);
});

test('local Secure permits same-origin only and contains no fixture service',async()=>{
  const secure=await readFile(new URL('../secure/index.html',import.meta.url),'utf8');
  const lite=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
  assert.match(secure,/connect-src 'self';/);
  assert.match(secure,/X-Routa-Client/);
  assert.doesNotMatch(secure,/createMock|模擬練習|localhost:|127\.0\.0\.1:/);
  assert.doesNotMatch(lite,/X-Routa-Client|id="analyze"|await fetch\(/);
});
