// Upgrades: a notes database from every older version opens in this version with its pages, history and
// search intact and stays writable, a copy is made before upgrading, and a database from a newer version is refused.
// Run with: npx tsx qa/migrate.ts
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { MIGRATIONS } from '../src/server/schema.js';
import { openDb } from '../src/server/db.js';
import { Store } from '../src/server/store.js';
import { report, tmpDir } from './lib.mjs';

const R = report('migrate');
for (let k = 1; k < MIGRATIONS.length; k++) {
  const dir = tmpDir(`mig-${k}`);
  const db = new Database(path.join(dir, 'notes.db'));
  for (let v = 0; v < k; v++) { db.exec(MIGRATIONS[v]); db.pragma(`user_version = ${v + 1}`); }
  const t = Date.now();
  db.prepare(`INSERT INTO pages (id, parent_id, kind, title, position, head_rev, created_at, updated_at) VALUES ('p1', NULL, 'page', 'Old page', 1, 2, ?, ?)`).run(t, t);
  db.prepare(`INSERT INTO revisions (page_id, rev_no, title, content, source, created_at, updated_at) VALUES ('p1', 1, 'Old page', '[]', 'create', ?, ?)`).run(t, t);
  db.prepare(`INSERT INTO revisions (page_id, rev_no, title, content, source, created_at, updated_at) VALUES ('p1', 2, 'Old page', ?, 'edit', ?, ?)`).run(JSON.stringify([{ type: 'paragraph', content: [{ type: 'text', text: 'old words', styles: {} }] }]), t, t);
  db.prepare(`INSERT INTO pages_fts (page_id, title, body) VALUES ('p1', 'Old page', 'old words')`).run();
  db.close();
  const db2 = openDb(dir);
  const s = new Store(db2);
  const p = s.get('p1');
  const intact = p.title === 'Old page' && JSON.stringify(p.content).includes('old words') && s.history('p1').length === 2 && s.search('old').length === 1;
  const w = s.save('p1', { baseRev: p.head_rev, title: 'edited after upgrade' });
  const copy = fs.readdirSync(path.join(dir, 'backups')).some((f) => f.includes('before-update'));
  R.ok(`from version ${k}: pages, history and search intact, still writable, copy made first`, intact && w.ok && copy && db2.pragma('integrity_check', { simple: true }) === 'ok', `now version ${db2.pragma('user_version', { simple: true })}`);
  db2.close();
}
{
  const dir = tmpDir('mig-future');
  const d = openDb(dir); d.pragma(`user_version = ${MIGRATIONS.length + 3}`); d.close();
  let refused = false;
  try { openDb(dir).close(); } catch { refused = true; }
  R.ok('a database from a newer version is refused, not opened', refused);
}
R.finish();
