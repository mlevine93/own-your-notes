// Renders src/web/public/favicon.svg (teal #006778, coral #ff7849) to a 1024px PNG with Chrome,
// then lets `tauri icon` make every size and format (.icns, .ico, PNGs).
// The generated icons are committed, so builds don't need Chrome. Re-run after changing the logo.
// Usage: node scripts/make-icons.mjs   (CHROME_PATH if Chrome is not at /usr/bin/google-chrome)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.resolve(desktop, '..');
const { chromium } = createRequire(path.join(root, 'package.json'))('@playwright/test');
const svg = fs.readFileSync(path.join(root, 'src/web/public/favicon.svg'), 'utf8');
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome' });
const page = await browser.newPage({ viewport: { width: 1024, height: 1024 } });
// ~9% margin, like the macOS icon grid, so the rounded square isn't edge to edge.
await page.setContent(`<html><body style="margin:0;background:transparent">
  <div style="width:1024px;height:1024px;display:grid;place-items:center">
  <div style="width:840px;height:840px">${svg.replace('<svg ', '<svg width="840" height="840" ')}</div></div></body></html>`);
const out = path.join(desktop, 'icon-src', 'icon.png');
fs.mkdirSync(path.dirname(out), { recursive: true });
await page.screenshot({ path: out, omitBackground: true });
await browser.close();
execFileSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['tauri', 'icon', out], { cwd: desktop, stdio: 'inherit' });
// Desktop only: drop the Android/iOS sets `tauri icon` also writes.
for (const d of ['android', 'ios']) fs.rmSync(path.join(desktop, 'src-tauri/icons', d), { recursive: true, force: true });
