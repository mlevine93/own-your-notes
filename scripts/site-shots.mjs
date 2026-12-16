// Real screenshots of the app for the landing page. Sample content, made through the app's own API.
// Usage: node scripts/site-shots.mjs <outdir>   (needs `npm run build` first)
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const out = path.resolve(process.argv[2] || 'site-shots');
fs.mkdirSync(out, { recursive: true });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-site-'));
const port = 3940, base = `http://127.0.0.1:${port}`;
const srv = spawn('node', ['dist/server.js'], { env: { ...process.env, OYN_DATA_DIR: data, PORT: String(port) }, stdio: 'ignore' });
for (let i = 0; i < 50; i++) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 200)); }

const api = async (method, url, body) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error(`${method} ${url} ${r.status} ${await r.text()}`);
  return r.json();
};
const para = (t) => ({ type: 'paragraph', content: [{ type: 'text', text: t, styles: {} }], children: [] });
const head = (t, level = 2) => ({ type: 'heading', props: { level }, content: [{ type: 'text', text: t, styles: {} }], children: [] });
const todo = (t, checked) => ({ type: 'checkListItem', props: { checked }, content: [{ type: 'text', text: t, styles: {} }], children: [] });
const bullet = (t) => ({ type: 'bulletListItem', content: [{ type: 'text', text: t, styles: {} }], children: [] });

// A page with several real versions (each saved from a different "device", so they don't fold together).
const plan = await api('POST', '/api/pages', { title: 'Q1 plan' });
let rev = plan.head_rev;
const versions = [
  [head('Goals'), bullet('Move the team wiki out of Notion'), bullet('Weekly review every Friday')],
  [head('Goals'), bullet('Move the team wiki out of Notion'), bullet('Weekly review every Friday'), head('This week'), todo('Export the Notion workspace', true), todo('Import it and check the databases', false)],
  [head('Goals'), bullet('Move the team wiki out of Notion'), bullet('Weekly review every Friday'), bullet('Write every day, even badly'), head('This week'), todo('Export the Notion workspace', true), todo('Import it and check the databases', true), todo('Share the board with the team', false), para('Notes stay as plain Markdown in the data folder, so nothing is stuck in an app.')],
];
for (const [i, content] of versions.entries()) rev = (await api('PUT', `/api/pages/${plan.id}`, { baseRev: rev, content, clientId: `device-${i}` })).rev;

// A database shown as a board.
const db = await api('POST', '/api/pages', { title: 'Content calendar', kind: 'database' });
const schema = (await api('GET', `/api/databases/${db.id}`)).page.schema;
schema.push({ id: 'status', name: 'Status', type: 'select', options: ['Idea', 'Drafting', 'Editing', 'Published'] });
schema.push({ id: 'due', name: 'Due', type: 'date' });
schema.push({ id: 'tags', name: 'Tags', type: 'multi_select', options: ['Guide', 'Story', 'Update'] });
await api('PUT', `/api/databases/${db.id}/schema`, { schema });
const rows = [
  ['How we moved off Notion in an afternoon', 'Published', '2026-12-02', ['Story']],
  ['Self-hosting on a $5 server', 'Editing', '2026-12-18', ['Guide']],
  ['Five habits for a tidy workspace', 'Drafting', '2026-12-21', ['Guide']],
  ['Year in review', 'Drafting', '2026-12-30', ['Story']],
  ['Board view tips', 'Idea', null, ['Guide']],
  ['What changed in January', 'Idea', null, ['Update']],
  ['Keeping notes for ten years', 'Idea', null, ['Story']],
];
for (const [title, status, due, tags] of rows) await api('POST', '/api/pages', { parentId: db.id, title, props: { status, due, tags } });
await api('PUT', `/api/databases/${db.id}/views`, { views: [{ id: 'table', name: 'Table', type: 'table' }, { id: 'board', name: 'Board', type: 'board', groupBy: 'status' }, { id: 'cal', name: 'Calendar', type: 'calendar', dateCol: 'due' }] });

const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome' });
const ctx = await b.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
await ctx.addInitScript(([id]) => localStorage.setItem(`oyn:view:${id}`, 'board'), [db.id]);
const p = await ctx.newPage();
const snap = async (name) => { await p.waitForTimeout(700); await p.screenshot({ path: path.join(out, name), type: 'jpeg', quality: 82 }); };

await p.goto(`${base}/p/${db.id}`);
await p.locator('.board-card').first().waitFor();
await snap('board.jpg');

// Same database as a calendar.
await p.getByRole('tab', { name: 'Calendar' }).click();
await p.locator('.cal').waitFor();
await snap('calendar.jpg');

await p.goto(`${base}/p/${plan.id}`);
await p.locator('.doc .bn-editor').waitFor();
await p.getByRole('button', { name: 'History' }).click();
await p.locator('.history-list li').nth(1).click().catch(() => {});
await snap('history.jpg');

await p.goto(`${base}/import`);
await p.locator('input[type=file]').setInputFiles(path.resolve('test/fixtures/notion-markdown-export.zip'));
await p.getByRole('button', { name: 'Import' }).click();
await p.locator('.report').waitFor({ timeout: 30000 });
await snap('import.jpg');

await p.goto(`${base}/safety`);
await snap('safety.jpg');

const phone = await b.newContext({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
await phone.addInitScript(([id]) => localStorage.setItem(`oyn:view:${id}`, 'board'), [db.id]);
const pp = await phone.newPage();
await pp.goto(`${base}/p/${plan.id}`);
await pp.locator('.doc .bn-editor').waitFor();
await pp.waitForTimeout(700);
await pp.screenshot({ path: path.join(out, 'phone.jpg'), type: 'jpeg', quality: 82 });

// The Markdown copy on disk, for the "files you own" section.
await new Promise((r) => setTimeout(r, 2500));
const md = path.join(data, 'markdown');
const list = (d, pre = '') => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? [pre + e.name + '/', ...list(path.join(d, e.name), pre + '  ')] : [pre + e.name]);
fs.writeFileSync(path.join(out, 'markdown-tree.txt'), list(md).join('\n'));
fs.writeFileSync(path.join(out, 'q1-plan.md'), fs.readFileSync(path.join(md, 'Q1 plan.md'), 'utf8'));
await b.close();
srv.kill();
console.log('ok', out, data);
