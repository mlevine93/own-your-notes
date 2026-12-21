// The Notion Checkup: counts what's in a Notion export. Runs in the browser; nothing leaves it.
//
// How blocks are counted. Notion says "everything you see in Notion is a block", rows and pages included
// (notion.com/blog/data-model-behind-notion). An export has no block total, so:
// - HTML export: Notion writes each block's own id on its element. We count the different ids, plus the
//   few blocks it writes without one (toggle headings).
// - Markdown & CSV export: no ids, so we count what each block turns into: a paragraph, heading, list item,
//   to-do, quote, code block, picture, divider, table (and each of its rows)...
// - Both: every page, database and database row is one block.
// It is an estimate, and usually a low one: Notion's own count also includes blocks deleted since.
import { cleanPath, texts, type Entry } from './unzip-web.js';
import { parseCsv } from '../server/import/csv.js';

/** New one-person Free workspaces, made on or after November 23, 2026 (developers.notion.com/reference/workspace-block-limits). */
export const SOLO_CAP = 5000;
/** Free workspaces with two or more members (same page). */
export const TEAM_CAP = 1000;

export type Checkup = {
  format: 'html' | 'markdown' | 'mixed';
  blocks: number;
  pages: number;
  databases: number;
  rows: number;
  /** Pictures and other attachments in the export */
  files: number;
  /** Links to a page or database that isn't in the export */
  missingLinks: number;
};

const ID = /([0-9a-f]{32})(?:_all)?$/i;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const dirOf = (p: string) => p.slice(0, p.lastIndexOf('/') + 1);
const baseOf = (p: string) => p.slice(p.lastIndexOf('/') + 1);
const extOf = (p: string) => (/\.[^./]+$/.exec(p)?.[0] ?? '').toLowerCase();
const stemOf = (p: string) => baseOf(p).slice(0, baseOf(p).length - extOf(p).length);
const idOf = (p: string) => ID.exec(stemOf(p))?.[1].toLowerCase();
const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

/** Ids of every block in one HTML page, plus how many blocks were written without an id. */
export function htmlBlocks(html: string): { ids: string[]; extra: number } {
  const start = html.indexOf('<body');
  const body = start < 0 ? html : html.slice(start);
  const ids: string[] = [];
  let extra = 0;
  for (const m of body.matchAll(/<([a-z][a-z0-9]*)\b((?:\s+[^\s=>]+(?:="[^"]*")?)*)\s*\/?>/gi)) {
    const id = /\sid="([^"]*)"/.exec(m[2])?.[1];
    if (id && id.length === 36 && UUID.test(id)) ids.push(id.replace(/-/g, '').toLowerCase());
    // A toggle heading is a bare <details>; a toggle list item is <ul id><li><details>, already counted.
    else if (m[1] === 'details' && !/<li[^>]*>$/.test(body.slice(Math.max(0, m.index - 200), m.index))) extra++;
  }
  return { ids, extra };
}

/** Rows of the databases in one HTML page: ids where Notion gives them, and how many have none. */
export function htmlRows(html: string): { tables: number; rows: number; ids: string[]; plain: number } {
  const out = { tables: 0, rows: 0, ids: [] as string[], plain: 0 };
  for (const t of html.matchAll(/<table class="collection-content"[\s\S]*?<\/table>/g)) {
    out.tables++;
    for (const [tr] of t[0].matchAll(/<tr\b[\s\S]*?<\/tr>/g)) {
      if (!tr.includes('<td')) continue;
      out.rows++;
      const own = /^<tr[^>]*\sid="([^"]{36})"/.exec(tr)?.[1].replace(/-/g, '');
      const title = /class="cell-title"[^>]*>\s*<a href="([^"]+)"/.exec(tr)?.[1];
      const id = (own && ID.exec(own)?.[1]) || (title && idOf(decode(title)));
      if (id) out.ids.push(id.toLowerCase());
      else out.plain++;
    }
  }
  return out;
}

const LIST = /^(?:[-*+]|\d+[.)]|[a-z][.)])(?:\s|$)/;

