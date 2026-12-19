// Comments, person mentions and the inbox. No Node-only imports, so the in-browser preview
// runs the same rules.
//
// - A thread is on the whole page (blockId null) or on some text of one block (blockId + quote).
//   Threads live in their own table, not in the page, so edits and restores never touch them.
//   If the text is edited away the thread stays on the page, shown as "on removed text".
// - Anyone with comment access can start a thread or reply. Only the author edits or deletes
//   a comment (deleting is a soft delete). The thread's author, or anyone who can edit the page,
//   resolves and reopens it.
// - A thread can also be on one property of a database row (blockId `prop:<column id>`).
// - People react to comments with emoji (one of each emoji per person).
// - The inbox gets an item when someone @-mentions you in a page or a comment, replies in a
//   thread you started or wrote in, or edits a page you follow (you follow pages you make or
//   comment on, and can turn it on or off). Only people who can open the page are told.
//   Listeners on `inboxEvents` (email, in app.ts) hear about each new item.
import type { Store } from './store.js';
import { BadRequest, NotFound } from './store.js';
import { Access, Forbidden, atLeast, type Role } from './access.js';
import { eachInline, mentionedPeople } from '../shared/mention.js';
import { USER_PREFIX, type Column } from '../shared/dbcore.js';

export type CommentRow = { id: string; thread_id: string; author_id: string; body: string; created_at: number; edited_at: number | null; deleted_at: number | null };
export type ThreadRow = {
  id: string;
  page_id: string;
  block_id: string | null;
  quote: string | null;
  created_by: string;
  created_at: number;
  resolved_at: number | null;
  resolved_by: string | null;
  deleted_at: number | null;
};
export type Person = { id: string; name: string; color: string };

const MENTION = /<@([A-Za-z0-9_-]{1,64})>/g;
export const PROP_ANCHOR = 'prop:';
const EMOJI = /^(?=.*\p{Extended_Pictographic})[^\s\p{L}\p{N}]{1,16}$/u;
/** Edits by the same person after you read the last notice: quiet for this long. */
const EDIT_QUIET_MS = 30 * 60_000;

/** `db` says which server's database the item is in (several servers can share one process in tests). */
export type InboxEvent = { db: Store['db']; userId: string; kind: string; pageId: string; actorId: string | null; snippet: string };
/** Called after each new inbox item is stored (outside the write), e.g. to send an email. */
export const inboxEvents = new Set<(e: InboxEvent) => void>();
function fire(e: InboxEvent) {
  for (const l of inboxEvents) {
    try {
      l(e);
    } catch (err) {
      console.error('Inbox listener failed:', err);
    }
  }
}
/** Store an inbox item and tell the listeners. Used by every kind of notice. */
export function recordInbox(
  db: Store['db'],
  now: number,
  userId: string,
  item: { kind: string; pageId: string; threadId?: string | null; commentId?: string | null; actorId: string | null; snippet: string },
) {
  const snippet = item.snippet.length > SNIPPET ? item.snippet.slice(0, SNIPPET - 1).trimEnd() + '…' : item.snippet;
  db.prepare('INSERT INTO inbox (id, user_id, kind, page_id, thread_id, comment_id, actor_id, snippet, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    crypto.randomUUID(),
    userId,
    item.kind,
    item.pageId,
    item.threadId ?? null,
    item.commentId ?? null,
    item.actorId,
    snippet,
    now,
  );
  // After the surrounding write is done, so a slow listener never holds it.
  const e = { db, userId, kind: item.kind, pageId: item.pageId, actorId: item.actorId, snippet };
  if (inboxEvents.size) setTimeout(() => fire(e), 0);
}
const MAX_BODY = 10_000;
const SNIPPET = 160;

/** People mentioned in a comment body (`<@id>` tokens). */
export function bodyMentions(body: string): Set<string> {
  return new Set([...body.matchAll(MENTION)].map((m) => m[1]));
}

function checkBody(v: unknown): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) throw new BadRequest('Write something first');
  if (s.length > MAX_BODY) throw new BadRequest('A comment can be up to 10,000 characters');
  return s;
}

