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

const MIGRATIONS: string[] = [
  `
  CREATE TABLE pages (
    id          TEXT PRIMARY KEY,
    parent_id   TEXT REFERENCES pages(id),
    kind        TEXT NOT NULL DEFAULT 'page',      -- 'page' | 'database'
    title       TEXT NOT NULL DEFAULT '',
    icon        TEXT,
    position    REAL NOT NULL DEFAULT 0,
    head_rev    INTEGER NOT NULL DEFAULT 0,
    props       TEXT,                               -- JSON: row values when parent is a database
    schema      TEXT,                               -- JSON: columns when kind = 'database'
    source_ref  TEXT,                               -- e.g. 'notion:<32hex>' for imported pages
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL,
    deleted_at  INTEGER
  );
  CREATE INDEX pages_parent ON pages(parent_id, position);
  CREATE INDEX pages_source ON pages(source_ref);

  CREATE TABLE revisions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    page_id     TEXT NOT NULL REFERENCES pages(id),
    rev_no      INTEGER NOT NULL,
    title       TEXT NOT NULL,
    content     TEXT NOT NULL,                      -- JSON array of BlockNote blocks
    props       TEXT,
    source      TEXT NOT NULL,                      -- 'edit' | 'import' | 'restore' | 'conflict' | 'create'
    client_id   TEXT,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
  );
  CREATE INDEX revisions_page ON revisions(page_id, rev_no);

  CREATE TABLE files (
    id          TEXT PRIMARY KEY,
    sha256      TEXT NOT NULL,
    name        TEXT NOT NULL,
    mime        TEXT NOT NULL,
    size        INTEGER NOT NULL,
    page_id     TEXT,
    created_at  INTEGER NOT NULL
  );

  CREATE TABLE mirror (
    page_id     TEXT PRIMARY KEY,
    path        TEXT NOT NULL,
    rev         INTEGER NOT NULL,
    sig         TEXT NOT NULL DEFAULT ''
  );

  CREATE VIRTUAL TABLE pages_fts USING fts5(page_id UNINDEXED, title, body, tokenize = 'unicode61 remove_diacritics 2');

  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `,
  `
  -- Live-editing state (Yjs) per page. gen changes only if the state is rebuilt from scratch,
  -- so browsers never merge offline edits into an unrelated document.
  CREATE TABLE ydocs (
    page_id    TEXT PRIMARY KEY REFERENCES pages(id),
    gen        TEXT NOT NULL,
    state      BLOB NOT NULL,
    rev        INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  `,
  `
  ALTER TABLE pages ADD COLUMN views TEXT; -- JSON: saved views of a database (table, board, calendar)
  `,
];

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

function migrate(db: DB) {
  const current = db.pragma('user_version', { simple: true }) as number;
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v]);
      db.pragma(`user_version = ${v + 1}`);
    })();
  }
}
