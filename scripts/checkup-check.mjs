// Drives the Notion Checkup in a real browser, desktop and phone: count, share card, share buttons, offline, bad files,
// then "Open my notes": the import in /try/, editing, pictures, reload, a second import, Start over.
// Usage: node scripts/build-site.mjs && node scripts/checkup-check.mjs [shots-dir]
import { chromium } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import yazl from 'yazl';

const root = path.resolve('dist/site');
const shots = process.argv[2] ? path.resolve(process.argv[2]) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });
const types = { '.html': 'text/html', '.css': 'text/css', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.png': 'image/png', '.mp4': 'video/mp4', '.js': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };
const srv = http.createServer((req, res) => {
  const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const f = path.join(root, url.endsWith('/') ? url + 'index.html' : url);
  if (!f.startsWith(root) || !fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
  res.end(fs.readFileSync(f));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const fails = [];
const ok = (what, pass, got = '') => { console.log(pass ? 'ok  ' : 'FAIL', what, pass ? '' : got); if (!pass) fails.push(what); };

const MD = path.resolve('test/fixtures/notion-markdown-export.zip');
const HTML = path.resolve('test/fixtures/notion-html-export.zip');
// An export in two parts, zipped inside one file: a page with a picture in part 1, the picture and a second page in part 2.
const zip = async (files) => {
  const z = new yazl.ZipFile();
  for (const [k, v] of Object.entries(files)) z.addBuffer(Buffer.from(v), k);
  z.end();
  const out = [];
  for await (const c of z.outputStream) out.push(c);
  return Buffer.concat(out);
};
const [A, B] = ['a'.repeat(32), 'b'.repeat(32)];
const PARTS = await zip({
  'Export-x-Part-1.zip': await zip({ [`Trip ${A}.md`]: `# Trip\n\nFirst day\n\n![sun.jpg](Trip%20${A}/sun.jpg)\n\nsun.jpg\n\n[tickets.txt](Trip%20${A}/tickets.txt)\n` }),
  'Export-x-Part-2.zip': await zip({ [`Trip ${A}/sun.jpg`]: fs.readFileSync('site/img/import-poster.jpg'), [`Trip ${A}/tickets.txt`]: 'Seat 4A', [`Packing ${B}.md`]: '# Packing\n\n- [ ]  Socks\n' }),
});

const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome' });
// Desktop and phone run side by side, each in its own browser profile.
await Promise.all([
  ['desktop', { viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2 }],
  ['phone', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }],
].map(async ([label, opts]) => {
  const ctx = await b.newContext({ ...opts, acceptDownloads: true });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
  const p = await ctx.newPage();
  p.setDefaultTimeout(10000);
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  p.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
  const shot = async (n, o = {}) => shots && p.screenshot({ path: path.join(shots, `${label}-${n}.png`), ...o });
  const wide = () => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const T = (s) => `${label}: ${s}`;

  await p.goto(`${base}/checkup.html`, { waitUntil: 'networkidle' });
  await shot('1-start');
  // From here the count runs with the network off: nothing can be uploaded.
  const sent = [];
  p.on('request', (r) => !/^(blob|data):/.test(r.url()) && sent.push(r.url()));
  await ctx.setOffline(true);

  await p.setInputFiles('#zip', { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') });
  ok(T('a file that is not a zip is refused'), /isn't a \.zip/.test(await p.locator('#problem').innerText()));
  await p.setInputFiles('#zip', { name: 'cut.zip', mimeType: 'application/zip', buffer: fs.readFileSync(MD).subarray(0, 9000) });
  await p.locator('#problem', { hasText: 'complete .zip' }).waitFor({ timeout: 5000 }).then(() => ok(T('a cut-short zip is explained'), true), () => ok(T('a cut-short zip is explained'), false));

  await p.setInputFiles('#zip', HTML);
  await p.locator('#headline', { hasText: '224 blocks' }).waitFor({ timeout: 10000 });
  ok(T('HTML export: no Markdown note'), !/Comments, page icons/.test(await p.locator('#left').innerText()));
  await p.locator('#again').click();
  await p.setInputFiles('#zip', MD);
  await p.locator('#headline', { hasText: 'About 338 blocks' }).waitFor({ timeout: 10000 });
  ok(T('verdict compares to the cap'), /about 7% of the 5,000/.test(await p.locator('#verdict').innerText()));
  for (const [v, want] of [['new', '4,662 more'], ['old', 'no block limit'], ['team', 'about 34% of that'], ['paid', 'no block limit']]) {
    await p.locator(`input[name=plan][value=${v}]`).check({ force: true });
    const t = await p.locator('#verdict').innerText();
    ok(T(`plan "${v}" changes the answer`), t.includes(want), t);
  }
  ok(T('says what is left out'), /setup of your database/i.test(await p.locator('#left').innerText()) && /4 pages or databases/.test(await p.locator('#left').innerText()));
  const alt = await p.locator('#card').getAttribute('aria-label');
  ok(T('card has counts and no titles'), /338 blocks.*8 pages.*1 database.*270 rows/.test(alt) && !/Habit|Journal/.test(alt), alt);
  const dl = p.waitForEvent('download');
  await p.locator('#save').click();
  const file = await (await dl).path();
  const bytes = fs.readFileSync(file);
  ok(T('Save the image gives a 1200x630 PNG'), bytes.readUInt32BE(16) === 1200 && bytes.readUInt32BE(20) === 630);
  if (shots) fs.copyFileSync(file, path.join(shots, `${label}-card.png`));
  await p.locator('#copy').click();
  const clip = await p.evaluate(() => navigator.clipboard.readText());
  ok(T('Copy text and link'), clip === 'My Notion has about 338 blocks. New free one-person workspaces stop at 5,000. Check yours: https://ownyournotes.io/checkup.html', clip);
  ok(T('nothing was requested while checking'), sent.length === 0, sent.join());
  ok(T('no sideways scroll'), (await wide()) <= 0);
  await p.evaluate(() => scrollTo(0, 0));
  await p.locator('#result').scrollIntoViewIfNeeded();
  await shot('2-result', { fullPage: true });
  await ctx.setOffline(false);

  // Open the notes in the app.
  await p.locator('#open').click();
  await p.getByRole('button', { name: 'Open my notes' }).waitFor({ timeout: 60000 });
  await p.getByRole('heading', { name: 'Your notes are in' }).waitFor({ timeout: 90000 });
  ok(T('import counts match the checkup'), /8 pages, 1 database with 270 rows/.test(await p.locator('.imp').innerText()), await p.locator('.imp').innerText());
  await shot('3-imported');
  await p.getByRole('button', { name: 'Open my notes' }).click();
  const menu = async () => { if (label === 'phone') await p.getByRole('button', { name: 'Open pages' }).click(); };
  const tree = p.locator('ul.tree[role=tree]');
  await p.getByLabel('Page title').first().waitFor({ timeout: 20000 });
  await menu();
  ok(T('their pages are in the sidebar, no sample ones'), /Habit Tracker/.test(await tree.innerText()) && !/Weekend in Vermont/.test(await tree.innerText()));
  await tree.locator('a', { hasText: 'Habit Tracker' }).first().click();
  await p.locator('th, [role=columnheader]').getByText('Practiced guitar').first().waitFor({ timeout: 10000 });
  await p.waitForTimeout(400);
  await shot('4-database');
  // Edit a page, reload: the change and the notes are still there.
  await menu();
  await tree.locator('a', { hasText: 'Journal' }).first().click();
  await p.locator('.doc .bn-editor').waitFor();
  await p.locator('.doc .bn-editor').click();
  await p.keyboard.press('Control+End');
  await p.keyboard.type(' Added after import.');
  await p.waitForFunction(() => document.querySelector('.save')?.textContent === 'Saved on this device', null, { timeout: 10000 });
  await p.reload();
  await tree.waitFor({ state: 'attached', timeout: 20000 });
  ok(T('the address no longer asks to import'), !p.url().includes('import'));
  await menu();
  await tree.locator('a', { hasText: 'Journal' }).first().click();
  await p.locator('.doc .bn-editor').waitFor();
  ok(T('an edit survives a reload'), (await p.locator('.doc .bn-editor').innerText()).includes('Added after import.'));

  // A second export, added next to the first: edits stay, and its pictures show.
  await p.goto(`${base}/checkup.html`);
  await p.setInputFiles('#zip', { name: 'export.zip', mimeType: 'application/zip', buffer: PARTS });
  await p.locator('#headline', { hasText: 'About 6 blocks' }).waitFor({ timeout: 10000 }); // 2 pages, a line, a picture, a file, a to-do
  await p.locator('#open').click();
  await p.getByRole('button', { name: 'Keep them and add this export' }).click();
  await p.getByRole('heading', { name: 'Your notes are in' }).waitFor({ timeout: 60000 });
  await p.getByRole('button', { name: 'Open my notes' }).click();
  await p.getByLabel('Page title').first().waitFor({ timeout: 20000 });
  await menu();
  const has = await tree.innerText();
  ok(T('first import kept, second added'), /Journal/.test(has) && /Imported from Notion/.test(has), has);
  await p.keyboard.press('Control+k');
  await p.keyboard.type('Trip');
  await p.locator('.modal.search').getByText('Trip').first().click();
  await p.locator('.doc .bn-editor img').first().waitFor({ timeout: 10000 });
  await p.waitForTimeout(800);
  const imgs = await p.locator('.doc .bn-editor img').evaluateAll((is) => is.map((i) => [i.getAttribute('src'), i.naturalWidth]));
  ok(T('pictures from the export show'), imgs.length > 0 && imgs.every(([, w]) => w > 0), JSON.stringify(imgs));
  await shot('5-pictures');
  const got = p.waitForEvent('download', { timeout: 10000 });
  await p.locator('.doc a', { hasText: 'tickets.txt' }).first().click();
  ok(T('a file from the export opens'), fs.readFileSync(await (await got).path(), 'utf8') === 'Seat 4A');

  await p.getByRole('button', { name: 'Start over' }).click();
  await p.getByRole('button', { name: 'Yes, erase my changes' }).click();
  await p.waitForLoadState('load');
  await p.locator('.welcome h1').waitFor({ timeout: 20000 });
  await menu();
  ok(T('Start over goes back to the sample notes'), /Weekend in Vermont/.test(await tree.innerText()) && !/Journal/.test(await tree.innerText()));

  // Straight to the import with no file handed over.
  await p.goto(`${base}/try/?import`);
  await p.locator('.imp input[type=file]').setInputFiles({ name: 'x.zip', mimeType: 'application/zip', buffer: Buffer.from('nope') });
  await p.locator('.imp-bad').waitFor();
  ok(T('a bad file at the import screen is explained'), /That import stopped/.test(await p.locator('.imp-bad').innerText()));
  await p.getByRole('button', { name: 'Look around with sample notes instead' }).click();
  await p.locator('.welcome h1').waitFor({ timeout: 20000 });
  ok(T('no errors in the browser'), errors.length === 0, errors.join('\n'));
  await ctx.close();
}).map((run) => run.catch((e) => ok(`run stopped: ${e.message}`, false))));
await b.close();
srv.close();
console.log(fails.length ? `${fails.length} problem(s)` : 'all good');
process.exit(fails.length ? 1 : 0);
