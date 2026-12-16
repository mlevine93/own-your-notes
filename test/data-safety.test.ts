// QA findings 2026-12-16: a damaged, missing or newer database is refused with restore steps instead of
// being opened; failed backups and Markdown copies leave nothing half-written behind; the Markdown copy
// comes back after a restore; renaming one page doesn't rewrite every Markdown file.
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { openDb, StartupError } from '../src/server/db.js';
import { MIGRATIONS } from '../src/server/schema.js';
import { Store } from '../src/server/store.js';
import { Files } from '../src/server/files.js';
import { Mirror, Snapshots, atomicWrite, pruneList } from '../src/server/mirror.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-safety-'));
const para = (text: string) => [{ type: 'paragraph', props: {}, content: [{ type: 'text', text, styles: {} }], children: [] }] as never;

/** A data folder with real notes and one backup, closed cleanly. */
function seeded(pages = 300) {
  const dir = tmp();
  const db = openDb(dir);
  const store = new Store(db);
  for (let i = 0; i < pages; i++) store.create({ title: `Page ${i}`, content: para('words '.repeat(100) + i) });
  new Snapshots(store, dir).take();
  db.close();
  return dir;
}
const refused = (dir: string) => {
  try {
    openDb(dir).close();
    return null;
  } catch (e) {
    expect(e).toBeInstanceOf(StartupError);
    return (e as Error).message;
  }
};

afterEach(() => {
  delete process.env.OYN_START_EMPTY;
});

describe('opening the database', () => {
  it('refuses a database damaged in the middle, and names the newest backup', () => {
    const dir = seeded();
    const file = path.join(dir, 'notes.db');
    const size = fs.statSync(file).size;
    const fd = fs.openSync(file, 'r+');
    fs.writeSync(fd, Buffer.alloc(4096, 0x41), 0, 4096, Math.floor(size / 2 / 4096) * 4096);
    fs.closeSync(fd);
    const msg = refused(dir);
    expect(msg).toMatch(/damaged/);
    expect(msg).toContain(path.join(dir, 'backups', fs.readdirSync(path.join(dir, 'backups'))[0]));
    // Nothing was written: the damaged bytes are still there for recovery tools.
    expect(fs.readFileSync(file).subarray(Math.floor(size / 2 / 4096) * 4096, Math.floor(size / 2 / 4096) * 4096 + 8).toString()).toBe('AAAAAAAA');
  });

  it('refuses a file that is not a database at all', () => {
    const dir = seeded(5);
    const fd = fs.openSync(path.join(dir, 'notes.db'), 'r+');
    fs.writeSync(fd, Buffer.from('garbage!garbage!'), 0, 16, 0);
    fs.closeSync(fd);
    expect(refused(dir)).toMatch(/damaged/);
  });

  it('refuses to start empty when the database is gone but backups are there; OYN_START_EMPTY=1 overrides', () => {
    const dir = seeded(5);
    fs.rmSync(path.join(dir, 'notes.db'));
    expect(refused(dir)).toMatch(/missing or empty.*1 backup/s);
    fs.writeFileSync(path.join(dir, 'notes.db'), ''); // zero bytes counts as missing
    expect(refused(dir)).toMatch(/missing or empty/);
    process.env.OYN_START_EMPTY = '1';
    expect(refused(dir)).toBeNull();
  });

  it('refuses to start empty when only the Markdown copies are left', () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, 'markdown', 'Projects'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'markdown', 'Projects', 'Plan.md'), '# Plan');
    expect(refused(dir)).toMatch(/Markdown copies/);
  });

  it('a brand new data folder still just starts', () => {
    expect(refused(tmp())).toBeNull();
  });

  it('refuses a database from a newer version of the app', () => {
    const dir = seeded(1);
    const db = new Database(path.join(dir, 'notes.db'));
    db.pragma(`user_version = ${MIGRATIONS.length + 1}`);
    db.close();
    expect(refused(dir)).toMatch(/newer version/);
  });

  it('keeps a copy of the database before an update changes it', () => {
    const dir = tmp();
    const db = new Database(path.join(dir, 'notes.db'));
    for (let v = 0; v < 3; v++) {
      db.exec(MIGRATIONS[v]);
      db.pragma(`user_version = ${v + 1}`);
    }
    const t = Date.now();
    db.prepare(`INSERT INTO pages (id, kind, title, position, head_rev, created_at, updated_at) VALUES ('p1', 'page', 'Old page', 1, 1, ?, ?)`).run(t, t);
    db.prepare(`INSERT INTO revisions (page_id, rev_no, title, content, source, created_at, updated_at) VALUES ('p1', 1, 'Old page', '[]', 'create', ?, ?)`).run(t, t);
    db.close();
    const updated = openDb(dir);
    expect(updated.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length);
    updated.close();
    const copies = fs.readdirSync(path.join(dir, 'backups')).filter((f) => f.endsWith('-before-update.db'));
    expect(copies).toHaveLength(1);
    const copy = new Database(path.join(dir, 'backups', copies[0]), { readonly: true });
    expect(copy.pragma('user_version', { simple: true })).toBe(3);
    expect(copy.prepare('SELECT title FROM pages').get()).toEqual({ title: 'Old page' });
    copy.close();
    // It sorts with the daily snapshots by time, so the keep rule treats it like one.
    expect(copies[0]).toMatch(/^notes-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-before-update\.db$/);
  });
});

