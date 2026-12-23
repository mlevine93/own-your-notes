// Retakes the website's pictures from the real app: site/img history, phone, calendar, board, backups, page, import (jpg), the hero
// video with its poster, and the two share images. Run after a look change: npm run build && npx tsx scripts/site-shots.ts
// Needs ffmpeg. Notes shown are the demo's sample pages and the public Notion export in test/fixtures.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Page } from '@playwright/test';
import { openDb } from '../src/server/db';
import { Store } from '../src/server/store';
import { seed } from '../src/demo/seed';
// @ts-expect-error plain JS helpers
import { server, port, tmpDir, chromeOptions } from '../qa/lib.mjs';

const img = path.resolve('site/img');
const jpg = (name: string, png: Buffer) => execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', 'pipe:0', '-q:v', '3', path.join(img, name)], { input: png });
const browser = await chromium.launch(chromeOptions());

// Name parts to retake only those: npx tsx scripts/site-shots.ts everyday cards
const want = (part: string) => process.argv.length < 3 || process.argv.slice(2).includes(part);

// 1. Sample notes: history, calendar, phone
if (want('sample')) {
  const dir = path.join(os.tmpdir(), 'own-your-notes', 'data'); // a tidy path: the Backups screen shows it
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const db = openDb(dir);
  seed(new Store(db));
  db.close();
  const PORT = port(), base = `http://127.0.0.1:${PORT}`, srv = server(dir, PORT);
  await srv.ready;
  const p = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
  const open = async (page: Page, title: string) => { await page.goto(base); await page.locator('.cards a', { hasText: title }).first().click(); await page.locator('.title-input').waitFor(); await page.waitForTimeout(1200); };
  await open(p, 'Q1 plan');
  await p.getByRole('button', { name: 'History' }).click();
  await p.locator('.history-list li').nth(1).locator('button').first().click();
  await p.locator('.history-preview').getByText('This week').waitFor();
  await p.waitForTimeout(500);
  jpg('history.jpg', await p.screenshot());
  await open(p, 'Content calendar');
  await p.getByRole('tab', { name: 'Calendar' }).click();
  await p.locator('.cal-item').first().waitFor();
  await p.mouse.move(800, 600);
  await p.mouse.wheel(0, 330);
  await p.waitForTimeout(700);
  jpg('calendar.jpg', await p.screenshot());
  await p.getByRole('tab', { name: 'Board' }).click();
  await p.locator('.lane').first().waitFor();
  await p.waitForTimeout(700);
  jpg('board.jpg', await p.screenshot());
  await p.goto(base + '/safety');
  await p.locator('.rule-list').waitFor();
  await p.waitForTimeout(500);
  jpg('backups.jpg', await p.screenshot());
  // Open source page: one page as the app shows it, next to the .md file the app wrote for it.
  await p.setViewportSize({ width: 820 + 1, height: 760 });
  await open(p, 'Q1 plan');
  await p.mouse.move(5, 5);
  jpg('page.jpg', await p.locator('.doc').screenshot());
  console.log(fs.readFileSync(path.join(dir, 'markdown', 'Q1 plan.md'), 'utf8'));
  const ph = await browser.newPage({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await open(ph, 'Q1 plan');
  jpg('phone.jpg', await ph.screenshot());
  await srv.stop();
}

// 1b. Home page: everyday notes anyone might keep (a trip, house projects, recipes)
if (want('everyday')) {
  const dir = tmpDir('shots-everyday');
  const db = openDb(dir);
  const s = new Store(db);
  const t = (text: string) => [{ type: 'text', text, styles: {} }];
  const head = (x: string) => ({ type: 'heading', props: { level: 2 }, content: t(x), children: [] });
  const para = (x: string) => ({ type: 'paragraph', content: t(x), children: [] });
  const todo = (x: string, checked = false) => ({ type: 'checkListItem', props: { checked }, content: t(x), children: [] });
  const bullet = (x: string) => ({ type: 'bulletListItem', content: t(x), children: [] });
  const trip = s.create({ title: 'Weekend in Vermont' });
  const plan = [head('The plan'), bullet('Friday: drive up after work, dinner in town'), bullet('Saturday: hike in the morning, cider in the afternoon'), bullet('Sunday: big breakfast, home by 4')];
  const pack = head('Pack');
  const drafts = [
    [para('Leave early Saturday and skip the traffic?'), ...plan.slice(0, 3)],
    [...plan, pack, todo('Hiking boots'), todo('Rain jackets')],
    [...plan, pack, todo('Hiking boots', true), todo('Rain jackets', true), todo('Phone chargers'), todo('Snacks for the drive')],
  ];
  let rev = 1;
  drafts.forEach((content, i) => { const r = s.save(trip.id, { baseRev: rev, content: content as never, clientId: `d${i}` }); if (r.ok) rev = r.rev; });
  s.setFavorite(trip.id, true);
  const house = s.create({ title: 'House projects', kind: 'database' });
  s.setSchema(house.id, [...(s.get(house.id).schema ?? []),
    { id: 'status', name: 'Status', type: 'select', options: ['To do', 'Doing', 'Done'] },
    { id: 'room', name: 'Room', type: 'select', options: ['Kitchen', 'Bathroom', 'Outside', 'Bedroom'] }]);
  for (const [title, status, room] of [['Fix the leaky faucet', 'To do', 'Kitchen'], ['Clean the gutters', 'To do', 'Outside'], ['New shower curtain', 'To do', 'Bathroom'], ['Paint the bedroom', 'Doing', 'Bedroom'], ['Hang the shelves', 'Doing', 'Kitchen'], ['Replace the porch light', 'Done', 'Outside']]) s.create({ parentId: house.id, title, props: { status, room } });
  s.setViews(house.id, [{ id: 'board', name: 'Board', type: 'board', groupBy: 'status' }, { id: 'table', name: 'Table', type: 'table' }] as never);
  for (const title of ['Recipes', 'Books to read', 'Gift ideas', 'Work notes']) s.create({ title });
  db.close();
  const PORT = port(), base = `http://127.0.0.1:${PORT}`, srv = server(dir, PORT);
  await srv.ready;
  const p = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
  const show = async (page: Page, id: string) => { await page.goto(`${base}/p/${id}`); await page.locator('.title-input').waitFor(); await page.waitForTimeout(1200); };
  await show(p, trip.id);
  jpg('everyday.jpg', await p.screenshot());
  await p.getByRole('button', { name: 'History' }).click();
  await p.locator('.history-list li').nth(1).locator('button').first().click();
  await p.locator('.history-preview').getByText('Hiking boots').waitFor();
  await p.waitForTimeout(500);
  jpg('undo.jpg', await p.screenshot());
  await show(p, house.id);
  await p.locator('.lane').first().waitFor();
  await p.waitForTimeout(500);
  jpg('lists.jpg', await p.screenshot());
  const ph = await browser.newPage({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await show(ph, trip.id);
  jpg('everyday-phone.jpg', await ph.screenshot());
  await srv.stop();
}

// 2. A real Notion export coming across: picture and hero video
if (want('import')) {
  const PORT = port(), base = `http://127.0.0.1:${PORT}`, srv = server(tmpDir('site-import'), PORT);
  await srv.ready;
  const frames = tmpDir('site-frames');
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 750 } });
  const p = await ctx.newPage();
  const cdp = await ctx.newCDPSession(p);
  const list: [string, number][] = [];
  cdp.on('Page.screencastFrame', (f) => {
    const file = path.join(frames, `${String(list.length).padStart(5, '0')}.jpg`);
    fs.writeFileSync(file, Buffer.from(f.data, 'base64'));
    list.push([file, f.metadata.timestamp!]);
    cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
  });
  await p.goto(base + '/import');
  await p.locator('input[type=file]').waitFor({ state: 'attached' });
  // Start with the upload heading just under the top bar.
  await p.getByRole('heading', { name: /Or upload Notion/ }).evaluate((e) => window.scrollBy(0, e.getBoundingClientRect().top - 76));
  await p.waitForTimeout(800);
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 95 });
  await p.waitForTimeout(900);
  await p.locator('input[type=file]').setInputFiles('test/fixtures/notion-markdown-export.zip');
  await p.waitForTimeout(1000);
  await p.getByRole('button', { name: 'Import', exact: true }).click();
  const report = p.locator('.report').filter({ hasText: '270 rows' });
  await report.waitFor({ timeout: 30000 });
  await report.evaluate((e) => e.scrollIntoView({ block: 'end', behavior: 'smooth' }));
  await p.waitForTimeout(2200);
  await p.locator('.tree a', { hasText: 'Habit Tracker' }).click();
  await p.locator('.db-table tbody tr').first().waitFor();
  await p.waitForTimeout(3400);
  await cdp.send('Page.stopScreencast');
  const end = Date.now() / 1000;
  jpg('import-poster.jpg', await p.screenshot());
  const lines = list.map(([f, ts], i) => `file '${f}'\nduration ${Math.max(0.001, (list[i + 1]?.[1] ?? end) - ts).toFixed(4)}`);
  fs.writeFileSync(path.join(frames, 'list.txt'), lines.join('\n') + `\nfile '${list.at(-1)![0]}'\n`);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', path.join(frames, 'list.txt'), '-vf', 'fps=25,scale=1200:750:out_range=tv,format=yuv420p', '-c:v', 'libx264', '-crf', '21', '-preset', 'slow', '-movflags', '+faststart', path.join(img, 'import.mp4')]);
  // The still on "vs Notion": the same report, sharp.
  const s = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
  await s.goto(base + '/import');
  await s.locator('input[type=file]').setInputFiles('test/fixtures/notion-markdown-export.zip');
  await s.getByRole('button', { name: 'Import', exact: true }).click();
  const r2 = s.locator('.report').filter({ hasText: '270 rows' });
  await r2.waitFor({ timeout: 30000 });
  await r2.evaluate((e) => e.scrollIntoView({ block: 'end' }));
  await s.waitForTimeout(600);
  jpg('import.jpg', await s.screenshot());
  await srv.stop();
}

