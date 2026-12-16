// Checks the marketing site in site/: every page loads with no errors, images load, internal links and
// #anchors exist, nothing scrolls sideways on a phone, Copy buttons copy, and the CSS stays flat.
// Usage: node scripts/site-check.mjs [shots-dir]
import { chromium } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve('site');
const shots = process.argv[2] ? path.resolve(process.argv[2]) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });
const types = { '.html': 'text/html', '.css': 'text/css', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.png': 'image/png', '.txt': 'text/plain' };
const srv = http.createServer((req, res) => {
  const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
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
      const cur = await p.locator('header nav a[aria-current=page]').count();
      if (cur !== 1) fail(`${label} ${f}: header doesn't mark the current page`);
    }
    // Internal links: file exists and #anchor exists on the target page.
    const links = await p.evaluate(() => [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')));
    for (const href of links) {
      if (/^(https?:|mailto:)/.test(href)) continue;
      const [file, hash] = href.split('#');
      const target = file || f;
      if (!fs.existsSync(path.join(root, target))) { fail(`${f}: link to missing ${href}`); continue; }
      if (hash) {
        const html = fs.readFileSync(path.join(root, target), 'utf8');
        if (!html.includes(`id="${hash}"`)) fail(`${f}: link to missing anchor ${href}`);
      }
    }
    // Small text tap targets on phones: buttons must be at least 44px tall.
    if (label === 'phone') {
      const small = await p.evaluate(() => [...document.querySelectorAll('.btn')].filter((e) => e.getBoundingClientRect().height < 44).length);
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
    // FAQ toggles open.
    const det = p.locator('details summary').first();
    if (await det.count()) { await det.click(); if (!(await p.locator('details').first().evaluate((d) => d.open))) fail(`${f}: FAQ didn't open`); await det.click(); }
    if (shots) await p.screenshot({ path: path.join(shots, `${label}-${f.replace('.html', '')}.png`), fullPage: true });
    await p.close();
  }
  await ctx.close();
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