describe('backups and Markdown copies that fail halfway', () => {
  it('a snapshot that fails (full disk) leaves no file that looks like a backup', () => {
    const dir = tmp();
    const store = new Store(openDb(dir));
    store.create({ title: 'A' });
    const snaps = new Snapshots(store, dir);
    const real = store.db.prepare.bind(store.db);
    (store.db as any).prepare = (sql: string) =>
      sql.startsWith('VACUUM INTO')
        ? { run: (dest: string) => { fs.writeFileSync(dest, ''); throw new Error('database or disk is full'); } }
        : real(sql);
    expect(() => snaps.take()).toThrow(/disk is full/);
    expect(fs.readdirSync(snaps.dir)).toEqual([]);
    expect(snaps.list()).toEqual([]);
  });

  it('a Markdown file that fails to write leaves no temporary file', () => {
    const dir = tmp();
    const target = path.join(dir, 'Page.md');
    fs.mkdirSync(target); // renaming onto a folder fails, like a write on a full disk
    expect(() => atomicWrite(target, 'words')).toThrow();
    expect(fs.readdirSync(dir)).toEqual(['Page.md']);
  });
});

describe('Markdown mirror', () => {
  function setup(dir = tmp()) {
    const db = openDb(dir);
    const store = new Store(db);
    const mirror = new Mirror(store, new Files(db, dir), dir, 60_000);
    return { dir, db, store, mirror };
  }

  it('writes the Markdown copy again after the database is restored into a fresh data folder', async () => {
    const a = setup();
    a.store.create({ title: 'Lease notes', content: para('renewal in March') });
    await a.mirror.sync();
    await a.mirror.stop();
    a.db.close();
    // Restore: copy just notes.db into a new data folder (what the export's READ ME says to do).
    const b = tmp();
    fs.copyFileSync(path.join(a.dir, 'notes.db'), path.join(b, 'notes.db'));
    const r = setup(b);
    await r.mirror.sync();
    expect(fs.readFileSync(path.join(b, 'markdown', 'Lease notes.md'), 'utf8')).toContain('renewal in March');
  });

  it('a deleted Markdown file comes back on the next run', async () => {
    const { store, mirror, dir } = setup();
    store.create({ title: 'Keep me' });
    await mirror.sync();
    fs.rmSync(path.join(dir, 'markdown', 'Keep me.md'));
    await mirror.sync();
    expect(fs.existsSync(path.join(dir, 'markdown', 'Keep me.md'))).toBe(true);
  });

  it('renaming one page rewrites it and the pages that link to it, not every page', async () => {
    const { store, mirror, dir } = setup();
    for (let i = 0; i < 200; i++) store.create({ title: `Note ${i}` });
    const target = store.create({ title: 'Austin deal' });
    const linker = store.create({
      title: 'Pipeline',
      content: [{ type: 'paragraph', props: {}, content: [{ type: 'text', text: 'See ', styles: {} }, { type: 'mention', props: { pageId: target.id, title: 'Austin deal' } }], children: [] }] as never,
    });
    await mirror.sync();
    expect(mirror.lastRun?.written).toBe(202);
    store.save(target.id, { baseRev: store.row(target.id)!.head_rev, title: 'Austin 240 units', clientId: 't' });
    await mirror.sync();
    expect(mirror.lastRun?.written).toBe(2);
    expect(fs.existsSync(path.join(dir, 'markdown', 'Austin deal.md'))).toBe(false);
    const md = fs.readFileSync(path.join(dir, 'markdown', `${store.row(linker.id)!.title}.md`), 'utf8');
    expect(md).toContain('Austin 240 units');
    expect(md).toContain('Austin%20240%20units.md');
  });

  it('a big run lets other work in between files instead of freezing the app', async () => {
    const { store, mirror } = setup();
    for (let i = 0; i < 300; i++) store.create({ title: `Row ${i}`, content: para('text') });
    let ticks = 0;
    let done = false;
    const tick = () => {
      if (done) return;
      ticks++;
      setImmediate(tick);
    };
    setImmediate(tick);
    await mirror.sync();
    done = true;
    expect(mirror.lastRun?.written).toBe(300);
    expect(ticks).toBeGreaterThan(5);
  });
});