// 3. Share images (1200x630), in the site's own heading font
if (want('cards')) {
  const font = fs.readFileSync('site/fonts/archivo-heading.woff2').toString('base64');
  const card = (h1: string, sub: string, brand: string, extra = '') => `<!doctype html><style>
@font-face{font-family:H;src:url(data:font/woff2;base64,${font})}
body{margin:0;width:1200px;height:630px;box-sizing:border-box;border:2px solid #101820;background:#f7f5ef;color:#101820;padding:60px 70px;font:500 31px/1.4 "Segoe UI",system-ui,sans-serif;display:flex;flex-direction:column}
.b{display:flex;align-items:center;gap:18px;font-weight:800;font-size:34px}.l{width:52px;height:52px;box-sizing:border-box;border-radius:14px;background:#aa0000;border:2px solid #101820;display:grid;align-content:center;gap:5px;padding:0 9px}
.l i{height:6px;border-radius:3px;background:#fff}.l i:nth-child(2){background:#b3995d}.l i:nth-child(3){width:70%}
h1{font:800 78px/1.1 H;margin:auto 0}p{margin:0;color:#5a5448}.bar{height:34px;border:3px solid #101820;background:#f1e9d6;margin-bottom:26px}.bar i{display:block;height:100%;width:61%;background:#aa0000;border-right:3px solid #101820}</style>
<div class="b"><span class="l"><i></i><i></i><i></i></span>${brand}</div><h1>${h1}</h1>${extra}<p>${sub}</p>`;
  const p = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  for (const [file, html] of [
    ['og.png', card('Your notes, docs and<br>to-dos in one free app.', 'Write it down, plan it out and find it later.', 'Own Your Notes')],
    ['og-checkup.png', card('How many blocks does your Notion have?', 'New free one-person workspaces stop at 5,000. Check yours free, nothing uploaded.', 'Notion Checkup, by Own Your Notes', '<div class="bar"><i></i></div>')],
  ]) {
    await p.setContent(html);
    await p.evaluate(() => document.fonts.ready);
    await p.screenshot({ path: path.join(img, file) });
  }
}
await browser.close();
console.log('pictures saved in site/img');