/** Blocks in one Markdown page, not counting the page itself or the pages and databases inside it. */
export function markdownBlocks(md: string, opts: { row?: boolean; isChild?: (href: string) => boolean } = {}): number {
  const lines = md.replace(/^\uFEFF/, '').split(/\r?\n/);
  let i = 0;
  if (lines[0]?.startsWith('# ')) i++;
  if (opts.row) {
    // A row's values: "Name: value" lines right under the title.
    while (i < lines.length && !lines[i].trim()) i++;
    while (i < lines.length && /^[^:]{1,200}:( |$)/.test(lines[i])) i++;
  }
  let n = 0;
  let open = false; // inside a paragraph or list item whose next line would be the same block
  let callout = false; // the first text of a callout is the callout itself
  let caption = '';
  for (; i < lines.length; i++) {
    const s = lines[i].trim();
    if (!s) { open = false; continue; }
    const cap = caption;
    caption = '';
    const fence = /^(`{3,}|~{3,})/.exec(s)?.[1];
    if (fence) {
      n++;
      while (++i < lines.length && !lines[i].trim().startsWith(fence)) { /* inside the code */ }
      open = false;
    } else if (s === '$$') {
      n++;
      while (++i < lines.length && lines[i].trim() !== '$$') { /* inside the equation */ }
      open = false;
    } else if (/^<aside>/.test(s)) {
      n++;
      callout = s === '<aside>';
      open = false;
    } else if (/^<details/.test(s)) {
      n++;
      open = false;
    } else if (/^<\/?(aside|details|summary)/.test(s)) {
      open = false;
    } else if (s.startsWith('|')) {
      n++;
      for (; i < lines.length && lines[i].trim().startsWith('|'); i++) if (!/^\|[\s:|-]+\|?$/.test(lines[i].trim()) || !lines[i].includes('-')) n++;
      i--;
      open = false;
    } else if (s.startsWith('>')) {
      n++;
      while (i + 1 < lines.length && lines[i + 1].trim().startsWith('>')) i++;
      open = false;
    } else if (/^#{1,6}\s/.test(s) || /^(-{3,}|\*{3,}|_{3,})$/.test(s)) {
      n++;
      open = false;
    } else if (LIST.test(s)) {
      n++;
      open = true;
    } else {
      const link = /^\[[^\]]*\]\(([^)]*)\)$/.exec(s);
      const img = /^!\[([^\]]*)\]\([^)]*\)$/.exec(s);
      if (link && opts.isChild?.(link[1])) open = false;
      else if (callout) { callout = false; open = true; }
      else if (cap && cap === s) open = false; // Notion repeats a picture's caption under it
      else {
        if (!open) n++;
        open = !img;
      }
      if (img) caption = img[1];
    }
  }
  return n;
}

const LINK = /href="([^"]+)"|\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g;

export class NotAnExport extends Error {}

/** Count an unpacked export. `progress` gets 0..1 and is awaited, so the page can draw. */
export async function checkExport(entries: Entry[], progress?: (done: number) => unknown): Promise<Checkup> {
  const paths = new Set(entries.map((e) => e.path));
  const text = entries.filter((e) => /\.(md|html|csv)$/i.test(e.path) && baseOf(e.path) !== 'index.html');
  const read = new Set<string>();
  // Databases are known by their .csv, or by an HTML page holding a table of rows.
  const dbs = new Map<string, { rows: number; pages: Set<string> }>();
  const db = (id: string) => dbs.get(id) ?? dbs.set(id, { rows: 0, pages: new Set() }).get(id)!;
  for (const e of text) if (extOf(e.path) === '.csv' && idOf(e.path)) db(idOf(e.path)!);

  const ids = new Set<string>(); // pages, databases, and every block id in HTML
  const pages = new Set<string>();
  let loose = 0; // blocks counted without an id
  let missingLinks = 0;
  const rowIds = new Set<string>();
  let inlineDbs = 0;
  let inlineRows = 0;
  let md = false;
  let html = false;
  // The database a page is a row of: the closest folder above it that carries an id.
  const parentDb = (path: string) => {
    const up = dirOf(path).split('/').reverse().map((s) => ID.exec(s)?.[1].toLowerCase()).find(Boolean);
    return up && dbs.has(up) ? up : undefined;
  };
  const links = (src: string, path: string) => {
    const gone = new Set<string>();
    for (const m of src.matchAll(LINK)) {
      const rel = decode((m[1] ?? m[2]).split('#')[0].split('?')[0]);
      if (!rel || /^[a-z][a-z0-9+.-]*:/i.test(rel) || rel.startsWith('/')) continue;
      if (!/\.(md|html|csv)$/i.test(rel) || !idOf(rel)) continue;
      const at = cleanPath(dirOf(path) + rel);
      if (!paths.has(at) && !paths.has(at.replace(/\.csv$/i, '_all.csv'))) gone.add(at);
    }
    missingLinks += gone.size;
  };

  const total = text.reduce((s, e) => s + e.size, 0) || 1;
  let done = 0;
  const later: { path: string; key: string }[] = [];
  for await (const [e, src] of texts(text)) {
    const ext = extOf(e.path);
    const id = idOf(e.path);
    if (ext === '.csv') {
      if (id) {
        const d = db(id);
        ids.add(id);
        read.add(e.path);
        d.rows = Math.max(d.rows, parseCsv(src).length - 1);
      }
    } else if (ext === '.html') {
      const art = /<article id="([0-9a-f-]{36})"/i.exec(src);
      if (art) {
        html = true;
        read.add(e.path);
        const key = id ?? art[1].replace(/-/g, '').toLowerCase();
        ids.add(key);
        const { ids: found, extra } = htmlBlocks(src);
        for (const b of found) ids.add(b);
        loose += extra;
        const t = htmlRows(src);
        for (const r of t.ids) { ids.add(r); rowIds.add(r); }
        loose += t.plain;
        if (/class="page-body">\s*<table class="collection-content"/.test(src)) db(key).rows = Math.max(db(key).rows, t.rows);
        else {
          later.push({ path: e.path, key });
          // Databases shown inside a page.
          inlineDbs += t.tables;
          inlineRows += t.rows;
        }
        links(src.slice(src.indexOf('<body')), e.path);
      }
    } else {
      md = true;
      read.add(e.path);
      const key = id ?? `path:${e.path}`;
      ids.add(key);
      later.push({ path: e.path, key });
      const own = e.path.slice(0, -3) + '/';
      loose += markdownBlocks(src, {
        row: !!parentDb(e.path),
        isChild: (href) => /\.(md|csv)$/i.test(href) && cleanPath(dirOf(e.path) + decode(href)).startsWith(own),
      });
      links(src, e.path);
    }
    done += e.size;
    await progress?.(done / total);
  }
  if (!md && !html) throw new NotAnExport("There are no Notion pages in that file. Pick the .zip Notion gave you, exported as HTML or Markdown & CSV.");

  for (const p of later) {
    const d = parentDb(p.path);
    if (dbs.has(p.key)) continue; // a database's own page
    if (d) dbs.get(d)!.pages.add(p.key);
    else if (!rowIds.has(p.key)) pages.add(p.key);
  }
  let rows = inlineRows;
  for (const d of dbs.values()) {
    const r = Math.max(d.rows, d.pages.size);
    rows += r;
    // Rows with no page of their own in the export (HTML gives those an id already).
    if (!html) loose += r - d.pages.size;
  }
  return {
    format: md && html ? 'mixed' : html ? 'html' : 'markdown',
    blocks: ids.size + loose,
    pages: pages.size,
    databases: dbs.size + inlineDbs,
    rows,
    files: entries.filter((e) => !read.has(e.path) && baseOf(e.path) !== 'index.html').length,
    missingLinks,
  };
}

/** How much of the cap: "7%", "152%", then "2.4×". Never "0%", and never rounded up to or past the cap. */
export function share(blocks: number, cap = SOLO_CAP): string {
  const r = blocks / cap;
  if (r >= 10) return `${Math.floor(r).toLocaleString('en-US')}×`;
  if (r >= 2) return `${Math.floor(r * 10) / 10}×`;
  return `${Math.max(1, r < 1 ? Math.min(99, Math.round(r * 100)) : Math.floor(r * 100))}%`;
}