describe('which snapshots are kept', () => {
  const day = (d: number, hh = 3, extra = '') => `notes-2026-12-${String(d).padStart(2, '0')}T${String(hh).padStart(2, '0')}-00-00${extra}.db`;

  it('20 snapshots taken by hand today do not push out the last two weeks of daily ones', () => {
    const daily = Array.from({ length: 14 }, (_, i) => day(i + 1)); // Dec 1..14
    const today = Array.from({ length: 20 }, (_, i) => day(15, 4, `-${i + 1}`)); // Dec 15, by hand
    const gone = pruneList([...daily, ...today], 14, 10);
    const kept = [...daily, ...today].filter((n) => !gone.includes(n));
    // Today's 10 newest, plus the newest of each of the 14 most recent days (Dec 2..15).
    expect(kept.filter((n) => n.startsWith('notes-2026-12-15'))).toHaveLength(10);
    for (let d = 2; d <= 14; d++) expect(kept).toContain(day(d));
    expect(kept).not.toContain(day(1)); // the 15th day back rotates out as before
  });

  it('a server that was off for months keeps its last 14 daily copies', () => {
    const names = Array.from({ length: 30 }, (_, i) => `notes-2026-0${1 + Math.floor(i / 28)}-${String((i % 28) + 1).padStart(2, '0')}T03-00-00.db`);
    expect(names.length - pruneList(names, 14, 10).length).toBe(14);
  });

  it('take() applies it to real files', () => {
    const dir = tmp();
    const store = new Store(openDb(dir));
    store.create({ title: 'A' });
    const snaps = new Snapshots(store, dir, 3, 86_400_000, 2);
    const old = (d: number) => day(d).replace('2026', '2020');
    for (const d of [1, 2, 3, 4]) fs.writeFileSync(path.join(snaps.dir, old(d)), 'x');
    snaps.take(); // today, plus 4 old days: keeps today + Dec 3, Dec 4 (3 days), and the 2 newest
    expect(snaps.list().map((f) => f.name).filter((n) => n.startsWith('notes-2020'))).toEqual([old(3), old(4)]);
    expect(snaps.list()).toHaveLength(3);
  });
});

