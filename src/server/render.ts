// Turns the workspace into plain files: Markdown for pages, CSV for databases.
// Used by the live Markdown mirror and by "Export everything".
import path from 'node:path';
import type { Store, PageRow, Column, PropValue } from './store.js';
import { Computer, cellText, asList, isUserRef, isPersonCol, verificationText, USER_PREFIX } from '../shared/dbcore.js';
import { blocksToMarkdown, rewriteUrls, mentionsToLinks, currentPersonNames, type Block } from './convert.js';
import { MD_COLUMNS, MD_ROWS } from '../shared/dbblock.js';

export function safeName(title: string): string {
  let s = (title || 'Untitled')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '');
  if (!s) s = 'Untitled';
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s)) s = '_' + s;
  return s.slice(0, 100);
}

/** Maps every live page to a relative path without extension, e.g. "Projects/Q1 plan". */
/** Synced blocks replaced by their content (as it is now), so exports read like the page looks. */
export function expandSynced(store: Store, blocks: Block[], depth = 0): Block[] {
  const out: Block[] = [];
  for (const b of blocks) {
    if (b.type === 'synced') {
      const id = String((b.props as { sourceId?: string })?.sourceId ?? '');
      const r = id ? store.row(id) : undefined;
      if (r && !r.deleted_at && depth < 3) out.push(...expandSynced(store, structuredClone(store.get(id).content) as Block[], depth + 1));
      continue;
    }
    if (Array.isArray(b.children) && b.children.length) b.children = expandSynced(store, b.children as Block[], depth);
    out.push(b);
  }
  return out;
}

// Templates and synced blocks' own pages go in their own folders, out of the way of your pages.
const SPECIAL_DIR: Record<string, string> = { template: '_templates', synced: '_synced' };

export function layout(store: Store): Map<string, string> {
  const rows = store.db
    .prepare('SELECT id, parent_id, title, position, created_at, kind, template FROM pages WHERE deleted_at IS NULL ORDER BY position, created_at')
    .all() as (PageRow & { template: number })[];
  const byParent = new Map<string | null, PageRow[]>();
  for (const r of rows) {
    const special = !r.parent_id && (r.template ? 'template' : r.kind === 'synced' ? 'synced' : null);
    // A database's templates go in a _templates folder inside the database's folder, apart from its rows.
    const k = special ? `@${special}` : r.template && r.parent_id ? `@tpl:${r.parent_id}` : r.parent_id ?? null;
    if (!byParent.has(k)) byParent.set(k, []);
    byParent.get(k)!.push(r);
  }
  const out = new Map<string, string>();
  const walk = (parent: string | null, prefix: string) => {
    const used = new Set<string>();
    for (const r of byParent.get(parent) ?? []) {
      let name = safeName(r.title);
      let n = 2;
      while (used.has(name.toLowerCase()) || ['_files', '_templates', '_synced'].includes(name.toLowerCase())) name = `${safeName(r.title)} (${n++})`;
      used.add(name.toLowerCase());
      const p = prefix ? `${prefix}/${name}` : name;
      out.set(r.id, p);
      walk(r.id, p);
      if (byParent.has(`@tpl:${r.id}`)) walk(`@tpl:${r.id}`, `${p}/_templates`);
    }
  };
  walk(null, '');
  for (const sp of Object.keys(SPECIAL_DIR)) walk(`@${sp}`, SPECIAL_DIR[sp]);
  return out;
}

function yamlStr(v: string) {
  return JSON.stringify(v);
}

export function propToText(v: PropValue | undefined): string {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return v.map((x) => (typeof x === 'string' ? x : x.name)).join(', ');
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  return String(v);
}

