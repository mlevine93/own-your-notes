// Comments, person mentions and the inbox. No Node-only imports, so the in-browser preview
// runs the same rules.
//
// - A thread is on the whole page (blockId null) or on some text of one block (blockId + quote).
//   Threads live in their own table, not in the page, so edits and restores never touch them.
//   If the text is edited away the thread stays on the page, shown as "on removed text".
// - Anyone with comment access can start a thread or reply. Only the author edits or deletes
//   a comment (deleting is a soft delete). The thread's author, or anyone who can edit the page,
//   resolves and reopens it.
// - The inbox gets an item when someone @-mentions you in a page or a comment, or replies in a
//   thread you started or wrote in. Only people who can open the page are told. No email is sent.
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
    const ids = new Set<string>();
    const doc = content ?? this.store.get(pageId).content;
    const out = threads.map((t) => {
      const cs = by.get(t.id) ?? [];
      ids.add(t.created_by);
      if (t.resolved_by) ids.add(t.resolved_by);
      for (const c of cs) {
        ids.add(c.author_id);
        for (const m of bodyMentions(c.body)) ids.add(m);
      }
      return {
        id: t.id,
        blockId: t.block_id,
        quote: t.quote,
        createdBy: t.created_by,
        createdAt: t.created_at,
        resolvedAt: t.resolved_at,
        resolvedBy: t.resolved_by,
        removed: t.block_id ? !anchorPresent(doc, t.block_id, t.quote) : false,
        comments: cs.map((c) => ({ id: c.id, authorId: c.author_id, body: c.body, createdAt: c.created_at, editedAt: c.edited_at })),
      };
    });
    const people: Record<string, Person> = {};
    for (const id of ids) people[id] = this.person(id)!;
    return { threads: out, people };
  }

  /** Start a thread with its first comment. */
  create(pageId: string, userId: string, input: { body: unknown; blockId?: unknown; quote?: unknown }) {
    const body = checkBody(input.body);
    const blockId = typeof input.blockId === 'string' && input.blockId ? input.blockId.slice(0, 100) : null;
    const quote = blockId && typeof input.quote === 'string' ? input.quote.slice(0, 1000) : null;
    if (!this.store.row(pageId)) throw new NotFound('Page not found');
    const id = crypto.randomUUID();
    const cid = crypto.randomUUID();
    const t = this.now();
    this.db.transaction(() => {
      this.db
        .prepare('INSERT INTO comment_threads (id, page_id, block_id, quote, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, pageId, blockId, quote, userId, t);
      this.db.prepare('INSERT INTO comments (id, thread_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)').run(cid, id, userId, body, t);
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
    this.db
      .prepare(
        'INSERT INTO inbox (id, user_id, kind, page_id, thread_id, comment_id, actor_id, snippet, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(crypto.randomUUID(), userId, item.kind, item.pageId, item.threadId ?? null, item.commentId ?? null, item.actorId, cut(item.snippet), this.now());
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

  /** This person's inbox, newest first: only pages they can still open. */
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
        kind: r.kind as 'mention' | 'comment_mention' | 'reply' | 'access_request' | 'access_granted',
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
