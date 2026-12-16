// What other apps can do with your notes. Shared by the REST API (v1.ts) and the MCP server (mcp.ts),
// so both follow the same rules:
//  - every change goes through Store.save/create, so the earlier state is always a version in History;
//  - live-edited words are written to storage before any read or change (flush);
//  - open editors get changes in place (refresh), so nobody's typing is lost.
import { Store, NotFound, BadRequest, type Column, type ColumnType, type PageRow, type PropValue } from '../store.js';
import { markdownToBlocks, blocksToMarkdown, mentionsToLinks, type Block } from '../convert.js';
import type { Caller } from './tokens.js';
import { Computer, isComputed, asList, isUserRef, uniqueIdText, verificationText, verificationState, isPlace, isVerification, USER_PREFIX } from '../../shared/dbcore.js';

export { NotFound, BadRequest };
export class Forbidden extends Error {}

/** Page access for the person a token or app sign-in belongs to (from Access; absent = everything). */
export type NotesAccess = {
  role: (userId: string, pageId: string) => 'view' | 'comment' | 'edit' | 'full' | null;
  /** A new top-level page: which workspace, and kept private to its maker. */
  pickWorkspace: (userId: string) => string;
  placeNewPage: (pageId: string, userId: string, section: 'workspace' | 'private') => void;
  /** With accounts on, who can see a top-level page is chosen in the app, so the API won't move pages there. */
  accountsOn: () => boolean;
  /** Like role, but without "anyone with the link" shares: what search and lists may show. */
  listed?: (userId: string, pageId: string) => 'view' | 'comment' | 'edit' | 'full' | null;
};

export type NotesDeps = {
  store: Store;
  refresh: (pageId: string) => unknown;
  flush?: (pageId: string) => unknown;
  access?: NotesAccess;
};
const CAN_EDIT = new Set(['edit', 'full']);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_LIMIT = 100;
const COLUMN_TYPES: ColumnType[] = ['text', 'number', 'checkbox', 'date', 'select', 'multi_select', 'url', 'relation', 'verification', 'place'];

export type ContentInput = { markdown?: unknown; blocks?: unknown };

export class Notes {
  constructor(private deps: NotesDeps, private base: string, private caller: Caller) {}

  private get store() {
    return this.deps.store;
  }

  url(id: string) {
    return `${this.base}/p/${id}`;
  }

  requireWrite() {
    if (!this.caller.scopes.includes('write')) throw new Forbidden('This connection may only read your notes. Connect it again and allow changes.');
  }

  /** Can the person behind this token open (or change) the page? Pages they can't open don't exist for them. */
  private can(id: string, need: 'view' | 'edit' = 'view') {
    const a = this.deps.access;
    if (!a) return true;
    const role = a.role(this.caller.userId, id);
    return need === 'view' ? !!role : !!role && CAN_EDIT.has(role);
  }

  /** May this page show up when the person searches or lists? (Opening it by id may still work through a link share.) */
  private canList(id: string) {
    const a = this.deps.access;
    if (!a) return true;
    return !!(a.listed ? a.listed(this.caller.userId, id) : a.role(this.caller.userId, id));
  }

  /** A live (not trashed, not a template) page the caller may open, or NotFound. need 'edit': or Forbidden. */
  private live(id: unknown, need: 'view' | 'edit' = 'view'): PageRow {
    if (typeof id !== 'string' || !UUID.test(id)) throw new NotFound('Page not found');
    const r = this.store.row(id);
    if (!r || r.deleted_at || (r as PageRow & { template?: number }).template || !this.can(r.id)) throw new NotFound('Page not found');
    if (need === 'edit' && !this.can(r.id, 'edit')) throw new Forbidden('You can read this page but not change it.');
    return r;
  }

  private async fresh(id: string) {
    await this.deps.flush?.(id);
    return this.store.get(id);
  }

  private path(r: PageRow) {
    const out: { id: string; title: string }[] = [];
    let cur = r.parent_id;
    for (let i = 0; cur && i < 50; i++) {
      const p = this.store.row(cur);
      if (!p || !this.can(p.id)) break;
      out.unshift({ id: p.id, title: p.title || 'Untitled' });
      cur = p.parent_id;
    }
    return out;
  }