/** Text for one database value: relations show linked titles, computed columns show their result. */
export function colText(store: Store, col: Column, v: unknown, comp?: Computer): string {
  if (col.type === 'relation' && Array.isArray(v)) return v.map((id) => store.row(id as string)?.title ?? '').filter(Boolean).join(', ');
  if (col.type === 'files' && Array.isArray(v)) return v.map((f: any) => (typeof f === 'string' ? f : f.url?.startsWith('/files/') ? f.name : `${f.name} (${f.url})`)).join(', ');
  if (isPersonCol(col)) return cellText(col, comp ? comp.display(col, v) : personNames(store, v));
  if (col.type === 'verification') {
    const people = comp ? null : store.peopleNames();
    return verificationText(v, (x) => (comp ? comp.personName(x) : isUserRef(x) ? people!.get(x.slice(USER_PREFIX.length)) ?? 'Removed person' : x), new Date());
  }
  return cellText(col, v);
}

/** Person values as names, without a Computer at hand. */
function personNames(store: Store, v: unknown): string[] {
  const people = store.peopleNames();
  return asList(v).map((x) => (isUserRef(x) ? people.get(x.slice(USER_PREFIX.length)) ?? 'Removed person' : x));
}

function csvCell(s: string) {
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/** The engine with every database a database's relations reach. */
// While the mirror writes many files in one go, each database's values are worked out once
// instead of once per row page (per page made a 10,000-row database take minutes to mirror).
// Any change to the notes empties the cache, so nothing is ever written from stale values.
const scopes = new WeakMap<Store, Map<string, Computer>>();

export function computerFor(store: Store, dbId: string): Computer {
  const cache = scopes.get(store);
  if (!cache) return new Computer(store.dbBundle(dbId), undefined, store.peopleNames());
  let comp = cache.get(dbId);
  if (!comp) cache.set(dbId, (comp = new Computer(store.dbBundle(dbId), undefined, store.peopleNames())));
  return comp;
}

export async function withComputerCache<T>(store: Store, fn: () => Promise<T>): Promise<T> {
  const cache = new Map<string, Computer>();
  const clear = () => cache.clear();
  scopes.set(store, cache);
  store.on('changed', clear);
  try {
    return await fn();
  } finally {
    store.off('changed', clear);
    if (scopes.get(store) === cache) scopes.delete(store);
  }
}

export function databaseCsv(store: Store, dbId: string): string {
  const { page, rows } = store.database(dbId);
  const cols = page.schema as Column[];
  const comp = computerFor(store, dbId);
  const lines = [cols.map((c) => csvCell(c.name)).join(',')];
  for (const r of rows) {
    lines.push(cols.map((c) => csvCell(c.type === 'title' ? r.title : colText(store, c, comp.value(r.id, c), comp))).join(','));
  }
  return '\ufeff' + lines.join('\r\n') + '\r\n';
}

/** Databases shown in a page through inline database / linked view blocks (for the mirror's change check). */
export function embeddedDatabases(blocks: Block[], out = new Set<string>()): Set<string> {
  for (const b of blocks) {
    if (b.type === 'database' && typeof b.props?.dbId === 'string' && b.props.dbId) out.add(b.props.dbId);
    if (b.children?.length) embeddedDatabases(b.children, out);
  }
  return out;
}

const txt = (text: string) => ({ type: 'text', text, styles: {} });
const oneLine = (s: string) => s.replace(/\s*[\r\n]+\s*/g, ' ');

/**
 * Inline database / linked view blocks, for the Markdown copy: each becomes a link to the database's
 * CSV (relative to the page, titled with the database title) followed by a table of its rows
 * (title + up to MD_COLUMNS columns, values as the engine computes them). A database in the trash
 * or gone becomes a plain line saying so.
 */
export function inlineDatabases(store: Store, blocks: Block[], paths: Map<string, string>, fromDir: string): void {
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.children?.length) inlineDatabases(store, b.children, paths, fromDir);
    if (b.type !== 'database') continue;
    const dbId = String(b.props?.dbId ?? '');
    const row = dbId ? store.row(dbId) : undefined;
    const children = b.children ?? [];
    if (!row || row.deleted_at || row.kind !== 'database' || !paths.has(dbId)) {
      const what = row ? `Database “${row.title || 'Untitled'}” is in the trash.` : 'This database no longer exists.';
      blocks[i] = { type: 'paragraph', props: {}, content: [{ ...txt(what), styles: { italic: true } }], children };
      continue;
    }
    const { page, rows } = store.database(dbId);
    const allCols = (page.schema ?? []) as Column[];
    const title = allCols.find((c) => c.type === 'title');
    const cols = allCols.filter((c) => c.type !== 'title').slice(0, MD_COLUMNS);
    const comp = computerFor(store, dbId);
    const href = encodeURI(path.posix.relative(fromDir, paths.get(dbId)! + '.csv'));
    const link: Block = {
      type: 'paragraph',
      props: {},
      content: [{ type: 'link', href, content: [txt(page.title || 'Untitled')] }],
      children,
    };
    const shown = rows.slice(0, MD_ROWS);
    const cell = (s: string) => [txt(oneLine(s))];
    const table: Block = {
      type: 'table',
      props: {},
      content: {
        type: 'tableContent',
        headerRows: 1,
        columnWidths: [undefined, ...cols.map(() => undefined)],
        rows: [
          { cells: [cell(title?.name || 'Name'), ...cols.map((c) => cell(c.name))] },
          ...shown.map((r) => ({ cells: [cell(r.title || 'Untitled'), ...cols.map((c) => cell(colText(store, c, comp.value(r.id, c), comp)))] })),
        ],
      },
      children: [],
    };
    const more: Block[] = rows.length > shown.length
      ? [{ type: 'paragraph', props: {}, content: [txt(`${rows.length - shown.length} more rows in the CSV.`)], children: [] }]
      : [];
    blocks.splice(i, 1, link, table, ...more);
    i += 1 + more.length;
  }
}

