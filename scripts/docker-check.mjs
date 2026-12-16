import { chromium } from '@playwright/test';
import { execSync } from 'node:child_process';
// Checks a running container end to end. Usage: CONTAINER=<name> BASE=http://127.0.0.1:3920 OYN_PASSWORD=... node scripts/docker-check.mjs
const base = process.env.BASE || 'http://127.0.0.1:3920';
const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome' });
const page = await b.newPage();
const out = {};
let r = await page.request.get(base + '/api/tree');
out.lockedWithoutLogin = r.status();
await page.goto(base);
await page.getByLabel('Password').fill(process.env.OYN_PASSWORD || 'test-pass');
await page.getByRole('button', { name: /sign in|log in/i }).click();
await page.getByRole('button', { name: 'New page' }).first().click();
await page.getByLabel('Page title').fill('Docker check');
await page.locator('.doc .bn-editor').click();
await page.keyboard.type('Written inside the container.');
await page.waitForFunction(() => document.querySelector('.save')?.textContent === 'Saved', null, { timeout: 15000 });
await page.waitForTimeout(2500);
const url = page.url();
execSync(`sudo docker restart ${process.env.CONTAINER || 'oyn-test'}`);
for (let i = 0; i < 30; i++) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} await new Promise((s) => setTimeout(s, 500)); }
await page.goto(url);
await page.locator('.doc .bn-editor').waitFor();
out.afterRestart = await page.locator('.doc .bn-editor').innerText();
const zip = await page.request.get(base + '/api/export');
out.exportStatus = zip.status();
out.exportBytes = (await zip.body()).length;
console.log(JSON.stringify(out));
await b.close();