  private summary(r: PageRow) {
    const parent = r.parent_id ? this.store.row(r.parent_id) : undefined;
    return {
      id: r.id,
      title: r.title || 'Untitled',
      kind: r.kind,
      is_database_row: parent?.kind === 'database',
      icon: r.icon,
      parent_id: r.parent_id,
      url: this.url(r.id),
      updated_at: new Date(r.updated_at).toISOString(),
    };
  }

  me() {
    return { name: this.caller.name, kind: this.caller.kind === 'personal' ? 'token' : 'app', scopes: this.caller.scopes, server: this.base };
  }

  // ---------- reading ----------

  search(q: unknown, limit?: unknown) {
    if (typeof q !== 'string' || !q.trim()) throw new BadRequest('Give some words to search for');
    const n = clampLimit(limit, 20);
    const hits = this.store.search(q, this.deps.access ? n * 10 : n * 2) as { id: string; title: string; kind: string; snippet: string }[];
    return hits
      .filter((h) => {
        try {
          this.live(h.id);
          return this.canList(h.id);
        } catch {
          return false;
        }
      })
      .slice(0, n)
      .map((h) => ({ id: h.id, title: h.title || 'Untitled', kind: h.kind, url: this.url(h.id), snippet: (h.snippet ?? '').replace(/\[\[|\]\]/g, '') }));
  }

  list(parentId: unknown, limit?: unknown, offset?: unknown) {
    const pid = parentId === undefined || parentId === null || parentId === '' ? null : this.live(parentId).id;
    const all = this.store.children(pid).filter((r) => !(r as PageRow & { template?: number }).template && this.canList(r.id));
    const n = clampLimit(limit, 50);
    const from = Math.max(0, Number(offset) || 0);
    const pages = all.slice(from, from + n).map((r) => this.summary(r));
    return { pages, total: all.length, next_offset: from + n < all.length ? from + n : null };
  }

  async get(id: unknown, opts: { blocks?: boolean; rowLimit?: number } = {}) {
    const r = this.live(id);
    const page = await this.fresh(r.id);
    const content = structuredClone(page.content) as Block[];
    mentionsToLinks(content, (pid) => this.store.row(pid)?.title);
    absolutize(content, this.base);
    const out: Record<string, unknown> = {
      ...this.summary(r),
      path: this.path(r),
      created_at: new Date(page.created_at).toISOString(),
      version: page.head_rev,
      markdown: await blocksToMarkdown(content),
    };
    const parent = r.parent_id ? this.store.row(r.parent_id) : undefined;
    if (parent?.kind === 'database') {
      const cols: Column[] = parent.schema ? JSON.parse(parent.schema) : [];
      out.database_id = parent.id;
      out.values = this.values(cols, page.props ?? {}, page.title, page.id, cols.some(isComputed) ? new Computer(this.store.dbBundle(parent.id), undefined, this.store.peopleNames()) : undefined);
    }
    if (page.kind === 'database') Object.assign(out, this.databaseInfo(r), { rows: this.query(r.id, { limit: opts.rowLimit ?? 25 }).rows });
    else out.children = this.store.children(r.id).filter((c) => !(c as PageRow & { template?: number }).template && this.canList(c.id)).slice(0, 200).map((c) => ({ id: c.id, title: c.title || 'Untitled', kind: c.kind }));
    if (opts.blocks) out.blocks = page.content;
    return out;
  }

  history(id: unknown) {
    const r = this.live(id);
    return (this.store.history(r.id) as { id: number; rev_no: number; title: string; source: string; created_at: number; updated_at: number }[]).map((h) => ({
      version_id: h.id,
      title: h.title,
      kind: h.source,
      saved_at: new Date(h.updated_at).toISOString(),
      current: h.rev_no === r.head_rev,
    }));
  }

  // ---------- changing pages ----------

