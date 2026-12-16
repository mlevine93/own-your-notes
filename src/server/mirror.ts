// Safety nets that run beside the database:
//  1. Markdown mirror: every page is also kept as a plain .md file (databases as .csv)
//     in data/markdown, so notes stay readable even without this app.
//  2. Snapshots: a full copy of the database in data/backups on a schedule.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { Store } from './store.js';
import { isPersonCol, type Column } from '../shared/dbcore.js';
import type { Files } from './files.js';
import { layout, pageMarkdown, databaseCsv, embeddedDatabases, withComputerCache } from './render.js';

export function atomicWrite(file: string, data: string | Buffer) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeSync(fd, typeof data === 'string' ? Buffer.from(data, 'utf8') : data);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } catch (e) {
    // A full disk: don't leave half-written temporary files behind.
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
/** Let requests in between files, so a big Markdown run (import, restore) doesn't freeze the app. */
const breathe = () => new Promise((r) => setImmediate(r));

export class Mirror {
  dir: string;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private stopped = false;
  lastRun: { at: number; written: number; removed: number; error?: string } | null = null;

  constructor(private store: Store, private files: Files, dataDir: string, private delayMs = 1500) {
    this.dir = path.join(dataDir, 'markdown');
    fs.mkdirSync(this.dir, { recursive: true });
    store.on('changed', () => this.schedule());
  }

  /** Stop scheduling runs and wait for one in progress (before the database closes). */
  async stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.again = false;
    await this.running;
  }

  schedule() {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.sync(), this.delayMs);
  }

  /** Drop a pending run (before the database closes). Call sync() first if it should still happen. */
  cancel() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Bring data/markdown in line with the database. Safe to call any time. */
  async sync(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = withComputerCache(this.store, () => this.doSync())
      .catch((e) => {
        this.lastRun = { at: Date.now(), written: 0, removed: 0, error: String(e?.message ?? e) };
        console.error('[mirror] failed:', e);
      })
      .finally(() => {
        this.running = null;
        if (this.again) {
          this.again = false;
          void this.sync();
        }
      });
    return this.running;
  }

  private async doSync() {
    const db = this.store.db;
    const paths = layout(this.store);
    const known = new Map(
      (db.prepare('SELECT page_id, path, rev, sig FROM mirror').all() as { page_id: string; path: string; rev: number; sig: string }[]).map((r) => [r.page_id, r]),
    );
    let written = 0;
    let removed = 0;
    let seen = 0;
    const filesDir = path.join(this.dir, '_files');
    const linkedFiles = new Set<string>();
    const fileHref = (fileId: string, name: string, fromDir: string) => {
      const f = this.files.get(fileId);
      if (!f) return `/files/${fileId}/${encodeURIComponent(name)}`;
      const fname = `${fileId.slice(0, 8)}-${name.replace(/[\\/:*?"<>|]/g, '-')}`;
      linkedFiles.add(fname);
      const target = path.join(filesDir, fname);
      if (!fs.existsSync(target)) {
        fs.mkdirSync(filesDir, { recursive: true });
        try {
          fs.linkSync(f.path, target);
        } catch {
          fs.copyFileSync(f.path, target);
        }
      }
      return encodeURI(path.posix.relative(fromDir, `_files/${fname}`));
    };

    // A page showing a synced block is rewritten when the synced content changes.
    const syncedSig = new Map<string, string>();
    for (const r of db
      .prepare(`SELECT p.id, r.content FROM pages p JOIN revisions r ON r.page_id = p.id AND r.rev_no = p.head_rev WHERE p.deleted_at IS NULL AND instr(r.content, '"sourceId":"') > 0`)
      .all() as { id: string; content: string }[]) {
      const ids = [...r.content.matchAll(/"sourceId":"([0-9a-f-]{36})"/g)].map((m) => m[1]);
      syncedSig.set(r.id, ids.map((sid) => this.store.row(sid)?.updated_at ?? 0).join(','));
    }

    // A database's CSV (and its rows' front matter) shows formulas and rollups that depend on rows
    // of linked databases, so they are rewritten whenever anything in those databases changes.
    const dataSig = new Map<string, string>();
    const sigOf = (dbId: string) => {
      if (!dataSig.has(dbId)) {
        const ids = this.store.dbBundle(dbId).map((d) => d.id);
        const q = ids.map(() => '?').join(',');
        const r = db
          .prepare(`SELECT MAX(updated_at) m, COUNT(*) n FROM pages WHERE deleted_at IS NULL AND (id IN (${q}) OR parent_id IN (${q}))`)
          .get(...ids, ...ids) as { m: number; n: number };
        dataSig.set(dbId, `${r.m}.${r.n}`);
      }
      return dataSig.get(dbId)!;
    };
    // Person properties show people's current names, so a renamed account rewrites those files.
    const peopleSig = createHash('sha1').update(JSON.stringify([...this.store.peopleNames()].sort())).digest('hex').slice(0, 8);
    const hasPeople = new Map<string, boolean>();
    const usesPeople = (dbId: string) => {
      if (!hasPeople.has(dbId)) hasPeople.set(dbId, this.store.dbBundle(dbId).some((d) => d.schema.some((c) => isPersonCol(c))));
      return hasPeople.get(dbId)!;
    };
    for (const [id, rel] of paths) {
      if (++seen % 200 === 0) await breathe();
      const row = this.store.row(id);
      if (!row) continue; // emptied from the trash while this run was paused
      const parent = row.parent_id ? this.store.row(row.parent_id) : undefined;
      // A row's front matter only depends on other rows through relations (and the rollups and
      // formulas that read them); without any, editing one row doesn't rewrite all the others.
      const linked = parent?.kind === 'database' && (JSON.parse(parent.schema || '[]') as Column[]).some((c) => c.type === 'relation' || c.type === 'rollup');
      let dbSig = row.kind === 'database' ? sigOf(id) : linked ? sigOf(parent!.id) : '';
      // A page's Markdown shows the titles of the pages it mentions and links to their files' paths, so
      // it is rewritten when one of those is renamed or moved, and not when an unrelated page is.
      let linkSig = '';
      if (row.kind === 'page') {
        const head = db.prepare('SELECT content FROM revisions WHERE page_id = ? AND rev_no = ?').get(id, row.head_rev) as { content: string } | undefined;
        // Inline databases in a page are written into its Markdown as tables, so they count too.
        if (head?.content.includes('"database"')) {
          for (const e of embeddedDatabases(JSON.parse(head.content))) if (this.store.row(e)?.kind === 'database') dbSig += ':' + sigOf(e);
        }
        const refs = [...new Set(head?.content.match(UUID) ?? [])].filter((r) => r !== id).sort();
        if (refs.length) {
          const h = createHash('sha1');
          for (const r of refs) {
            const t = this.store.row(r);
            h.update(`${r}=${paths.get(r) ?? ''}|${t && !t.deleted_at ? t.title : ''}\n`);
          }
          linkSig = h.digest('hex').slice(0, 12);
        }
      }
      const ownDb = row.kind === 'database' ? id : parent?.kind === 'database' ? parent.id : null;
      if (ownDb && usesPeople(ownDb)) dbSig += ':p' + peopleSig;
      if (syncedSig.has(id)) dbSig += ':' + createHash('sha1').update(syncedSig.get(id)!).digest('hex').slice(0, 8);
      const sig = `${row.updated_at}:${linkSig}${dbSig ? ':' + dbSig : ''}`;
      const prev = known.get(id);
      const ext = row.kind === 'database' ? '.csv' : '.md';
      // Also rewrite a copy that is missing on disk (a restored database, a deleted file).
      if (prev && prev.path === rel + ext && prev.rev === row.head_rev && prev.sig === sig && fs.existsSync(path.join(this.dir, prev.path))) continue;
      if (row.kind === 'database') {
        atomicWrite(path.join(this.dir, rel + '.csv'), databaseCsv(this.store, id));
      } else {
        atomicWrite(path.join(this.dir, rel + '.md'), await pageMarkdown(this.store, id, paths, fileHref));
      }
      if (prev && prev.path !== rel + ext) {
        removed += this.removeFile(prev.path);
      }
      db.prepare('INSERT OR REPLACE INTO mirror (page_id, path, rev, sig) VALUES (?, ?, ?, ?)').run(id, rel + ext, row.head_rev, sig);
      if (++written % 20 === 0) await breathe();
    }
    for (const [id, prev] of known) {
      if (!paths.has(id)) {
        removed += this.removeFile(prev.path);
        db.prepare('DELETE FROM mirror WHERE page_id = ?').run(id);
      }
    }
    this.lastRun = { at: Date.now(), written, removed };
  }

  /** Only ever removes a file this mirror wrote, and never leaves the mirror folder. */
  private removeFile(rel: string): number {
    const abs = path.resolve(this.dir, rel);
    if (!abs.startsWith(path.resolve(this.dir) + path.sep)) return 0;
    const stillUsed = this.store.db.prepare('SELECT 1 FROM mirror WHERE path = ? LIMIT 2').all(rel).length > 1;
    if (stillUsed) return 0;
    try {
      fs.unlinkSync(abs);
      // Tidy empty folders left behind.
      let d = path.dirname(abs);
      while (d.startsWith(path.resolve(this.dir) + path.sep) && fs.readdirSync(d).length === 0) {
        fs.rmdirSync(d);
        d = path.dirname(d);
      }
      return 1;
    } catch {
      return 0;
    }
  }
}