const cut = (s: string) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > SNIPPET ? t.slice(0, SNIPPET - 1) + '…' : t;
};
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Plain text of one block's own line (not its children), as the browser shows it. */
function blockLine(b: any): string {
  let s = '';
  eachInline([{ ...b, children: [] }], (o: any) => {
    if (typeof o.text === 'string') s += o.text;
    else if (o.type === 'mention') s += String(o.props?.title ?? '');
    else if (o.type === 'person') s += `@${String(o.props?.name ?? '')}`;
    else if (o.type === 'math') s += String(o.props?.latex ?? '');
  });
  return s;
}
/** The text of the first block an edit changed or added (for the follower's notice), else ''. */
export function changedLine(before: unknown[], after: unknown[]): string {
  const old = new Map<string, string>();
  const walk = (bs: any[], f: (b: any) => void) => {
    for (const b of bs ?? []) {
      f(b);
      walk(b?.children ?? [], f);
    }
  };
  walk(before as any[], (b) => old.set(b?.id, blockLine(b)));
  let found = '';
  walk(after as any[], (b) => {
    if (found) return;
    const line = blockLine(b);
    if (line.trim() && old.get(b?.id) !== line) found = line;
  });
  return found;
}
function findBlock(blocks: any[], id: string): any | undefined {
  for (const b of blocks ?? []) {
    if (b?.id === id) return b;
    const k = findBlock(b?.children ?? [], id);
    if (k) return k;
  }
  return undefined;
}

/** Is the text a thread was started on still in the page? */
export function anchorPresent(content: unknown[], blockId: string, quote: string | null): boolean {
  const b = findBlock(content as any[], blockId);
  if (!b) return false;
  const first = norm((quote ?? '').split('\n')[0] ?? '').slice(0, 80);
  return !first || norm(blockLine(b)).includes(first);
}

export class Comments {
  constructor(private store: Store, private access: Access = new Access(store), private now: () => number = Date.now) {}
  private get db() {
    return this.store.db;
  }

  private person(id: string | null): Person | null {
    if (!id) return null;
    // Imported from Notion, by someone without an account here.
    if (id.startsWith('notion:')) return { id, name: id.slice('notion:'.length) || 'Notion user', color: '#5f6b73' };
    const u = this.access.user(id);
    if (!u) return { id, name: 'Someone', color: '#5f6b73' };
    const p = this.access.publicUser(u);
    return { id: p.id, name: p.name, color: p.color };
  }
  /** Comment text with mentions written as @Name (for the inbox). */
  private plain(body: string): string {
    return body.replace(MENTION, (_, id) => `@${this.person(id)?.name ?? 'someone'}`);
  }

  thread(pageId: string, threadId: string): ThreadRow {
    const t = this.db.prepare('SELECT * FROM comment_threads WHERE id = ? AND page_id = ? AND deleted_at IS NULL').get(threadId, pageId) as ThreadRow | undefined;
    if (!t) throw new NotFound('That comment is gone');
    return t;
  }
  private comment(threadId: string, commentId: string): CommentRow {
    const c = this.db.prepare('SELECT * FROM comments WHERE id = ? AND thread_id = ? AND deleted_at IS NULL').get(commentId, threadId) as CommentRow | undefined;
    if (!c) throw new NotFound('That comment is gone');
    return c;
  }

