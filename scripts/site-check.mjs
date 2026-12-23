// Checks the marketing site in site/: every page loads with no errors, images load, internal links and
// #anchors exist, nothing scrolls sideways on a phone, Copy buttons copy, and the CSS stays flat.
// Also runs the real waitlist rules (api/_waitlist.js) and opens the /try/ demo (build it first: node scripts/build-site.mjs).
// Usage: node scripts/site-check.mjs [shots-dir]
import { chromium } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { handleWaitlist } from '../api/_waitlist.js';

const root = path.resolve('site');
const shots = process.argv[2] ? path.resolve(process.argv[2]) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });
const types = { '.woff2': 'font/woff2', '.html': 'text/html', '.css': 'text/css', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.png': 'image/png', '.ico': 'image/x-icon', '.txt': 'text/plain', '.xml': 'application/xml', '.mp4': 'video/mp4' };
// The real waitlist rules run here against an in-memory stand-in for Vercel Blob.
const kv = new Map();
const store = { has: async (k) => kv.has(k), add: async (k, v) => { kv.set(k, JSON.stringify(v)); } };
const demo = path.resolve('dist/demo');
if (!fs.existsSync(path.join(demo, 'index.html'))) { console.log('FAIL no demo build: run node scripts/build-site.mjs first'); process.exit(1); }
const types2 = { '.js': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };
const srv = http.createServer(async (req, res) => {
  if (req.url === '/api/waitlist' && req.method === 'POST') {
    const chunks = []; for await (const c of req) chunks.push(c);
    const r = await handleWaitlist(new Request('http://x/api/waitlist', { method: 'POST', headers: req.headers, body: Buffer.concat(chunks) }), store);
    res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(await r.text()); return;
  }
  const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (url.startsWith('/try/')) {
    const f = path.join(demo, url.slice(5) || 'index.html');
    if (!f.startsWith(demo) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': types2[path.extname(f)] || types[path.extname(f)] || 'application/octet-stream' }); res.end(fs.readFileSync(f)); return;
  }
  if (url === '/checkup.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); res.end(fs.readFileSync(path.resolve('dist/site/checkup.js'))); return; }
  let file = path.join(root, url === '/' ? 'index.html' : url);
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404, { 'Content-Type': 'text/html' }); res.end(fs.readFileSync(path.join(root, '404.html'))); return; }
  res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
  res.end(fs.readFileSync(file));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;

const fails = [];
const fail = (m) => { fails.push(m); console.log('FAIL', m); };

const css = fs.readFileSync(path.join(root, 'style.css'), 'utf8');
if (/box-shadow|text-shadow|gradient\(/i.test(css)) fail('style.css has a shadow or gradient (banned by the Own Your look)');
const pages = fs.readdirSync(root).filter((f) => f.endsWith('.html'));

// Slop guard (same list as Mack's site, from his outreach slop test): banned words and em dashes in visible copy.
const BANNED = [
  /\bI hope (this|you)\b/i, /\bwanted to reach out\b/i, /\bcame across\b/i, /\bquick question\b/i,
  /\breach(ing)? out\b/i, /\bcircle back\b/i, /\btouch base\b/i, /\bleverag(e|es|ed|ing)\b/i, /\butiliz/i,
  /\bsolutions?\b/i, /\bI'?d love to\b/i, /\bexcited to\b/i, /\bsynerg/i, /\balign(s|ed|ment)?\b/i,
  /\bunlock(s|ed|ing)?\b/i, /\bsuperpower/i, /\bgame[- ]changer/i, /\bseamless/i, /\bempower/i, /\bunleash/i,
  /\belevate/i, /\brevolutioni[sz]e/i, /\bcutting[- ]edge\b/i, /\bdelve\b/i, /\bAI-powered\b/i, /\bblazing/i,
  /\bworld[- ]class\b/i, /\bnext[- ]gen/i, /\brobust\b/i, /\beffortless/i, /—|&mdash;/,
];
for (const f of pages) {
  const src = fs.readFileSync(path.join(root, f), 'utf8');
  const attrs = [...src.matchAll(/\b(?:alt|title|aria-label|content)="([^"]*)"/g)].map((m) => m[1]);
  const text = src.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, '\n') + '\n' + attrs.join('\n');
  for (const line of text.split('\n')) for (const re of BANNED) { const m = line.match(re); if (m) fail(`${f}: slop "${m[0]}" in: ${line.trim().slice(0, 100)}`); }
}

// Discovery: robots.txt, sitemap.xml, canonical links, structured data and llms.txt must agree with the pages.
const SITE = 'https://ownyournotes.io/';
const urlFor = (f) => (f === 'index.html' ? SITE : SITE + f);
const indexable = pages.filter((f) => f !== '404.html');
const robots = fs.existsSync(path.join(root, 'robots.txt')) ? fs.readFileSync(path.join(root, 'robots.txt'), 'utf8') : '';
if (!robots.includes(`Sitemap: ${SITE}sitemap.xml`)) fail('robots.txt missing or has no Sitemap line');
if (/^Disallow:\s*\/\s*$/m.test(robots)) fail('robots.txt blocks the whole site');
const sitemap = fs.existsSync(path.join(root, 'sitemap.xml')) ? fs.readFileSync(path.join(root, 'sitemap.xml'), 'utf8') : '';
const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
for (const f of indexable) if (!locs.includes(urlFor(f))) fail(`sitemap.xml is missing ${urlFor(f)}`);
for (const u of locs) {
  const rel = u.slice(SITE.length);
  const ok = u.startsWith(SITE) && (rel === '' || indexable.includes(rel) || (rel === 'try/' && fs.existsSync(path.join(demo, 'index.html'))));
  if (!ok) fail(`sitemap.xml lists ${u}, which is not a page`);
}
const strip = (t) => t.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
const slop = (where, text) => { for (const line of text.split('\n')) for (const re of BANNED) { const m = line.match(re); if (m) fail(`${where}: slop "${m[0]}" in: ${line.trim().slice(0, 100)}`); } };
for (const f of pages) {
  const src = fs.readFileSync(path.join(root, f), 'utf8');
  const canon = [...src.matchAll(/<link rel="canonical" href="([^"]+)">/g)].map((m) => m[1]);
  const noindex = /<meta name="robots" content="[^"]*noindex/.test(src);
  if (f === '404.html') { if (!noindex) fail('404.html should be noindex'); if (canon.length) fail('404.html should have no canonical'); continue; }
  if (noindex) fail(`${f} is noindex`);
  if (canon.length !== 1 || canon[0] !== urlFor(f)) fail(`${f}: canonical should be ${urlFor(f)}, found ${canon.join(', ') || 'none'}`);
  const og = src.match(/<meta property="og:url" content="([^"]+)">/);
  if (og && og[1] !== urlFor(f)) fail(`${f}: og:url ${og[1]} differs from canonical`);
  const visible = [...src.matchAll(/<div class="qa"><h3>([\s\S]*?)<\/h3><p>([\s\S]*?)<\/p><\/div>/g)].map((m) => [strip(m[1]), strip(m[2])]);
  for (const [, json] of src.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    let data; try { data = JSON.parse(json); } catch (e) { fail(`${f}: structured data is not valid JSON (${e.message})`); continue; }
    slop(`${f} structured data`, JSON.stringify(data, null, 1));
    for (const node of data['@graph'] || [data]) {
      if (node['@type'] !== 'FAQPage') continue;
      const qa = node.mainEntity.map((q) => [q.name, q.acceptedAnswer.text]);
      if (JSON.stringify(qa) !== JSON.stringify(visible)) fail(`${f}: FAQ structured data doesn't match the questions on the page`);
    }
  }
}
// Shared links: every page (and the demo) has its own 1200x630 picture, under 300 KB because some chat apps skip bigger ones,
// with the full set of tags. The tab, Apple and .ico icons exist.
const seen = new Map();
for (const [f, file] of [...indexable.map((f) => [f, path.join(root, f)]), ['try/', path.join(demo, 'index.html')]]) {
  const src = fs.readFileSync(file, 'utf8');
  const tag = (k) => src.match(new RegExp(`<meta (?:property|name)="${k}" content="([^"]+)"`))?.[1];
  for (const k of ['og:title', 'og:description', 'og:url', 'og:type', 'og:site_name', 'og:image:alt', 'twitter:title', 'twitter:description', 'twitter:image:alt']) if (!tag(k)) fail(`${f}: no ${k}`);
  if (tag('twitter:card') !== 'summary_large_image') fail(`${f}: twitter:card is not summary_large_image`);
  const image = tag('og:image') || '';
  if (image !== tag('twitter:image')) fail(`${f}: og:image and twitter:image differ`);
  if (seen.has(image)) fail(`${f}: same share picture as ${seen.get(image)}`);
  seen.set(image, f);
  const png = path.join(root, image.slice(SITE.length));
  if (!image.startsWith(SITE + 'img/share/') || !fs.existsSync(png)) { fail(`${f}: share picture ${image} is not in site/img/share`); continue; }
  const b = fs.readFileSync(png), size = `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`;
  if (size !== '1200x630' || `${tag('og:image:width')}x${tag('og:image:height')}` !== size) fail(`${f}: share picture is ${size}, not 1200x630 as tagged`);
  if (b.length > 300_000) fail(`${f}: share picture is ${Math.round(b.length / 1000)} KB, over 300`);
}
for (const f of pages) for (const [, href] of fs.readFileSync(path.join(root, f), 'utf8').matchAll(/<link rel="(?:icon|apple-touch-icon)" href="([^"]+)"/g)) if (!fs.existsSync(path.join(root, href))) fail(`${f}: icon ${href} is missing`);
for (const f of ['favicon.ico', 'favicon.svg', 'apple-touch-icon.png']) if (!fs.existsSync(path.join(root, f))) fail(`site/${f} is missing (run scripts/make-icons.mjs)`);
const llms = fs.existsSync(path.join(root, 'llms.txt')) ? fs.readFileSync(path.join(root, 'llms.txt'), 'utf8') : '';
if (!llms.startsWith('# Own Your Notes')) fail('llms.txt missing');
slop('llms.txt', llms);
for (const [, u] of llms.matchAll(/\]\((https:\/\/ownyournotes\.io\/[^)]*)\)/g)) if (!locs.includes(u)) fail(`llms.txt links ${u}, which is not in sitemap.xml`);