  private async toBlocks(input: ContentInput): Promise<Block[] | undefined> {
    if (input.blocks !== undefined) {
      if (!Array.isArray(input.blocks) || !input.blocks.every((b) => b && typeof b === 'object' && typeof (b as Block).type === 'string')) {
        throw new BadRequest('blocks must be a list of blocks, each with a type');
      }
      if (JSON.stringify(input.blocks).length > 5_000_000) throw new BadRequest('That is too much content for one request');
      return input.blocks as Block[];
    }
    if (input.markdown !== undefined) {
      if (typeof input.markdown !== 'string') throw new BadRequest('markdown must be text');
      if (input.markdown.length > 2_000_000) throw new BadRequest('That is too much text for one request');
      const blocks = input.markdown.trim() ? await markdownToBlocks(input.markdown) : [];
      linksToMentions(blocks, this.base, (pid) => this.store.row(pid));
      return blocks;
    }
    return undefined;
  }

  /** Who made a new page, and (top level) in which workspace. */
  private owner(parentId: string | null) {
    const a = this.deps.access;
    if (!a) return {};
    return { createdBy: this.caller.userId, ...(parentId ? { workspaceId: this.store.row(parentId)!.workspace_id } : { workspaceId: a.pickWorkspace(this.caller.userId) }) };
  }

  private clientId() {
    // Changes from one app within 10 minutes fold into one version, like edits from one device.
    // The state before the app's first change always stays in History.
    return `app:${this.caller.grantId ?? this.caller.tokenId}`;
  }

  async create(b: { title?: unknown; parent_id?: unknown; icon?: unknown } & ContentInput) {
    this.requireWrite();
    const parentId = b.parent_id === undefined || b.parent_id === null || b.parent_id === '' ? null : this.live(b.parent_id, 'edit').id;
    if (parentId && this.store.row(parentId)!.kind === 'database') throw new BadRequest('To add a row to a database, use create row');
    const content = (await this.toBlocks(b)) ?? [];
    const page = this.store.create({ parentId, title: text(b.title, 'title', 2000) ?? '', icon: icon(b.icon), content, source: 'create', ...this.owner(parentId) });
    if (!parentId) this.deps.access?.placeNewPage(page.id, this.caller.userId, 'private');
    return this.get(page.id);
  }

  /**
   * Change a page. mode 'replace' (default) swaps the body, 'append' adds to the end.
   * With version (the page's current version number) a stale change is kept in History as a conflict
   * instead of being applied.
   */
  async update(id: unknown, b: { title?: unknown; icon?: unknown; mode?: unknown; version?: unknown; values?: unknown } & ContentInput) {
    this.requireWrite();
    const r = this.live(id, 'edit');
    const cur = await this.fresh(r.id);
    let content = await this.toBlocks(b);
    if (content && b.mode === 'append') content = [...cur.content, ...content];
    else if (b.mode !== undefined && b.mode !== 'replace' && b.mode !== 'append') throw new BadRequest('mode is replace or append');
    let title = text(b.title, 'title', 2000);
    let props: Record<string, PropValue> | undefined;
    if (b.values !== undefined) {
      const parent = r.parent_id ? this.store.row(r.parent_id) : undefined;
      if (parent?.kind !== 'database') throw new BadRequest('Only database rows have values');
      const set = this.parseValues(parent, b.values);
      if (set.title !== undefined) title = set.title;
      props = { ...(cur.props ?? {}), ...set.props };
    }
    if (title === undefined && content === undefined && props === undefined && b.icon === undefined) throw new BadRequest('Nothing to change');
    const baseRev = b.version === undefined ? cur.head_rev : Number(b.version);
    if (!Number.isInteger(baseRev)) throw new BadRequest('version must be a whole number');
    const res = this.store.save(r.id, {
      baseRev,
      ...(title !== undefined ? { title } : {}),
      ...(content !== undefined ? { content } : {}),
      ...(props !== undefined ? { props } : {}),
      ...(b.icon !== undefined ? { icon: icon(b.icon) } : {}),
      clientId: this.clientId(),
      userId: this.caller.userId,
    });
    if (!res.ok) return { conflict: true as const, message: 'The page changed since that version. Your change was kept in its History; nothing was overwritten.', current_version: res.head };
    if (content !== undefined) await this.deps.refresh(r.id);
    return this.get(r.id);
  }

  trash(id: unknown) {
    this.requireWrite();
    const r = this.live(id, 'edit');
    this.store.trash(r.id);
    return { ok: true, message: 'Moved to Trash. It can be restored from Trash.' };
  }

