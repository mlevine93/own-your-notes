// Disk full: writes are refused cleanly (never acknowledged then lost), backups are never left
// half-written, and saving works again once space is freed, without a restart.
// Needs a small, empty, writable filesystem in QA_FULL_DIR (Linux: sudo mount -t tmpfs -o size=12m tmpfs /mnt/qafull).
import { server, api, para, port, report, Database } from './lib.mjs';
import fs from 'node:fs';
import path from 'node:path';

const R = report('disk-full');
const FULL = process.env.QA_FULL_DIR;
if (!FULL || !fs.existsSync(FULL)) {
  R.ok('disk full', 'skip', 'set QA_FULL_DIR to a small empty filesystem to run this check');
  R.finish();
} else {
  const PORT = port(), A = api(PORT), DATA = path.join(FULL, 'data'), ballast = path.join(FULL, 'ballast');
  fs.rmSync(DATA, { recursive: true, force: true });
  const srv = server(DATA, PORT); await srv.ready;
  const keep = (await A('POST', '/api/pages', { title: 'keep', content: [para('keep v0')] })).b;
  const free = fs.statfsSync(FULL); fs.writeFileSync(ballast, Buffer.alloc(Math.max(0, Number(free.bavail * free.bsize) - 6_000_000)));
  const acked = [];
  let refused = 0;
  for (let i = 0; i < 1500 && srv.exitCode_ === null; i++) {
    const r = await A('POST', '/api/pages', { title: 'big' + i, content: [para('x'.repeat(20000) + i)] });
    if (r.s === 201) acked.push(r.b.id); else refused++;
  }
  R.ok('server stays up when the disk fills', srv.exitCode_ === null);
  R.ok('writes are refused with an error once full', refused > 0, `${acked.length} saved, ${refused} refused`);
  await A('POST', '/api/snapshots');
  const backups = fs.existsSync(path.join(DATA, 'backups')) ? fs.readdirSync(path.join(DATA, 'backups')) : [];
  R.ok('no empty or half-written backup left behind', backups.every((f) => !f.endsWith('.tmp') && fs.statSync(path.join(DATA, 'backups', f)).size > 0), backups.join(', '));
  fs.rmSync(ballast);
  for (const f of backups) fs.rmSync(path.join(DATA, 'backups', f), { force: true });
  const after = await A('PATCH', `/api/pages/${keep.id}`, { title: 'keep edited after free' });
  R.ok('saving works again after space is freed, no restart', after.s === 200, 'HTTP ' + after.s);
  await srv.stop();
  const db = new (Database())(path.join(DATA, 'notes.db'), { readonly: true });
  const ids = new Set(db.prepare('SELECT id FROM pages').all().map((r) => r.id));
  R.ok('every acknowledged page is in the database', acked.every((id) => ids.has(id)), `${acked.filter((id) => !ids.has(id)).length} missing`);
  R.ok('database intact', db.pragma('integrity_check', { simple: true }) === 'ok');
  db.close();
  fs.rmSync(DATA, { recursive: true, force: true });
  R.finish();
}
