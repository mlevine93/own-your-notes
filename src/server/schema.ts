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
  `
  -- Pages published to the web: /pub/<slug>. subpages = 1 also shows every page under it.
  CREATE TABLE published (
    page_id      TEXT PRIMARY KEY REFERENCES pages(id),
    slug         TEXT NOT NULL UNIQUE,
    subpages     INTEGER NOT NULL DEFAULT 1,
    indexable    INTEGER NOT NULL DEFAULT 0,
    published_by TEXT,
    published_at INTEGER NOT NULL
  );
  `,
  `
  -- People, workspaces and sharing. A fresh or upgraded install has one workspace and one owner;
  -- until the owner turns on accounts (sets an email and password) the app works exactly as before.
  CREATE TABLE users (
    id         TEXT PRIMARY KEY,
    email      TEXT UNIQUE COLLATE NOCASE,
    name       TEXT NOT NULL,
    password   TEXT,                                -- scrypt hash; NULL until accounts are on
    color      TEXT,
    is_admin   INTEGER NOT NULL DEFAULT 0,          -- runs this server: backups, export, import
    created_at INTEGER NOT NULL,
    disabled_at INTEGER
  );
  CREATE TABLE sessions (
    id         TEXT PRIMARY KEY,                    -- SHA-256 of the cookie value
    user_id    TEXT NOT NULL REFERENCES users(id),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE workspaces (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    icon       TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE members (
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    user_id      TEXT NOT NULL REFERENCES users(id),
    role         TEXT NOT NULL,                     -- owner | admin | member | guest
    created_at   INTEGER NOT NULL,
    PRIMARY KEY (workspace_id, user_id)
  );
  -- Who can open a page. Applies to the page and everything inside it.
  CREATE TABLE page_perms (
    page_id    TEXT NOT NULL REFERENCES pages(id),
    subject    TEXT NOT NULL,                       -- 'user:<id>' or 'workspace' (every member)
    role       TEXT NOT NULL,                       -- view | comment | edit | full
    created_at INTEGER NOT NULL,
    PRIMARY KEY (page_id, subject)
  );
  CREATE TABLE invites (
    id           TEXT PRIMARY KEY,
    token        TEXT NOT NULL UNIQUE,              -- SHA-256 of the secret in the link
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    role         TEXT NOT NULL,                     -- member | admin | guest
    page_id      TEXT,                              -- guests: the page they are invited to
    page_role    TEXT,
    email        TEXT,
    created_by   TEXT,
    created_at   INTEGER NOT NULL,
    expires_at   INTEGER NOT NULL,
    used_at      INTEGER,
    used_by      TEXT
  );
  CREATE TABLE favorites (
    user_id  TEXT NOT NULL,
    page_id  TEXT NOT NULL,
    position REAL NOT NULL,
    PRIMARY KEY (user_id, page_id)
  );
  ALTER TABLE pages ADD COLUMN workspace_id TEXT NOT NULL DEFAULT 'default';
  ALTER TABLE pages ADD COLUMN created_by TEXT;
  CREATE INDEX pages_ws ON pages(workspace_id);
  INSERT INTO users (id, name, is_admin, created_at) VALUES ('owner', 'Owner', 1, CAST(strftime('%s','now') AS INTEGER) * 1000);
  INSERT INTO workspaces (id, name, created_at) VALUES ('default', 'My notes', CAST(strftime('%s','now') AS INTEGER) * 1000);
  INSERT INTO members (workspace_id, user_id, role, created_at) VALUES ('default', 'owner', 'owner', CAST(strftime('%s','now') AS INTEGER) * 1000);
  INSERT INTO favorites (user_id, page_id, position) SELECT 'owner', id, favorite FROM pages WHERE favorite IS NOT NULL;
  `,
  `
  -- Comments: a thread on the whole page (block_id NULL) or on some text of one block.
  -- quote is the text that was selected; if it is edited away the thread stays, marked as on removed text.
  CREATE TABLE comment_threads (
    id          TEXT PRIMARY KEY,
    page_id     TEXT NOT NULL REFERENCES pages(id),
    block_id    TEXT,
    quote       TEXT,
    created_by  TEXT NOT NULL,
    created_at  INTEGER NOT NULL,
    resolved_at INTEGER,
    resolved_by TEXT,
    deleted_at  INTEGER                             -- set when its last comment is deleted
  );
  CREATE INDEX comment_threads_page ON comment_threads(page_id, created_at);
  CREATE TABLE comments (
    id         TEXT PRIMARY KEY,
    thread_id  TEXT NOT NULL REFERENCES comment_threads(id),
    author_id  TEXT NOT NULL,
    body       TEXT NOT NULL,                       -- plain text; <@userId> marks a person mention
    created_at INTEGER NOT NULL,
    edited_at  INTEGER,
    deleted_at INTEGER
  );
  CREATE INDEX comments_thread ON comments(thread_id, created_at);
  -- Inbox: someone mentioned you (in a page or a comment) or replied in a thread you are part of.
  CREATE TABLE inbox (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL,
    kind       TEXT NOT NULL,                       -- mention | comment_mention | reply
    page_id    TEXT NOT NULL,
    thread_id  TEXT,
    comment_id TEXT,
    actor_id   TEXT,
    snippet    TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    read_at    INTEGER
  );
  CREATE INDEX inbox_user ON inbox(user_id, created_at);
  `,
  `
  -- 1 = only the people and grants set on this page (and pages inside it) apply; access from pages above stops here.
  ALTER TABLE pages ADD COLUMN restricted INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE password_resets (
    token      TEXT PRIMARY KEY,                    -- SHA-256 of the secret in the link
    user_id    TEXT NOT NULL REFERENCES users(id),
    created_by TEXT,                                -- an admin, or NULL when asked for by email
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    used_at    INTEGER
  );
  `,
  `
  -- Sign-in through an outside provider (Google or any OpenID Connect server the self-hoster sets up).
  CREATE TABLE user_identities (
    issuer     TEXT NOT NULL,
    subject    TEXT NOT NULL,                       -- the provider's id for the person ("sub")
    user_id    TEXT NOT NULL REFERENCES users(id),
    email      TEXT,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (issuer, subject)
  );
  CREATE INDEX user_identities_user ON user_identities(user_id);
  `,
  `
  -- API tokens and app sign-ins act as one person, with that person's page access.
  -- Tokens made before accounts belonged to the only person there was: the owner.
  ALTER TABLE api_tokens ADD COLUMN user_id TEXT NOT NULL DEFAULT 'owner';
  CREATE INDEX api_tokens_user ON api_tokens(user_id);
  `,
  `
  -- Each person's own Claude API key, encrypted with a secret that is kept outside the database (aikeys.ts).
  CREATE TABLE ai_keys (
    user_id    TEXT PRIMARY KEY REFERENCES users(id),
    cipher     TEXT NOT NULL,
    hint       TEXT NOT NULL,                       -- last 4 characters, the only part ever shown again
    model      TEXT,
    updated_at INTEGER NOT NULL
  );
  `,
  `
  -- Teamspaces: groups inside a workspace with their own pages and sidebar section.
  -- Pages are shared with a teamspace through a 'team:<id>' grant in page_perms.
  CREATE TABLE teamspaces (
    id           TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    name         TEXT NOT NULL,
    icon         TEXT,
    closed       INTEGER NOT NULL DEFAULT 0,        -- 1 = only its owners add people; 0 = any member can join
    created_by   TEXT,
    created_at   INTEGER NOT NULL
  );
  CREATE INDEX teamspaces_ws ON teamspaces(workspace_id);
  CREATE TABLE team_members (
    team_id    TEXT NOT NULL REFERENCES teamspaces(id),
    user_id    TEXT NOT NULL REFERENCES users(id),
    role       TEXT NOT NULL DEFAULT 'member',      -- owner | member
    created_at INTEGER NOT NULL,
    PRIMARY KEY (team_id, user_id)
  );
  CREATE INDEX team_members_user ON team_members(user_id);
  -- Someone asked for access to a page they can't open.
  CREATE TABLE access_requests (
    id         TEXT PRIMARY KEY,
    page_id    TEXT NOT NULL,
    user_id    TEXT NOT NULL,
    role       TEXT NOT NULL,
    message    TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    decided_at INTEGER,
    decided_by TEXT,
    outcome    TEXT                                 -- approved | declined
  );
  CREATE INDEX access_requests_page ON access_requests(page_id, decided_at);
  `,
  `
  -- What AI on the server's key cost each person each month, so a monthly allowance can be kept (hosted plan, or a self-hoster's own cap).
  CREATE TABLE ai_usage (
    month              TEXT NOT NULL,                 -- "2026-12" (UTC)
    who                TEXT NOT NULL,                 -- user id, or '' when accounts are off
    calls              INTEGER NOT NULL DEFAULT 0,
    input_tokens       INTEGER NOT NULL DEFAULT 0,
    output_tokens      INTEGER NOT NULL DEFAULT 0,
    cache_read_tokens  INTEGER NOT NULL DEFAULT 0,
    cache_write_tokens INTEGER NOT NULL DEFAULT 0,
    cost_micro         INTEGER NOT NULL DEFAULT 0,    -- millionths of a US dollar, at list prices
    PRIMARY KEY (month, who)
  );
  `,
  `
  -- Extra AI credit a person bought (hosted plan top-up). Used only after the monthly allowance runs out; doesn't expire.
  CREATE TABLE ai_credits (
    id         TEXT PRIMARY KEY,                    -- the payment's id (Stripe Checkout session), so a payment counts once
    who        TEXT NOT NULL,
    micro      INTEGER NOT NULL,                    -- millionths of a US dollar of Claude use
    created_at INTEGER NOT NULL
  );
  `,
  `
  -- Who saved a page last, for a database's "Edited by" property (created_by already says who made it).
  ALTER TABLE pages ADD COLUMN edited_by TEXT;
  UPDATE pages SET edited_by = created_by;
  `,
  `
  -- Emoji reactions on comments: one row per person, comment and emoji.
  CREATE TABLE comment_reactions (
    comment_id TEXT NOT NULL,
    user_id    TEXT NOT NULL,
    emoji      TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (comment_id, user_id, emoji)
  );
  -- Pages a person follows: edits by others reach their inbox. follow = 0 means they turned it off,
  -- so commenting again doesn't quietly follow the page again.
  CREATE TABLE page_follows (
    page_id    TEXT NOT NULL,
    user_id    TEXT NOT NULL,
    follow     INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (page_id, user_id)
  );
  CREATE INDEX page_follows_page ON page_follows(page_id, follow);
  -- Email about inbox items (only sent when the server has email set up).
  ALTER TABLE users ADD COLUMN email_notify INTEGER NOT NULL DEFAULT 1;
  `,
  `
  -- A published page can also be served on its own domain (notes.example.com). The domain answers
  -- only once verified: right away on a self-hosted server, after a DNS check in hosted mode.
  ALTER TABLE published ADD COLUMN domain TEXT COLLATE NOCASE;
  ALTER TABLE published ADD COLUMN domain_token TEXT;
  ALTER TABLE published ADD COLUMN domain_verified_at INTEGER;
  CREATE UNIQUE INDEX published_domain ON published(domain) WHERE domain IS NOT NULL;
  `,
  `
  -- Database templates: template pages (pages.template = 1) whose parent is a database. New rows can
  -- start from one; the default one is used for every new row; a repeating one makes a row on a schedule.
  CREATE TABLE row_templates (
    template_id TEXT PRIMARY KEY,
    db_id       TEXT NOT NULL,
    is_default  INTEGER NOT NULL DEFAULT 0,
    repeat      TEXT,                                -- JSON (src/shared/repeat.ts), NULL = doesn't repeat
    next_at     INTEGER,                             -- when the next row is due (ms)
    last_at     INTEGER                              -- when it last made a row (ms)
  );
  CREATE INDEX row_templates_db ON row_templates(db_id);
  CREATE INDEX row_templates_due ON row_templates(next_at) WHERE next_at IS NOT NULL;
  `,
  `
  -- Reminders: "@remind" chips in a page's text and reminders on a database's date columns. Kept in
  -- step with the page on every save (Store.syncReminders); the scheduler sends due ones to the inbox.
  CREATE TABLE reminders (
    id       TEXT PRIMARY KEY,                       -- "<page>:<rid>" for a chip, "<page>:prop:<col>" for a column
    page_id  TEXT NOT NULL,
    col_id   TEXT,                                   -- NULL for a chip in the text
    users    TEXT NOT NULL,                          -- JSON list of user ids to remind
    at       INTEGER NOT NULL,                       -- when it goes off (ms)
    label    TEXT NOT NULL DEFAULT '',
    sent_at  INTEGER
  );
  CREATE INDEX reminders_page ON reminders(page_id);
  CREATE INDEX reminders_due ON reminders(at) WHERE sent_at IS NULL;
  `,
  `
  -- Database automations: when a row is added, a property is edited, or on a schedule, do actions
  -- (src/shared/automation.ts). They run with the rights of the person who made them.
  CREATE TABLE automations (
    id          TEXT PRIMARY KEY,
    db_id       TEXT NOT NULL,
    name        TEXT NOT NULL,
    enabled     INTEGER NOT NULL DEFAULT 1,
    trigger     TEXT NOT NULL,                       -- JSON AutoTrigger
    actions     TEXT NOT NULL,                       -- JSON AutoAction[]
    created_by  TEXT NOT NULL,
    created_at  INTEGER NOT NULL,
    next_at     INTEGER                              -- schedule: when it runs next (ms)
  );
  CREATE INDEX automations_db ON automations(db_id);
  CREATE INDEX automations_due ON automations(next_at) WHERE next_at IS NOT NULL;
  -- The last runs of each automation, for its "Last runs" list (kept to 20 each).
  CREATE TABLE automation_runs (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    automation_id TEXT NOT NULL,
    page_id       TEXT,
    at            INTEGER NOT NULL,
    ok            INTEGER NOT NULL,
    detail        TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX automation_runs_auto ON automation_runs(automation_id, id);
  `,
  `
  -- Forms: a public page (/f/<token>) whose answers become new rows of a database (src/server/forms.ts).
  CREATE TABLE forms (
    id          TEXT PRIMARY KEY,
    db_id       TEXT NOT NULL,
    token       TEXT NOT NULL UNIQUE,
    title       TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    questions   TEXT NOT NULL,                       -- JSON FormQuestion[]
    signed_in   INTEGER NOT NULL DEFAULT 0,          -- 1: only people signed in to this server can answer
    open        INTEGER NOT NULL DEFAULT 1,
    responses   INTEGER NOT NULL DEFAULT 0,
    created_by  TEXT NOT NULL,
    created_at  INTEGER NOT NULL
  );
  CREATE INDEX forms_db ON forms(db_id);
  `,
  // Lock page: a guard against accidental edits (Notion's Lock page). Anyone who can edit can unlock.
  `ALTER TABLE pages ADD COLUMN locked INTEGER NOT NULL DEFAULT 0;`,
  // Page style (Notion's font, small text, full width): JSON PageStyle, or null for the defaults.
  `ALTER TABLE pages ADD COLUMN style TEXT;`,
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