  restore(id: unknown) {
    this.requireWrite();
    if (typeof id !== 'string' || !UUID.test(id) || !this.store.row(id) || !this.can(id)) throw new NotFound('Page not found');
    if (!this.can(id, 'edit')) throw new Forbidden('You can read this page but not change it.');
    this.store.restore(id);
    return this.summary(this.store.row(id)!);
  }

  move(id: unknown, parentId: unknown, before?: unknown) {
    this.requireWrite();
    const r = this.live(id, 'edit');
    const pid = parentId === undefined || parentId === null || parentId === '' ? null : this.live(parentId, 'edit').id;
    if (!pid && r.parent_id && this.deps.access?.accountsOn()) throw new BadRequest('Moving a page to the top level is done in the app, where you choose who can see it.');
    const parent = pid ? this.store.row(pid)! : undefined;
    const fromDb = r.parent_id ? this.store.row(r.parent_id)?.kind === 'database' : false;
    if ((parent?.kind === 'database') !== fromDb) throw new BadRequest('Rows stay in databases and pages stay out of them');
    this.store.move(r.id, pid, before === undefined ? undefined : { before: typeof before === 'string' ? before : null });
    return this.summary(this.store.row(r.id)!);
  }

  // ---------- databases ----------

  private db(id: unknown, need: 'view' | 'edit' = 'view'): PageRow {
    const r = this.live(id, need);
    if (r.kind !== 'database') throw new BadRequest('That page is not a database');
    return r;
  }

  private cols(r: PageRow): Column[] {
    return r.schema ? JSON.parse(r.schema) : [];
  }

  databaseInfo(r: PageRow) {
    const cols = this.cols(r);
    return {
      columns: cols.map((c) => ({
        id: c.id,
        name: c.name,
        type: c.type,
        ...(c.options ? { options: c.options } : {}),
        ...(c.type === 'relation' && c.relation ? { related_database_id: c.relation } : {}),
      })),
      row_count: this.store.children(r.id).length,
    };
  }

  database(id: unknown) {
    const r = this.db(id);
    return { ...this.summary(r), path: this.path(r), ...this.databaseInfo(r) };
  }

  /** Row values keyed by column name. */
  private values(cols: Column[], props: Record<string, PropValue>, title: string, rowId?: string, comp?: Computer) {
    const out: Record<string, unknown> = {};
    for (const c of cols) {
      if (c.type === 'title') out[c.name] = title;
      else if (c.type === 'button') continue;
      else if (c.type === 'unique_id') out[c.name] = uniqueIdText(c, props[c.id]) || null;
      else if (c.type === 'verification') {
        const names = this.store.peopleNames();
        out[c.name] = verificationText(props[c.id], (x) => (isUserRef(x) ? names.get(x.slice(USER_PREFIX.length)) ?? 'Removed person' : x), new Date()) || null;
      }
      else if (c.type === 'created_by' || c.type === 'edited_by') {
        const v = rowId && comp ? comp.display(c, comp.value(rowId, c)) : [];
        out[c.name] = Array.isArray(v) && v.length ? v : null;
      } else if (isComputed(c)) out[c.name] = rowId && comp ? comp.value(rowId, c) : null;
      else if (c.type === 'relation') {
        const ids = Array.isArray(props[c.id]) ? (props[c.id] as string[]) : [];
        out[c.name] = ids.filter((rid) => this.canList(rid)).map((rid) => ({ id: rid, title: this.store.row(rid)?.title ?? '' }));
      } else if (c.type === 'person') {
        // People with an account show by their current name; writing that name back links them again.
        const names = this.store.peopleNames();
        const list = asList(props[c.id]).map((x) => (isUserRef(x) ? names.get(x.slice(USER_PREFIX.length)) ?? 'Removed person' : x));
        out[c.name] = list.length ? list : null;
      } else out[c.name] = props[c.id] ?? null;
    }
    return out;
  }