/** Which snapshot files to delete: all but the newest per day (for `days` days) and the `recent` newest. */
export function pruneList(names: string[], days: number, recent: number): string[] {
  const sorted = [...names].sort(); // names start with notes-<UTC time>, so this is oldest first
  const keep = new Set(sorted.slice(-recent));
  const newestOfDay = new Map<string, string>();
  for (const n of sorted) newestOfDay.set(n.slice(6, 16), n);
  for (const n of [...newestOfDay.values()].slice(-days)) keep.add(n);
  return sorted.filter((n) => !keep.has(n));
}

export class Snapshots {
  dir: string;
  /** Runs after each snapshot and pruning (app.ts frees attachment bytes no snapshot needs any more). */
  onTaken?: () => void;
  private timer: NodeJS.Timeout | null = null;
  constructor(private store: Store, dataDir: string, private keep = 14, private everyMs = 24 * 3600 * 1000, private recent = 10) {
    this.dir = path.join(dataDir, 'backups');
    fs.mkdirSync(this.dir, { recursive: true });
  }

  list() {
    return fs
      .readdirSync(this.dir)
      .filter((f) => /^notes-.*\.db$/.test(f))
      .sort()
      .map((f) => ({ name: f, size: fs.statSync(path.join(this.dir, f)).size }));
  }