const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome' });
for (const [label, opts] of [['desktop', { viewport: { width: 1280, height: 800 } }], ['phone', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 }]]) {
  const ctx = await b.newContext(opts);
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
  for (const f of pages) {
    const p = await ctx.newPage();
    const errors = [];
    p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    p.on('pageerror', (e) => errors.push(String(e)));
    p.on('requestfailed', (r) => errors.push('request failed ' + r.url()));
    p.on('response', (r) => r.url().startsWith(base) && r.status() >= 400 && f !== '404.html' && errors.push(`${r.status()} ${r.url()}`));
    await p.goto(`${base}/${f}`, { waitUntil: 'load' });
    await p.evaluate(async () => { for (const i of document.images) { i.loading = 'eager'; } await Promise.all([...document.images].map((i) => i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; }))); });
    if (errors.length) fail(`${label} ${f}: ${errors.join('; ')}`);
    const broken = await p.evaluate(() => [...document.images].filter((i) => !i.naturalWidth).map((i) => i.getAttribute('src')));
    if (broken.length) fail(`${label} ${f}: images did not load: ${broken}`);
    const wide = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (wide > 0) fail(`${label} ${f}: page scrolls sideways by ${wide}px`);
    if (f !== '404.html' && f !== 'index.html') {
      // Four pages are in the menu; Checkup and Open source are only in the footer, and are marked there.
      const cur = await p.locator('header nav a[aria-current=page], footer a[aria-current=page]').count();
      if (cur !== 1) fail(`${label} ${f}: the menu or footer doesn't mark the current page`);
    }
    // Internal links: file exists and #anchor exists on the target page.
    const links = await p.evaluate(() => [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')));
    for (const href of links) {
      if (/^(https?:|mailto:)/.test(href)) continue;
      const [file, hash] = href.split('#');
      if (file === 'try/') continue; // the demo, checked on its own below
      const target = file || f;
      if (!fs.existsSync(path.join(root, target))) { fail(`${f}: link to missing ${href}`); continue; }
      if (hash) {
        const html = fs.readFileSync(path.join(root, target), 'utf8');
        if (!html.includes(`id="${hash}"`)) fail(`${f}: link to missing anchor ${href}`);
      }
    }
    // Small text tap targets on phones: buttons must be at least 44px tall.
    if (label === 'phone') {
      const small = await p.evaluate(() => [...document.querySelectorAll('.btn')].filter((e) => e.offsetParent && e.getBoundingClientRect().height < 44).length);
      if (small) fail(`${f}: ${small} buttons shorter than 44px on a phone`);
    }
    // Copy buttons copy their code block.
    const copies = p.locator('.copy');
    for (let i = 0; i < (label === 'desktop' ? await copies.count() : 0); i++) {
      const btn = copies.nth(i);
      const want = await btn.evaluate((e) => e.parentElement.querySelector('pre').innerText);
      await btn.click();
      const got = await p.evaluate(() => navigator.clipboard.readText());
      if (got !== want) fail(`${f}: Copy button ${i + 1} copied ${JSON.stringify(got)}`);
      if ((await btn.textContent()) !== 'Copied') fail(`${f}: Copy button ${i + 1} didn't say Copied`);
    }
    // Answers sit in the open: no accordion, and every answer is on screen without a click.
    if (await p.locator('details').count()) fail(`${f}: has an accordion`);
    const hiddenAnswers = await p.locator('.qa p').evaluateAll((ps) => ps.filter((e) => !e.getBoundingClientRect().height).length);
    if (hiddenAnswers) fail(`${label} ${f}: ${hiddenAnswers} answers hidden`);
    // Template signs from the Own Your style: no pill above the headline, no highlighted word, our own heading font.
    if (await p.locator('.card, .num, .tag').count()) fail(`${f}: has a template card, numbered circle or tag (use the ruled lists: .how, .plan, .rule-row)`);
    if (await p.locator('.pill, .hl').count()) fail(`${f}: has a pill or a highlighted word`);
    if (!(await p.evaluate(async () => { await document.fonts.ready; return document.fonts.check('800 40px "Archivo Heading"') && [...document.fonts].some((x) => x.status === 'loaded'); }))) fail(`${label} ${f}: heading font didn't load`);
    // Waitlist form: a real signup is stored once, the success message shows, the hidden honeypot stays hidden.
    const forms = p.locator('form[data-waitlist]');
    for (let i = 0; i < await forms.count(); i++) {
      const wl = forms.nth(i);
      if (await wl.locator('.hp').evaluate((e) => e.getBoundingClientRect().right > 0)) fail(`${label} ${f}: honeypot field is visible`);
      const want = await wl.locator('input[name=source]').inputValue();
      if (want !== 'lifetime' && want !== f.replace('.html', '').replace('index', 'home')) fail(`${label} ${f}: form ${i + 1} has source ${want}`);
      const email = `Check+${label}-${want}-${f}@Example.com`;
      await wl.locator('input[type=email]').fill(email);
      await wl.locator('button').click();
      const msg = wl.locator('xpath=following-sibling::p[1]');
      await msg.and(p.locator('.wl-msg.ok')).waitFor({ timeout: 5000 }).catch(() => fail(`${label} ${f}: form ${i + 1} showed no success message`));
      const saved = kv.get(email.toLowerCase());
      if (!saved || JSON.parse(saved).source !== want) fail(`${label} ${f}: form ${i + 1} signup not stored right: ${saved}`);
      if (await wl.locator('input[type=email]').inputValue()) fail(`${label} ${f}: email box not cleared after signup`);
    }
    // Hero video plays from the page (file loads, has frames).
    const vid = p.locator('video');
    for (let i = 0; i < await vid.count(); i++) {
      const ok = await vid.nth(i).evaluate((v) => new Promise((r) => { if (v.readyState >= 2) r(v.videoWidth > 0); else { v.addEventListener('loadeddata', () => r(v.videoWidth > 0)); v.addEventListener('error', () => r(false)); setTimeout(() => r(false), 5000); } }));
      if (!ok) fail(`${label} ${f}: video ${i + 1} didn't load`);
    }
    if (shots) await p.screenshot({ path: path.join(shots, `${label}-${f.replace('.html', '')}.png`), fullPage: true });
    await p.close();
  }
  await ctx.close();
}
// Waitlist function rules: bad email refused, honeypot pretends success and stores nothing, repeats keep the first date.
{
  const post = (fields) => fetch(`${base}/api/waitlist`, { method: 'POST', body: new URLSearchParams(fields) });
  const n = kv.size;
  if ((await post({ email: 'not-an-email' })).status !== 400) fail('waitlist accepted a bad email');
  const bot = await post({ email: 'bot@example.com', company: 'x' });
  if (bot.status !== 200 || kv.has('bot@example.com')) fail('waitlist honeypot stored a bot signup');
  await post({ email: 'twice@example.com' }); const first = kv.get('twice@example.com');
  await new Promise((r) => setTimeout(r, 5)); await post({ email: 'twice@example.com' });
  if (kv.get('twice@example.com') !== first) fail('waitlist overwrote an earlier signup');
  if ((await post({ email: 'x'.repeat(3000) + '@example.com' })).status === 200) fail('waitlist accepted an oversized email');
  if (kv.size !== n + 1) fail(`waitlist stored ${kv.size - n} rows, expected 1`);
}
// The /try/ demo opens with its sample pages and no errors, on desktop and phone.
for (const vp of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  const p = await b.newPage({ viewport: vp });
  const errors = [];
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await p.goto(`${base}/try/`);
  await p.getByText('Recently edited').waitFor({ timeout: 20000 }).catch(() => fail(`demo ${vp.width}px: app didn't open`));
  if (errors.length) fail(`demo ${vp.width}px: ${errors.join('; ')}`);
  await p.close();
}
// Unknown paths get the 404 page.
{
  const p = await b.newPage();
  const r = await p.goto(`${base}/no-such-page`);
  if (r.status() !== 404 || !(await p.getByText("This page doesn't exist.").count())) fail('404 page not served');
  await p.close();
}
await b.close();
srv.close();
console.log(fails.length ? `${fails.length} problem(s)` : `ok: ${pages.length} pages, desktop and phone`);
process.exit(fails.length ? 1 : 0);