  /** Every open and resolved thread on a page, with the people they name. */
  list(pageId: string, content?: unknown[]) {
    const threads = this.db
      .prepare('SELECT * FROM comment_threads WHERE page_id = ? AND deleted_at IS NULL ORDER BY created_at, rowid')
      .all(pageId) as ThreadRow[];
    const rows = this.db
      .prepare(
        `SELECT c.* FROM comments c JOIN comment_threads t ON t.id = c.thread_id
         WHERE t.page_id = ? AND t.deleted_at IS NULL AND c.deleted_at IS NULL ORDER BY c.created_at, c.rowid`,
      )
      .all(pageId) as CommentRow[];
    const by = new Map<string, CommentRow[]>();
    for (const r of rows) {
      if (!by.has(r.thread_id)) by.set(r.thread_id, []);
      by.get(r.thread_id)!.push(r);
    }
    const reacts = this.db
      .prepare(
        `SELECT r.comment_id, r.user_id, r.emoji FROM comment_reactions r JOIN comments c ON c.id = r.comment_id
         JOIN comment_threads t ON t.id = c.thread_id WHERE t.page_id = ? ORDER BY r.created_at, r.rowid`,
      )
      .all(pageId) as { comment_id: string; user_id: string; emoji: string }[];
    const reactBy = new Map<string, { emoji: string; users: string[] }[]>();
    for (const r of reacts) {
      if (!reactBy.has(r.comment_id)) reactBy.set(r.comment_id, []);
      const list = reactBy.get(r.comment_id)!;
      const e = list.find((x) => x.emoji === r.emoji) ?? (list.push({ emoji: r.emoji, users: [] }), list[list.length - 1]);
      e.users.push(r.user_id);
    }
    const ids = new Set<string>();
    const doc = content ?? this.store.get(pageId).content;
    const cols = this.propColumns(pageId);
    const out = threads.map((t) => {
      const cs = by.get(t.id) ?? [];
      ids.add(t.created_by);
      if (t.resolved_by) ids.add(t.resolved_by);
      for (const c of cs) {
        ids.add(c.author_id);
        for (const m of bodyMentions(c.body)) ids.add(m);
        for (const r of reactBy.get(c.id) ?? []) for (const u of r.users) ids.add(u);
      }
      return {
        id: t.id,
        blockId: t.block_id,
        quote: t.quote,
        createdBy: t.created_by,
        createdAt: t.created_at,
        resolvedAt: t.resolved_at,
        resolvedBy: t.resolved_by,
        removed: !t.block_id ? false : t.block_id.startsWith(PROP_ANCHOR) ? !cols.has(t.block_id.slice(PROP_ANCHOR.length)) : !anchorPresent(doc, t.block_id, t.quote),
        comments: cs.map((c) => ({ id: c.id, authorId: c.author_id, body: c.body, createdAt: c.created_at, editedAt: c.edited_at, reactions: reactBy.get(c.id) ?? [] })),
      };
    });
    const people: Record<string, Person> = {};
    for (const id of ids) people[id] = this.person(id)!;
    return { threads: out, people };
  }

  /**
   * Open comment threads on a database's rows, for the table: per row, per property id ('' for
   * threads on the row page itself), how many and the oldest one's id.
   */
  cellCounts(dbId: string) {
    const rows = this.db
      .prepare(
        `SELECT t.page_id, t.block_id, COUNT(*) AS n, MIN(t.created_at) AS first_at,
                (SELECT t2.id FROM comment_threads t2 WHERE t2.page_id = t.page_id AND COALESCE(t2.block_id, '') = COALESCE(t.block_id, '')
                   AND t2.deleted_at IS NULL AND t2.resolved_at IS NULL ORDER BY t2.created_at, t2.rowid LIMIT 1) AS first
         FROM comment_threads t JOIN pages p ON p.id = t.page_id
         WHERE p.parent_id = ? AND p.deleted_at IS NULL AND t.deleted_at IS NULL AND t.resolved_at IS NULL
         GROUP BY t.page_id, t.block_id`,
      )
      .all(dbId) as { page_id: string; block_id: string | null; n: number; first: string }[];
    const out: Record<string, Record<string, { n: number; first: string }>> = {};
    for (const r of rows) {
      const key = r.block_id?.startsWith(PROP_ANCHOR) ? r.block_id.slice(PROP_ANCHOR.length) : '';
      const cur = ((out[r.page_id] ??= {})[key] ??= { n: 0, first: r.first });
      cur.n += r.n;
    }
    return out;
  }

  /** Property ids of the database a row page sits in (empty for other pages). */
  private propColumns(pageId: string): Set<string> {
    const row = this.store.row(pageId);
    const parent = row?.parent_id ? this.store.row(row.parent_id) : undefined;
    if (parent?.kind !== 'database') return new Set();
    return new Set((JSON.parse(parent.schema ?? '[]') as Column[]).map((c) => c.id));
  }

