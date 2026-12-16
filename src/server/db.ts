// Storage layer. One SQLite file holds everything except attachment bytes.
// Rules that must not change (see CLAUDE.md):
//  - Content is never overwritten without a revision row existing for the old state.
//  - Deleting a page only sets deleted_at. Hard delete happens only from "Empty trash".
//  - Every write runs in a transaction; WAL mode + synchronous=FULL so a power cut
//    cannot leave a half-written page.
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export type DB = Database.Database;
import { migrate, MIGRATIONS } from './schema.js';

/** Startup refused for a reason the person can fix; index.ts prints the message without a stack trace. */
export class StartupError extends Error {}

/** Snapshots in data/backups that hold something, oldest first. */
function backupsIn(dataDir: string): string[] {
  const dir = path.join(dataDir, 'backups');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => /^notes-.*\.db$/.test(f) && fs.statSync(path.join(dir, f)).size > 0)
    .sort();
}

/** Does data/markdown hold any page or database copy? (Stops at the first one.) */
function hasMarkdown(dir: string): boolean {
  if (!fs.existsSync(dir)) return false;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isFile() && /\.(md|csv)$/.test(e.name)) return true;
    if (e.isDirectory() && hasMarkdown(path.join(dir, e.name))) return true;
  }
  return false;
}

const restoreSteps = (dataDir: string, backups: string[]) =>
  backups.length
    ? `To restore the newest backup: stop the app, copy\n  ${path.join(dataDir, 'backups', backups.at(-1)!)}\nto\n  ${path.join(dataDir, 'notes.db')}\n(and delete notes.db-wal and notes.db-shm if they are there), then start again. Older backups are in the same folder.`
    : `There are no backups in ${path.join(dataDir, 'backups')}. Every page is also a plain file in ${path.join(dataDir, 'markdown')}.`;

export function openDb(dataDir: string): DB {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'notes.db');
  const existed = fs.existsSync(file) && fs.statSync(file).size > 0;

  // A data folder that has backups or Markdown copies but no database lost its database (a bad copy,
  // a wrong volume, a deleted file). Starting empty would hide that, and the daily snapshots of the
  // empty database would push the good backups out after two weeks.
  if (!existed && process.env.OYN_START_EMPTY !== '1') {
    const backups = backupsIn(dataDir);
    if (backups.length || hasMarkdown(path.join(dataDir, 'markdown'))) {
      throw new StartupError(
        `Your notes database (${file}) is missing or empty, but this data folder has ${backups.length ? `${backups.length} backup${backups.length > 1 ? 's' : ''}` : 'Markdown copies of pages'}. ` +
          `Nothing was changed.\n\n${restoreSteps(dataDir, backups)}\n\nTo start with no notes anyway, set OYN_START_EMPTY=1.`,
      );
    }
  }

  let db: DB | undefined;
  let check = '';
  try {
    db = new Database(file);
    db.pragma('journal_mode = WAL');
    // A quick structural check (well under a second for tens of thousands of pages). A damaged file
    // must not be written to, and must not become the next daily snapshot.
    check = String(db.pragma('quick_check', { simple: true }));
  } catch (e) {
    check = String((e as Error).message);
  }
  if (check !== 'ok') {
    db?.close();
    throw new StartupError(`Your notes database (${file}) is damaged (${check}). Nothing was changed.\n\n${restoreSteps(dataDir, backupsIn(dataDir))}`);
  }
  db = db!;
  db.pragma('synchronous = FULL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  const version = db.pragma('user_version', { simple: true }) as number;
  if (version > MIGRATIONS.length) {
    db.close();
    throw new StartupError(`Your notes database was last used by a newer version of Own Your Notes. Update this app before opening it, so nothing it doesn't understand gets changed. Nothing was changed.`);
  }
  // Before an update changes the database, keep a copy of it as it was.
  if (existed && version > 0 && version < MIGRATIONS.length) {
    const dir = path.join(dataDir, 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const dest = path.join(dir, `notes-${stamp}-before-update.db`);
    const tmp = dest + '.tmp';
    try {
      db.prepare('VACUUM INTO ?').run(tmp);
      fs.renameSync(tmp, dest);
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      db.close();
      throw new StartupError(`Could not save a copy of your notes before updating the database (${(e as Error).message}). Nothing was changed. Free some disk space and start again.`);
    }
  }
  migrate(db);
  return db;
}
