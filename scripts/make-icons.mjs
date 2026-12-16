// Renders the app icons (PNG) from src/web/public/favicon.svg with Chrome. Run after changing the logo:
//   node scripts/make-icons.mjs
// "any" icons keep the rounded tile; maskable and Apple icons fill the square with the brand teal
// (Android and iOS cut their own shape) and keep the marks inside the 80% safe zone.
import { chromium } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve('src/web/public/icons');
fs.mkdirSync(dir, { recursive: true });
const svg = fs.readFileSync('src/web/public/favicon.svg', 'utf8');
const marks = svg.match(/<rect x="6"[\s\S]*<\/svg>/)[0].replace('</svg>', '');
// Full-bleed square: same marks, scaled down a little around the centre so they sit well inside the safe zone.
const full = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 26 26"><rect width="26" height="26" fill="#006778"/><g transform="translate(13 13) scale(0.82) translate(-13 -13)">${marks}</g></svg>`;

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
await browser.close();
