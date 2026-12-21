// Page operations. All writes go through here so the safety rules live in one place.
import { EventEmitter } from 'node:events';
import type { DB } from './db.js';
import { blocksToText, type Block } from './text.js';
import { nextRun, dayIn, zonedTime, type Repeat } from '../shared/repeat.js';
import { eachInline } from '../shared/mention.js';

import { isUserRef, USER_PREFIX, validateColumn, validateView, cleanStyle, type PageStyle, type Column, type ColumnType, type PropValue, type View, type FilterGroup, type DbInfo, type DbRow } from '../shared/dbcore.js';
export type { Column, ColumnType, PropValue, View, DbInfo, DbRow };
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
  /** who saved it last (user id), when known */
  edited_by: string | null;
  restricted: number;
  /** 1: Lock page is on (the app shows it read-only until someone unlocks it) */
  locked: number;
  /** JSON PageStyle, null for the defaults */
  style: string | null;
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

export type Page = Omit<PageRow, 'props' | 'schema' | 'views' | 'style'> & {
  style: PageStyle | null;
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
  /** who is saving (user id), kept as the row's "Edited by" */
  userId?: string | null;
  /** server-internal: may set unique ID values (numbering a new Unique ID column) */
  setsIds?: boolean;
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
      style: r.style ? JSON.parse(r.style) : null,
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
        `SELECT * FROM pages WHERE ${parentId ? 'parent_id = ?' : 'parent_id IS NULL'} AND deleted_at IS NULL AND template = 0 ORDER BY position, created_at`,
      )
      .all(...(parentId ? [parentId] : [])) as PageRow[];
  }

  /** One database as the engine sees it: schema and live rows. */
  dbInfo(id: string): DbInfo | null {
    const r = this.row(id);
    if (!r || r.kind !== 'database') return null;
    return {
      id,
      title: r.title,
      schema: r.schema ? JSON.parse(r.schema) : [],
      rows: this.children(id).map((c) => ({
        id: c.id,
        title: c.title,
        icon: c.icon,
        cover: c.cover,
        props: c.props ? JSON.parse(c.props) : {},
        created_at: c.created_at,
        updated_at: c.updated_at,
        created_by: c.created_by,
        edited_by: c.edited_by,
      })),
    };
  }

  /** A database plus every database its relations reach (rollups need their rows). */
  dbBundle(id: string): DbInfo[] {
    const out = new Map<string, DbInfo>();
    const queue = [id];
    while (queue.length && out.size < 50) {
      const d = this.dbInfo(queue.shift()!);
      if (!d || out.has(d.id)) continue;
      out.set(d.id, d);
      for (const c of d.schema) if (c.type === 'relation' && c.relation && !out.has(c.relation)) queue.push(c.relation);
    }
    return [...out.values()];
  }

  /** A database with its rows. `withTemplate` adds one of its templates as a row (to edit its values). */
  /** A short fingerprint of a database and its rows: it changes whenever a row is added, edited,
   *  moved, deleted or restored, or the database's own properties or views change. Open tables ask for
   *  it now and then and reload only when it moved. */
  dbStamp(id: string): string {
    const r = this.db
      .prepare(
        `SELECT (SELECT updated_at FROM pages WHERE id = ?) AS self,
                COUNT(*) FILTER (WHERE deleted_at IS NULL) AS n,
                MAX(updated_at) AS up, MAX(deleted_at) AS del, SUM(head_rev) AS revs
           FROM pages WHERE parent_id = ?`,
      )
      .get(id, id) as { self: number | null; n: number; up: number | null; del: number | null; revs: number | null };
    if (r.self == null) throw new NotFound('Page not found');
    return [r.self, r.n, r.up ?? 0, r.del ?? 0, r.revs ?? 0].join('.');
  }

  database(id: string, withTemplate?: string) {
    const page = this.get(id);
    if (page.kind !== 'database') throw new BadRequest('Not a database');
    const dbs = this.dbBundle(id);
    const tpl = withTemplate ? this.row(withTemplate) : undefined;
    const extra = tpl && tpl.template && tpl.parent_id === id && !tpl.deleted_at ? [tpl] : [];
    const rows = [...this.children(id), ...extra].map((r) => ({
      id: r.id,
      title: r.title,
      icon: r.icon,
      cover: r.cover,
      props: r.props ? JSON.parse(r.props) : {},
      head_rev: r.head_rev,
      position: r.position,
      created_at: r.created_at,
      updated_at: r.updated_at,
      created_by: r.created_by,
      edited_by: r.edited_by,
    }));
    return { page, rows, related: dbs.filter((d) => d.id !== id) };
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
    /** Who changed it last, when not the person who made it (import). */
    editedBy?: string | null;
    /** Import only: keep the unique ID numbers given in props instead of numbering the row. */
    keepIds?: boolean;
    /** Keep another app's timestamps (ms) on import, e.g. Notion's created_time / last_edited_time. */
    createdAt?: number;
    updatedAt?: number;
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
      // A row of a database with Unique ID columns gets the next number of each.
      const parentSchema: Column[] = parentId ? JSON.parse(this.row(parentId)?.schema ?? '[]') : [];
      for (const c of parentSchema) {
        if (c.type !== 'unique_id' || input.template) continue;
        if (input.keepIds && typeof input.props?.[c.id] === 'number') continue;
        input.props = { ...(input.props ?? {}), [c.id]: this.nextId(parentId!, c.id) };
      }
      this.db
        .prepare(
          `INSERT INTO pages (id, parent_id, kind, title, icon, cover, position, head_rev, props, schema, source_ref, created_at, updated_at, template, workspace_id, created_by, edited_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
          input.createdAt ?? t,
          input.updatedAt ?? input.createdAt ?? t,
          input.template ? 1 : 0,
          workspaceId,
          input.createdBy ?? null,
          input.editedBy !== undefined ? input.editedBy : input.createdBy ?? null,
        );
      this.insertRevision(id, 1, title, content, input.props ?? null, input.source ?? 'create', null);
      this.index(id, title, content, true);
      // A database template isn't a row: its values link nothing and notify nobody.
      if (input.props && !input.template) {
        this.afterPropsChange(id, parentId, null, input.props);
        // Imports don't notify anyone: nobody just assigned them.
        if (input.source !== 'import') this.emit('props', { id, parentId, before: null, after: input.props, userId: input.createdBy ?? null, created: true });
      }
    })();
    this.emit('created', id, parentId, { source: input.source ?? 'create', userId: input.createdBy ?? null, template: !!input.template });
    this.changed();
    return this.get(id);
  }

  /** The next Unique ID number in a database: one more than any row ever had, trashed rows included. */
  private nextId(dbId: string, colId: string): number {
    const m = this.db
      .prepare(`SELECT MAX(CAST(json_extract(props, ?) AS INTEGER)) m FROM pages WHERE parent_id = ? AND props IS NOT NULL`)
      .get(`$."${colId.replace(/["\\]/g, '')}"`, dbId) as { m: number | null };
    return (m.m ?? 0) + 1;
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

  private index(pageId: string, title: string, content: Block[], isNew = false) {
    // Finding a page's old search entry reads the whole search table, so big imports skip it: a new page has none.
    if (!isNew) this.db.prepare('DELETE FROM pages_fts WHERE page_id = ?').run(pageId);
    this.db.prepare('INSERT INTO pages_fts (page_id, title, body) VALUES (?, ?, ?)').run(pageId, title, blocksToText(content));
    this.syncReminders(pageId, content);
  }

  // ---------- reminders ----------

  /**
   * Keep a page's reminders in step with it: "@remind" chips in its text (pass `content`) and its
   * database's date columns that have reminders on. Without `content` only the column ones are redone.
   * A reminder whose time changes goes off again at the new time; one set in the past never goes off.
   */
  syncReminders(pageId: string, content?: Block[]) {
    const r = this.row(pageId);
    if (!r) return;
    const want = new Map<string, { col: string | null; users: string[]; at: number; label: string }>();
    // A template isn't a real page yet: rows made from it get their own reminders.
    if (!r.template) {
      if (content) {
        eachInline(content, (o, block) => {
          const p = o.props as Record<string, unknown> | undefined;
          if (o.type !== 'datemention' || !p?.remind || typeof p.rid !== 'string' || !p.rid || typeof p.at !== 'number' || !(p.at > 0)) return;
          const by = typeof p.by === 'string' && p.by ? p.by : r.created_by || 'owner';
          const label = blocksToText([block as Block]).replace(/\s+/g, ' ').trim().slice(0, 160);
          want.set(`${pageId}:${p.rid}`, { col: null, users: [by], at: p.at, label });
        });
      }
      const parent = r.parent_id ? this.row(r.parent_id) : undefined;
      if (parent?.kind === 'database' && parent.schema) {
        const cols = JSON.parse(parent.schema) as Column[];
        const props = (r.props ? JSON.parse(r.props) : {}) as Record<string, PropValue>;
        const people = [...new Set(cols.filter((c) => c.type === 'person').flatMap((c) => (Array.isArray(props[c.id]) ? (props[c.id] as string[]) : [])).filter(isUserRef).map((x) => x.slice(USER_PREFIX.length)))];
        for (const c of cols) {
          if (c.type !== 'date' || !c.remind) continue;
          const at = remindAt(props[c.id], c.remind);
          if (at === null) continue;
          want.set(`${pageId}:prop:${c.id}`, { col: c.id, users: people.length ? people : [r.created_by || 'owner'], at, label: `${c.name}: ${String(props[c.id]).split('/')[0].replace('T', ' ')}` });
        }
      }
    }
    const now = this.now();
    const have = this.db.prepare('SELECT * FROM reminders WHERE page_id = ?').all(pageId) as { id: string; col_id: string | null; users: string; at: number; label: string; sent_at: number | null }[];
    for (const h of have) {
      if (want.has(h.id) || (!content && h.col_id === null)) continue;
      this.db.prepare('DELETE FROM reminders WHERE id = ?').run(h.id);
    }
    // A minute's grace: "@remind 9am" typed at 9:00:30 still goes off.
    const past = (at: number) => (at < now - 60_000 ? now : null);
    for (const [id, w] of want) {
      const h = have.find((x) => x.id === id);
      const users = JSON.stringify(w.users);
      if (!h) {
        this.db.prepare('INSERT INTO reminders (id, page_id, col_id, users, at, label, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, pageId, w.col, users, w.at, w.label, past(w.at));
      } else if (h.at !== w.at) {
        this.db.prepare('UPDATE reminders SET users = ?, at = ?, label = ?, sent_at = ? WHERE id = ?').run(users, w.at, w.label, past(w.at), id);
      } else if (h.users !== users || h.label !== w.label) {
        this.db.prepare('UPDATE reminders SET users = ?, label = ? WHERE id = ?').run(users, w.label, id);
      }
    }
  }

  /** Reminders a page has that haven't gone off yet, soonest first. */
  reminders(pageId: string) {
    return (this.db.prepare('SELECT id, col_id, users, at, label FROM reminders WHERE page_id = ? AND sent_at IS NULL ORDER BY at').all(pageId) as any[]).map((x) => ({
      id: x.id as string,
      colId: x.col_id as string | null,
      users: JSON.parse(x.users) as string[],
      at: x.at as number,
      label: x.label as string,
    }));
  }

  /** Reminders due now on pages that aren't in the trash. */
  dueReminders(now = this.now()) {
    return this.db
      .prepare('SELECT r.id, r.page_id, r.users, r.label FROM reminders r JOIN pages p ON p.id = r.page_id WHERE r.sent_at IS NULL AND r.at <= ? AND p.deleted_at IS NULL ORDER BY r.at')
      .all(now) as { id: string; page_id: string; users: string; label: string }[];
  }

  /** Mark a reminder sent. False if another run already did (so it's sent once). */
  claimReminder(id: string) {
    return this.db.prepare('UPDATE reminders SET sent_at = ? WHERE id = ? AND sent_at IS NULL').run(this.now(), id).changes === 1;
  }

  /**
   * Save a new state of a page.
   * - baseRev must equal the current head, otherwise the incoming state is kept as a
   *   'conflict' revision (visible in history) and nothing is overwritten.
   * - Saves from the same client within COALESCE_MS fold into the head revision.
   */
  save(id: string, input: SaveInput): SaveResult {
    const result = this.saveInner(id, input, true);
    this.changed();
    return result;
  }

  private saveInner(id: string, input: SaveInput, sync: boolean): SaveResult {
    return this.db.transaction((): SaveResult => {
      const r = this.row(id);
      if (!r) throw new NotFound('Page not found');
      const head = this.db
        .prepare('SELECT * FROM revisions WHERE page_id = ? AND rev_no = ?')
        .get(id, r.head_rev) as any;
      const title = input.title ?? r.title;
      const content: Block[] = input.content ?? (head ? JSON.parse(head.content) : []);
      let props = input.props !== undefined ? input.props : r.props ? JSON.parse(r.props) : null;
      // Unique IDs are given by the server and never change.
      if (input.props !== undefined && !input.setsIds && r.parent_id) {
        const ids = (JSON.parse(this.row(r.parent_id)?.schema ?? '[]') as Column[]).filter((c) => c.type === 'unique_id');
        if (ids.length) {
          const old = r.props ? JSON.parse(r.props) : {};
          props = { ...(props ?? {}) };
          for (const c of ids) {
            if (old[c.id] === undefined) delete props[c.id];
            else props[c.id] = old[c.id];
          }
        }
      }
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
        .prepare('UPDATE pages SET title = ?, props = ?, icon = ?, cover = ?, head_rev = ?, updated_at = ?, edited_by = COALESCE(?, edited_by) WHERE id = ?')
        .run(title, props ? JSON.stringify(props) : null, input.icon !== undefined ? input.icon : r.icon, input.cover !== undefined ? input.cover : r.cover, rev, t, input.userId ?? null, id);
      this.index(id, title, content);
      if (sync && input.props !== undefined && !r.template) {
        const before = r.props ? JSON.parse(r.props) : null;
        this.afterPropsChange(id, r.parent_id, before, props);
        // Listeners (e.g. the inbox) see who changed which values.
        this.emit('props', { id, parentId: r.parent_id, before, after: props, userId: input.userId ?? null });
      }
      return { ok: true, rev };
    })();
  }

  setSchema(id: string, schema: Column[]) {
    const r = this.row(id);
    if (!r || r.kind !== 'database') throw new BadRequest('Not a database');
    if (!Array.isArray(schema) || !schema.some((c) => c.type === 'title')) throw new BadRequest('A database needs a title column');
    const ids = new Set<string>();
    for (const c of schema) {
      const bad = validateColumn(c);
      if (bad) throw new BadRequest(bad);
      if (ids.has(c.id)) throw new BadRequest('Column ids must be unique');
      ids.add(c.id);
    }
    schema = schema.map((c) => ({ ...c }));
    const old: Column[] = r.schema ? JSON.parse(r.schema) : [];
    const backfill: Column[] = [];
    // Renamed options: rows that use the old name get the new one (each row change is a version).
    const renames = new Map<string, Record<string, string>>();
    for (const c of schema) {
      const map = c.renames;
      delete c.renames;
      if (!map || typeof map !== 'object' || !['select', 'multi_select', 'status'].includes(c.type)) continue;
      const clean = Object.fromEntries(Object.entries(map).filter(([a, b]) => typeof a === 'string' && typeof b === 'string' && a !== b && b.trim()));
      if (Object.keys(clean).length && old.some((o) => o.id === c.id)) renames.set(c.id, clean);
    }
    this.db.transaction(() => {
      for (const c of schema) {
        if (c.type !== 'relation') {
          delete c.twoWay;
          delete c.backName;
          delete c.subItems;
          // A two-way relation turned into another type: the other side becomes one-way.
          const was = old.find((o) => o.id === c.id);
          if (was?.type === 'relation' && was.backCol) {
            this.editSchema(was.relation!, id, schema, (cols) => cols.map((o) => (o.id === was.backCol ? { ...o, backCol: undefined } : o)));
            delete c.backCol;
          }
          continue;
        }
        const was = old.find((o) => o.id === c.id);
        // A client that hasn't seen the pairing yet asks again: keep the existing pair, don't make a second one.
        if (c.twoWay && !c.backCol && was?.backCol && was.relation === c.relation) c.backCol = was.backCol;
        // Two-way switched off or pointed elsewhere: the other side becomes a plain one-way relation.
        if (was?.backCol && (c.relation !== was.relation || (!c.twoWay && !c.backCol))) {
          this.editSchema(was.relation!, id, schema, (cols) => cols.map((o) => (o.id === was.backCol ? { ...o, backCol: undefined } : o)));
          delete c.backCol;
        }
        if (c.twoWay && !c.backCol && c.relation) {
          const target = this.row(c.relation);
          if (!target || target.kind !== 'database') throw new BadRequest('The linked database is gone');
          const backId = 'r' + crypto.randomUUID().slice(0, 8);
          const back: Column = { id: backId, name: (typeof c.backName === 'string' && c.backName.trim()) || `Related to ${r.title || 'Untitled'}`, type: 'relation', relation: id, backCol: c.id };
          this.editSchema(c.relation, id, schema, (cols) => {
            let name = back.name, n = 2;
            while (cols.some((o) => o.name === name)) name = `${back.name} (${n++})`;
            return [...cols, { ...back, name }];
          });
          c.backCol = backId;
          backfill.push(c);
        }
        delete c.twoWay;
        delete c.backName;
        if (c.subItems && c.relation !== id) delete c.subItems;
      }
      // Removing a column never deletes row values; they stay in props and come back if re-added.
      this.db.prepare('UPDATE pages SET schema = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(schema), this.now(), id);
      if (renames.size) for (const row of this.children(id)) {
        if (!row.props) continue;
        const props = JSON.parse(row.props) as Record<string, PropValue>;
        let changed = false;
        for (const [colId, map] of renames) {
          const v = props[colId];
          if (typeof v === 'string' && map[v] !== undefined) {
            props[colId] = map[v];
            changed = true;
          } else if (Array.isArray(v) && v.some((x) => typeof x === 'string' && map[x] !== undefined)) {
            props[colId] = [...new Set((v as string[]).map((x) => map[x] ?? x))];
            changed = true;
          }
        }
        if (changed) this.saveInner(row.id, { baseRev: row.head_rev, props, clientId: 'rename-option' }, false);
      }
      // Saved filters that pick a renamed option keep picking it.
      if (renames.size && r.views) {
        const views = JSON.parse(r.views) as View[];
        let touched = false;
        const fix = (g: FilterGroup) => {
          for (const rule of g.rules) {
            if ('rules' in rule) fix(rule);
            else if (typeof rule.value === 'string' && renames.get(rule.col)?.[rule.value] !== undefined) {
              rule.value = renames.get(rule.col)![rule.value];
              touched = true;
            }
          }
        };
        for (const v of views) if (v.where) fix(v.where);
        if (touched) this.db.prepare('UPDATE pages SET views = ? WHERE id = ?').run(JSON.stringify(views), id);
      }
      // A new Unique ID column numbers the rows that are already there, oldest first (trashed rows too, so restoring never repeats a number).
      for (const c of schema) {
        if (c.type !== 'unique_id' || old.some((o) => o.id === c.id && o.type === 'unique_id')) continue;
        const all = this.db.prepare('SELECT * FROM pages WHERE parent_id = ? ORDER BY created_at, position').all(id) as PageRow[];
        for (const row of all) {
          const props = row.props ? JSON.parse(row.props) : {};
          if (typeof props[c.id] === 'number') continue;
          this.saveInner(row.id, { baseRev: row.head_rev, props: { ...props, [c.id]: this.nextId(id, c.id) }, clientId: 'unique-id', setsIds: true }, false);
        }
      }
      // Reminders on date columns: redo every row's when a column's reminder or type changed.
      const rkey = (cols: Column[]) => JSON.stringify(cols.filter((c) => c.remind || c.type === 'person').map((c) => [c.id, c.type, c.remind ?? null]));
      if (rkey(schema) !== rkey(old)) for (const row of this.children(id)) this.syncReminders(row.id);
      // A new two-way relation shows the links that already exist on the other side.
      for (const c of backfill) for (const row of this.children(id)) {
        const props = row.props ? JSON.parse(row.props) : {};
        this.syncBack(row.id, c, [], Array.isArray(props[c.id]) ? props[c.id] : []);
      }
    })();
    this.changed();
  }

  /** Change another database's schema (or the one being saved, for a relation to itself). */
  private editSchema(dbId: string, savingId: string, saving: Column[], fn: (cols: Column[]) => Column[]) {
    if (dbId === savingId) {
      const next = fn(saving);
      saving.splice(0, saving.length, ...next);
      return;
    }
    const t = this.row(dbId);
    if (!t || t.kind !== 'database') return;
    const next = fn(t.schema ? JSON.parse(t.schema) : []);
    this.db.prepare('UPDATE pages SET schema = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(next), this.now(), dbId);
  }

  /**
   * Two-way relations: when row `rowId` gains or loses links in `col`, the linked rows gain or lose
   * the link back in the paired column. Each change is a normal save, so it shows in History.
   */
  private syncBack(rowId: string, col: Column, before: string[], after: string[]) {
    if (!col.backCol) return;
    const added = after.filter((x) => !before.includes(x));
    const removed = before.filter((x) => !after.includes(x));
    for (const [targets, add] of [[added, true], [removed, false]] as const) {
      for (const tid of targets) {
        const t = this.row(tid);
        if (!t || t.parent_id !== col.relation) continue;
        const props = t.props ? JSON.parse(t.props) : {};
        const cur: string[] = Array.isArray(props[col.backCol]) ? props[col.backCol] : [];
        const next = add ? (cur.includes(rowId) ? cur : [...cur, rowId]) : cur.filter((x) => x !== rowId);
        if (next.length === cur.length && next.every((x, i) => x === cur[i])) continue;
        this.saveInner(tid, { baseRev: t.head_rev, props: { ...props, [col.backCol]: next.length ? next : null }, clientId: 'backlink' }, false);
      }
    }
  }

  /** Relation columns of the database a row lives in, with back links to keep in step. */
  private linkedCols(rowParent: string | null): Column[] {
    if (!rowParent) return [];
    const p = this.row(rowParent);
    if (!p || p.kind !== 'database' || !p.schema) return [];
    return (JSON.parse(p.schema) as Column[]).filter((c) => c.type === 'relation' && c.backCol);
  }

  private afterPropsChange(rowId: string, parent: string | null, before: Record<string, PropValue> | null, after: Record<string, PropValue> | null) {
    for (const c of this.linkedCols(parent)) {
      const b = Array.isArray(before?.[c.id]) ? (before![c.id] as string[]) : [];
      const a = Array.isArray(after?.[c.id]) ? (after![c.id] as string[]) : [];
      this.syncBack(rowId, c, b, a);
    }
  }

  /** Font, small text, full width. Like Lock page, not a version. */
  setStyle(id: string, style: unknown): PageStyle | null {
    const r = this.row(id);
    if (!r || r.deleted_at) throw new NotFound('Page not found');
    const clean = cleanStyle(style);
    this.db.prepare('UPDATE pages SET style = ? WHERE id = ?').run(clean ? JSON.stringify(clean) : null, id);
    this.changed();
    return clean;
  }

  /** Lock page on or off. Not a version: it changes how the page opens, not what it says. */
  setLocked(id: string, on: boolean) {
    const r = this.row(id);
    if (!r || r.deleted_at) throw new NotFound('Page not found');
    this.db.prepare('UPDATE pages SET locked = ? WHERE id = ?').run(on ? 1 : 0, id);
    this.changed();
  }

  setViews(id: string, views: View[]) {
    const r = this.row(id);
    if (!r || r.kind !== 'database') throw new BadRequest('Not a database');
    if (!Array.isArray(views) || !views.length) throw new BadRequest('A database needs at least one view');
    const ids = new Set<string>();
    for (const v of views) {
      const bad = validateView(v);
      if (bad || ids.has(v.id)) throw new BadRequest(bad ?? 'View ids must be unique');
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
        // A copy's relations are one-way: the other database's back links stay with the original.
        schema: src.schema ? src.schema.map(({ backCol: _b, twoWay: _t, ...c }) => c) : src.schema,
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
        // Its templates come along (a repeating one stays off in the copy, so rows aren't made twice).
        for (const t of this.rowTemplates(src.id)) {
          const tp = this.get(t.id);
          const made = this.create({ parentId: copy.id, template: true, title: tp.title, content: tp.content, props: tp.props, icon: tp.icon, cover: tp.cover, source: 'duplicate' });
          this.db.prepare('INSERT INTO row_templates (template_id, db_id, is_default) VALUES (?, ?, ?)').run(made.id, copy.id, t.isDefault ? 1 : 0);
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

  // ---------- database templates ----------

  /** A database's templates, oldest first, with which one is the default and how each repeats. */
  rowTemplates(dbId: string): { id: string; title: string; icon: string | null; isDefault: boolean; repeat: Repeat | null; nextAt: number | null }[] {
    return (
      this.db
        .prepare(
          `SELECT p.id, p.title, p.icon, t.is_default, t.repeat, t.next_at FROM pages p LEFT JOIN row_templates t ON t.template_id = p.id
           WHERE p.parent_id = ? AND p.template = 1 AND p.deleted_at IS NULL ORDER BY p.position, p.created_at`,
        )
        .all(dbId) as { id: string; title: string; icon: string | null; is_default: number | null; repeat: string | null; next_at: number | null }[]
    ).map((r) => ({ id: r.id, title: r.title, icon: r.icon, isDefault: !!r.is_default, repeat: r.repeat ? JSON.parse(r.repeat) : null, nextAt: r.next_at }));
  }

  /** A new, empty template in a database. */
  addRowTemplate(dbId: string, input: { title?: string; createdBy?: string | null } = {}): Page {
    const db = this.row(dbId);
    if (!db || db.kind !== 'database' || db.deleted_at) throw new BadRequest('Not a database');
    let page!: Page;
    this.db.transaction(() => {
      page = this.create({ parentId: dbId, template: true, title: input.title ?? '', createdBy: input.createdBy ?? null, source: 'template' });
      this.db.prepare('INSERT INTO row_templates (template_id, db_id) VALUES (?, ?)').run(page.id, dbId);
    })();
    return page;
  }

  private dbTemplate(templateId: string): PageRow {
    const t = this.row(templateId);
    if (!t || !t.template || !t.parent_id || t.deleted_at || this.row(t.parent_id)?.kind !== 'database') throw new NotFound('That template is gone');
    return t;
  }

  /** The template every new row starts from (null = start blank). */
  setDefaultTemplate(dbId: string, templateId: string | null) {
    if (templateId && this.dbTemplate(templateId).parent_id !== dbId) throw new BadRequest('That template belongs to another database');
    this.db.transaction(() => {
      this.db.prepare('UPDATE row_templates SET is_default = 0 WHERE db_id = ?').run(dbId);
      if (templateId) {
        this.db.prepare('INSERT INTO row_templates (template_id, db_id, is_default) VALUES (?, ?, 1) ON CONFLICT(template_id) DO UPDATE SET is_default = 1').run(templateId, dbId);
      }
    })();
    this.changed();
  }

  defaultTemplate(dbId: string): string | null {
    const r = this.db
      .prepare(`SELECT t.template_id id FROM row_templates t JOIN pages p ON p.id = t.template_id WHERE t.db_id = ? AND t.is_default = 1 AND p.deleted_at IS NULL AND p.parent_id = t.db_id LIMIT 1`)
      .get(dbId) as { id: string } | undefined;
    return r?.id ?? null;
  }

  /** Make (or stop) a template repeat. The first row is made at the next matching time. */
  setRepeat(templateId: string, repeat: Repeat | null) {
    const t = this.dbTemplate(templateId);
    const next = repeat ? nextRun(repeat, this.now()) : null;
    this.db
      .prepare('INSERT INTO row_templates (template_id, db_id, repeat, next_at) VALUES (?, ?, ?, ?) ON CONFLICT(template_id) DO UPDATE SET repeat = excluded.repeat, next_at = excluded.next_at')
      .run(templateId, t.parent_id, repeat ? JSON.stringify(repeat) : null, next);
    this.changed();
    return next;
  }

  /**
   * A new row made from a template. Values given here win over the template's (a board column's
   * status, a calendar day); a title given here wins too. The words come from the template.
   */
  rowFromTemplate(templateId: string, input: { props?: Record<string, PropValue> | null; title?: string; id?: string; createdBy?: string | null; source?: string; dateCol?: string | null; day?: string } = {}): Page {
    const t = this.dbTemplate(templateId);
    const tpl = this.get(templateId);
    const props: Record<string, PropValue> = { ...(tpl.props ?? {}), ...(input.props ?? {}) };
    if (input.dateCol && input.day) props[input.dateCol] = input.day;
    return this.create({
      id: input.id,
      parentId: t.parent_id,
      title: input.title || tpl.title,
      content: tpl.content,
      props: Object.keys(props).length ? props : null,
      icon: tpl.icon,
      cover: tpl.cover,
      createdBy: input.createdBy ?? null,
      source: input.source ?? 'from-template',
    });
  }

  /** Repeating templates whose next row is due. */
  dueRepeats(now = this.now()): string[] {
    return (
      this.db
        .prepare(
          `SELECT t.template_id id FROM row_templates t JOIN pages p ON p.id = t.template_id
           WHERE t.next_at IS NOT NULL AND t.next_at <= ? AND p.deleted_at IS NULL AND p.template = 1`,
        )
        .all(now) as { id: string }[]
    ).map((r) => r.id);
  }

  /** Make a repeating template's due row and move it to the next time. A server that was off for a
   *  while makes one row, not one per missed time. Returns the new row's id. */
  runRepeat(templateId: string): string | null {
    const meta = this.db.prepare('SELECT repeat, next_at FROM row_templates WHERE template_id = ?').get(templateId) as { repeat: string | null; next_at: number | null } | undefined;
    const now = this.now();
    if (!meta?.repeat || meta.next_at === null || meta.next_at > now) return null;
    const repeat = JSON.parse(meta.repeat) as Repeat;
    let made: string | null = null;
    this.db.transaction(() => {
      // Claim this run first, so two calls can't both make a row for it.
      const claimed = this.db.prepare('UPDATE row_templates SET next_at = ?, last_at = ? WHERE template_id = ? AND next_at = ?').run(nextRun(repeat, now), now, templateId, meta.next_at);
      if (!claimed.changes) return;
      const by = this.row(templateId)?.created_by ?? null;
      made = this.rowFromTemplate(templateId, { createdBy: by, source: 'repeat', dateCol: repeat.dateCol, day: dayIn(meta.next_at!, repeat.tz) }).id;
    })();
    return made;
  }

  templates() {
    return this.db
      .prepare('SELECT id, title, icon, updated_at FROM pages WHERE template = 1 AND parent_id IS NULL AND deleted_at IS NULL ORDER BY title COLLATE NOCASE')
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
    // Everything that belongs to the page goes with it, children before parents. (A foreign_keys pragma
    // is ignored inside a transaction, so rows that point at the page must be deleted first: a page that
    // had been opened in the editor, shared, published or commented on used to make Empty trash fail.)
    const has = (t: string) => !!this.db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(t);
    const deps = ['ydocs', 'published', 'page_perms', 'favorites', 'inbox'].filter(has);
    const comments = has('comment_threads');
    this.db.transaction(() => {
      for (const id of [...targets].reverse()) {
        for (const t of deps) this.db.prepare(`DELETE FROM ${t} WHERE page_id = ?`).run(id);
        if (comments) {
          this.db.prepare('DELETE FROM comments WHERE thread_id IN (SELECT id FROM comment_threads WHERE page_id = ?)').run(id);
          this.db.prepare('DELETE FROM comment_threads WHERE page_id = ?').run(id);
        }
        this.db.prepare('DELETE FROM revisions WHERE page_id = ?').run(id);
        this.db.prepare('DELETE FROM pages_fts WHERE page_id = ?').run(id);
      }
      // File records of the deleted pages, unless something that stays still links to the file (a duplicate
      // of the page, a database cell, a cover). The bytes stay on disk until no snapshot needs them either
      // (Files.sweep), so restoring the snapshot taken just before this still shows every image.
      if (has('files')) {
        // The page that still links to it takes the file over, so its access rules keep covering it.
        // (The emptied pages' own versions are already gone here; a page still in the trash counts as a user.)
        const user = this.db.prepare(
          `SELECT id FROM (
             SELECT p.id, p.deleted_at FROM revisions r JOIN pages p ON p.id = r.page_id
               WHERE instr(r.content, @id) > 0 OR instr(coalesce(r.props, ''), @id) > 0
             UNION ALL SELECT id, deleted_at FROM pages
               WHERE id NOT IN (SELECT value FROM json_each(@gone)) AND (instr(coalesce(props, ''), @id) > 0 OR instr(coalesce(cover, ''), @id) > 0))
           ORDER BY deleted_at IS NOT NULL LIMIT 1`,
        );
        const gone = JSON.stringify(targets);
        for (const id of targets) {
          for (const f of this.db.prepare('SELECT id FROM files WHERE page_id = ?').all(id) as { id: string }[]) {
            const keep = user.get({ id: f.id, gone }) as { id: string } | undefined;
            if (keep) this.db.prepare('UPDATE files SET page_id = ? WHERE id = ?').run(keep.id, f.id);
            else this.db.prepare('DELETE FROM files WHERE id = ?').run(f.id);
          }
        }
      }
      // A live page inside a trashed one (shouldn't happen, but never delete it): move it to the top level.
      for (const id of targets) this.db.prepare('UPDATE pages SET parent_id = NULL WHERE parent_id = ? AND deleted_at IS NULL').run(id);
      // Children before parents, so no row ever points at a deleted page.
      const left = new Set(targets);
      const hasChild = this.db.prepare('SELECT 1 FROM pages WHERE parent_id = ? LIMIT 1');
      while (left.size) {
        const leaves = [...left].filter((id) => !hasChild.get(id));
        if (!leaves.length) throw new Error('Could not empty the trash: pages point at each other');
        for (const id of leaves) {
          this.db.prepare('DELETE FROM pages WHERE id = ?').run(id);
          left.delete(id);
        }
      }
    })();
    this.changed();
    this.emit('trashEmptied');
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
      if (!r.template) this.afterPropsChange(id, r.parent_id, r.props ? JSON.parse(r.props) : null, rev.props);
    })();
    this.changed();
    return { ok: true, rev: next };
  }

  /** End the current version, so the next edit starts a new one, even from the same device within the
   *  10-minute fold. Used before AI changes a page, so the words before it are always a version in History. */
  checkpoint(id: string) {
    const r = this.row(id);
    if (!r) throw new NotFound('Page not found');
    this.db
      .prepare(`UPDATE revisions SET client_id = COALESCE(client_id, '') || '|kept' WHERE page_id = ? AND rev_no = ? AND source = 'edit'`)
      .run(id, r.head_rev);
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

  /** Every account's current name by user id (person properties show these). */
  peopleNames(): Map<string, string> {
    return new Map((this.db.prepare('SELECT id, name FROM users').all() as { id: string; name: string }[]).map((u) => [u.id, u.name]));
  }

  /**
   * A typed person: the account it names ("user:<id>") when exactly one account has that email
   * or that name, otherwise the name as typed.
   */
  personRef(text: string): string {
    if (!text || isUserRef(text)) return text;
    const users = this.db.prepare('SELECT id FROM users WHERE disabled_at IS NULL AND (email = ? COLLATE NOCASE OR name = ? COLLATE NOCASE)').all(text, text) as { id: string }[];
    return users.length === 1 ? USER_PREFIX + users[0].id : text;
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

/** When a date column's reminder goes off for this value, or null (no date). A day with no time counts as 9:00. */
export function remindAt(v: PropValue | undefined, rule: { before: number; tz: string }): number | null {
  if (typeof v !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(v);
  if (!m) return null;
  try {
    return zonedTime(+m[1], +m[2], +m[3], m[4] ? +m[4] : 9, m[5] ? +m[5] : 0, rule.tz) - rule.before * 60_000;
  } catch {
    return null;
  }
}
