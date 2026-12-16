// Page operations. All writes go through here so the safety rules live in one place.
import { EventEmitter } from 'node:events';
import type { DB } from './db.js';
import { blocksToText, type Block } from './text.js';

export type ColumnType = 'title' | 'text' | 'number' | 'checkbox' | 'date' | 'select' | 'multi_select' | 'url' | 'relation';
export type Column = { id: string; name: string; type: ColumnType; options?: string[]; relation?: string };
export type PropValue = string | number | boolean | string[] | null;
export type View = {
  id: string;
  name: string;
  type: 'table' | 'board' | 'calendar';
  groupBy?: string; // board: column id
  dateCol?: string; // calendar: column id
  sort?: { col: string; dir: 1 | -1 } | null;
  filter?: string;
};
const DEFAULT_VIEWS: View[] = [{ id: 'table', name: 'Table', type: 'table' }];

export type PageRow = {
  id: string;
  parent_id: string | null;
  kind: 'page' | 'database' | 'synced';
  title: string;
  icon: string | null;
  cover: string | null;
  favorite: number | null;
  template: number;
  workspace_id: string;
  created_by: string | null;
  restricted: number;
  position: number;
  head_rev: number;
  props: string | null;
  schema: string | null;
  views: string | null;
  source_ref: string | null;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
};

export type Page = Omit<PageRow, 'props' | 'schema' | 'views'> & {
  content: Block[];
  props: Record<string, PropValue> | null;
  schema: Column[] | null;
  views: View[] | null;
};

export type SaveInput = {
  baseRev: number;
  title?: string;
  content?: Block[];
  props?: Record<string, PropValue> | null;
  icon?: string | null;
  cover?: string | null;
  clientId?: string;
};

export type SaveResult =
  | { ok: true; rev: number }
  | { ok: false; conflict: true; head: number; savedAsRevision: number };

/** Edits from the same device within this window fold into one history entry. */
export const COALESCE_MS = 10 * 60 * 1000;

export class NotFound extends Error {}
export class BadRequest extends Error {}

export class Store extends EventEmitter {
  constructor(public db: DB, private now: () => number = Date.now) {
    super();
  }

  private changed() {
    this.emit('changed');
  }

  // ---------- reads ----------

  row(id: string): PageRow | undefined {
    return this.db.prepare('SELECT * FROM pages WHERE id = ?').get(id) as PageRow | undefined;
  }

  get(id: string): Page {
    const r = this.row(id);
    if (!r) throw new NotFound('Page not found');
    const rev = this.db
      .prepare('SELECT content FROM revisions WHERE page_id = ? AND rev_no = ?')
      .get(id, r.head_rev) as { content: string } | undefined;
    return {
      ...r,
      content: rev ? JSON.parse(rev.content) : [],
      props: r.props ? JSON.parse(r.props) : null,
      schema: r.schema ? JSON.parse(r.schema) : null,
      views: r.kind === 'database' ? (r.views ? JSON.parse(r.views) : DEFAULT_VIEWS) : null,
    };
  }

  /** Every live page with just what the sidebar needs. `favorite` is that person's own Favorites order. */
  tree(userId = 'owner') {
    return this.db
      .prepare(
        `SELECT p.id, p.parent_id, p.kind, p.title, p.icon, p.position, f.position AS favorite, p.updated_at, p.workspace_id,
                (parent.kind = 'database') AS is_row
         FROM pages p LEFT JOIN pages parent ON parent.id = p.parent_id
         LEFT JOIN favorites f ON f.page_id = p.id AND f.user_id = ?
         WHERE p.deleted_at IS NULL AND p.template = 0 AND p.kind != 'synced' ORDER BY p.position, p.created_at`,
      )
      .all(userId)
      .map((r: any) => ({ ...r, is_row: !!r.is_row }));
  }

  children(parentId: string | null): PageRow[] {
    return this.db
      .prepare(
        `SELECT * FROM pages WHERE ${parentId ? 'parent_id = ?' : 'parent_id IS NULL'} AND deleted_at IS NULL ORDER BY position, created_at`,
      )
      .all(...(parentId ? [parentId] : [])) as PageRow[];
  }

