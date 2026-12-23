// One real check of AI against api.anthropic.com with a real Claude key. Everything else is tested
// against test/fake-anthropic.ts; this is the only script that spends money (a few cents: about 25
// small requests). Run after `npm run build`:
//   OYN_ANTHROPIC_API_KEY=sk-ant-... node scripts/ai-live.mjs
// Optional: AI_MODEL=claude-sonnet-5-5 (default: the app's default model).
// It starts its own server on a throwaway data folder, so your notes are never touched.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const key = process.env.OYN_ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY;
if (!key) {
  console.error('Set OYN_ANTHROPIC_API_KEY to a Claude API key.');
  process.exit(2);
}
const port = Number(process.env.PORT || 3971);
const base = `http://127.0.0.1:${port}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-ai-live-'));
const server = spawn(process.execPath, ['dist/server.js'], {
  env: { ...process.env, PORT: String(port), OYN_DATA_DIR: dataDir, OYN_ANTHROPIC_API_KEY: key, OYN_PASSWORD: '' },
  stdio: ['ignore', 'inherit', 'inherit'],
});
const results = [];
const ok = (name, pass, detail) => {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `: ${detail}` : ''}`);
};

async function req(method, url, body) {
  const r = await fetch(base + url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  return r;
}
async function lines(r) {
  const out = [];
  for (const l of (await r.text()).split('\n')) if (l.trim()) out.push(JSON.parse(l));
  return out;
}
const para = (t) => ({ type: 'paragraph', content: [{ type: 'text', text: t, styles: {} }], children: [] });

try {
  for (let i = 0; i < 60; i++) {
    if (await fetch(base + '/api/health').then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  if (process.env.AI_MODEL) await req('PUT', '/api/ai/settings', { model: process.env.AI_MODEL });
  const s = await (await req('GET', '/api/ai/settings')).json();
  ok('key is picked up', s.configured, `model ${s.model}, key ${s.keyHint}`);

  const t = await (await req('POST', '/api/ai/test')).json();
  ok('Claude answers', t.ok === true, t.error || '');

  const deal = await (await req('POST', '/api/pages', { title: 'Riverside Apartments', content: [para('Riverside has 240 units. Offer due Friday. We are under contract.')] })).json();
  await req('POST', '/api/pages', { title: 'Weekend errands', content: [para('Buy milk and fix the bike.')] });
  const ask = await lines(await req('POST', '/api/ai/ask', { question: 'How many units does Riverside have?' }));
  const answer = ask.filter((l) => l.type === 'text').reduce((a, l) => (l.replace ? l.text : a + l.text), '');
  const sources = ask.findLast((l) => l.type === 'sources')?.sources ?? [];
  ok('Ask your notes: right answer', /240/.test(answer), answer.slice(0, 160));
  ok('Ask your notes: cites the note', sources.some((x) => x.id === deal.id && answer.includes(`[${x.n}]`)), sources.map((x) => x.title).join(', '));
  ok('Ask your notes: stream ends cleanly', ask.at(-1)?.type === 'done', ask.find((l) => l.type === 'error')?.error);

  const say = async (question) => (await lines(await req('POST', '/api/ai/ask', { question }))).filter((l) => l.type === 'text').reduce((a, l) => (l.replace ? l.text : a + l.text), '');
  const big = await (await req('POST', '/api/pages', { title: 'Pipeline', kind: 'database' })).json();
  await req('PUT', `/api/databases/${big.id}/schema`, { schema: [{ id: 'title', name: 'Name', type: 'title' }, { id: 's', name: 'Stage', type: 'select', options: ['Sourcing', 'Under contract', 'Closed'] }, { id: 'u', name: 'Units', type: 'number' }] });
  for (let i = 0; i < 150; i++) await req('POST', '/api/pages', { parentId: big.id, title: `Property ${i}`, props: { s: ['Sourcing', 'Under contract', 'Closed'][i % 3], u: i } });
  const counted = await say('In my Pipeline database, how many properties are under contract, and how many units in total?');
  ok('Ask your notes: counts every row (50 properties, 3,725 units)', /\b50\b/.test(counted) && /3,?725/.test(counted), counted.slice(0, 200));
  await req('POST', '/api/pages', { title: 'Car', content: [para('Oil change booked for March 3.')] });
  const synonym = await say('When do I take my automobile in for servicing?');
  ok('Ask your notes: finds a note that uses other words', /March 3/.test(synonym), synonym.slice(0, 200));

  const fix = await lines(await req('POST', '/api/ai/write', { action: 'fix', text: 'teh plan is teh best' }));
  const fixed = fix.filter((l) => l.type === 'text').map((l) => l.text).join('').trim();
  ok('Fix spelling', /the plan is the best/i.test(fixed) && !/teh/.test(fixed), fixed);

  const db = await (await req('POST', '/api/pages', { title: 'Deals', kind: 'database' })).json();
  await req('PUT', `/api/databases/${db.id}/schema`, {
    schema: [
      { id: 'title', name: 'Name', type: 'title' },
      { id: 'stage', name: 'Stage', type: 'select', options: ['Sourcing', 'Under contract', 'Closed'] },
      { id: 'units', name: 'Units', type: 'number' },
    ],
  });
  await req('POST', '/api/pages', { parentId: db.id, title: 'Hilltop', content: [para('Closed in May. 96 units.')] });
  await req('POST', '/api/pages', { parentId: db.id, title: 'Lakeview', content: [para('Still sourcing; seller wants a call. 410 units.')] });
  for (const [col, instruction] of [['stage', 'The deal stage'], ['units', 'Number of units']]) {
    const f = await lines(await req('POST', '/api/ai/fill', { databaseId: db.id, columnId: col, instruction }));
    const errs = f.filter((l) => l.error).map((l) => l.error);
    ok(`Fill with AI: ${col}`, f.at(-1)?.type === 'done' && !errs.length, errs.join('; '));
  }
  const rows = Object.fromEntries((await (await req('GET', `/api/databases/${db.id}`)).json()).rows.map((r) => [r.title, r.props]));
  ok('Fill with AI: right values', rows.Hilltop?.stage === 'Closed' && rows.Lakeview?.stage === 'Sourcing' && rows.Hilltop?.units === 96 && rows.Lakeview?.units === 410, JSON.stringify(rows));
} catch (e) {
  ok('script ran', false, String(e));
} finally {
  server.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.pass).length;
console.log(`\n${results.length - failed} of ${results.length} checks passed.`);
process.exit(failed ? 1 : 0);
