// Phone screenshots (390x844, touch) of the main screens, light and dark, on sample notes made through the API.
// Usage: node scripts/phone-shots.mjs <outdir> <prefix>   (needs `npm run build` first)
// Used to compare the phone layout before and after a change.
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const out = path.resolve(process.argv[2] || 'phone-shots');
const prefix = process.argv[3] || 'phone';
fs.mkdirSync(out, { recursive: true });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-phone-'));
const port = 3941, base = `http://127.0.0.1:${port}`;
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

const plan = await api('POST', '/api/pages', {
  title: 'Weekly review',
  content: [head('This week'), todo('Export the Notion workspace', true), todo('Import it and check the databases', false), para('Notes stay as plain Markdown in the data folder, so nothing is stuck in an app.'), head('Next week'), para('Plan the launch post and ask three people to try the import.')],
});
await api('POST', '/api/pages', { title: 'Meeting notes', parentId: plan.id });
await api('POST', '/api/pages', { title: 'Reading list' });
const db = await api('POST', '/api/pages', { title: 'Content calendar', kind: 'database' });
const schema = (await api('GET', `/api/databases/${db.id}`)).page.schema;
schema.push({ id: 'status', name: 'Status', type: 'select', options: ['Idea', 'Drafting', 'Published'] });
schema.push({ id: 'due', name: 'Due', type: 'date' });
await api('PUT', `/api/databases/${db.id}/schema`, { schema });
for (const [t, s, d] of [['Launch post', 'Drafting', '2026-12-18'], ['Import guide', 'Idea', '2026-12-21'], ['Changelog', 'Published', '2026-12-10']])
  await api('POST', '/api/pages', { parentId: db.id, title: t, props: { status: s, due: d } });

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome' });
for (const scheme of ['light', 'dark']) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, colorScheme: scheme });
  const page = await ctx.newPage();
  const shot = (name) => page.screenshot({ path: path.join(out, `${prefix}-${scheme}-${name}.png`) });
  await page.goto(base + '/');
  await page.waitForSelector('.home');
  await shot('1-home');
  await page.getByRole('button', { name: 'Open pages' }).click();
  await page.waitForTimeout(400);
  await shot('2-drawer');
  await page.locator('.tree a', { hasText: 'Weekly review' }).click();
  await page.waitForSelector('.doc .bn-editor');
  await page.waitForTimeout(400);
  await shot('3-page');
  await page.goto(base + `/p/${db.id}`);
  await page.waitForSelector('.db');
  await page.waitForTimeout(300);
  await shot('4-database');
  await page.goto(base + '/safety');
  await page.waitForSelector('.kpis');
  await shot('5-backups');
  await ctx.close();
}
await browser.close();
srv.kill();
console.log('saved to', out);