  database(id: string) {
    const page = this.get(id);
    if (page.kind !== 'database') throw new BadRequest('Not a database');
    const rows = this.children(id).map((r) => ({
      id: r.id,
      title: r.title,
      icon: r.icon,
      props: r.props ? JSON.parse(r.props) : {},
      head_rev: r.head_rev,
      position: r.position,
      updated_at: r.updated_at,
    }));
    return { page, rows };
  }

  // ---------- writes ----------

  create(input: {
    parentId?: string | null;
    title?: string;
    kind?: 'page' | 'database' | 'synced';
    content?: Block[];
    props?: Record<string, PropValue> | null;
    schema?: Column[] | null;
    icon?: string | null;
    cover?: string | null;
    sourceRef?: string | null;
    position?: number;
    source?: string;
    id?: string;
    template?: boolean;
    /** Top-level pages only; pages inside another page always join its workspace. */
    workspaceId?: string;
    createdBy?: string | null;
  }): Page {
    const id = input.id ?? crypto.randomUUID();
    const t = this.now();
    const parentId = input.parentId ?? null;
    let workspaceId = input.workspaceId ?? 'default';
    if (parentId) {
      const p = this.row(parentId);
      if (!p || p.deleted_at) throw new BadRequest('Parent page does not exist');
      workspaceId = p.workspace_id;
    }
    const position =
      input.position ??
      ((this.db
        .prepare(`SELECT MAX(position) m FROM pages WHERE ${parentId ? 'parent_id = ?' : 'parent_id IS NULL'}`)
        .get(...(parentId ? [parentId] : [])) as { m: number | null }).m ?? 0) + 1;
    const kind = input.kind ?? 'page';
    const schema =
      kind === 'database' ? input.schema ?? [{ id: 'title', name: 'Name', type: 'title' as const }] : null;
    const title = input.title ?? '';
    const content = input.content ?? [];
    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO pages (id, parent_id, kind, title, icon, cover, position, head_rev, props, schema, source_ref, created_at, updated_at, template, workspace_id, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          parentId,
          kind,
          title,
          input.icon ?? null,
          input.cover ?? null,
          position,
          input.props ? JSON.stringify(input.props) : null,
          schema ? JSON.stringify(schema) : null,
          input.sourceRef ?? null,
          t,
          t,
          input.template ? 1 : 0,
          workspaceId,
          input.createdBy ?? null,
        );
      this.insertRevision(id, 1, title, content, input.props ?? null, input.source ?? 'create', null);
      this.index(id, title, content);
    })();
    this.emit('created', id, parentId);
    this.changed();
    return this.get(id);
  }

  private insertRevision(
    pageId: string,
    revNo: number,
    title: string,
    content: Block[],
    props: Record<string, PropValue> | null,
    source: string,
    clientId: string | null,
  ) {
    const t = this.now();
    return this.db
      .prepare(
        `INSERT INTO revisions (page_id, rev_no, title, content, props, source, client_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(pageId, revNo, title, JSON.stringify(content), props ? JSON.stringify(props) : null, source, clientId, t, t);
  }

  private index(pageId: string, title: string, content: Block[]) {
    this.db.prepare('DELETE FROM pages_fts WHERE page_id = ?').run(pageId);
    this.db.prepare('INSERT INTO pages_fts (page_id, title, body) VALUES (?, ?, ?)').run(pageId, title, blocksToText(content));
  }

  /**
   * Save a new state of a page.
   * - baseRev must equal the current head, otherwise the incoming state is kept as a
   *   'conflict' revision (visible in history) and nothing is overwritten.
   * - Saves from the same client within COALESCE_MS fold into the head revision.
   */
  save(id: string, input: SaveInput): SaveResult {
    const result = this.db.transaction((): SaveResult => {
      const r = this.row(id);
      if (!r) throw new NotFound('Page not found');
      const head = this.db
        .prepare('SELECT * FROM revisions WHERE page_id = ? AND rev_no = ?')
        .get(id, r.head_rev) as any;
      const title = input.title ?? r.title;
      const content: Block[] = input.content ?? (head ? JSON.parse(head.content) : []);
      const props = input.props !== undefined ? input.props : r.props ? JSON.parse(r.props) : null;
      const t = this.now();

      if (input.baseRev !== r.head_rev) {
        // Someone else saved first. Keep this version in history, do not touch head.
        const info = this.db
          .prepare(
            `INSERT INTO revisions (page_id, rev_no, title, content, props, source, client_id, created_at, updated_at)
             VALUES (?, -1, ?, ?, ?, 'conflict', ?, ?, ?)`,
          )
          .run(id, title, JSON.stringify(content), props ? JSON.stringify(props) : null, input.clientId ?? null, t, t);
        return { ok: false, conflict: true, head: r.head_rev, savedAsRevision: Number(info.lastInsertRowid) };
      }

      const canFold =
        head &&
        head.source === 'edit' &&
        input.clientId &&
        head.client_id === input.clientId &&
        t - head.created_at < COALESCE_MS;

      let rev = r.head_rev;
      if (canFold) {
        this.db
          .prepare('UPDATE revisions SET title = ?, content = ?, props = ?, updated_at = ? WHERE id = ?')
          .run(title, JSON.stringify(content), props ? JSON.stringify(props) : null, t, head.id);
        // A fold still counts as a new head so other devices detect the change.
        rev = r.head_rev + 1;
        this.db.prepare('UPDATE revisions SET rev_no = ? WHERE id = ?').run(rev, head.id);
      } else {
        rev = r.head_rev + 1;
        this.insertRevision(id, rev, title, content, props, 'edit', input.clientId ?? null);
      }
      this.db
        .prepare('UPDATE pages SET title = ?, props = ?, icon = ?, cover = ?, head_rev = ?, updated_at = ? WHERE id = ?')
        .run(title, props ? JSON.stringify(props) : null, input.icon !== undefined ? input.icon : r.icon, input.cover !== undefined ? input.cover : r.cover, rev, t, id);
      this.index(id, title, content);
      return { ok: true, rev };
    })();
    this.changed();
    return result;
  }

  setSchema(id: string, schema: Column[]) {
    const r = this.row(id);
    if (!r || r.kind !== 'database') throw new BadRequest('Not a database');
    if (!schema.some((c) => c.type === 'title')) throw new BadRequest('A database needs a title column');
    const ids = new Set<string>();
    for (const c of schema) {
      if (!c.id || ids.has(c.id)) throw new BadRequest('Column ids must be unique');
      ids.add(c.id);
    }
    // Removing a column never deletes row values; they stay in props and come back if re-added.
    this.db.prepare('UPDATE pages SET schema = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(schema), this.now(), id);
    this.changed();
  }

  setViews(id: string, views: View[]) {
    const r = this.row(id);
    if (!r || r.kind !== 'database') throw new BadRequest('Not a database');
    if (!Array.isArray(views) || !views.length) throw new BadRequest('A database needs at least one view');
    const ids = new Set<string>();
    for (const v of views) {
      if (!v.id || ids.has(v.id) || !['table', 'board', 'calendar'].includes(v.type)) throw new BadRequest('Bad view');
      ids.add(v.id);
    }
    this.db.prepare('UPDATE pages SET views = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(views), this.now(), id);
    this.changed();
  }

  /**
   * Move a page under parentId (null = top level). With `before`, it goes just above that sibling;
   * with before = null it goes last. A bare number is the old way of giving a position.
   */
  move(id: string, parentId: string | null, place?: number | { before: string | null }) {
    const r = this.row(id);
    if (!r) throw new NotFound('Page not found');
    if (parentId) {
      const p = this.row(parentId);
      if (!p || p.deleted_at) throw new NotFound('That page is gone');
      let cur: string | null = parentId;
      while (cur) {
        if (cur === id) throw new BadRequest('Cannot move a page inside itself');
        cur = (this.row(cur)?.parent_id ?? null) as string | null;
      }
    }
    const now = this.now();
    // A page moved under a page of another workspace joins that workspace, with everything inside it.
    const followWs = () => {
      const ws = parentId ? this.row(parentId)!.workspace_id : r.workspace_id;
      if (ws !== r.workspace_id) this.setWorkspace(id, ws);
    };
    if (typeof place === 'object' && place) {
      // Renumber the whole sibling list so the order is exact even when old positions tie.
      const sibs = this.children(parentId).filter((s) => s.id !== id).map((s) => s.id);
      let at = place.before ? sibs.indexOf(place.before) : sibs.length;
      if (at < 0) throw new BadRequest('The page to place it before is not in that list');
      sibs.splice(at, 0, id);
      this.db.transaction(() => {
        const set = this.db.prepare('UPDATE pages SET position = ? WHERE id = ?');
        sibs.forEach((sid, i) => set.run(i + 1, sid));
        this.db.prepare('UPDATE pages SET parent_id = ?, updated_at = ? WHERE id = ?').run(parentId, now, id);
      })();
      followWs();
      this.changed();
      return;
    }
    const pos =
      place ??
      ((this.db
        .prepare(`SELECT MAX(position) m FROM pages WHERE ${parentId ? 'parent_id = ?' : 'parent_id IS NULL'}`)
        .get(...(parentId ? [parentId] : [])) as { m: number | null }).m ?? 0) + 1;
    this.db.prepare('UPDATE pages SET parent_id = ?, position = ?, updated_at = ? WHERE id = ?').run(parentId, pos, now, id);
    followWs();
    this.changed();
  }

  /**
   * Copy a page. Duplicate puts "<title> (copy)" right below the original; a database comes with its
   * columns, views and rows. asTemplate saves a page into Templates; fromTemplate makes a new page from one.
   */
  duplicate(id: string, opts: { asTemplate?: boolean; parentId?: string | null; title?: string } = {}): Page {
    const src = this.get(id);
    if (src.deleted_at) throw new NotFound('Page not found');
    if (opts.asTemplate && src.kind !== 'page') throw new BadRequest('Only pages can be saved as templates for now');
    const fromTemplate = !!src.template;
    const parentId = opts.asTemplate ? null : opts.parentId !== undefined ? opts.parentId : fromTemplate ? null : src.parent_id;
    const title = opts.title ?? (opts.asTemplate || fromTemplate ? src.title : `${src.title || 'Untitled'} (copy)`);
    let copy!: Page;
    this.db.transaction(() => {
      copy = this.create({
        parentId,
        title,
        kind: src.kind,
        content: src.content,
        props: src.props,
        schema: src.schema,
        icon: src.icon,
        cover: src.cover,
        template: !!opts.asTemplate,
        source: opts.asTemplate ? 'template' : fromTemplate ? 'from-template' : 'duplicate',
      });
      if (src.kind === 'database') {
        this.db.prepare('UPDATE pages SET views = ? WHERE id = ?').run(JSON.stringify(src.views), copy.id);
        for (const r of this.children(src.id)) {
          const row = this.get(r.id);
          this.create({ parentId: copy.id, title: row.title, content: row.content, props: row.props, icon: row.icon, cover: row.cover, source: 'duplicate' });
        }
      }
      // A plain duplicate sits right below the original.
      if (!opts.asTemplate && !fromTemplate && opts.parentId === undefined) {
        const sibs = this.children(parentId).filter((s) => s.id !== copy.id);
        const i = sibs.findIndex((s) => s.id === src.id);
        this.move(copy.id, parentId, { before: sibs[i + 1]?.id ?? null });
      }
    })();
    this.changed();
    return this.get(copy.id);
  }

  /** Synced blocks (their content lives in a hidden page), with the first words and where each is used. */
  syncedList() {
    const rows = this.db
      .prepare(
        `SELECT p.id, p.updated_at, r.content FROM pages p JOIN revisions r ON r.page_id = p.id AND r.rev_no = p.head_rev
         WHERE p.kind = 'synced' AND p.deleted_at IS NULL ORDER BY p.updated_at DESC LIMIT 200`,
      )
      .all() as { id: string; updated_at: number; content: string }[];
    return rows.map((r) => ({
      id: r.id,
      updated_at: r.updated_at,
      preview: blocksToText(JSON.parse(r.content)).replace(/\s+/g, ' ').trim().slice(0, 80),
      usedIn: this.syncedUses(r.id),
    }));
  }

  /** Live pages that show this synced block. */
  syncedUses(id: string): { id: string; title: string }[] {
    return this.db
      .prepare(
        `SELECT p.id, p.title FROM pages p JOIN revisions r ON r.page_id = p.id AND r.rev_no = p.head_rev
         WHERE p.deleted_at IS NULL AND p.id != ? AND instr(r.content, ?) > 0 ORDER BY p.updated_at DESC LIMIT 50`,
      )
      .all(id, `"sourceId":"${id}"`) as { id: string; title: string }[];
  }

  templates() {
    return this.db
      .prepare('SELECT id, title, icon, updated_at FROM pages WHERE template = 1 AND deleted_at IS NULL ORDER BY title COLLATE NOCASE')
      .all() as { id: string; title: string; icon: string | null; updated_at: number }[];
  }

  /** Add to or take off the Favorites list. New favorites go to the bottom. */
  /** Favorites belong to each person (the old pages.favorite column is no longer read). */
  setFavorite(id: string, on: boolean, userId = 'owner') {
    const r = this.row(id);
    if (!r || r.deleted_at) throw new NotFound('Page not found');
    if (on) {
      const m = (this.db.prepare('SELECT MAX(position) m FROM favorites WHERE user_id = ?').get(userId) as { m: number | null }).m ?? 0;
      this.db.prepare('INSERT INTO favorites (user_id, page_id, position) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').run(userId, id, m + 1);
    } else {
      this.db.prepare('DELETE FROM favorites WHERE user_id = ? AND page_id = ?').run(userId, id);
    }
    this.changed();
  }

  /** Put a page and everything inside it in another workspace (used when moving across workspaces and after imports). */
  setWorkspace(id: string, workspaceId: string) {
    this.db.transaction(() => {
      for (const pid of this.subtree(id)) this.db.prepare('UPDATE pages SET workspace_id = ? WHERE id = ?').run(workspaceId, pid);
    })();
    this.changed();
  }

  private subtree(id: string): string[] {
    return (
      this.db
        .prepare(
          `WITH RECURSIVE t(id) AS (SELECT ? UNION ALL SELECT p.id FROM pages p JOIN t ON p.parent_id = t.id) SELECT id FROM t`,
        )
        .all(id) as { id: string }[]
    ).map((x) => x.id);
  }

  /** Moves a page and everything under it to the trash. Reversible. */
  trash(id: string) {
    const r = this.row(id);
    if (!r) throw new NotFound('Page not found');
    const t = this.now();
    this.db.transaction(() => {
      for (const pid of this.subtree(id)) {
        this.db.prepare('UPDATE pages SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL').run(t, pid);
      }
    })();
    this.changed();
  }

  restore(id: string) {
    const r = this.row(id);
    if (!r || !r.deleted_at) throw new NotFound('Page is not in the trash');
    const stamp = r.deleted_at;
    this.db.transaction(() => {
      // Restore everything that was trashed together with it.
      for (const pid of this.subtree(id)) {
        this.db.prepare('UPDATE pages SET deleted_at = NULL WHERE id = ? AND deleted_at = ?').run(pid, stamp);
      }
      // If its parent is still in the trash (or gone), put it at the top level.
      if (r.parent_id) {
        const p = this.row(r.parent_id);
        if (!p || p.deleted_at) this.db.prepare('UPDATE pages SET parent_id = NULL WHERE id = ?').run(id);
      }
    })();
    this.changed();
  }

  trashList() {
    // Only the top of each trashed group.
    return this.db
      .prepare(
        `SELECT p.id, p.title, p.kind, p.deleted_at FROM pages p
         LEFT JOIN pages parent ON parent.id = p.parent_id
         WHERE p.deleted_at IS NOT NULL AND (parent.id IS NULL OR parent.deleted_at IS NULL OR parent.deleted_at != p.deleted_at)
         ORDER BY p.deleted_at DESC`,
      )
      .all();
  }

  /** The only hard delete in the app. Called only from an explicit user action. */
  emptyTrash(ids?: string[]) {
    const targets = ids?.length
      ? ids.flatMap((i) => this.subtree(i)).filter((i) => this.row(i)?.deleted_at)
      : (this.db.prepare('SELECT id FROM pages WHERE deleted_at IS NOT NULL').all() as { id: string }[]).map((x) => x.id);
    this.db.transaction(() => {
      this.db.pragma('foreign_keys = OFF');
      for (const id of targets) {
        this.db.prepare('DELETE FROM revisions WHERE page_id = ?').run(id);
        this.db.prepare('DELETE FROM pages_fts WHERE page_id = ?').run(id);
        this.db.prepare('DELETE FROM pages WHERE id = ?').run(id);
      }
      this.db.pragma('foreign_keys = ON');
    })();
    this.changed();
    return targets.length;
  }

  history(id: string) {
    return this.db
      .prepare(
        `SELECT id, rev_no, title, source, created_at, updated_at, length(content) AS size
         FROM revisions WHERE page_id = ? ORDER BY updated_at DESC, id DESC`,
      )
      .all(id);
  }

  revision(id: string, revId: number) {
    const r = this.db.prepare('SELECT * FROM revisions WHERE page_id = ? AND id = ?').get(id, revId) as any;
    if (!r) throw new NotFound('Version not found');
    return { ...r, content: JSON.parse(r.content), props: r.props ? JSON.parse(r.props) : null };
  }

  /** Restoring creates a new version; the versions in between stay in history. */
  restoreRevision(id: string, revId: number): SaveResult {
    const rev = this.revision(id, revId);
    const r = this.row(id)!;
    const t = this.now();
    const next = r.head_rev + 1;
    this.db.transaction(() => {
      this.insertRevision(id, next, rev.title, rev.content, rev.props, 'restore', null);
      this.db
        .prepare('UPDATE pages SET title = ?, props = ?, head_rev = ?, updated_at = ? WHERE id = ?')
        .run(rev.title, rev.props ? JSON.stringify(rev.props) : null, next, t, id);
      this.index(id, rev.title, rev.content);
    })();
    this.changed();
    return { ok: true, rev: next };
  }

  search(q: string, limit = 30) {
    const terms = q
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => '"' + w.replace(/"/g, '""') + '"*');
    if (!terms.length) return [];
    return this.db
      .prepare(
        `SELECT f.page_id AS id, p.title, p.kind,
                snippet(pages_fts, 2, '[[', ']]', '…', 12) AS snippet
         FROM pages_fts f JOIN pages p ON p.id = f.page_id
         WHERE pages_fts MATCH ? AND p.deleted_at IS NULL
         ORDER BY bm25(pages_fts, 0, 8, 1) LIMIT ?`,
      )
      .all(terms.join(' '), limit);
  }

  /** Live pages whose current version mentions or links to this page, newest first. */
  backlinks(id: string): { id: string; title: string; kind: string }[] {
    return this.db
      .prepare(
        `SELECT p.id, p.title, p.kind FROM pages p
         JOIN revisions r ON r.page_id = p.id AND r.rev_no = p.head_rev
         WHERE p.deleted_at IS NULL AND p.id != ?
           AND (instr(r.content, ?) > 0 OR instr(r.content, ?) > 0)
         ORDER BY p.updated_at DESC LIMIT 200`,
      )
      .all(id, `"pageId":"${id}"`, `/p/${id}`) as { id: string; title: string; kind: string }[];
  }

  stats() {
    const one = (sql: string) => (this.db.prepare(sql).get() as { n: number }).n;
    return {
      pages: one('SELECT COUNT(*) n FROM pages WHERE deleted_at IS NULL'),
      trashed: one('SELECT COUNT(*) n FROM pages WHERE deleted_at IS NOT NULL'),
      revisions: one('SELECT COUNT(*) n FROM revisions'),
      files: one('SELECT COUNT(*) n FROM files'),
    };
  }
}