  query(id: unknown, o: { filter?: unknown; search?: unknown; sort?: unknown; limit?: unknown; offset?: unknown } = {}) {
    const r = this.db(id);
    const cols = this.cols(r);
    let rows = this.store.children(r.id).filter((x) => this.canList(x.id)).map((x) => ({ row: x, props: (x.props ? JSON.parse(x.props) : {}) as Record<string, PropValue> }));
    if (o.filter !== undefined && o.filter !== null) {
      if (typeof o.filter !== 'object' || Array.isArray(o.filter)) throw new BadRequest('filter is an object of column name to value');
      for (const [k, want] of Object.entries(o.filter as Record<string, unknown>)) {
        const c = findCol(cols, k);
        rows = rows.filter(({ row, props }) => matches(c, c.type === 'title' ? row.title : props[c.id], want, (rid) => this.store.row(rid)?.title ?? ''));
      }
    }
    if (typeof o.search === 'string' && o.search.trim()) {
      const needle = o.search.trim().toLowerCase();
      rows = rows.filter(({ row, props }) => (row.title + ' ' + Object.values(props).map((v) => (Array.isArray(v) ? v.join(' ') : isPlace(v) ? v.address : isVerification(v) ? '' : String(v ?? ''))).join(' ')).toLowerCase().includes(needle));
    }
    if (o.sort !== undefined && o.sort !== null) {
      const s = o.sort as { column?: unknown; direction?: unknown };
      if (typeof s !== 'object' || typeof s.column !== 'string') throw new BadRequest('sort is { column, direction }');
      const c = findCol(cols, s.column);
      const dir = s.direction === 'descending' || s.direction === 'desc' ? -1 : 1;
      const key = (x: (typeof rows)[number]) => (c.type === 'title' ? x.row.title : x.props[c.id]);
      rows.sort((a, b) => dir * compare(key(a), key(b)));
    }
    const n = clampLimit(o.limit, 50);
    const from = Math.max(0, Number(o.offset) || 0);
    return {
      database_id: r.id,
      total: rows.length,
      next_offset: from + n < rows.length ? from + n : null,
      rows: (() => {
        const comp = cols.some(isComputed) ? new Computer(this.store.dbBundle(r.id), undefined, this.store.peopleNames()) : undefined;
        return rows.slice(from, from + n).map(({ row, props }) => ({ id: row.id, url: this.url(row.id), values: this.values(cols, props, row.title, row.id, comp) }));
      })(),
    };
  }

