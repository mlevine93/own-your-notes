// Desktop and phone screenshots of the main screens, for a person to look at. Fails only if a screen
// scrolls sideways on the phone or the browser logs a page error. Pictures go to QA_SHOTS (default: a temp folder).
import { server, api, para, port, tmpDir, report, playwright, chromeOptions, editor } from './lib.mjs';
import fs from 'node:fs';
import path from 'node:path';

const R = report('screens'), PORT = port(), A = api(PORT), base = `http://127.0.0.1:${PORT}`;
const OUT = process.env.QA_SHOTS || tmpDir('shots');
fs.mkdirSync(OUT, { recursive: true });
const srv = server(tmpDir('shots-data'), PORT); await srv.ready;
const { chromium, devices } = playwright();
const browser = await chromium.launch(chromeOptions());
const parent = (await A('POST', '/api/pages', { title: 'Acquisitions 2027', content: [para('Pipeline for next year.'), { type: 'heading', props: { level: 2 }, content: [{ type: 'text', text: 'Targets', styles: {} }] }, { type: 'bulletListItem', content: [{ type: 'text', text: 'Austin 240 units', styles: {} }] }, { type: 'checkListItem', props: { checked: true }, content: [{ type: 'text', text: 'Rent roll', styles: {} }] }] })).b;
for (let i = 0; i < 6; i++) await A('POST', '/api/pages', { parentId: parent.id, title: 'Deal ' + i });
const sideways = [], errors = [];
for (const [name, opts] of [['desktop', { viewport: { width: 1280, height: 860 } }], ['phone', devices['iPhone 13']]]) {
  const ctx = await browser.newContext(opts); const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  const snap = async (n) => {
    await p.waitForTimeout(600);
    await p.screenshot({ path: path.join(OUT, `${name}-${n}.png`) });
    if (await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) sideways.push(`${name}-${n}`);
  };
  await p.goto(base + '/'); await snap('01-home');
  await p.goto(base + '/trash'); await snap('02-trash');
  await p.goto(base + '/templates'); await snap('03-templates');
  await p.goto(`${base}/p/${parent.id}`); await editor(p).waitFor(); await snap('10-page');
  await editor(p).getByText('Austin').click(); await p.keyboard.press('End'); await p.keyboard.press('Enter'); await p.keyboard.type('/'); await snap('11-slash-menu');
  await p.keyboard.press('Escape');
  await editor(p).getByText('Pipeline').dblclick(); await snap('12-format-toolbar');
  await ctx.close();
}
R.ok('no screen scrolls sideways', sideways.length === 0, sideways.join(', '));
R.ok('no page errors in the browser', errors.length === 0, errors.slice(0, 3).join(' | '));
R.ok(`screenshots saved to ${OUT}`, fs.readdirSync(OUT).length >= 12, `${fs.readdirSync(OUT).length} files`);
await browser.close();
await srv.stop();
R.finish();
