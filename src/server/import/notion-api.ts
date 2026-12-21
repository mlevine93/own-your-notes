// Import straight from a Notion workspace through Notion's official API.
// The person makes an internal connection in Notion's developer portal, shares their top pages
// with it and pastes its API token here. The token is only held in memory while the import runs.
//
// Two passes: first read everything from Notion (file links expire after an hour, so files are
// downloaded as they are seen), then write it all in one go with ids decided up front, so links
// between pages, mentions and database relations all point at the right new pages.
// Rule, as with the zip import: anything that can't be converted is kept as text, never dropped.
import { embedTarget, siteOf } from '../../shared/embed.js';
import { Client, isFullBlock, isFullPage, isFullDataSource, APIResponseError } from '@notionhq/client';
import type { Store, Column, PropValue, View } from '../store.js';
import { Files } from '../files.js';
import type { Block } from '../convert.js';
import { Computer, isUserRef, USER_PREFIX, type FileRef, type RollupFn, type DbInfo, type ColumnType, type StatusGroup, type NumberFormat } from '../../shared/dbcore.js';
import { parseFormula, type FNode } from '../../shared/formula.js';
import { convertView } from './notion-views.js';

export const NOTION_VERSION = '2025-09-03';

export type ApiImportProgress = {
  phase: 'connecting' | 'reading' | 'saving' | 'done' | 'failed';
  pages: number;
  databases: number;
  rows: number;
  attachments: number;
  /** Databases placed inside their page, as in Notion. */
  inlineDatabases?: number;
  /** Notion comments brought over */
  comments?: number;
  /** Notion's saved database views brought over */
  views?: number;
  /** linked views of databases (a database shown on another page) placed where they were */
  linkedViews?: number;
  warnings: string[];
  rootId: string | null;
  /** The page to open when the import is done: the page holding it all, or the first one brought in. */
  openId?: string | null;
  /** Per database: what each Notion property became here. */
  columns: DatabaseColumnsReport[];
  error?: string;
};

export type DatabaseColumnsReport = { database: string; columns: { name: string; notion: string; type: ColumnType; note?: string }[] };

type Node = {
  id: string; // new id in Own Your Notes
  parentId: string | null;
  kind: 'page' | 'database' | 'synced';
  title: string;
  icon: string | null;
  cover?: string | null;
  content: Block[];
  props?: Record<string, PropValue> | null;
  schema?: Column[];
  views?: View[];
  isRow?: boolean;
  /** formula and rollup results exactly as Notion computed them, by column id */
  notion?: Record<string, Any>;
  createdAt?: number;
  updatedAt?: number;
  /** rows: the accounts here of Notion's "Created by" / "Last edited by" people, when their email matches one */
  createdBy?: string | null;
  editedBy?: string | null;
  /** Notion's open comments on the page itself, oldest first */
  comments?: NotionComment[];
};

type NotionComment = { discussion: string; authorId: string; body: string; at: number };

type Meta = { notionType: string; notionId: string; config: Any; dsId: string; note?: string };