/**
 * Render one page to Markdown with YAML front matter.
 * fileHref maps a file id to a path relative to this page's folder.
 */
export async function pageMarkdown(
  store: Store,
  id: string,
  paths: Map<string, string>,
  fileHref: (fileId: string, name: string, fromDir: string) => string,
): Promise<string> {
  const page = store.get(id);
  const myPath = paths.get(id)!;
  const fromDir = path.posix.dirname(myPath);
  const content = expandSynced(store, structuredClone(page.content) as Block[]);
  inlineDatabases(store, content, paths, fromDir);
  mentionsToLinks(content, (pid) => {
    const r = store.row(pid);
    return r && !r.deleted_at ? r.title : undefined;
  });
  currentPersonNames(content, (uid) => (store.db.prepare('SELECT name FROM users WHERE id = ?').get(uid) as { name: string } | undefined)?.name);
  rewriteUrls(content, (url) => {
    const pm = url.match(/^\/p\/([0-9a-f-]{36})/);
    if (pm) {
      const target = paths.get(pm[1]);
      if (target) return encodeURI(path.posix.relative(fromDir, target + '.md'));
      return undefined;
    }
    const fm = url.match(/^\/files\/([0-9a-f-]{36})\/(.*)$/);
    if (fm) return fileHref(fm[1], decodeURIComponent(fm[2]), fromDir);
    return undefined;
  });
  const fm: string[] = ['---', `id: ${page.id}`, `title: ${yamlStr(page.title)}`];
  fm.push(`created: ${new Date(page.created_at).toISOString()}`, `updated: ${new Date(page.updated_at).toISOString()}`);
  if (page.icon) fm.push(`icon: ${yamlStr(page.icon)}`);
  if (page.source_ref) fm.push(`source: ${yamlStr(page.source_ref)}`);
  const parent = page.parent_id ? store.row(page.parent_id) : undefined;
  if (parent?.kind === 'database' && page.props) {
    const cols = (JSON.parse(parent.schema || '[]') as Column[]).filter((c) => c.type !== 'title');
    if (cols.length) {
      const comp = computerFor(store, parent.id);
      fm.push('properties:');
      for (const c of cols) fm.push(`  ${yamlStr(c.name)}: ${yamlStr(colText(store, c, comp.value(page.id, c), comp))}`);
    }
  }
  fm.push('---', '');
  const body = await blocksToMarkdown(content);
  return fm.join('\n') + `# ${page.title || 'Untitled'}\n\n` + body.trimEnd() + '\n';
}
