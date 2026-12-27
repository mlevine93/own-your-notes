// Retakes the website's pictures from the real app: site/img history, phone, calendar, board, backups, page, import (jpg), the hero
// video with its poster, and the share images (img/share). Run after a look change: npm run build && npx tsx scripts/site-shots.ts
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

// Name parts to retake only those: npx tsx scripts/site-shots.ts sample cards
const want = (part: string) => process.argv.length < 3 || process.argv.slice(2).includes(part);

// 1. The demo's sample notes, close enough to read: hero (desktop and phone), list, calendar, table, history, page, backups
if (want('sample')) {
  const dir = path.join(os.tmpdir(), 'own-your-notes', 'data'); // a tidy path: the Backups screen shows it
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const db = openDb(dir);
  seed(new Store(db));
  db.close();
  const PORT = port(), base = `http://127.0.0.1:${PORT}`, srv = server(dir, PORT);
  await srv.ready;
  const open = async (page: Page, title: string) => { await page.goto(base); await page.locator('.cards a', { hasText: title }).first().click(); await page.locator('.title-input').waitFor(); await page.waitForTimeout(1200); };
  const p = await browser.newPage({ viewport: { width: 1080, height: 640 }, deviceScaleFactor: 2 });
  await open(p, 'Weekend in Vermont');
  await p.mouse.move(5, 5);
  jpg('hero.jpg', await p.screenshot());
  await p.getByRole('button', { name: 'History' }).click();
  await p.locator('.history-list li').nth(1).locator('button').first().click();
  await p.locator('.history-preview').getByText('Hiking boots').waitFor();
  await p.waitForTimeout(500);
  jpg('undo.jpg', await p.locator('.history').screenshot());
  // The board, calendar and table without the sidebar, from the view's own top edge.
  const close = async (name: string, tab: string, from: string, w: number, h: number, up = 16) => {
    await p.getByRole('tab', { name: tab }).click();
    await p.locator(from).first().waitFor();
    await p.mouse.move(5, 5);
    await p.waitForTimeout(600);
    const box = (await p.locator(from).first().boundingBox())!;
    jpg(name, await p.screenshot({ fullPage: true, clip: { x: box.x - 16, y: box.y - up, width: w, height: h } }));
  };
  await p.setViewportSize({ width: 1240, height: 1100 });
  await open(p, 'House projects');
  await close('list.jpg', 'Board', '.lane', 860, 430);
  await close('table.jpg', 'Table', '.db-table', 860, 350);
  await close('calendar.jpg', 'Calendar', '.cal-dow', 940, 600, 64);
  await p.setViewportSize({ width: 1080, height: 700 });
  await p.goto(base + '/safety');
  await p.locator('.rule-list').waitFor();
  await p.waitForTimeout(500);
  jpg('backups.jpg', await p.screenshot());
  // Open source page: one page as the app shows it, next to the .md file the app wrote for it.
  await p.setViewportSize({ width: 820 + 1, height: 760 });
  await open(p, 'Weekend in Vermont');
  await p.mouse.move(5, 5);
  jpg('page.jpg', await p.locator('.doc').screenshot());
  console.log(fs.readFileSync(path.join(dir, 'markdown', 'Weekend in Vermont.md'), 'utf8'));
  await p.goto('about:blank'); // or the phone shows this window as a second person on the page
  const ph = await browser.newPage({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await open(ph, 'Weekend in Vermont');
  jpg('phone.jpg', await ph.screenshot());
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
  const s = await browser.newPage({ viewport: { width: 900, height: 800 }, deviceScaleFactor: 2 });
  await s.goto(base + '/import');
  await s.locator('input[type=file]').setInputFiles('test/fixtures/notion-markdown-export.zip');
  await s.getByRole('button', { name: 'Import', exact: true }).click();
  const r2 = s.locator('.report').filter({ hasText: '270 rows' });
  await r2.waitFor({ timeout: 30000 });
  await r2.evaluate((e) => e.scrollIntoView({ block: 'end' }));
  await s.waitForTimeout(600);
  jpg('import.jpg', await r2.screenshot());
  await srv.stop();
}

// 3. Share images (1200x630), one per page. Red so a shared link stands out in a white or black feed, one big headline
// that still reads at phone size, one real picture. The bottom left stays empty: X lays the page title over it.
if (want('cards')) {
  const font = fs.readFileSync('site/fonts/archivo-heading.woff2').toString('base64');
  const logo = fs.readFileSync('site/favicon.svg', 'utf8').replace(/#101820/g, '#fff');
  const src = (name: string) => `data:image/jpeg;base64,${fs.readFileSync(path.join(img, name)).toString('base64')}`;
  // width = how wide the whole picture is drawn; left/top = where its corner sits inside the frame (negative crops it); hide = pixels left off its top.
  const pic = (name: string, width: number, left = 0, top = 0, hide = 0) => `<div class="pic"><img src="${src(name)}" style="width:${width}px;left:${left}px;top:${top}px;clip-path:inset(${hide}px 0 0 0)"></div>`;
  const card = (h1: string, art: string, size = 76) => `<!doctype html><style>
@font-face{font-family:H;src:url(data:font/woff2;base64,${font})}
*{box-sizing:border-box;margin:0}body{position:relative;overflow:hidden;width:1200px;height:630px;background:#aa0000;color:#fff}
.b{position:absolute;left:64px;top:54px;display:flex;align-items:center;gap:18px;font:800 36px H}.b svg{width:64px;height:64px}
h1{position:absolute;left:64px;top:174px;width:600px;font:800 ${size}px/1.06 H;letter-spacing:-.01em}
.fold{position:absolute;right:0;bottom:0;width:120px;height:120px;background:#b3995d;clip-path:polygon(0 0,100% 0,0 100%);z-index:2}
.cut{position:absolute;right:0;bottom:0;width:120px;height:120px;background:#aa0000;clip-path:polygon(100% 0,100% 100%,0 100%);z-index:2}
.pic{position:absolute;left:690px;top:54px;right:0;bottom:0;background:#f7f5ef;border:3px solid #101820;border-width:3px 0 0 3px;overflow:hidden}.pic img{position:absolute}
.pic pre{padding:60px 0 0 44px;font:700 38px/1.75 ui-monospace,Menlo,Consolas,monospace;color:#101820}.pic pre i{font-style:normal;color:#aa0000}
.pic pre.src{padding:26px 0 0 26px;font-size:19px;line-height:1.7;font-weight:500}.num{padding:62px 0 0 48px;color:#101820;font:800 130px/1 H}.num small{display:block;text-wrap:balance;width:400px;font-size:38px;line-height:1.2;margin-top:14px}.bar{height:46px;margin:34px 70px 0 48px;border:3px solid #101820;background:#f1e9d6}.bar i{display:block;width:61%;height:100%;background:#aa0000}</style>
<div class="b">${logo}Own Your Notes</div><h1>${h1}</h1>${art}<i class="cut"></i><i class="fold"></i>`;
  // Compare: its own table, as a phone shows it. Open source: the start of the function that saves every page.
  const c = await browser.newPage({ viewport: { width: 390, height: 900 }, deviceScaleFactor: 2 });
  await c.goto('file://' + path.resolve('site/compare.html'));
  await c.evaluate(() => document.fonts.ready);
  const versus = (await c.locator('table.stack').first().screenshot()).toString('base64');
  const lines = fs.readFileSync('src/server/store.ts', 'utf8').split('\n');
  const from = lines.findIndex((l) => /^  save\(/.test(l));
  const code = lines.slice(from, from + 17).map((l) => l.slice(2).replace(/&/g, '&amp;').replace(/</g, '&lt;')).join('\n');
  const p = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  fs.mkdirSync(path.join(img, 'share'), { recursive: true });
  for (const [file, html] of [
    ['home', card('Your notes,<br>docs and<br>to-dos in one<br>free app.', pic('hero.jpg', 1200, -356, -112, 141))],
    ['try', card('Try it in your<br>browser.<br>No signup.', pic('list.jpg', 1160, 0, 6), 84)],
    ['pricing', card('Free if you<br>run it. $8 a<br>month if<br>we do.', pic('phone.jpg', 520, 0, -186), 84)],
    ['notion', card('Bring your<br>Notion with<br>you, in one<br>upload.', pic('import.jpg', 830, 24, 60), 80)],
    ['compare', card('Notion and Own Your Notes, feature by feature.', `<div class="pic"><img src="data:image/png;base64,${versus}" style="width:470px;left:20px;top:20px"></div>`, 70)],
    ['self-host', card('Set it up on your own computer.', '<div class="pic"><pre><i>$</i> docker compose\n  up -d --build\n\n<i>&gt;</i> localhost:3000</pre></div>', 84)],
    ['download', card('A free notes<br>app for<br>Windows<br>and Mac.', pic('page.jpg', 1160, 0, 6), 84)],
    ['open-source', card('Every line that touches your notes is public.', `<div class="pic"><pre class="src">${code}</pre></div>`, 74)],
    ['checkup', card('How many blocks does your Notion have?', '<div class="pic"><div class="num">5,000<small>blocks, and a new free solo Notion is full</small></div><div class="bar"><i></i></div></div>', 78)],
  ]) {
    await p.setContent(html);
    await p.evaluate(() => Promise.all([document.fonts.ready, ...[...document.images].map((i) => i.decode())]));
    await p.screenshot({ path: path.join(img, 'share', file + '.png') });
  }
}
await browser.close();
console.log('pictures saved in site/img');