type Fetch = typeof fetch;
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const norm = (id: string) => id.replace(/-/g, '').toLowerCase();
const plain = (rt: Any[] | undefined) => (rt ?? []).map((t) => t.plain_text ?? '').join('');
const NOTION_ID_IN_URL = /(?:notion\.so|notion\.site)\/(?:[^?#]*?[-/])?([0-9a-f]{32})(?:[?#]|$)|^\/([0-9a-f]{32})(?:[?#]|$)/i;
const COLORS = new Set(['gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red']);

function colorProps(color: string | undefined): Record<string, string> {
  if (!color || color === 'default') return {};
  if (color.endsWith('_background')) {
    const c = color.slice(0, -'_background'.length);
    return COLORS.has(c) ? { backgroundColor: c } : {};
  }
  return COLORS.has(color) ? { textColor: color } : {};
}

function codeLanguage(l: string | undefined) {
  const x = (l ?? '').toLowerCase();
  const map: Record<string, string> = { 'plain text': 'text', 'c++': 'cpp', 'c#': 'csharp', shell: 'bash', 'f#': 'fsharp', 'objective-c': 'objc', 'vb.net': 'vbnet' };
  return map[x] ?? (x || 'text');
}

/** Short wall-clock form the date column uses: "2024-12-04" or "2024-12-04T08:45". */
function shortDate(s: string | null | undefined): string | null {
  if (!s) return null;
  return s.length > 10 ? s.slice(0, 16) : s.slice(0, 10);
}

export class NotionApiImporter {
  progress: ApiImportProgress = { phase: 'connecting', pages: 0, databases: 0, rows: 0, attachments: 0, warnings: [], rootId: null, columns: [] };
  private client: Client;
  private fetchFn: Fetch;
  private nodes: Node[] = [];
  private ids = new Map<string, string>(); // notion id (no dashes) -> new id
  private created = new Set<string>(); // new ids that will exist
  private seen = new Set<string>(); // notion ids already read
  private inline = new Set<string>(); // databases Notion shows inside their page
  private shared = new Map<string, Any>(); // what search returned: notion id -> page or data source
  private dsToDb = new Map<string, string>(); // data source id -> new database page id
  private dsTitles = new Map<string, Map<string, string>>(); // data source -> row notion id -> title (for relation fallbacks)
  private meta = new Map<Column, Meta>(); // what each column was in Notion
  private people = new Map<string, string>(); // user id -> name
  private warnedPeople = false;
  private skipped = new Map<string, string[]>(); // database id -> button columns left out
  private noComments = false; // the connection can't read comments: stop asking
  private commenters = new Map<string, string>(); // Notion user id -> account id here, or 'notion:<name>'
  private noViews = false; // the connection can't read saved views: stop asking
  private dsNodes = new Map<string, Node>(); // data source id -> its database here
  private dsCols = new Map<string, Column[]>(); // data source id -> its columns here
  /** linked views of databases waiting for their database to be read (see placeLinkedViews) */
  private linked: { block: Any; page: Node; title: string; dsId: string; view: Any }[] = [];

  constructor(
    private store: Store,
    private files: Files,
    token: string,
    opts: { fetch?: Fetch; baseUrl?: string; retryDelayMs?: number } = {},
  ) {
    this.fetchFn = opts.fetch ?? fetch;
    this.client = new Client({
      auth: token,
      notionVersion: NOTION_VERSION,
      fetch: this.fetchFn as never,
      baseUrl: opts.baseUrl,
      retry: { maxRetries: 6, initialRetryDelayMs: opts.retryDelayMs ?? 1000 },
      // This always runs on the server (Node). The SDK's browser check is fooled by the DOM
      // the server-side editor puts in place for HTML/Markdown conversion, so tell it.
      ...(typeof process !== 'undefined' && process.versions?.node ? { dangerouslyAllowBrowser: true } : {}),
    });
  }

  private warn(w: string) {
    if (this.progress.warnings.length < 200) this.progress.warnings.push(w);
  }

  private idFor(notionId: string) {
    const k = norm(notionId);
    let id = this.ids.get(k);
    if (!id) {
      id = crypto.randomUUID();
      this.ids.set(k, id);
    }
    return id;
  }

  // ---------- reading ----------

  private async all<T>(call: (cursor?: string) => Promise<{ results: T[]; has_more: boolean; next_cursor: string | null }>): Promise<T[]> {
    const out: T[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 10_000; i++) {
      const r = await call(cursor);
      out.push(...r.results);
      if (!r.has_more || !r.next_cursor) break;
      cursor = r.next_cursor;
    }
    return out;
  }

  private children(blockId: string) {
    return this.all<Any>((start_cursor) => this.client.blocks.children.list({ block_id: blockId, start_cursor, page_size: 100 }) as never);
  }

  async run(opts: { parentId?: string | null } = {}): Promise<ApiImportProgress> {
    try {
      await this.client.users.me({});
    } catch (e) {
      throw new Error(explain(e));
    }
    this.progress.phase = 'reading';

    const found = await this.all<Any>((start_cursor) => this.client.search({ start_cursor, page_size: 100 }) as never);
    for (const r of found) {
      if (r.in_trash || r.archived) continue;
      if (r.object === 'page' && isFullPage(r) && (r.parent.type === 'data_source_id' || r.parent.type === 'database_id')) continue; // rows come with their database
      this.shared.set(norm(r.id), r);
    }
    if (!this.shared.size) {
      throw new Error(
        'Notion shared no pages with this connection. In Notion, open each top-level page you want to bring over, click ••• then Connections, then + Add connection, and pick your connection. Then try again.',
      );
    }

    // Under one page unless the workspace is empty, like the zip import.
    let root = opts.parentId ?? null;
    if (opts.parentId === undefined && this.store.stats().pages > 0) {
      root = crypto.randomUUID();
      this.push({ id: root, parentId: null, kind: 'page', title: `Imported from Notion (${new Date().toISOString().slice(0, 10)})`, icon: null, content: [] });
    }
    this.progress.rootId = root;

    const parentOf = (r: Any): string | undefined => {
      const p = r.object === 'data_source' ? r.database_parent : r.parent;
      return p?.page_id ?? p?.database_id ?? p?.data_source_id ?? p?.block_id;
    };
    const parentShared = (r: Any) => {
      const pid = parentOf(r);
      return !!pid && this.shared.has(norm(pid));
    };
    // Tops first (their children are read on the way down), then anything still left over,
    // e.g. pages inside blocks, or whose parent wasn't shared.
    const items = [...this.shared.values()];
    for (const r of items.filter((r) => !parentShared(r))) await this.readShared(r, root);
    for (const r of items) {
      const pid = parentOf(r);
      const known = pid ? this.ids.get(norm(pid)) : undefined;
      await this.readShared(r, known && this.created.has(known) ? known : root);
    }

    await this.placeLinkedViews();
    this.progress.phase = 'saving';
    this.write();
    this.progress.phase = 'done';
    return this.progress;
  }

  private async readShared(r: Any, parentId: string | null) {
    if (r.object === 'page') await this.readPage(r.id, parentId, r);
    else if (r.object === 'data_source') await this.readDatabase(r.parent?.database_id ?? r.id, parentId, r.parent?.database_id ? undefined : r.id);
  }

  private push(n: Node) {
    this.nodes.push(n);
    this.created.add(n.id);
  }

  private async readPage(notionId: string, parentId: string | null, page?: Any) {
    const k = norm(notionId);
    if (this.seen.has(k)) return;
    this.seen.add(k);
    if (!page) {
      try {
        page = await this.client.pages.retrieve({ page_id: notionId });
      } catch (e) {
        this.warn(`Couldn't open a page (${explain(e)}).`);
        return;
      }
    }
    const title = this.pageTitle(page);
    const node: Node = { id: this.idFor(notionId), parentId, kind: 'page', title, icon: iconOf(page.icon), content: [], ...times(page) };
    this.push(node);
    node.cover = await this.coverOf(page.cover, notionId);
    node.content = await this.readBlocks(notionId, node);
    await this.readComments(notionId, node);
    this.progress.pages++;
  }

  private pageTitle(page: Any): string {
    for (const p of Object.values(page.properties ?? {}) as Any[]) if (p?.type === 'title') return plain(p.title);
    return '';
  }

  /** false when Notion won't open it: a linked view of a database, or one not shared with the connection */
  private async readDatabase(databaseId: string, parentId: string | null, onlyDataSource?: string, quiet = false): Promise<boolean> {
    const k = norm(databaseId);
    if (this.seen.has(k)) return true;
    this.seen.add(k);
    let sources: { id: string; name?: string }[] = [];
    let db: Any = null;
    if (onlyDataSource) sources = [{ id: onlyDataSource }];
    else {
      try {
        db = await this.client.databases.retrieve({ database_id: databaseId });
        sources = db.data_sources ?? [];
        if (db.is_inline) this.inline.add(k);
      } catch (e) {
        if (!quiet) this.warn(`Couldn't open a database (${explain(e)}).`);
        return false;
      }
    }
    for (const [i, s] of sources.entries()) {
      // A database with one data source is one table here, under the database's own id,
      // so links to the database land on it.
      const newId = i === 0 ? this.idFor(databaseId) : this.idFor(s.id);
      this.dsToDb.set(norm(s.id), newId);
      this.seen.add(norm(s.id));
    }
    for (const s of sources) await this.readDataSource(s.id, parentId, db, sources.length > 1 ? s.name : undefined);
    return true;
  }

  private async readDataSource(dsId: string, parentId: string | null, db: Any, sourceName?: string) {
    let ds: Any;
    try {
      ds = await this.client.dataSources.retrieve({ data_source_id: dsId });
    } catch (e) {
      this.warn(`Couldn't open a database (${explain(e)}).`);
      return;
    }
    if (!isFullDataSource(ds)) return;
    const dbId = this.dsToDb.get(norm(dsId)) ?? this.idFor(dsId);
    this.dsToDb.set(norm(dsId), dbId);
    const title = plain(db?.title ?? ds.title) + (sourceName ? ` (${sourceName})` : '');
    const schema: Column[] = [];
    const colFor = new Map<string, Column>(); // notion property name -> column
    let n = 0;
    for (const [name, p] of Object.entries(ds.properties) as [string, Any][]) {
      if (p.type === 'button') {
        this.skipped.set(dbId, [...(this.skipped.get(dbId) ?? []), name]);
        continue; // nothing to keep
      }
      const col = this.column(name, p, ++n);
      schema.push(col);
      colFor.set(name, col);
      this.meta.set(col, { notionType: p.type, notionId: p.id, config: p[p.type] ?? {}, dsId: norm(dsId) });
      if (p.type === 'number' && !NUMBER_FORMATS[p.number?.format ?? 'number'])
        this.note(col, `"${name}" in "${title}" uses Notion's ${String(p.number.format).replace(/_/g, ' ')} number format, which isn't available here; its numbers are shown plain.`);
    }
    if (!schema.some((c) => c.type === 'title')) schema.unshift({ id: 'title', name: 'Name', type: 'title' });
    const status = Object.entries(ds.properties).find(([, p]) => (p as Any).type === 'status');
    const views: View[] = [{ id: 'table', name: 'Table', type: 'table' }];
    if (status) views.push({ id: 'board', name: 'Board', type: 'board', groupBy: colFor.get(status[0])!.id });
    const saved = await this.savedViews(db?.id ?? ds.parent?.database_id ?? null, dsId, schema, title);
    const node: Node = { id: dbId, parentId, kind: 'database', title, icon: iconOf(db?.icon ?? ds.icon), content: [], schema, views: saved.length ? saved : views, ...times(db ?? ds) };
    this.push(node);
    this.dsNodes.set(norm(dsId), node);
    this.dsCols.set(norm(dsId), schema);
    node.cover = await this.coverOf(db?.cover ?? ds.cover, db?.id ?? dsId);
    this.progress.databases++;

    const rows = await this.all<Any>((start_cursor) => this.client.dataSources.query({ data_source_id: dsId, start_cursor, page_size: 100 }) as never);
    const titles = new Map<string, string>();
    this.dsTitles.set(norm(dsId), titles);
    for (const row of rows) {
      if (!isFullPage(row) || row.in_trash) continue;
      const k = norm(row.id);
      if (this.seen.has(k)) continue;
      this.seen.add(k);
      const rowNode: Node = { id: this.idFor(row.id), parentId: dbId, kind: 'page', title: this.pageTitle(row), icon: iconOf(row.icon), content: [], props: {}, notion: {}, isRow: true, ...times(row) };
      titles.set(k, rowNode.title);
      this.push(rowNode);
      for (const [name, v] of Object.entries(row.properties) as [string, Any][]) {
        const col = colFor.get(name);
        if (!col || col.type === 'title') continue;
        if (v?.type === 'formula' || v?.type === 'rollup') rowNode.notion![col.id] = v[v.type];
        if ((v?.type === 'created_by' || v?.type === 'last_edited_by') && col.type !== 'person') {
          // Someone with an account here (same email) becomes the row's own Created by / Edited by;
          // anyone else keeps the name Notion had.
          const u = v[v.type];
          const ref = typeof u?.person?.email === 'string' ? this.store.personRef(u.person.email) : null;
          if (ref && isUserRef(ref)) {
            if (v.type === 'created_by') rowNode.createdBy = ref.slice(USER_PREFIX.length);
            else rowNode.editedBy = ref.slice(USER_PREFIX.length);
          } else if (u) rowNode.props![col.id] = [await this.personName(u)];
          continue;
        }
        if (v?.type === 'unique_id' && col.type === 'unique_id') {
          rowNode.props![col.id] = typeof v.unique_id?.number === 'number' ? v.unique_id.number : null;
          continue;
        }
        rowNode.props![col.id] = await this.value(row.id, v);
      }
      rowNode.content = await this.readBlocks(row.id, rowNode);
      await this.readComments(row.id, rowNode);
      this.progress.rows++;
    }
  }

  // ---------- saved views and linked views ----------

  private finder(schema: Column[]) {
    return (ref: string | undefined | null) => {
      if (!ref) return undefined;
      return schema.find((c) => this.meta.get(c)?.notionId === ref) ?? schema.find((c) => c.name === ref);
    };
  }

  /** Notion's saved views of one database (GET /v1/views), fully read. Empty when Notion won't share them. */
  private async viewsOf(q: { database_id?: string; data_source_id?: string }): Promise<Any[]> {
    if (this.noViews) return [];
    try {
      const refs = await this.all<Any>((start_cursor) => this.client.views.list({ ...q, start_cursor, page_size: 100 }) as never);
      const out: Any[] = [];
      for (const r of refs) {
        try {
          out.push(await this.client.views.retrieve({ view_id: r.id }));
        } catch {
          // one view we can't read: the others still come
        }
      }
      return out;
    } catch (e) {
      if (e instanceof APIResponseError && e.status === 404) return []; // nothing there for this connection
      this.noViews = true;
      this.warn(`Notion didn't share databases' saved views with this connection (${explain(e)}), so each database starts with a plain table view.`);
      return [];
    }
  }

  private reportLost(title: string, viewName: string, lost: string[]) {
    if (lost.length) this.warn(`View "${viewName}" of "${title}": ${[...new Set(lost)].join('; ')} couldn't be brought over, so it may show more rows than in Notion.`);
  }

  /** A database's own saved views, as views here. */
  private async savedViews(databaseId: string | null, dsId: string, schema: Column[], title: string): Promise<View[]> {
    const raw = databaseId ? await this.viewsOf({ database_id: databaseId }) : await this.viewsOf({ data_source_id: dsId });
    const out: View[] = [];
    const find = this.finder(schema);
    for (const r of raw) {
      if (r.data_source_id && norm(r.data_source_id) !== norm(dsId)) continue; // another data source of the same database
      const { view, lost } = convertView(r, find, schema);
      if (!view) {
        this.warn(`View "${r.name ?? ''}" of "${title}": ${lost.join('; ')}, so it was left out.`);
        continue;
      }
      this.reportLost(title, view.name, lost);
      if (!out.some((v) => v.id === view.id)) out.push(view);
    }
    this.progress.views = (this.progress.views ?? 0) + out.length;
    return out;
  }

  /**
   * A linked view: a database shown on a page while it lives somewhere else. Notion's API won't open
   * it as a database, but its saved view names the data source it shows. That database is read on
   * its own (where it really lives); this block is pointed at it once everything is read.
   */
  private async linkedView(b: Any, page: Node, title: string): Promise<Block[]> {
    const note = (): Block[] => [{ type: 'paragraph', content: [{ type: 'text', text: `Linked view of a database: ${title} (not imported)`, styles: { italic: true } }] as never, children: [] }];
    const views = (await this.viewsOf({ database_id: b.id })).filter((v) => v.data_source_id);
    if (!views.length) {
      this.warn(`"${page.title || 'Untitled'}" shows "${title}", a linked view of a database this connection can't see. Share the original database with the connection to bring it over.`);
      return note();
    }
    const block = { type: 'paragraph', content: [{ type: 'text', text: `Linked view of a database: ${title}`, styles: { italic: true } }], children: [] } as Any;
    // Notion shows a linked view's first view (its tab) by default.
    this.linked.push({ block, page, title, dsId: norm(views[0].data_source_id), view: views[0] });
    return [block];
  }

  /** Points each linked view at its database, read here if nothing else brought it over. */
  private async placeLinkedViews() {
    for (const l of this.linked) {
      if (!this.dsNodes.has(l.dsId)) {
        try {
          const ds = (await this.client.dataSources.retrieve({ data_source_id: l.dsId })) as Any;
          const dbId = ds?.parent?.database_id;
          if (dbId) await this.readDatabase(dbId, l.page.id, undefined, true);
          if (!this.dsNodes.has(l.dsId)) await this.readDatabase(l.dsId, l.page.id, l.dsId, true);
        } catch {
          // not shared with this connection
        }
      }
      const db = this.dsNodes.get(l.dsId);
      if (!db) {
        this.warn(`"${l.page.title || 'Untitled'}" shows "${l.title}", a linked view of a database this connection can't see. Share the original database with the connection to bring it over.`);
        l.block.content[0].text += ' (not imported)';
        continue;
      }
      const schema = this.dsCols.get(l.dsId) ?? db.schema ?? [];
      const { view, lost } = convertView(l.view, this.finder(schema), schema);
      let vid = '';
      if (view) {
        this.reportLost(db.title, view.name, lost);
        const existing = (db.views ?? []).find((v) => v.id === view.id);
        if (!existing) db.views = [...(db.views ?? []), view];
        vid = view.id;
      } else this.warn(`The linked view "${l.title}" on "${l.page.title || 'Untitled'}" uses a layout that isn't available here; it shows the database's first view.`);
      Object.assign(l.block, { type: 'database', props: { dbId: db.id, viewId: vid }, children: [] });
      delete l.block.content;
      this.progress.linkedViews = (this.progress.linkedViews ?? 0) + 1;
    }
  }

  /** A Notion property's settings as a column here. Relations, rollups and formulas are finished in write(). */
  private column(name: string, p: Any, n: number): Column {
    const id = `c${n}`;
    const c = p[p.type] ?? {};
    switch (p.type) {
      case 'title':
        return { id: 'title', name, type: 'title' };
      case 'number': {
        const format = NUMBER_FORMATS[c.format ?? 'number'];
        return { id, name, type: 'number', ...(format && format !== 'number' ? { format } : {}) };
      }
      case 'checkbox':
        return { id, name, type: 'checkbox' };
      case 'date':
        return { id, name, type: 'date' };
      case 'created_time':
        return { id, name, type: 'created_time' };
      case 'last_edited_time':
        return { id, name, type: 'edited_time' };
      case 'url':
        return { id, name, type: 'url' };
      case 'email':
        return { id, name, type: 'email' };
      case 'phone_number':
        return { id, name, type: 'phone' };
      case 'people':
        return { id, name, type: 'person' };
      case 'created_by':
        return { id, name, type: 'created_by' };
      case 'last_edited_by':
        return { id, name, type: 'edited_by' };
      case 'unique_id':
        // Our prefixes are letters, digits and _; another prefix keeps the IDs as text.
        return !c.prefix || /^[A-Za-z0-9_]{1,12}$/.test(c.prefix) ? { id, name, type: 'unique_id', ...(c.prefix ? { prefix: c.prefix } : {}) } : { id, name, type: 'text' };
      case 'files':
        return { id, name, type: 'files' };
      case 'select':
        return { id, name, type: 'select', options: (c.options ?? []).map((o: Any) => o.name) };
      case 'multi_select':
        return { id, name, type: 'multi_select', options: (c.options ?? []).map((o: Any) => o.name) };
      case 'status':
        return { id, name, type: 'status', options: (c.options ?? []).map((o: Any) => o.name), groups: statusGroups(c) };
      case 'relation': {
        const target = c.data_source_id ?? c.database_id;
        return { id, name, type: 'relation', relation: target ? `notion:${norm(target)}` : undefined };
      }
      case 'formula':
        return { id, name, type: 'formula', formula: c.expression ?? '' };
      case 'rollup':
        return { id, name, type: 'rollup' }; // config is filled in once every database is read
      case 'verification':
        return { id, name, type: 'verification' };
      case 'place':
        return { id, name, type: 'place' };
      default:
        // anything we don't have yet is kept as text
        return { id, name, type: 'text' };
    }
  }

  /**
   * Open comments on the page itself (Notion's API lists only unresolved ones, and only for the page or
   * block asked about; comments on single blocks inside the page are not read, to keep imports fast).
   */
  private async readComments(notionId: string, node: Node) {
    if (this.noComments) return;
    let list: Any[];
    try {
      list = await this.all<Any>((start_cursor) => this.client.comments.list({ block_id: notionId, start_cursor, page_size: 100 }) as never);
    } catch (e) {
      if (APIResponseError.isAPIResponseError(e) && e.status === 403) {
        this.noComments = true;
        this.warn("Notion didn't share comments with this connection (it needs the capability to read comments), so comments weren't brought over.");
      } else this.warn(`Couldn't read the comments on "${node.title || 'Untitled'}" (${explain(e)}).`);
      return;
    }
    const out: NotionComment[] = [];
    for (const c of list) {
      if (c?.object !== 'comment' || c.parent?.type === 'block_id') continue;
      const body = plain(c.rich_text).trim().slice(0, 10_000);
      if (!body) continue;
      out.push({ discussion: norm(c.discussion_id ?? c.id), authorId: await this.commenter(c), body, at: Date.parse(c.created_time) || Date.now() });
    }
    if (out.length) node.comments = out.sort((a, b) => a.at - b.at);
  }

  /** Someone with an account here (same email) writes the comment as themselves; anyone else keeps Notion's name. */
  private async commenter(c: Any): Promise<string> {
    const uid = c.created_by?.id as string | undefined;
    if (uid && this.commenters.has(uid)) return this.commenters.get(uid)!;
    let email: string | null = typeof c.created_by?.person?.email === 'string' ? c.created_by.person.email : null;
    let name: string | null = c.display_name?.resolved_name ?? c.created_by?.name ?? null;
    if (uid && !email) {
      try {
        const u = (await this.client.users.retrieve({ user_id: uid })) as Any;
        email = typeof u?.person?.email === 'string' ? u.person.email : null;
        name = name ?? u?.name ?? null;
      } catch {
        // no "read user information" capability, or the person left the workspace
      }
    }
    const ref = email ? this.store.personRef(email) : null;
    const id = ref && isUserRef(ref) ? ref.slice(USER_PREFIX.length) : `notion:${(name ?? (uid ? await this.personName(c.created_by) : 'Notion user')).slice(0, 100)}`;
    if (uid) this.commenters.set(uid, id);
    return id;
  }

  private async personName(u: Any): Promise<string> {
    if (u?.name) return u.name;
    if (u?.object === 'group') return 'Unnamed group';
    const id = u?.id as string | undefined;
    if (!id) return 'Unknown person';
    if (!this.people.has(id)) {
      let name: string | null = null;
      try {
        name = ((await this.client.users.retrieve({ user_id: id })) as Any).name ?? null;
      } catch {
        // no "read user information" capability, or the user left the workspace
      }
      if (!name && !this.warnedPeople) {
        this.warnedPeople = true;
        this.warn("Notion didn't share some people's names with this connection (it needs the capability to read user information), so they're shown as \"Notion user\" and part of their Notion id.");
      }
      this.people.set(id, name ?? `Notion user ${norm(id).slice(0, 8)}`);
    }
    return this.people.get(id)!;
  }

  private async value(pageId: string, v: Any): Promise<PropValue> {
    switch (v.type) {
      case 'number':
        return v.number;
      case 'checkbox':
        return !!v.checkbox;
      case 'date':
        return dateValue(v.date);
      case 'created_time':
        return shortDate(v.created_time);
      case 'last_edited_time':
        return shortDate(v.last_edited_time);
      case 'url':
        return v.url ?? null;
      case 'select':
        return v.select?.name ?? null;
      case 'status':
        return v.status?.name ?? null;
      case 'multi_select':
        return (v.multi_select ?? []).map((o: Any) => o.name);
      case 'relation': {
        let rel: Any[] = v.relation ?? [];
        if (v.has_more) {
          // Notion sends at most 25 related pages inline; fetch the full list.
          rel = [];
          let cursor: string | undefined;
          for (let i = 0; i < 1000; i++) {
            const r: Any = await this.client.pages.properties.retrieve({ page_id: pageId, property_id: v.id, start_cursor: cursor });
            for (const item of r.results ?? []) if (item.relation) rel.push(item.relation);
            if (!r.has_more || !r.next_cursor) break;
            cursor = r.next_cursor;
          }
        }
        return rel.map((x) => x.id as string); // turned into new ids when saving
      }
      case 'rich_text':
        return plain(v.rich_text) || null;
      case 'email':
        return v.email ?? null;
      case 'phone_number':
        return v.phone_number ?? null;
      case 'people': {
        const names: string[] = [];
        for (const p of v.people ?? []) {
          // Someone who already has an account here (same email) is linked to it.
          const ref = typeof p?.person?.email === 'string' ? this.store.personRef(p.person.email) : null;
          names.push(ref && isUserRef(ref) ? ref : await this.personName(p));
        }
        return names.length ? names : null;
      }
      case 'created_by':
      case 'last_edited_by':
        return v[v.type] ? [await this.personName(v[v.type])] : null;
      case 'unique_id':
        return v.unique_id?.number == null ? null : `${v.unique_id.prefix ? v.unique_id.prefix + '-' : ''}${v.unique_id.number}`;
      case 'files': {
        const out: FileRef[] = [];
        for (const f of v.files ?? []) {
          const url = await this.keepFile(f, pageId);
          if (url) out.push({ name: f.name || url.split('/').pop() || 'file', url });
        }
        return out.length ? out : null;
      }
      case 'formula':
        return computedText(v.formula);
      case 'rollup':
        return computedText(v.rollup);
      case 'verification': {
        // Notion: { state: 'verified' | 'unverified', verified_by, date: { start, end } }
        const x = v.verification;
        if (!x?.state || x.state === 'unverified') return null;
        const u = x.verified_by;
        const ref = typeof u?.person?.email === 'string' ? this.store.personRef(u.person.email) : null;
        const by = ref && isUserRef(ref) ? ref : u ? await this.personName(u) : null;
        const day = (d: unknown) => (typeof d === 'string' && d.length >= 10 ? d.slice(0, 10) : null);
        return { by, at: day(x.date?.start) ?? new Date().toISOString().slice(0, 10), until: day(x.date?.end) };
      }
      case 'place': {
        // Notion: { name, address, lat, lon, google_place_id }
        const x = v.place;
        if (!x) return null;
        const hasPoint = typeof x.lat === 'number' && typeof x.lon === 'number';
        const address = [x.name, x.address].filter(Boolean).join(', ') || (hasPoint ? `${x.lat}, ${x.lon}` : '');
        if (!address) return null;
        return hasPoint ? { address, lat: x.lat, lon: x.lon } : { address };
      }
      default:
        return simpleText(v) || null;
    }
  }

  private async coverOf(cover: Any, pageId: string): Promise<string | null> {
    if (!cover) return null;
    const url = await this.keepFile({ ...cover, name: cover.name || 'cover' }, pageId);
    return url.startsWith('/files/') || url.startsWith('https://') ? url : null;
  }

  private async keepFile(f: Any, pageId: string): Promise<string> {
    if (f.type === 'external') return f.external?.url ?? '';
    const url: string | undefined = f.file?.url;
    if (!url) return '';
    try {
      const res = await this.fetchFn(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = Buffer.from(await res.arrayBuffer());
      let name = f.name || decodeURIComponent(new URL(url).pathname.split('/').pop() || 'file');
      name = name.replace(/[\\/]/g, '-');
      const row = this.files.put(bytes, name, this.idFor(pageId), res.headers.get('content-type') || undefined);
      this.progress.attachments++;
      return Files.url(row);
    } catch (e) {
      this.warn(`A file couldn't be downloaded (${(e as Error).message}); kept Notion's link, which stops working after an hour.`);
      return url;
    }
  }

  // ---------- blocks ----------

  private async readBlocks(blockId: string, page: Node, depth = 0): Promise<Block[]> {
    if (depth > 40) return [];
    let list: Any[];
    try {
      list = await this.children(blockId);
    } catch (e) {
      this.warn(`Couldn't read part of "${page.title || 'Untitled'}" (${explain(e)}).`);
      return [];
    }
    const out: Block[] = [];
    for (const b of list) {
      if (!isFullBlock(b) || b.in_trash) continue;
      out.push(...(await this.block(b, page, depth)));
    }
    return out;
  }

  private async kids(b: Any, page: Node, depth: number) {
    return b.has_children ? this.readBlocks(b.id, page, depth + 1) : [];
  }

  private async block(b: Any, page: Node, depth: number): Promise<Block[]> {
    const d = b[b.type] ?? {};
    const text = (type: string, props: Record<string, unknown> = {}) => async (): Promise<Block[]> => [
      { type, props: { ...colorProps(d.color), ...props }, content: this.rich(d.rich_text) as never, children: await this.kids(b, page, depth) } as Block,
    ];
    const media = async (type: string): Promise<Block[]> => {
      const url = await this.keepFile(d, page.id);
      const name = d.name || (d.type === 'external' ? '' : decodeURIComponent((url.split('/').pop() || '').split('?')[0]));
      return [{ type, props: { url, name, caption: plain(d.caption) }, children: [] } as Block];
    };
    const linkLine = (url: string, label?: string): Block[] =>
      url ? [{ type: 'paragraph', content: [{ type: 'link', href: url, content: [{ type: 'text', text: label || url, styles: {} }] }] as never, children: [] }] : [];
    const mentionLine = (notionId: string, title: string): Block[] => [
      { type: 'paragraph', content: [{ type: 'mention', props: { pageId: this.idFor(notionId), title } }] as never, children: [] },
    ];

    switch (b.type) {
      case 'paragraph':
        return text('paragraph')();
      case 'heading_1':
      case 'heading_2':
      case 'heading_3':
      case 'heading_4':
        return text('heading', { level: Number(b.type.slice(-1)), ...(d.is_toggleable ? { isToggleable: true } : {}) })();
      case 'bulleted_list_item':
        return text('bulletListItem')();
      case 'numbered_list_item':
        return text('numberedListItem')();
      case 'to_do':
        return text('checkListItem', { checked: !!d.checked })();
      case 'toggle':
        return text('toggleListItem')();
      case 'quote':
        return text('quote')();
      case 'callout': {
        const icon = iconOf(d.icon) ?? '💡';
        const tone = colorProps(d.color).backgroundColor ?? colorProps(d.color).textColor ?? 'gray';
        return [{ type: 'callout', props: { icon, tone }, content: this.rich(d.rich_text) as never, children: await this.kids(b, page, depth) } as Block];
      }
      case 'code':
        return [{ type: 'codeBlock', props: { language: codeLanguage(d.language) }, content: [{ type: 'text', text: plain(d.rich_text), styles: {} }] as never, children: [] }];
      case 'equation':
        return [{ type: 'equation', props: { latex: d.expression ?? '' }, children: [] } as never];
      case 'divider':
        return [{ type: 'divider', children: [] } as Block];
      case 'image':
        return media('image');
      case 'video':
        // A YouTube or Vimeo link plays as an embed; an uploaded video stays a video.
        if (d.type === 'external' && d.external?.url && embedTarget(d.external.url)?.ratio) return [{ type: 'embed', props: { url: d.external.url, caption: plain(d.caption), height: 0 }, children: [] } as Block];
        return media('video');
      case 'audio':
        return media('audio');
      case 'pdf':
      case 'file':
        return media('file');
      // Notion's API gives a bookmark's address only: the card shows it until someone presses Refresh
      // (the import doesn't visit every linked site).
      case 'bookmark':
      case 'link_preview':
        return d.url ? [{ type: 'bookmark', props: { url: d.url, title: plain(d.caption), description: '', image: '', site: siteOf(d.url) }, children: [] } as Block] : [];
      case 'embed':
        return d.url && embedTarget(d.url) ? [{ type: 'embed', props: { url: d.url, caption: plain(d.caption), height: 0 }, children: [] } as Block] : linkLine(d.url, plain(d.caption));
      case 'child_page':
        await this.readPage(b.id, page.id);
        return mentionLine(b.id, d.title ?? '');
      case 'child_database':
        if (!(await this.readDatabase(b.id, page.id, undefined, true))) return this.linkedView(b, page, d.title ?? '');
        if (this.seen.has(norm(b.id)) && this.created.has(this.idFor(b.id)) && this.inline.has(norm(b.id))) {
          // Inline in Notion: show the table right here, as Notion did.
          this.progress.inlineDatabases = (this.progress.inlineDatabases ?? 0) + 1;
          return [{ type: 'database', props: { dbId: this.idFor(b.id), viewId: '' }, children: [] } as never];
        }
        return this.seen.has(norm(b.id)) && this.created.has(this.idFor(b.id)) ? mentionLine(b.id, d.title ?? '') : [{ type: 'paragraph', content: [{ type: 'text', text: `Linked view of a database: ${d.title ?? ''} (not imported)`, styles: { italic: true } }] as never, children: [] }];
      case 'link_to_page': {
        const target = d.page_id ?? d.database_id ?? d.comment_id;
        return target ? mentionLine(target, '') : [];
      }
      case 'table': {
        const rows = (await this.children(b.id)).filter((r: Any) => r.type === 'table_row');
        const cells = (r: Any) => (r.table_row?.cells ?? []).map((c: Any[]) => ({ type: 'tableCell', content: this.rich(c), props: { colspan: 1, rowspan: 1, backgroundColor: 'default', textColor: 'default', textAlignment: 'left' } }));
        return [
          {
            type: 'table',
            content: { type: 'tableContent', columnWidths: Array(d.table_width ?? 0).fill(null), headerRows: d.has_column_header ? 1 : undefined, rows: rows.map((r: Any) => ({ cells: cells(r) })) } as never,
            children: [],
          },
        ];
      }
      case 'column_list': {
        // Notion's columns become ours; a row with fewer than two columns just keeps its blocks.
        const cols = (await this.kids(b, page, depth)) as Any[];
        if (cols.length >= 2 && cols.every((c) => c.type === 'column')) return [{ type: 'columns', props: {}, children: cols } as never];
        return cols.flatMap((c) => (c.type === 'column' ? c.children : [c]));
      }
      case 'column': {
        const inside = await this.kids(b, page, depth);
        const width = typeof d.width_ratio === 'number' && d.width_ratio > 0 ? d.width_ratio : 1;
        return [{ type: 'column', props: { width }, children: inside.length ? inside : [{ type: 'paragraph', content: [], children: [] }] } as never];
      }
      case 'synced_block': {
        // Notion's original holds the content; duplicates point at it (synced_from). Both become our
        // synced block pointing at one shared content page, made the first time either is seen.
        const origin = d.synced_from?.block_id ? norm(d.synced_from.block_id) : norm(b.id);
        const id = this.idFor(`synced:${origin}`);
        if (!this.created.has(id)) {
          // A duplicate's children are the original's content, when this connection can see it.
          const inside = await this.kids(b, page, depth);
          if (!inside.length && d.synced_from) {
            this.warn(`"${page.title || 'Untitled'}" shows a synced block whose original this connection can't see; share the page that holds it with the connection to bring it over.`);
            return [];
          }
          this.push({ id, parentId: null, kind: 'synced', title: 'Synced block', icon: null, content: inside });
        }
        return [{ type: 'synced', props: { sourceId: id }, children: [] } as never];
      }
      case 'tab':
      case 'template':
      case 'meeting_notes':
      case 'transcription':
        // Layout wrappers: keep what's inside, in order.
        return this.kids(b, page, depth);
      case 'table_of_contents':
        return [{ type: 'toc', props: {}, children: [] } as never];
      case 'breadcrumb':
        return [];
      default: {
        const kind = String(d.block_type ?? b.type).replace(/_/g, ' ');
        this.warn(`"${page.title || 'Untitled'}" has a ${kind} block Notion's API doesn't share; left a note in its place.`);
        return [{ type: 'paragraph', content: [{ type: 'text', text: `[A Notion ${kind} block that Notion's API doesn't share]`, styles: { italic: true } }] as never, children: [] }];
      }
    }
  }

  private rich(rt: Any[] | undefined): unknown[] {
    const out: unknown[] = [];
    for (const t of rt ?? []) {
      const a = t.annotations ?? {};
      const styles: Record<string, unknown> = {};
      if (a.bold) styles.bold = true;
      if (a.italic) styles.italic = true;
      if (a.strikethrough) styles.strike = true;
      if (a.underline) styles.underline = true;
      if (a.code) styles.code = true;
      const c = colorProps(a.color);
      if (c.textColor) styles.textColor = c.textColor;
      if (c.backgroundColor) styles.backgroundColor = c.backgroundColor;
      if (t.type === 'mention' && (t.mention?.type === 'page' || t.mention?.type === 'database')) {
        const id = t.mention.page?.id ?? t.mention.database?.id;
        out.push({ type: 'mention', props: { pageId: this.idFor(id), title: t.plain_text ?? '' } });
        continue;
      }
      // A date ("@December 24, 2026 3:30 PM") stays a date chip, at the day and time as written.
      // The API doesn't say whether it was a reminder, so it comes in as a plain date.
      if (t.type === 'mention' && t.mention?.type === 'date' && typeof t.mention.date?.start === 'string') {
        const m = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}))?/.exec(t.mention.date.start);
        if (m) {
          out.push({ type: 'datemention', props: { date: m[1], time: m[2] ?? '', remind: false, at: 0, by: '', rid: '' } });
          continue;
        }
      }
      if (t.type === 'equation') {
        out.push({ type: 'math', props: { latex: t.equation?.expression ?? t.plain_text ?? '' } });
        continue;
      }
      const piece = { type: 'text', text: t.plain_text ?? '', styles };
      const href: string | undefined = t.href ?? t.text?.link?.url;
      if (href) {
        const m = href.match(NOTION_ID_IN_URL);
        const nid = m ? m[1] ?? m[2] : null;
        if (nid && t.type === 'text') out.push({ type: 'mention', props: { pageId: this.idFor(nid), title: t.plain_text ?? '' } });
        else out.push({ type: 'link', href, content: [piece] });
      } else out.push(piece);
    }
    return out;
  }

  // ---------- writing ----------

  // ---------- databases: relations, rollups, formulas ----------

  private rowCache: Map<string, Node[]> | null = null;
  private rowsOf(db: Node): Node[] {
    if (!this.rowCache) {
      this.rowCache = new Map();
      for (const n of this.nodes) {
        if (!n.isRow || !n.parentId) continue;
        if (!this.rowCache.has(n.parentId)) this.rowCache.set(n.parentId, []);
        this.rowCache.get(n.parentId)!.push(n);
      }
    }
    return this.rowCache.get(db.id) ?? [];
  }

  /**
   * Turn what Notion said about relations, rollups and formulas into working columns, then check
   * every formula and rollup against the values Notion computed. A column that can't be converted,
   * or that would show different values here, keeps Notion's values instead (as numbers, dates,
   * checkboxes or text), with a warning. Values are never dropped.
   */
  private finishDatabases() {
    const dbs = this.nodes.filter((n) => n.kind === 'database' && n.schema);
    const byId = new Map(dbs.map((d) => [d.id, d]));
    const titleOfNew = new Map(this.nodes.map((n) => [n.id, n.title]));

    // Relations: point columns at the imported database, values at the imported rows.
    for (const db of dbs) {
      for (const col of db.schema!) {
        if (col.type !== 'relation') continue;
        const key = col.relation?.startsWith('notion:') ? col.relation.slice(7) : '';
        const target = this.dsToDb.get(key) ?? this.ids.get(key);
        if (target && byId.has(target)) col.relation = target;
        else {
          delete col.relation;
          // Keep which pages were linked: their titles when imported, else links back to Notion.
          for (const row of this.rowsOf(db)) {
            const v = row.props?.[col.id];
            if (!Array.isArray(v)) continue;
            row.props![col.id] = (v as string[]).map((nid) => {
              const mine = this.ids.get(norm(nid));
              return mine && this.created.has(mine) ? titleOfNew.get(mine) || 'Untitled' : `https://www.notion.so/${norm(nid)}`;
            }).join(', ') || null;
          }
          col.type = 'text';
          this.note(col, `The "${col.name}" relation in "${db.title}" points at a database that wasn't shared with the import, so it was kept as text: the titles of the linked pages, or links back to Notion for pages that weren't imported.`);
        }
      }
    }
    for (const db of dbs) {
      for (const col of db.schema!) {
        if (col.type !== 'relation') continue;
        for (const row of this.rowsOf(db)) {
          const v = row.props?.[col.id];
          if (Array.isArray(v)) row.props![col.id] = (v as string[]).map((x) => this.ids.get(norm(x))).filter((x): x is string => !!x && this.created.has(x));
        }
      }
    }
    // Two-way relations: Notion's dual_property names the property on the other side.
    for (const db of dbs) {
      for (const col of db.schema!) {
        const dual = this.meta.get(col)?.config?.dual_property;
        if (col.type !== 'relation' || !dual || col.backCol) continue;
        const target = byId.get(col.relation!)!;
        const back = target.schema!.find((x) => x !== col && x.type === 'relation' && x.relation === db.id && !x.backCol && sameId(this.meta.get(x)?.notionId, dual.synced_property_id))
          ?? target.schema!.find((x) => x !== col && x.type === 'relation' && x.relation === db.id && !x.backCol && x.name === dual.synced_property_name);
        if (back) {
          col.backCol = back.id;
          back.backCol = col.id;
        } else this.note(col, `"${col.name}" in "${db.title}" is a two-way relation in Notion, but its other side ("${dual.synced_property_name ?? '?'}") wasn't imported, so it's one-way here.`);
      }
    }
    // Rollups: relation + property in the linked database + calculation.
    for (const db of dbs) {
      for (const col of db.schema!) {
        if (col.type !== 'rollup') continue;
        const c = this.meta.get(col)?.config ?? {};
        const rel = db.schema!.find((x) => sameId(this.meta.get(x)?.notionId, c.relation_property_id)) ?? db.schema!.find((x) => x.name === c.relation_property_name);
        const target = rel?.type === 'relation' ? byId.get(rel.relation ?? '') : undefined;
        const tcol = target ? target.schema!.find((x) => sameId(this.meta.get(x)?.notionId, c.rollup_property_id)) ?? target.schema!.find((x) => x.name === c.rollup_property_name) : undefined;
        const fn = ROLLUP_FNS[c.function as string];
        if (!rel || !target) this.fallback(db, col, `its relation "${c.relation_property_name ?? '?'}" wasn't imported as a relation`);
        else if (!tcol) this.fallback(db, col, `the property it adds up ("${c.rollup_property_name ?? '?'}") wasn't imported`);
        else if (!fn) this.fallback(db, col, `Notion's "${String(c.function).replace(/_/g, ' ')}" calculation isn't available here`);
        else col.rollup = { rel: rel.id, target: tcol.id, fn };
      }
    }
    // Formulas: Notion may send property references as tokens instead of prop("Name").
    for (const db of dbs) {
      for (const col of db.schema!) {
        if (col.type !== 'formula') continue;
        const expr = (col.formula ?? '').replace(/\{\{notion:block_property:([^:}]+)[^}]*\}\}/g, (all, pid: string) => {
          const t = db.schema!.find((x) => sameId(this.meta.get(x)?.notionId, pid));
          return t ? `prop(${JSON.stringify(t.name)})` : all;
        });
        col.formula = expr;
        if (/\{\{notion:/.test(expr)) {
          this.fallback(db, col, "it refers to a property that couldn't be identified");
          continue;
        }
        let tree: FNode;
        try {
          tree = parseFormula(expr);
        } catch (e) {
          this.fallback(db, col, `its formula couldn't be converted (${(e as Error).message})`);
          continue;
        }
        const missing = propNames(tree).find((name) => !db.schema!.some((x) => x.name.toLowerCase() === name.toLowerCase()));
        if (missing !== undefined) this.fallback(db, col, `it uses "${missing}", which wasn't imported`);
      }
    }
    // Check every formula and rollup against Notion's own results, until nothing changes
    // (a column falling back can change the formulas that use it).
    for (let round = 0; round < 10; round++) {
      const infos: DbInfo[] = dbs.map((d) => ({
        id: d.id,
        title: d.title,
        schema: d.schema!,
        rows: this.rowsOf(d).map((r) => ({ id: r.id, title: r.title, props: r.props ?? {}, created_at: r.createdAt ?? Date.now(), updated_at: r.updatedAt ?? r.createdAt ?? Date.now() })),
      }));
      const comp = new Computer(infos, undefined, this.store.peopleNames());
      let changed = false;
      check: for (const db of dbs) {
        for (const col of db.schema!) {
          if (col.type !== 'formula' && col.type !== 'rollup') continue;
          let checked = 0;
          for (const row of this.rowsOf(db)) {
            const nv = row.notion?.[col.id];
            const ours = comp.value(row.id, col);
            const same = sameResult(nv, ours);
            if (same === null) continue;
            checked++;
            if (!same) {
              this.fallback(db, col, `it gives a different result here than in Notion (on "${row.title || 'Untitled'}": Notion ${JSON.stringify(computedText(nv) ?? '')}, here ${JSON.stringify(shown(ours))})`);
              changed = true;
              break check; // compute again with this column's values in place
            }
          }
          const m = this.meta.get(col);
          if (m && col.type !== 'formula' && col.type !== 'rollup') continue;
          if (m && !checked && this.rowsOf(db).length) m.note = "Notion didn't send its results, so this couldn't be checked against Notion";
          else if (m && checked) m.note = `matches Notion's results on all ${checked} row${checked === 1 ? '' : 's'}`;
        }
      }
      if (!changed) break;
    }
    for (const db of dbs) {
      const skipped = this.skipped.get(db.id) ?? [];
      this.progress.columns.push({
        database: db.title || 'Untitled',
        columns: [
          ...db.schema!.map((c) => {
            const m = this.meta.get(c);
            return { name: c.name, notion: m?.notionType ?? 'title', type: c.type, ...(m?.note ? { note: m.note } : {}) };
          }),
          ...skipped.map((name) => ({ name, notion: 'button', type: 'text' as ColumnType, note: "Buttons hold no data and Notion's API doesn't share what they do, so this column was left out" })),
        ],
      });
    }
  }

  private note(col: Column, warning: string) {
    const m = this.meta.get(col);
    if (m) m.note = warning;
    this.warn(warning);
  }

  /** A formula or rollup that can't work here keeps Notion's results as plain values. */
  private fallback(db: Node, col: Column, why: string) {
    const kinds = new Set<string>();
    for (const row of this.rowsOf(db)) {
      const nv = row.notion?.[col.id];
      if (nv && nv[nv.type] != null && !(nv.type === 'array' && !nv.array.length)) kinds.add(nv.type);
    }
    const only = kinds.size === 1 ? [...kinds][0] : null;
    const type: ColumnType = only === 'number' ? 'number' : only === 'boolean' ? 'checkbox' : only === 'date' ? 'date' : 'text';
    const what = col.type === 'formula' ? 'Formula' : 'Rollup';
    for (const row of this.rowsOf(db)) {
      const nv = row.notion?.[col.id];
      if (!row.props) row.props = {};
      row.props[col.id] =
        type === 'number' ? nv?.number ?? null : type === 'checkbox' ? !!nv?.boolean : type === 'date' ? dateValue(nv?.date) : computedText(nv);
    }
    const expr = col.formula;
    col.type = type;
    delete col.formula;
    delete col.rollup;
    delete col.format;
    this.note(col, `${what} "${col.name}" in "${db.title}" was imported as Notion's results (${type === 'checkbox' ? 'checkboxes' : type === 'text' ? 'text' : type + 's'}), because ${why}.${expr ? ` Notion's formula was: ${expr}` : ''}`);
  }

  private write() {
    this.finishDatabases();
    // Mentions of pages that weren't imported become links back to Notion.
    const fixMentions = (c: unknown): unknown => {
      if (Array.isArray(c)) return c.map(fixMentions);
      if (!c || typeof c !== 'object') return c;
      const o = c as Any;
      if (o.type === 'mention' && !this.created.has(o.props?.pageId)) {
        const nid = [...this.ids].find(([, v]) => v === o.props.pageId)?.[0] ?? '';
        return { type: 'link', href: `https://www.notion.so/${nid}`, content: [{ type: 'text', text: o.props.title || 'Notion page', styles: {} }] };
      }
      if (o.type === 'tableContent') o.rows = o.rows.map((r: Any) => ({ ...r, cells: r.cells.map((cell: Any) => ({ ...cell, content: fixMentions(cell.content) })) }));
      else if (Array.isArray(o.content)) o.content = fixMentions(o.content);
      return o;
    };
    const walk = (bs: Block[]) => bs.forEach((b) => { b.content = fixMentions(b.content) as never; if (b.children?.length) walk(b.children); });
    const titleOf = new Map(this.nodes.map((n) => [n.id, n.title]));
    const fillTitles = (bs: Block[]) =>
      bs.forEach((b) => {
        if (Array.isArray(b.content)) for (const x of b.content as Any[]) if (x?.type === 'mention' && !x.props.title) x.props.title = titleOf.get(x.props.pageId) ?? '';
        if (b.children?.length) fillTitles(b.children);
      });

    this.store.db.transaction(() => {
      for (const n of this.nodes) {
        walk(n.content);
        fillTitles(n.content);
        const parentId = n.id === this.progress.rootId || n.kind === 'synced' ? null : n.parentId && this.created.has(n.parentId) ? n.parentId : this.progress.rootId;
        this.store.create({
          id: n.id, parentId, kind: n.kind, title: n.title, icon: n.icon, cover: n.cover ?? null, content: n.content, props: n.props ?? null, schema: n.schema ?? null,
          source: 'import', sourceRef: 'notion-api', createdAt: n.createdAt, updatedAt: n.updatedAt,
          keepIds: true, createdBy: n.createdBy ?? null, editedBy: n.editedBy ?? n.createdBy ?? null,
        });
        if (n.views?.length && (n.views.length > 1 || n.views[0].id !== 'table')) this.store.setViews(n.id, n.views);
      }
      this.writeComments();
    })();
    const inTree = new Set((this.store.tree() as { id: string }[]).map((p) => p.id));
    this.progress.openId = this.progress.rootId ?? this.nodes.find((n) => n.kind !== 'synced' && !(n.parentId && this.created.has(n.parentId)) && inTree.has(n.id))?.id ?? null;
  }

  /** Notion's discussions become threads on the page's Discussion, each comment with its author and time. */
  private writeComments() {
    const db = this.store.db;
    if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'comment_threads'`).get()) return;
    const thread = db.prepare('INSERT INTO comment_threads (id, page_id, block_id, quote, created_by, created_at) VALUES (?, ?, NULL, NULL, ?, ?)');
    const comment = db.prepare('INSERT INTO comments (id, thread_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)');
    for (const n of this.nodes) {
      if (!n.comments?.length) continue;
      const threads = new Map<string, string>();
      for (const c of n.comments) {
        let tid = threads.get(c.discussion);
        if (!tid) {
          tid = crypto.randomUUID();
          threads.set(c.discussion, tid);
          thread.run(tid, n.id, c.authorId, c.at);
        }
        comment.run(crypto.randomUUID(), tid, c.authorId, c.body, c.at);
        this.progress.comments = (this.progress.comments ?? 0) + 1;
      }
    }
  }
}

// Notion's number formats that exist here (developers.notion.com/reference/property-object, "Number").
const NUMBER_FORMATS: Record<string, NumberFormat | undefined> = {
  number: 'number', number_with_commas: 'comma', percent: 'percent', dollar: 'dollar', euro: 'euro', pound: 'pound', yen: 'yen',
};

// Notion's rollup functions (the SDK's RollupFunction type) -> ours. count_per_group and
// percent_per_group have no equivalent here.
const ROLLUP_FNS: Record<string, RollupFn | undefined> = {
  show_original: 'show_original', show_unique: 'show_unique', count: 'count', count_values: 'count_values', unique: 'count_unique',
  empty: 'count_empty', not_empty: 'count_not_empty', percent_empty: 'percent_empty', percent_not_empty: 'percent_not_empty',
  sum: 'sum', average: 'average', median: 'median', min: 'min', max: 'max', range: 'range', earliest_date: 'earliest', latest_date: 'latest',
  date_range: 'date_range', checked: 'checked', unchecked: 'unchecked', percent_checked: 'percent_checked', percent_unchecked: 'percent_unchecked',
};

/**
 * Status groups. Notion's status property has groups, each listing its option ids; a new status
 * property gets the groups To-do, In progress and Complete (developers.notion.com/reference/property-object).
 * Groups are matched by those names, then by position.
 */
function statusGroups(c: Any): Record<string, StatusGroup> {
  const out: Record<string, StatusGroup> = {};
  const nameOf = new Map<string, string>((c.options ?? []).map((o: Any) => [o.id, o.name]));
  (c.groups ?? []).forEach((g: Any, i: number) => {
    const n = String(g.name ?? '').toLowerCase().replace(/[^a-z]/g, '');
    const group: StatusGroup = n === 'todo' ? 'todo' : n === 'inprogress' ? 'doing' : n === 'complete' || n === 'done' ? 'done' : i === 0 ? 'todo' : i === 1 ? 'doing' : 'done';
    for (const id of g.option_ids ?? []) if (nameOf.has(id)) out[nameOf.get(id)!] = group;
  });
  for (const name of nameOf.values()) out[name] ??= 'todo';
  return out;
}

/** Notion's created_time / last_edited_time of a page or database, kept on the imported page. */
function times(o: Any): { createdAt?: number; updatedAt?: number } {
  const c = Date.parse(o?.created_time ?? '');
  const u = Date.parse(o?.last_edited_time ?? '');
  return { ...(Number.isFinite(c) ? { createdAt: c } : {}), ...(Number.isFinite(u) ? { updatedAt: u } : {}) };
}

/** A Notion date ({start, end}) as stored here: "start" or "start/end". */
function dateValue(d: Any): string | null {
  const start = shortDate(d?.start);
  if (!start) return null;
  const end = shortDate(d?.end);
  return end ? `${start}/${end}` : start;
}

/** A formula or rollup result from Notion as text. */
function computedText(r: Any): string | null {
  if (!r) return null;
  switch (r.type) {
    case 'number':
      return r.number == null ? null : String(r.number);
    case 'string':
      return r.string || null;
    case 'boolean':
      return r.boolean == null ? null : r.boolean ? 'Yes' : 'No';
    case 'date': {
      const d = dateValue(r.date);
      return d ? d.replace('/', ' → ') : null;
    }
    case 'array':
      return arrayItems(r.array).join(', ') || null;
    default:
      return null; // unsupported, incomplete
  }
}

function arrayItems(a: Any[] | undefined): string[] {
  return (a ?? []).map((x: Any) => (x?.type === 'date' ? dateValue(x.date) ?? '' : x?.type === 'formula' ? computedText(x.formula) ?? '' : simpleText(x))).filter(Boolean);
}

const sameId = (a: string | undefined, b: string | undefined) => {
  if (!a || !b) return false;
  const d = (x: string) => {
    try {
      return decodeURIComponent(x);
    } catch {
      return x;
    }
  };
  return a === b || d(a) === d(b);
};

/** Names used as prop("Name") in a formula (not prop() on a linked page). */
function propNames(n: FNode, out: string[] = []): string[] {
  switch (n.t) {
    case 'call':
      if (n.name === 'prop' && n.args.length === 1 && n.args[0].t === 'str') out.push(n.args[0].v);
      n.args.forEach((a) => propNames(a, out));
      break;
    case 'list':
      n.items.forEach((a) => propNames(a, out));
      break;
    case 'un':
      propNames(n.a, out);
      break;
    case 'bin':
      propNames(n.a, out);
      propNames(n.b, out);
      break;
    case 'cond':
      propNames(n.c, out);
      propNames(n.a, out);
      propNames(n.b, out);
      break;
  }
  return out;
}

function shown(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return v.map((x) => shown(x)).join(', ');
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  return String(v);
}

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Does our computed value match Notion's result? null when Notion gave nothing to compare. */
function sameResult(nv: Any, ours: unknown): boolean | null {
  if (!nv || !nv.type) return null;
  const empty = ours === null || ours === undefined || ours === '' || (Array.isArray(ours) && !ours.length);
  switch (nv.type) {
    case 'number': {
      if (nv.number == null) return empty;
      const n = typeof ours === 'number' ? ours : typeof ours === 'string' && ours.trim() ? Number(ours) : NaN;
      return Number.isFinite(n) && Math.abs(n - nv.number) <= 1e-9 * Math.max(1, Math.abs(nv.number));
    }
    case 'boolean':
      return (nv.boolean === true) === (ours === true);
    case 'string':
      return squash(nv.string ?? '') === squash(shown(ours));
    case 'date': {
      const want = dateValue(nv.date);
      if (!want) return empty;
      if (typeof ours !== 'string') return false;
      if (ours === want) return true;
      // one side without a time of day: compare the days
      const day = (s: string) => s.split('/').map((x) => x.slice(0, 10)).join('/');
      return (!want.includes('T') || !ours.includes('T')) && day(want) === day(ours);
    }
    case 'array': {
      const a = arrayItems(nv.array).map(squash).sort();
      const b = (Array.isArray(ours) ? ours : empty ? [] : [ours]).map((x) => squash(shown(x))).filter(Boolean).sort();
      return a.length === b.length && a.every((x, i) => x === b[i]);
    }
    default:
      return null; // unsupported / incomplete: Notion didn't compute it for the API
  }
}

function iconOf(icon: Any): string | null {
  if (!icon) return null;
  if (icon.type === 'emoji') return icon.emoji ?? null;
  return null; // picture icons aren't shown yet
}

function simpleText(v: Any): string {
  if (v == null) return '';
  if (typeof v !== 'object') return String(v);
  const x = v[v.type];
  if (v.type === 'title' || v.type === 'rich_text') return plain(x);
  if (x == null) return '';
  if (typeof x !== 'object') return String(x);
  if (Array.isArray(x)) return x.map((y) => y?.name ?? y?.plain_text ?? '').join(', ');
  return x.name ?? x.start ?? '';
}

export function explain(e: unknown): string {
  if (APIResponseError.isAPIResponseError(e)) {
    if (e.code === 'unauthorized') return 'Notion did not accept that API token. Copy it again from your connection’s Configuration tab in Notion’s developer portal.';
    if (e.code === 'restricted_resource' || e.code === 'object_not_found') return 'that page is not shared with your integration';
    if (e.code === 'rate_limited') return 'Notion asked us to slow down and kept refusing; try again in a few minutes';
    return `Notion said: ${e.message}`;
  }
  const m = (e as Error)?.message ?? String(e);
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT/i.test(m)) return 'This server could not reach api.notion.com. Check its internet connection.';
  return m;
}