describe('Empty trash', () => {
  it('deletes pages that were opened, shared, published, favorited or commented on', () => {
    const db = openDb(tmp());
    const store = new Store(db);
    const keep = store.create({ title: 'Keep' });
    const parent = store.create({ title: 'Parent' });
    const child = store.create({ title: 'Child', parentId: parent.id });
    const now = Date.now();
    for (const id of [parent.id, child.id, keep.id]) {
      db.prepare("INSERT INTO ydocs (page_id, gen, state, rev, updated_at) VALUES (?, 'g', x'00', 1, ?)").run(id, now);
      db.prepare("INSERT INTO page_perms (page_id, subject, role, created_at) VALUES (?, 'workspace', 'edit', ?)").run(id, now);
      db.prepare("INSERT INTO favorites (user_id, page_id, position) VALUES ('u1', ?, 1)").run(id);
      db.prepare("INSERT INTO comment_threads (id, page_id, created_by, created_at) VALUES (?, ?, 'u1', ?)").run('t' + id, id, now);
      db.prepare("INSERT INTO comments (id, thread_id, author_id, body, created_at) VALUES (?, ?, 'u1', 'hi', ?)").run('c' + id, 't' + id, now);
    }
    db.prepare("INSERT INTO published (page_id, slug, published_at) VALUES (?, 'p', ?)").run(parent.id, now);
    store.trash(parent.id);
    expect(store.emptyTrash()).toBe(2);
    expect(() => store.get(parent.id)).toThrow();
    expect(() => store.get(child.id)).toThrow();
    expect(store.get(keep.id).title).toBe('Keep');
    expect(db.prepare('SELECT count(*) AS n FROM ydocs').get()).toEqual({ n: 1 });
    expect(db.prepare('SELECT count(*) AS n FROM comments').get()).toEqual({ n: 1 });
    expect(db.pragma('foreign_key_check')).toEqual([]);
  });

  it('removes file records only nothing else uses; bytes stay until no snapshot needs them', () => {
    const dir = tmp();
    const db = openDb(dir);
    const store = new Store(db);
    const files = new Files(db, dir);
    const img = (f: { id: string; name: string }) => [{ type: 'image', props: { url: Files.url(f) }, content: undefined, children: [] }] as never;
    const gone = store.create({ title: 'Gone' });
    const own = files.put(Buffer.from('only on the gone page'), 'a.png', gone.id);
    const shared = files.put(Buffer.from('also on a copy'), 'b.png', gone.id);
    store.save(gone.id, { baseRev: store.get(gone.id).head_rev, content: [...img(own), ...img(shared)] as never });
    const copy = store.create({ title: 'Copy', content: img(shared) });
    const parked = store.create({ title: 'Still in trash' });
    const parkedFile = files.put(Buffer.from('used by a page still in the trash'), 'c.png', gone.id);
    store.save(parked.id, { baseRev: store.get(parked.id).head_rev, content: img(parkedFile) });
    store.trash(gone.id);
    store.trash(parked.id);
    const snaps = new Snapshots(store, dir);
    snaps.take();
    expect(store.emptyTrash([gone.id])).toBe(1);
    const row = (id: string) => db.prepare('SELECT page_id FROM files WHERE id = ?').get(id) as { page_id: string } | undefined;
    expect(row(own.id)).toBeUndefined();
    expect(row(shared.id)?.page_id).toBe(copy.id); // the copy takes it over
    expect(row(parkedFile.id)?.page_id).toBe(parked.id); // restoring the trashed page keeps its image
    const bytes = (sha: string) => fs.existsSync(path.join(files.dir, sha));
    // The snapshot taken before emptying still lists the file, so its bytes stay.
    expect(files.sweep(snaps.list().map((f) => path.join(snaps.dir, f.name)))).toBe(0);
    expect(bytes(own.sha256)).toBe(true);
    // A snapshot that can't be read: delete nothing.
    expect(files.sweep([path.join(dir, 'missing.db')])).toBe(0);
    // Once no snapshot has it, it goes; the others stay.
    expect(files.sweep([])).toBe(1);
    expect(bytes(own.sha256)).toBe(false);
    expect(bytes(shared.sha256) && bytes(parkedFile.sha256)).toBe(true);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  });

  it('never deletes a live page that sits under a trashed one', () => {
    const db = openDb(tmp());
    const store = new Store(db);
    const parent = store.create({ title: 'Parent' });
    const child = store.create({ title: 'Live child', parentId: parent.id });
    db.prepare('UPDATE pages SET deleted_at = ? WHERE id = ?').run(Date.now(), parent.id); // parent only
    expect(store.emptyTrash()).toBe(1);
    expect(store.get(child.id).title).toBe('Live child');
  });
});
