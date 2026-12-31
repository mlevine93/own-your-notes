// The real thing, end to end: records a speech file played into Chrome's fake microphone, lets the real
// speech-to-text model write it down in the browser, and checks the words. Downloads the model (80 MB), so
// it isn't part of `npm test`. Build first, then:
//   node scripts/transcribe-check.mjs speech.wav "words it should hear" [seconds to record]
// speech.wav: 16-bit PCM. SHOTS_DIR=/some/dir saves screenshots.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from '@playwright/test';

const [wav, words, secs = '12'] = process.argv.slice(2);
if (!wav || !words) throw new Error('Give a .wav file and a few words it should hear.');
const port = 3990;
const base = `http://127.0.0.1:${port}`;
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-transcribe-'));
const server = spawn('node', ['dist/server.js'], { env: { ...process.env, OYN_DATA_DIR: data, PORT: String(port) }, stdio: 'ignore' });
let browser;
try {
  for (let i = 0; i < 50 && !(await fetch(`${base}/api/health`).catch(() => null))?.ok; i++) await new Promise((r) => setTimeout(r, 200));
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${path.resolve(wav)}`],
  });
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 }, deviceScaleFactor: 2 });
  page.on('console', (m) => m.type() === 'error' && console.log('browser:', m.text().slice(0, 300)));
  page.on('pageerror', (e) => console.log('browser:', e.message));
  const shot = (n) => process.env.SHOTS_DIR && page.screenshot({ path: path.join(process.env.SHOTS_DIR, n) });
  const p = await (await page.request.post(`${base}/api/pages`, { data: { title: 'Team call', content: [] } })).json();
  await page.goto(`${base}/p/${p.id}`);
  await page.locator('.bn-editor').click();
  await page.keyboard.type('/record');
  await page.getByRole('option', { name: /^Recording/ }).click();
  await shot('1-ready.png');
  await page.getByRole('button', { name: 'Record', exact: true }).click();
  await page.waitForTimeout(Number(secs) * 1000);
  await shot('2-recording.png');
  await page.getByRole('button', { name: 'Stop' }).click();
  const t = Date.now();
  await page.locator('.recording[data-state=ready]').waitFor();
  await page.getByText(/^Transcript \(/).waitFor({ timeout: 280_000 });
  const took = (Date.now() - t) / 1000;
  await page.waitForTimeout(4000); // the page's normal save
  const md = await (await page.request.get(`${base}/api/pages/${p.id}/markdown`)).text();
  await page.locator('.bn-toggle-button').first().click();
  await shot('3-written.png');
  console.log(md);
  console.log(`Recorded ${secs} s, written down in ${took.toFixed(1)} s (model download included).`);
  if (!md.toLowerCase().includes(words.toLowerCase())) throw new Error(`The transcript doesn't say "${words}".`);
  console.log('OK');
} finally {
  await browser?.close();
  server.kill();
  fs.rmSync(data, { recursive: true, force: true });
}
