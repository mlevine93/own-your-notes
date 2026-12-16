// Type in a real browser, then kill -9 the server before it saves. The words must survive:
// (1) with the tab left open, (2) with the tab closed before the server comes back, (3) on a normal stop.
import { server, api, para, port, tmpDir, report, playwright, chromeOptions, editor, pageText } from './lib.mjs';

const R = report('crash-typing'), PORT = port(), DATA = tmpDir('kt'), A = api(PORT), base = `http://127.0.0.1:${PORT}`;
let srv = server(DATA, PORT); await srv.ready;
const pg = (await A('POST', '/api/pages', { title: 'Crash page', content: [para('start')] })).b;
const browser = await playwright().chromium.launch(chromeOptions());
const ctx = await browser.newContext();
const page = await ctx.newPage();
await page.goto(`${base}/p/${pg.id}`);
await editor(page).getByText('start').click();
await page.keyboard.press('End');
await page.waitForTimeout(1500);

await page.keyboard.type(' typed-before-crash-1');
await page.waitForTimeout(300);
await srv.stop('SIGKILL');
await page.waitForTimeout(1000);
srv = server(DATA, PORT); await srv.ready;
await page.waitForTimeout(8000);
R.ok('tab stays open: words saved after restart', (await pageText(A, pg.id)).includes('typed-before-crash-1'));

await page.keyboard.type(' typed-before-crash-2');
await page.waitForTimeout(300);
await srv.stop('SIGKILL');
await page.waitForTimeout(500);
await page.close();
srv = server(DATA, PORT); await srv.ready;
const p2 = await ctx.newPage();
await p2.goto(`${base}/p/${pg.id}`);
await p2.waitForTimeout(8000);
R.ok('tab closed during outage: words come back when reopened', (await pageText(A, pg.id)).includes('typed-before-crash-2'));

await editor(p2).getByText('start').click();
await p2.keyboard.press('End');
await p2.keyboard.type(' typed-before-stop');
await p2.waitForTimeout(200);
await srv.stop('SIGTERM');
srv = server(DATA, PORT); await srv.ready;
R.ok('normal stop right after typing: words saved', (await pageText(A, pg.id)).includes('typed-before-stop'));
await browser.close();
await srv.stop();
R.finish();