  /** Values keyed by column name or id. Unknown select options are added to the column. */
  private parseValues(dbRow: PageRow, raw: unknown) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new BadRequest('values is an object of column name to value');
    let cols = this.cols(dbRow);
    let schemaChanged = false;
    const props: Record<string, PropValue> = {};
    let title: string | undefined;
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const c = findCol(cols, k);
      const val = this.coerce(c, v);
      if (c.type === 'title') title = typeof val === 'string' ? val : '';
      else props[c.id] = val;
      if ((c.type === 'select' || c.type === 'multi_select' || c.type === 'status') && val !== null) {
        const want = (Array.isArray(val) ? val : [val]) as string[];
        const missing = want.filter((x) => !(c.options ?? []).includes(x));
        if (missing.length) {
          cols = cols.map((x) => (x.id === c.id ? { ...x, options: [...(x.options ?? []), ...missing] } : x));
          schemaChanged = true;
        }
      }
    }
    if (schemaChanged) this.store.setSchema(dbRow.id, cols);
    return { props, title };
  }

  private coerce(c: Column, v: unknown): PropValue {
    if (isComputed(c)) throw new BadRequest(`${c.name}: is computed, so it can't be set`);
    if (c.type === 'unique_id') throw new BadRequest(`${c.name}: is numbered automatically, so it can't be set`);
    if (c.type === 'button') throw new BadRequest(`${c.name}: is a button, it has no value`);
    if (v === null || v === undefined || v === '') return c.type === 'title' ? '' : c.type === 'multi_select' || c.type === 'relation' ? [] : null;
    const bad = (what: string) => new BadRequest(`${c.name}: ${what}`);
    switch (c.type) {
      case 'title':
      case 'text':
        if (typeof v !== 'string' && typeof v !== 'number') throw bad('give text');
        return String(v).slice(0, 100_000);
      case 'url': {
        if (typeof v !== 'string' || v.length > 4000) throw bad('give a link');
        return v.trim();
      }
      case 'number': {
        const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
        if (!Number.isFinite(n)) throw bad('give a number');
        return n;
      }
      case 'checkbox':
        if (typeof v === 'boolean') return v;
        if (v === 'true' || v === 'yes') return true;
        if (v === 'false' || v === 'no') return false;
        throw bad('give true or false');
      case 'date': {
        // One date, or a range "start/end".
        const ok = (d: string) => /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(d) && !Number.isNaN(Date.parse(d));
        if (typeof v !== 'string' || v.split('/').length > 2 || !v.split('/').every(ok)) throw bad('give a date like 2026-12-31 or 2026-12-31T09:30, or a range like 2026-12-01/2026-12-31');
        return v;
      }
      case 'email':
      case 'phone':
        if (typeof v !== 'string' || v.length > 400) throw bad(c.type === 'email' ? 'give an email address' : 'give a phone number');
        return v.trim();
      case 'person': {
        const arr = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : null;
        if (!arr || !arr.every((x) => typeof x === 'string' && x.length <= 200)) throw bad('give a list of names');
        return [...new Set((arr as string[]).map((x) => this.store.personRef(x.trim())).filter(Boolean))];
      }
      case 'files': {
        const arr = Array.isArray(v) ? v : [v];
        return arr.map((x) => {
          const url = typeof x === 'string' ? x : x && typeof x === 'object' ? (x as { url?: unknown }).url : undefined;
          const name = x && typeof x === 'object' && typeof (x as { name?: unknown }).name === 'string' ? (x as { name: string }).name : undefined;
          if (typeof url !== 'string' || !(/^https?:\/\/\S+$/.test(url) || /^\/files\/[0-9a-f-]{36}\/[^/]+$/.test(url))) throw bad('give file links (https:// or /files/...)');
          return { name: (name ?? decodeURIComponent(url.split('/').pop() || url)).slice(0, 300), url };
        });
      }
      case 'status':
      case 'select':
        if (typeof v !== 'string' || v.length > 200) throw bad('give one option as text');
        return v.trim();
      case 'multi_select': {
        const arr = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : null;
        if (!arr || !arr.every((x) => typeof x === 'string' && x.length <= 200)) throw bad('give a list of options');
        return [...new Set((arr as string[]).map((x) => x.trim()).filter(Boolean))];
      }
      case 'relation': {
        const arr = Array.isArray(v) ? v : [v];
        return arr.map((x) => {
          const target = typeof x === 'object' && x && 'id' in x ? (x as { id: unknown }).id : x;
          if (typeof target === 'string' && UUID.test(target)) {
            const t = this.store.row(target);
            if (t && !t.deleted_at && (!c.relation || t.parent_id === c.relation)) return target;
          }
          // Accept an exact row title from the linked database.
          if (typeof target === 'string' && c.relation) {
            const hits = this.store.children(c.relation).filter((r) => r.title.trim().toLowerCase() === target.trim().toLowerCase());
            if (hits.length === 1) return hits[0].id;
            if (hits.length > 1) throw bad(`more than one row is called "${target}"; use its id`);
          }
          throw bad(`no row "${String(target)}" in the linked database`);
        });
      }
      case 'verification': {
        // true verifies as the caller with no end; { until: "YYYY-MM-DD" } sets an end; false clears.
        if (v === false || v === 'false' || v === 'no') return null;
        const until = typeof v === 'object' && v && 'until' in v ? (v as { until: unknown }).until : null;
        if (until !== null && (typeof until !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(until))) throw bad('until must be a date like 2026-12-31');
        if (v !== true && v !== 'true' && v !== 'yes' && !(typeof v === 'object' && v)) throw bad('give true, false, or { "until": "YYYY-MM-DD" }');
        const d = new Date();
        const p2 = (n: number) => String(n).padStart(2, '0');
        return { by: USER_PREFIX + this.caller.userId, at: `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}`, until: until as string | null };
      }
      case 'place': {
        if (typeof v === 'string') return { address: v.trim() };
        if (typeof v === 'object' && v && typeof (v as { address?: unknown }).address === 'string') {
          const o = v as { address: string; lat?: unknown; lon?: unknown };
          const ok = (n: unknown, max: number) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= max;
          return { address: o.address.trim(), ...(ok(o.lat, 90) && ok(o.lon, 180) ? { lat: o.lat as number, lon: o.lon as number } : {}) };
        }
        throw bad('give an address, or { "address": "...", "lat": 0, "lon": 0 }');
      }
    }
    return null;
  }

  async createRow(dbId: unknown, b: { values?: unknown; title?: unknown; icon?: unknown } & ContentInput) {
    this.requireWrite();
    const d = this.db(dbId, 'edit');
    const set = b.values === undefined ? { props: {}, title: undefined } : this.parseValues(d, b.values);
    const content = (await this.toBlocks(b)) ?? [];
    const title = set.title ?? text(b.title, 'title', 2000) ?? '';
    const page = this.store.create({ parentId: d.id, title, props: set.props, icon: icon(b.icon), content, source: 'create' });
    return this.get(page.id);
  }

  createDatabase(b: { title?: unknown; parent_id?: unknown; columns?: unknown; icon?: unknown }) {
    this.requireWrite();
    const parentId = b.parent_id === undefined || b.parent_id === null || b.parent_id === '' ? null : this.live(b.parent_id, 'edit').id;
    if (parentId && this.store.row(parentId)!.kind === 'database') throw new BadRequest('A database can’t go inside another database');
    const schema: Column[] = [{ id: 'title', name: 'Name', type: 'title' }];
    if (b.columns !== undefined) {
      if (!Array.isArray(b.columns) || b.columns.length > 100) throw new BadRequest('columns is a list (up to 100)');
      const names = new Set(['name']);
      for (const raw of b.columns as Record<string, unknown>[]) {
        const name = text(raw?.name, 'column name', 200)?.trim();
        if (!name) throw new BadRequest('Every column needs a name');
        if (raw.type === 'title') {
          schema[0].name = name;
          continue;
        }
        if (!COLUMN_TYPES.includes(raw.type as ColumnType)) throw new BadRequest(`${name}: type is one of ${COLUMN_TYPES.join(', ')}`);
        if (names.has(name.toLowerCase())) throw new BadRequest(`Two columns are called ${name}`);
        names.add(name.toLowerCase());
        const col: Column = { id: `c${schema.length}_${Math.random().toString(36).slice(2, 8)}`, name, type: raw.type as ColumnType };
        if (col.type === 'select' || col.type === 'multi_select') {
          col.options = Array.isArray(raw.options) ? [...new Set((raw.options as unknown[]).filter((o): o is string => typeof o === 'string' && !!o.trim()).map((o) => o.trim()))] : [];
        }
        if (col.type === 'relation') {
          const target = raw.related_database_id ?? raw.relation;
          col.relation = this.db(target).id;
        }
        schema.push(col);
      }
    }
    const page = this.store.create({ parentId, kind: 'database', title: text(b.title, 'title', 2000) ?? '', schema, icon: icon(b.icon), source: 'create', ...this.owner(parentId) });
    if (!parentId) this.deps.access?.placeNewPage(page.id, this.caller.userId, 'private');
    return this.database(page.id);
  }
}

