// Two devices offline, a restore from History, the page trashed, and the whole server restored from a
// backup, each while a browser holds unsaved edits offline. Nothing typed may be lost.
import { server, api, para, port, tmpDir, report, playwright, chromeOptions, editor, pageText } from './lib.mjs';
import fs from 'node:fs';
import path from 'node:path';

const R = report('offline'), PORT = port(), DATA = tmpDir('off'), A = api(PORT), base = `http://127.0.0.1:${PORT}`;
let srv = server(DATA, PORT); await srv.ready;
const browser = await playwright().chromium.launch(chromeOptions());
const open = async (id) => { const ctx = await browser.newContext(); const p = await ctx.newPage(); await p.goto(`${base}/p/${id}`); await editor(p).waitFor(); await p.waitForTimeout(1500); return { ctx, p }; };
const typeAt = async (p, anchor, text) => { await editor(p).getByText(anchor, { exact: false }).first().click(); await p.keyboard.press('End'); await p.keyboard.type(text); };

{ // Both offline, editing the same page.
  const pg = (await A('POST', '/api/pages', { title: 'S1', content: [para('alpha'), para('beta')] })).b;
  const d1 = await open(pg.id), d2 = await open(pg.id);
  await d1.ctx.setOffline(true); await d2.ctx.setOffline(true);
  await typeAt(d1.p, 'alpha', ' D1-in-alpha'); await typeAt(d2.p, 'beta', ' D2-in-beta'); await typeAt(d2.p, 'alpha', ' D2-in-alpha');
  await d1.p.waitForTimeout(2500);
  await d1.ctx.setOffline(false); await d2.ctx.setOffline(false);
  await d1.p.waitForTimeout(9000);
  const t = await pageText(A, pg.id);
  R.ok('two devices offline: both sets of edits merge', ['D1-in-alpha', 'D2-in-beta', 'D2-in-alpha'].every((w) => t.includes(w)), t.slice(0, 200));
  await d1.ctx.close(); await d2.ctx.close();
}
{ // Offline edit while someone restores an older version.
  const pg = (await A('POST', '/api/pages', { title: 'S3', content: [para('v1 line')] })).b;
  await A('PUT', `/api/pages/${pg.id}`, { baseRev: 1, content: [para('v2 line')] });
  const d1 = await open(pg.id);
  await d1.ctx.setOffline(true);
  await typeAt(d1.p, 'v2 line', ' OFFLINE-EDIT');
  await d1.p.waitForTimeout(2000);
  const v1 = (await A('GET', `/api/pages/${pg.id}/history`)).b.find((h) => h.rev_no === 1);
  await A('POST', `/api/pages/${pg.id}/history/${v1.id}/restore`);
  await d1.ctx.setOffline(false);
  await d1.p.waitForTimeout(9000);
  const t = await pageText(A, pg.id);
  R.ok('restore from History during an offline edit: offline words kept', t.includes('OFFLINE-EDIT'), t.slice(0, 200));
  await d1.ctx.close();
}
{ // Offline edit while the page goes to the trash: the person is told, and restoring keeps the words.
  const pg = (await A('POST', '/api/pages', { title: 'S4', content: [para('keep me')] })).b;
  const d1 = await open(pg.id);
  await d1.ctx.setOffline(true);
  await typeAt(d1.p, 'keep me', ' OFFLINE-WHILE-TRASHED');
  await d1.p.waitForTimeout(2000);
  await A('DELETE', `/api/pages/${pg.id}`);
  await d1.ctx.setOffline(false);
  const told = await d1.p.getByText('This page was moved to the trash').waitFor({ timeout: 20000 }).then(() => true, () => false);
  R.ok('page trashed during an offline edit: the screen says so', told);
  await A('POST', `/api/pages/${pg.id}/restore`);
  await d1.p.reload(); await d1.p.waitForTimeout(8000);
  R.ok('…and after Restore the offline words are there', (await pageText(A, pg.id)).includes('OFFLINE-WHILE-TRASHED'));
  await d1.ctx.close();
}
{ // Offline edit while the server's data folder is put back from an older backup.
  const pg = (await A('POST', '/api/pages', { title: 'S5', content: [para('before backup')] })).b;
  const d1 = await open(pg.id);
  const snap = (await A('POST', '/api/snapshots')).b.name;
  await typeAt(d1.p, 'before backup', ' AFTER-BACKUP-ONLINE');
  await d1.p.waitForTimeout(4000);
  await d1.ctx.setOffline(true);
  await typeAt(d1.p, 'before backup', ' OFFLINE-DURING-RESTORE');
  await d1.p.waitForTimeout(2000);
  await srv.stop();
  fs.copyFileSync(path.join(DATA, 'backups', snap), path.join(DATA, 'notes.db'));
  for (const f of ['notes.db-wal', 'notes.db-shm']) fs.rmSync(path.join(DATA, f), { force: true });
  srv = server(DATA, PORT); await srv.ready;
  await d1.ctx.setOffline(false);
  await d1.p.waitForTimeout(9000);
  const t = await pageText(A, pg.id);
  R.ok('server restored from backup: the open browser puts back its newer words', t.includes('AFTER-BACKUP-ONLINE') && t.includes('OFFLINE-DURING-RESTORE'), t.slice(0, 200));
  await d1.ctx.close();
}
await browser.close();
await srv.stop();
R.finish();
