// 10,000 pages (QA_PAGES to change): sidebar, search, opening pages, renaming, export and memory must
// stay fast. Limits are generous so a laptop passes; numbers far under them are normal.
import { server, api, port, tmpDir, sleep, report, playwright, chromeOptions, editor } from './lib.mjs';
import fs from 'node:fs';

const R = report('scale'), PORT = port(), DATA = tmpDir('scale'), A = api(PORT), base = `http://127.0.0.1:${PORT}`;
const N = Number(process.env.QA_PAGES) || 10_000;
const WORDS = ['underwriting', 'multifamily', 'cap rate', 'Austin', 'rent roll', 'debt yield', 'sponsor', 'renovation', 'occupancy', 'T-12'];
const body = (i) => [{ type: 'paragraph', content: [{ type: 'text', text: `${WORDS[i % 10]} ${WORDS[(i * 7) % 10]} notes for deal ${i}. ` + 'Market comps and assumptions. '.repeat(8) + (i === 4242 ? ' zebracorn' : ''), styles: {} }] }];
let srv = server(DATA, PORT); await srv.ready;
// Seed: top pages, each with children, each with grandchildren (about 3 levels, like a real workspace).
const top = Math.ceil(N / 500), mid = 10, leaf = Math.ceil(N / top / mid) - 1;
let made = 0, deep = null;
const t0 = performance.now();
for (let a = 0; a < top && made < N; a++) {
  const ta = (await A('POST', '/api/pages', { title: `Note ${a}`, content: body(made++) })).b;
  for (let b = 0; b < mid && made < N; b++) {
    const tb = (await A('POST', '/api/pages', { parentId: ta.id, title: `Note ${a}-${b}`, content: body(made++) })).b;
    const jobs = [];
    for (let c = 0; c < leaf && made < N; c++) jobs.push(A('POST', '/api/pages', { parentId: tb.id, title: `Note ${a}-${b}-${c}`, content: body(made++) }));
    const kids = await Promise.all(jobs);
    if (a === top - 1 && b === mid - 1) deep = kids.at(-1)?.b ?? tb;
  }
}
console.error(`seeded ${made} pages in ${Math.round((performance.now() - t0) / 1000)}s`);
await srv.stop();
// Cold start, then the first full Markdown copy.
const ts = performance.now();
srv = server(DATA, PORT); await srv.ready;
R.measure('start with ' + made + ' pages', performance.now() - ts, 10_000);
let mirrored = false;
for (let i = 0; i < 600 && !mirrored; i++) { mirrored = !!(await A('GET', '/api/status')).b?.mirror?.lastRun; if (!mirrored) await sleep(500); }
R.ok('first Markdown copy finishes', mirrored);
const median = async (fn, n = 5) => { const xs = []; for (let i = 0; i < n; i++) { const t = performance.now(); await fn(); xs.push(performance.now() - t); } return xs.sort((x, y) => x - y)[Math.floor(n / 2)]; };
R.measure('sidebar tree', await median(() => fetch(base + '/api/tree').then((r) => r.text())), 1000);
R.measure('search, common word', await median(() => A('GET', '/api/search?q=underwriting')), 500);
R.measure('search, rare word', await median(() => A('GET', '/api/search?q=zebracorn')), 500);
R.ok('search finds the one rare word', (await A('GET', '/api/search?q=zebracorn')).b?.length === 1);
R.measure('open a page (API)', await median(() => A('GET', `/api/pages/${deep.id}`)), 200);
// Rename a top page: the server must keep answering while the Markdown copy catches up.
await A('PATCH', `/api/pages/${(await A('GET', '/api/tree')).b[0].id}`, { title: 'Renamed top page' });
let worst = 0;
const until = Date.now() + 6000;
while (Date.now() < until) { const t = performance.now(); await fetch(base + '/api/health'); worst = Math.max(worst, performance.now() - t); await sleep(20); }
R.measure('slowest answer while the Markdown copy updates after a rename', worst, 1000);
R.measure('full export', await median(() => fetch(base + '/api/export').then((r) => r.arrayBuffer()), 1), 30_000);
if (fs.existsSync(`/proc/${srv.pid}/status`)) {
  const mb = Number(fs.readFileSync(`/proc/${srv.pid}/status`, 'utf8').match(/VmRSS:\s+(\d+)/)[1]) / 1024;
  R.measure('server memory', mb, 700, ' MB');
} else R.ok('server memory', 'skip', 'only measured on Linux');
const browser = await playwright().chromium.launch(chromeOptions());
for (const vp of [{ name: 'desktop', viewport: { width: 1280, height: 860 } }, { name: 'phone', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]) {
  const ctx = await browser.newContext(vp);
  const p = await ctx.newPage();
  let t = performance.now();
  await p.goto(base + '/'); await p.waitForLoadState('networkidle');
  R.measure(`${vp.name}: home screen`, performance.now() - t, vp.name === 'phone' ? 4000 : 3000);
  t = performance.now();
  await p.goto(`${base}/p/${deep.id}`); await editor(p).getByText('deal').first().waitFor();
  R.measure(`${vp.name}: open a deep page`, performance.now() - t, vp.name === 'phone' ? 4000 : 3000);
  if (vp.name === 'desktop') {
    await editor(p).click(); await p.keyboard.press('Control+End');
    t = performance.now(); await p.keyboard.type('typing speed check with ten thousand pages');
    R.measure('desktop: type 43 characters', performance.now() - t, 3000);
  }
  await ctx.close();
}
await browser.close();
await srv.stop();
R.finish();