  /** Start a thread with its first comment. */
  create(pageId: string, userId: string, input: { body: unknown; blockId?: unknown; quote?: unknown }) {
    const body = checkBody(input.body);
    const blockId = typeof input.blockId === 'string' && input.blockId ? input.blockId.slice(0, 100) : null;
    const quote = blockId && typeof input.quote === 'string' ? input.quote.slice(0, 1000) : null;
    if (!this.store.row(pageId)) throw new NotFound('Page not found');
    if (blockId?.startsWith(PROP_ANCHOR) && !this.propColumns(pageId).has(blockId.slice(PROP_ANCHOR.length))) throw new BadRequest('That property isn’t on this row');
    const id = crypto.randomUUID();
    const cid = crypto.randomUUID();
    const t = this.now();
    this.db.transaction(() => {
      this.db
        .prepare('INSERT INTO comment_threads (id, page_id, block_id, quote, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, pageId, blockId, quote, userId, t);
      this.db.prepare('INSERT INTO comments (id, thread_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)').run(cid, id, userId, body, t);
      this.autoFollow(pageId, userId);
      this.notifyComment(pageId, id, cid, userId, body, bodyMentions(body), false);
    })();
    return { threadId: id, commentId: cid };
  }

  reply(pageId: string, threadId: string, userId: string, bodyIn: unknown) {
    const body = checkBody(bodyIn);
    this.thread(pageId, threadId);
    const cid = crypto.randomUUID();
    this.db.transaction(() => {
      this.db.prepare('INSERT INTO comments (id, thread_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)').run(cid, threadId, userId, body, this.now());
      this.autoFollow(pageId, userId);
      this.notifyComment(pageId, threadId, cid, userId, body, bodyMentions(body), true);
    })();
    return { threadId, commentId: cid };
  }

  edit(pageId: string, threadId: string, commentId: string, userId: string, bodyIn: unknown) {
    const body = checkBody(bodyIn);
    this.thread(pageId, threadId);
    const c = this.comment(threadId, commentId);
    if (c.author_id !== userId) throw new Forbidden('You can only edit your own comments.');
    this.db.transaction(() => {
      this.db.prepare('UPDATE comments SET body = ?, edited_at = ? WHERE id = ?').run(body, this.now(), commentId);
      // Only people newly mentioned by the edit hear about it.
      const before = bodyMentions(c.body);
      const added = new Set([...bodyMentions(body)].filter((m) => !before.has(m)));
      this.notifyComment(pageId, threadId, commentId, userId, body, added, false);
    })();
    return { ok: true };
  }

  /** Soft delete. A thread whose last comment is deleted goes too (also soft). */
  remove(pageId: string, threadId: string, commentId: string, userId: string) {
    this.thread(pageId, threadId);
    const c = this.comment(threadId, commentId);
    if (c.author_id !== userId) throw new Forbidden('You can only delete your own comments.');
    const t = this.now();
    this.db.transaction(() => {
      this.db.prepare('UPDATE comments SET deleted_at = ? WHERE id = ?').run(t, commentId);
      const left = this.db.prepare('SELECT 1 FROM comments WHERE thread_id = ? AND deleted_at IS NULL LIMIT 1').get(threadId);
      if (!left) this.db.prepare('UPDATE comment_threads SET deleted_at = ? WHERE id = ?').run(t, threadId);
    })();
    return { ok: true, threadGone: !this.db.prepare('SELECT 1 FROM comment_threads WHERE id = ? AND deleted_at IS NULL').get(threadId) };
  }

  /** Resolve or reopen: the thread's author, or anyone who can edit the page. */
  resolve(pageId: string, threadId: string, userId: string, role: Role, resolved: boolean) {
    const th = this.thread(pageId, threadId);
    if (th.created_by !== userId && !atLeast(role, 'edit')) throw new Forbidden('Only the person who started this thread or someone who can edit the page can resolve it.');
    if (resolved) this.db.prepare('UPDATE comment_threads SET resolved_at = ?, resolved_by = ? WHERE id = ?').run(this.now(), userId, threadId);
    else this.db.prepare('UPDATE comment_threads SET resolved_at = NULL, resolved_by = NULL WHERE id = ?').run(threadId);
    return { ok: true };
  }

  // ---------- inbox ----------

  private canSee(userId: string, pageId: string) {
    const u = this.access.user(userId);
    return !!u && !u.disabled_at && !!this.access.role(userId, pageId);
  }
  private add(userId: string, item: { kind: string; pageId: string; threadId?: string | null; commentId?: string | null; actorId: string | null; snippet: string }) {
    recordInbox(this.db, this.now(), userId, { ...item, snippet: cut(item.snippet) });
  }

  // ---------- following pages ----------

  /** Follow (or stop following) a page by choice. */
  setFollow(pageId: string, userId: string, on: boolean) {
    if (!this.store.row(pageId)) throw new NotFound('Page not found');
    this.db
      .prepare('INSERT INTO page_follows (page_id, user_id, follow, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(page_id, user_id) DO UPDATE SET follow = excluded.follow')
      .run(pageId, userId, on ? 1 : 0, this.now());
  }
  /** Making or commenting on a page follows it, unless the person turned following off there. */
  autoFollow(pageId: string, userId: string) {
    this.db.prepare('INSERT OR IGNORE INTO page_follows (page_id, user_id, follow, created_at) VALUES (?, ?, 1, ?)').run(pageId, userId, this.now());
  }
  following(pageId: string, userId: string): boolean {
    return !!(this.db.prepare('SELECT follow FROM page_follows WHERE page_id = ? AND user_id = ?').get(pageId, userId) as { follow: number } | undefined)?.follow;
  }
  /**
   * Someone edited a page: one notice per follower. While a notice is unread it is brought up to
   * date instead of adding another; after it is read, the same person's edits stay quiet for 30 minutes.
   */
  private notifyFollowers(pageId: string, actorId: string, snippet: string) {
    const rows = this.db.prepare('SELECT user_id FROM page_follows WHERE page_id = ? AND follow = 1 AND user_id <> ?').all(pageId, actorId) as { user_id: string }[];
    const t = this.now();
    for (const { user_id: uid } of rows) {
      if (!this.canSee(uid, pageId)) continue;
      const unread = this.db.prepare("SELECT id FROM inbox WHERE user_id = ? AND page_id = ? AND kind = 'edit' AND read_at IS NULL").get(uid, pageId) as { id: string } | undefined;
      if (unread) {
        this.db.prepare('UPDATE inbox SET actor_id = ?, snippet = ?, created_at = ? WHERE id = ?').run(actorId, cut(snippet), t, unread.id);
        continue;
      }
      const recent = this.db
        .prepare("SELECT 1 FROM inbox WHERE user_id = ? AND page_id = ? AND kind = 'edit' AND actor_id = ? AND created_at > ?")
        .get(uid, pageId, actorId, t - EDIT_QUIET_MS);
      if (recent) continue;
      this.add(uid, { kind: 'edit', pageId, actorId, snippet });
    }
  }

  // ---------- reactions ----------

  react(pageId: string, threadId: string, commentId: string, userId: string, emojiIn: unknown, on: boolean) {
    const emoji = typeof emojiIn === 'string' ? emojiIn.trim() : '';
    if (!EMOJI.test(emoji)) throw new BadRequest('Pick an emoji');
    this.thread(pageId, threadId);
    this.comment(threadId, commentId);
    if (on) this.db.prepare('INSERT OR IGNORE INTO comment_reactions (comment_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)').run(commentId, userId, emoji, this.now());
    else this.db.prepare('DELETE FROM comment_reactions WHERE comment_id = ? AND user_id = ? AND emoji = ?').run(commentId, userId, emoji);
    return { ok: true };
  }

  private notifyComment(pageId: string, threadId: string, commentId: string, actorId: string, body: string, mentioned: Set<string>, isReply: boolean) {
    const snippet = this.plain(body);
    const told = new Set<string>([actorId]);
    for (const uid of mentioned) {
      if (told.has(uid) || !this.canSee(uid, pageId)) continue;
      told.add(uid);
      this.add(uid, { kind: 'comment_mention', pageId, threadId, commentId, actorId, snippet });
    }
    if (!isReply) return;
    const part = this.db
      .prepare(
        `SELECT created_by AS id FROM comment_threads WHERE id = ?
         UNION SELECT author_id AS id FROM comments WHERE thread_id = ? AND deleted_at IS NULL`,
      )
      .all(threadId, threadId) as { id: string }[];
    for (const { id } of part) {
      if (told.has(id) || !this.canSee(id, pageId)) continue;
      told.add(id);
      this.add(id, { kind: 'reply', pageId, threadId, commentId, actorId, snippet });
    }
  }

  /**
   * After a database row's values changed: tell people newly put in one of its Person properties
   * ("assigned you to"). Never the person who made the change, never someone who can't open the row.
   */
  propsSaved(e: { id: string; parentId: string | null; before: Record<string, unknown> | null; after: Record<string, unknown> | null; userId: string | null }) {
    if (!e.parentId) return [];
    const parent = this.store.row(e.parentId);
    if (parent?.kind !== 'database') return [];
    const people = (JSON.parse(parent.schema ?? '[]') as Column[]).filter((c) => c.type === 'person');
    const told: string[] = [];
    const refs = (v: unknown) => new Set((Array.isArray(v) ? v : typeof v === 'string' ? [v] : []).filter((x): x is string => typeof x === 'string' && x.startsWith(USER_PREFIX)).map((x) => x.slice(USER_PREFIX.length)));
    for (const col of people) {
      const had = refs(e.before?.[col.id]);
      for (const uid of refs(e.after?.[col.id])) {
        if (had.has(uid) || uid === e.userId || told.includes(uid) || !this.canSee(uid, e.id)) continue;
        // Still unread from last time: don't pile up a second one.
        if (this.db.prepare("SELECT 1 FROM inbox WHERE user_id = ? AND page_id = ? AND kind = 'assigned' AND read_at IS NULL").get(uid, e.id)) continue;
        this.add(uid, { kind: 'assigned', pageId: e.id, actorId: e.userId, snippet: `In “${col.name}”` });
        told.push(uid);
      }
    }
    return told;
  }

  /** A button's "notify" action on a row: an Inbox item for each account in its Person property, except the clicker. */
  buttonNotify(rowId: string, buttonCol: string, index: number, actorId: string) {
    const row = this.store.row(rowId);
    const parent = row?.parent_id ? this.store.row(row.parent_id) : undefined;
    if (!row || parent?.kind !== 'database') throw new BadRequest('Only database rows have buttons');
    const schema = JSON.parse(parent.schema ?? '[]') as Column[];
    const btn = schema.find((c) => c.id === buttonCol && c.type === 'button');
    const action = btn?.button?.actions?.[index];
    if (!action || action.kind !== 'notify') throw new BadRequest('That button has no such action');
    const col = schema.find((c) => c.id === action.col && c.type === 'person');
    if (!col) throw new BadRequest('The Person property this button tells is gone');
    const props = row.props ? JSON.parse(row.props) : {};
    const told: string[] = [];
    for (const x of Array.isArray(props[col.id]) ? props[col.id] : []) {
      if (typeof x !== 'string' || !x.startsWith(USER_PREFIX)) continue;
      const uid = x.slice(USER_PREFIX.length);
      if (uid === actorId || told.includes(uid) || !this.canSee(uid, rowId)) continue;
      this.add(uid, { kind: 'button', pageId: rowId, actorId, snippet: action.message || `${btn!.button!.label || btn!.name}` });
      told.push(uid);
    }
    return told;
  }

  /**
   * After a page's content was saved: tell people newly @-mentioned in it. Compared with the
   * content before this save, so saving again never tells anyone twice.
   */
  pageSaved(pageId: string, actorId: string | null, before: unknown[], after: unknown[]) {
    if (actorId && JSON.stringify(before) !== JSON.stringify(after)) this.notifyFollowers(pageId, actorId, changedLine(before, after));
    const had = mentionedPeople(before);
    const now = mentionedPeople(after);
    const added = [...now].filter((id) => !had.has(id) && id !== actorId);
    if (!added.length) return [];
    const told: string[] = [];
    for (const uid of added) {
      if (!this.canSee(uid, pageId)) continue;
      // Still unread from the last time: don't pile up a second one.
      if (this.db.prepare("SELECT 1 FROM inbox WHERE user_id = ? AND page_id = ? AND kind = 'mention' AND read_at IS NULL").get(uid, pageId)) continue;
      let snippet = '';
      const find = (bs: any[]): boolean => {
        for (const b of bs ?? []) {
          if (mentionedPeople([{ ...b, children: [] }]).has(uid)) {
            snippet = blockLine(b);
            return true;
          }
          if (find(b?.children ?? [])) return true;
        }
        return false;
      };
      find(after as any[]);
      this.add(uid, { kind: 'mention', pageId, actorId, snippet });
      told.push(uid);
    }
    return told;
  }

  /**
   * Send every reminder that is due to the inbox of each person it is for who can still open the page.
   * Each reminder is claimed first, so two runs never send it twice. Returns how many notices went out.
   */
  sendReminders(now = this.now()) {
    let n = 0;
    for (const r of this.store.dueReminders(now)) {
      if (!this.store.claimReminder(r.id)) continue;
      for (const uid of JSON.parse(r.users) as string[]) {
        if (!this.canSee(uid, r.page_id)) continue;
        this.add(uid, { kind: 'reminder', pageId: r.page_id, actorId: null, snippet: r.label });
        n++;
      }
    }
    return n;
  }

  /** Words for one kind of notice, as in "Ana mentioned you in Plan". */
  static what(kind: string): string {
    return (
      {
        mention: 'mentioned you in',
        comment_mention: 'mentioned you in a comment on',
        reply: 'replied to a comment on',
        access_request: 'asked for access to',
        access_granted: 'gave you access to',
        assigned: 'added you to',
        button: 'sent you a note about',
        reminder: 'reminded you about',
        automation: 'automation on',
        edit: 'edited',
      } as Record<string, string>
    )[kind] ?? 'updated';
  }

  inbox(userId: string, limit = 100) {
    const rows = this.db
      .prepare(
        `SELECT i.*, p.title AS page_title, p.icon AS page_icon FROM inbox i JOIN pages p ON p.id = i.page_id
         WHERE i.user_id = ? AND p.deleted_at IS NULL ORDER BY i.created_at DESC, i.rowid DESC LIMIT 500`,
      )
      .all(userId) as any[];
    const ok = new Map<string, boolean>();
    const seen = (pid: string) => {
      if (!ok.has(pid)) ok.set(pid, !!this.access.role(userId, pid));
      return ok.get(pid)!;
    };
    const vis = rows.filter((r) => seen(r.page_id));
    return {
      unread: vis.filter((r) => !r.read_at).length,
      items: vis.slice(0, limit).map((r) => ({
        id: r.id as string,
        kind: r.kind as string,
        pageId: r.page_id as string,
        pageTitle: (r.page_title as string) || 'Untitled',
        pageIcon: r.page_icon as string | null,
        threadId: r.thread_id as string | null,
        commentId: r.comment_id as string | null,
        actor: this.person(r.actor_id),
        snippet: r.snippet as string,
        createdAt: r.created_at as number,
        readAt: r.read_at as number | null,
      })),
    };
  }

  markRead(userId: string, ids: string[] | 'all', read = true) {
    const t = read ? this.now() : null;
    if (ids === 'all') this.db.prepare('UPDATE inbox SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(t, userId);
    else for (const id of ids) this.db.prepare('UPDATE inbox SET read_at = ? WHERE id = ? AND user_id = ?').run(t, id, userId);
  }
}