  /** Consistent copy of the live database, even while it is being written to. */
  take(): string {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    let name = `notes-${stamp}.db`;
    let n = 1;
    while (fs.existsSync(path.join(this.dir, name))) name = `notes-${stamp}-${n++}.db`;
    const dest = path.join(this.dir, name);
    // Written under a temporary name and renamed when complete: a failed copy (a full disk) must never
    // show up as a backup, or count towards the 14 kept.
    const tmp = dest + '.tmp';
    try {
      this.store.db.prepare('VACUUM INTO ?').run(tmp);
      fs.renameSync(tmp, dest);
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      throw e;
    }
    this.prune();
    try {
      this.onTaken?.();
    } catch (e) {
      console.error('[snapshot] after-snapshot step failed:', e);
    }
    return name;
  }

  /**
   * Keeps the newest snapshot of each of the last `keep` days that have one, plus the `recent` newest of
   * all. Snapshots made by hand, before imports or before Empty trash count only toward the newest, so a
   * busy day can't push out two weeks of daily copies (it used to keep just the last 14 files).
   */
  private prune() {
    for (const name of pruneList(this.list().map((f) => f.name), this.keep, this.recent)) fs.unlinkSync(path.join(this.dir, name));
  }

  start() {
    const last = this.list().at(-1);
    const lastAt = last ? fs.statSync(path.join(this.dir, last.name)).mtimeMs : 0;
    if (Date.now() - lastAt > this.everyMs && this.store.stats().pages > 0) this.take();
    this.timer = setInterval(() => {
      try {
        this.take();
      } catch (e) {
        console.error('[snapshot] failed:', e);
      }
    }, this.everyMs);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }
}
