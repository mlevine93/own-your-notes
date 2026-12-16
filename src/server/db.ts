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
import { migrate } from './schema.js';

export function openDb(dataDir: string): DB {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new Database(path.join(dataDir, 'notes.db'));
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = FULL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  return db;
}
