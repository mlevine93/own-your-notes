// Database schema and migrations. No Node imports, so the in-browser preview runs the same SQL.
type Migratable = {
  pragma: (s: string, o?: { simple: boolean }) => unknown;
  transaction: (fn: () => void) => () => void;
  exec: (sql: string) => unknown;
};

export const MIGRATIONS: string[] = [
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
  `
  ALTER TABLE pages ADD COLUMN cover TEXT; -- 'color:<name>', '/files/<id>/<name>' or an https image link
  `,
  `
  ALTER TABLE pages ADD COLUMN favorite REAL; -- place in the Favorites list, or NULL when not a favorite
  `,
  `
  ALTER TABLE pages ADD COLUMN template INTEGER NOT NULL DEFAULT 0; -- 1 = kept in Templates, not in the sidebar
  `,
  `
  -- Access for other apps: personal API tokens and OAuth sign-ins (Claude, ChatGPT).
  -- Only a SHA-256 hash of each token is stored; the token itself is shown once.
  CREATE TABLE api_tokens (
    id           TEXT PRIMARY KEY,
    kind         TEXT NOT NULL,          -- 'personal' | 'access' | 'refresh'
    name         TEXT NOT NULL,
    hash         TEXT NOT NULL UNIQUE,
    hint         TEXT NOT NULL,          -- last 4 characters, to tell tokens apart
    scope        TEXT NOT NULL,          -- space separated: 'read' or 'read write'
    grant_id     TEXT,                   -- OAuth: every token from one sign-in shares this
    client_id    TEXT,
    resource     TEXT,
    created_at   INTEGER NOT NULL,
    last_used_at INTEGER,
    expires_at   INTEGER,
    revoked_at   INTEGER
  );
  CREATE INDEX api_tokens_grant ON api_tokens(grant_id);

  CREATE TABLE oauth_clients (
    id            TEXT PRIMARY KEY,      -- random id (registered) or the https URL of a client metadata document
    name          TEXT NOT NULL,
    redirect_uris TEXT NOT NULL,         -- JSON array
    metadata      TEXT NOT NULL,         -- JSON, as registered
    created_at    INTEGER NOT NULL
  );
  `,
];

export function migrate(db: Migratable) {
  const current = db.pragma('user_version', { simple: true }) as number;
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v]);
      db.pragma(`user_version = ${v + 1}`);
    })();
  }
}
