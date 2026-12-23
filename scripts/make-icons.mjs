// Renders the app icons (PNG) from src/web/public/favicon.svg with Chrome. Run after changing the logo:
//   node scripts/make-icons.mjs
// Also copies the logo to the website and desktop app, and writes the website's favicon.ico and Apple icon.
// "any" icons keep the rounded tile; maskable and Apple icons fill the square with the brand red
// (Android and iOS cut their own shape) and keep the marks inside the 80% safe zone.
import { chromium } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve('src/web/public/icons');
fs.mkdirSync(dir, { recursive: true });
const svg = fs.readFileSync('src/web/public/favicon.svg', 'utf8');
for (const copy of ['site/favicon.svg', 'desktop/ui/icon.svg']) fs.writeFileSync(copy, svg);
const marks = svg.match(/<g>[\s\S]*<\/g>/)[0];
// Full-bleed square: same marks, scaled down a little around the centre so they sit well inside the safe zone.
const full = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#aa0000"/><g transform="translate(32 32) scale(0.9) translate(-32 -32)">${marks}</g></svg>`;

const icons = [
  ['icon-192.png', 192, svg, true],
  ['icon-512.png', 512, svg, true],
  ['maskable-192.png', 192, full, false],
  ['maskable-512.png', 512, full, false],
  ['apple-touch-icon.png', 180, full, false],
];
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome' });
for (const [name, size, src, transparent] of icons) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  const sized = src.replace('<svg ', `<svg width="${size}" height="${size}" `);
  await page.setContent(`<html><body style="margin:0;background:transparent">${sized}</body></html>`);
  await page.screenshot({ path: path.join(dir, name), omitBackground: transparent, clip: { x: 0, y: 0, width: size, height: size } });
  await page.close();
  console.log('wrote', path.join('src/web/public/icons', name));
}
fs.copyFileSync(path.join(dir, 'apple-touch-icon.png'), 'site/apple-touch-icon.png');
// favicon.ico (16, 32 and 48 px PNGs in one file) for Google, older browsers and apps that only ask for /favicon.ico.
const sizes = [16, 32, 48], pngs = [];
for (const size of sizes) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(`<html><body style="margin:0;background:transparent">${svg.replace('<svg ', `<svg style="display:block" width="${size}" height="${size}" `)}</body></html>`);
  pngs.push(await page.screenshot({ omitBackground: true }));
  await page.close();
}
const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(1, 2);
head.writeUInt16LE(sizes.length, 4);
let at = head.length;
sizes.forEach((size, i) => {
  const e = 6 + 16 * i;
  head.writeUInt8(size, e); head.writeUInt8(size, e + 1);
  head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
  head.writeUInt32LE(pngs[i].length, e + 8); head.writeUInt32LE(at, e + 12);
  at += pngs[i].length;
});
fs.writeFileSync('site/favicon.ico', Buffer.concat([head, ...pngs]));
await browser.close();