// ---------- helpers ----------

function clampLimit(v: unknown, dflt: number) {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? Math.min(n, MAX_LIMIT) : dflt;
}

function text(v: unknown, what: string, max: number): string | undefined {
  if (v === undefined) return undefined;
  if (v === null) return '';
  if (typeof v !== 'string') throw new BadRequest(`${what} must be text`);
  return v.slice(0, max);
}

function icon(v: unknown): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  if (typeof v !== 'string' || [...v].length > 12 || /[<>"'\s]/.test(v)) throw new BadRequest('An icon is one emoji');
  return v;
}

function findCol(cols: Column[], key: string): Column {
  const k = key.trim().toLowerCase();
  const c = cols.find((x) => x.id === key) ?? cols.find((x) => x.name.trim().toLowerCase() === k);
  if (!c) throw new BadRequest(`No column called "${key}". Columns: ${cols.map((x) => x.name).join(', ')}`);
  return c;
}

function compare(a: unknown, b: unknown) {
  const empty = (x: unknown) => x === null || x === undefined || x === '' || (Array.isArray(x) && !x.length);
  if (empty(a) && empty(b)) return 0;
  if (empty(a)) return 1; // empty values last
  if (empty(b)) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  if (isPlace(a) && isPlace(b)) return a.address.localeCompare(b.address, undefined, { numeric: true, sensitivity: 'base' });
  if (isVerification(a) && isVerification(b)) return (a.until ?? '9999').localeCompare(b.until ?? '9999');
  return String(Array.isArray(a) ? a.join(', ') : a).localeCompare(String(Array.isArray(b) ? b.join(', ') : b), undefined, { numeric: true, sensitivity: 'base' });
}

function matches(c: Column, have: unknown, want: unknown, titleOf: (id: string) => string) {
  if (want === null || want === '') return have === null || have === undefined || have === '' || (Array.isArray(have) && !have.length);
  const lc = (x: unknown) => String(x).trim().toLowerCase();
  switch (c.type) {
    case 'checkbox':
      return !!have === (want === true || want === 'true' || want === 'yes');
    case 'number':
      return Number(have) === Number(want);
    case 'multi_select':
      return Array.isArray(have) && (Array.isArray(want) ? want : [want]).every((w) => (have as string[]).some((h) => lc(h) === lc(w)));
    case 'relation':
      return Array.isArray(have) && (have as string[]).some((id) => id === want || lc(titleOf(id)) === lc(want));
    case 'text':
    case 'title':
    case 'url':
      return typeof have === 'string' && have.toLowerCase().includes(lc(want));
    case 'verification':
      return lc(verificationState(have, new Date()) ?? 'unverified') === lc(want);
    case 'place':
      return isPlace(have) && have.address.toLowerCase().includes(lc(want));
    default:
      return have !== undefined && have !== null && lc(have) === lc(want);
  }
}

const PAGE_LINK = /^(?:https?:\/\/[^/]+)?\/p\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i;

/** Links to this server's own pages become page mentions, so they follow renames like links made in the app. */
export function linksToMentions(blocks: Block[], base: string, rowOf: (id: string) => PageRow | undefined) {
  const fix = (c: unknown): unknown => {
    if (Array.isArray(c)) return c.map(fix);
    if (!c || typeof c !== 'object') return c;
    const o = c as Record<string, any>;
    if (o.type === 'link' && typeof o.href === 'string') {
      const sameServer = o.href.startsWith('/') || o.href.startsWith(base + '/');
      const m = sameServer ? o.href.match(PAGE_LINK) : null;
      const target = m ? rowOf(m[1].toLowerCase()) : undefined;
      if (target && !target.deleted_at) return { type: 'mention', props: { pageId: target.id, title: target.title } };
      return o;
    }
    if (o.type === 'tableContent' && Array.isArray(o.rows)) for (const r of o.rows) r.cells = r.cells.map((cell: any) => (cell?.content ? { ...cell, content: fix(cell.content) } : fix(cell)));
    else if (Array.isArray(o.content)) o.content = fix(o.content);
    return o;
  };
  const walk = (bs: Block[]) => {
    for (const b of bs) {
      b.content = fix(b.content);
      if (b.children?.length) walk(b.children);
    }
  };
  walk(blocks);
}

/** Relative /p/ and /files/ links become full addresses, so they work outside the app. */
function absolutize(blocks: Block[], base: string) {
  const fix = (u: string) => (u.startsWith('/p/') || u.startsWith('/files/') ? base + u : u);
  const inline = (c: unknown) => {
    if (Array.isArray(c)) return c.forEach(inline);
    if (!c || typeof c !== 'object') return;
    const o = c as Record<string, any>;
    if (o.type === 'link' && typeof o.href === 'string') o.href = fix(o.href);
    if (o.type === 'tableContent' && Array.isArray(o.rows)) for (const r of o.rows) for (const cell of r.cells) inline(cell?.content ?? cell);
    else if (o.content) inline(o.content);
  };
  const walk = (bs: Block[]) => {
    for (const b of bs) {
      if (b.props && typeof b.props.url === 'string') b.props.url = fix(b.props.url);
      inline(b.content);
      if (b.children?.length) walk(b.children);
    }
  };
  walk(blocks);
}
