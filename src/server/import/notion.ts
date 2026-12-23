// Notion importer. Reads Notion's own export (Markdown & CSV, or HTML), keeps the
// page tree, databases (as real tables), attachments and links between pages.
// Rule: if a page can't be converted, its raw text is still imported, never dropped.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { JSDOM } from 'jsdom';
import type { Store, Column, ColumnType, PropValue } from '../store.js';
import { Files } from '../files.js';
import { markdownToBlocks, rewriteUrls, blocksToText, type Block } from '../convert.js';

/** Rewrite every text run in one block (not its children), table cells included. */
function eachText(b: Block, fn: (t: string) => string) {
  const walk = (c: unknown): void => {
    if (Array.isArray(c)) return c.forEach(walk);
    if (!c || typeof c !== 'object') return;
    const o = c as { type?: string; text?: string; content?: unknown; rows?: { cells: unknown[] }[] };
    if (o.type === 'text' && typeof o.text === 'string') o.text = fn(o.text);
    if (o.content) walk(o.content);
    if (o.rows) for (const r of o.rows) walk(r.cells);
  };
  walk(b.content);
}
import { parseCsv } from './csv.js';
import type { DatabaseColumnsReport } from './notion-api.js';
import { notionHtmlToBlocks } from './notion-html.js';

const ID_RE = /^(.*?)\s*([0-9a-f]{32})(_all)?$/i;

type Node = {
  key: string;
  notionId: string | null;
  kind: 'page' | 'database';
  title: string;
  file?: string; // .md or .html with the page body
  csv?: string; // database rows
  csvAll?: boolean;
  dbHtml?: string; // HTML export of a database
  parentKey: string | null;
  newId: string;
  order: number;
  props?: Record<string, PropValue>;
  icon?: string | null; // emoji from the HTML export's page header
  cover?: string | null; // a link, or an uploaded copy of a picture inside the export
};

export type ImportReport = {
  rootId: string | null;
  /** The page to open when the import is done: the page holding it all, or the first one brought in. */
  openId: string | null;
  pages: number;
  databases: number;
  rows: number;
  /** Databases placed inside their page, as in Notion. */
  inlineDatabases: number;
  attachments: number;
  warnings: string[];
  format: 'markdown' | 'html' | 'mixed' | 'empty';
  /** Per database: what type each column became. */
  columns: DatabaseColumnsReport[];
};

/** One database cell as read from the export. */
type Cell = {
  text: string;
  /** HTML: the separate values of a cell (one span per select option or person) */
  items?: string[];
  itemKind?: 'select' | 'person';
  /** links to pages inside the export, as absolute paths */
  links?: string[];
};

function splitName(file: string) {
  const ext = path.extname(file).toLowerCase();
  const base = path.basename(file, path.extname(file));
  const m = base.match(ID_RE);
  if (m) return { title: m[1].trim(), id: m[2].toLowerCase(), all: !!m[3], ext };
  return { title: base.trim(), id: null as string | null, all: false, ext };
}

function safeDecode(s: string) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

// ---------- type inference for database columns ----------

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** Notion writes dates like "December 4, 2024 8:45 AM". Returns ISO-ish text or null. */
export function parseNotionDate(v: string): string | null {
  const m = v.trim().match(/^@?([A-Za-z]+) (\d{1,2}), (\d{4})(?: (\d{1,2}):(\d{2}) ?(AM|PM)?)?(?: \(([^)]+)\))?$/);
  if (!m) return /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?/.test(v.trim()) ? v.trim() : null;
  const mi = MONTHS.indexOf(m[1].toLowerCase());
  if (mi < 0) return null;
  const pad = (n: number) => String(n).padStart(2, '0');
  let out = `${m[3]}-${pad(mi + 1)}-${pad(+m[2])}`;
  if (m[4]) {
    let h = +m[4];
    if (m[6] === 'PM' && h < 12) h += 12;
    if (m[6] === 'AM' && h === 12) h = 0;
    out += `T${pad(h)}:${m[5]}`;
  }
  return out;
}

const TIME_ONLY = /^(\d{1,2}):(\d{2}) ?(AM|PM)?$/i;

/**
 * A date or a date range ("start → end", how Notion writes a range in its exports) as stored
 * here: "2024-12-04" or "2024-12-04T08:45/2024-12-06". An end with only a time is on the start's day.
 */
export function parseNotionDateOrRange(v: string): string | null {
  const parts = v.split(/\s*→\s*/);
  if (parts.length === 1) return parseNotionDate(v);
  if (parts.length !== 2) return null;
  const start = parseNotionDate(parts[0]);
  if (!start) return null;
  let end = parseNotionDate(parts[1]);
  const t = parts[1].trim().match(TIME_ONLY);
  if (!end && t) {
    let h = +t[1];
    if (t[3]?.toUpperCase() === 'PM' && h < 12) h += 12;
    if (t[3]?.toUpperCase() === 'AM' && h === 12) h = 0;
    end = `${start.slice(0, 10)}T${String(h).padStart(2, '0')}:${t[2]}`;
  }
  return end ? `${start}/${end}` : null;
}

const GROUPED = /^-?\d{1,3}(,\d{3})+(\.\d+)?$/; // 1,000 or 1,234,567.8
/**
 * Numbers only if no value would lose anything. Zip codes (02139), long ids and phone numbers would lose
 * digits, so a column with any of those stays text. Zeros at the end of a decimal (12.50) don't change the
 * value, so prices are numbers, as long as every decimal in the column is written to the same length:
 * in a column with both 1.1 and 1.10 (versions), those would become the same number.
 */
export function areNumbers(values: string[]): boolean {
  const bare = values.map((s) => (GROUPED.test(s) ? s.replace(/,/g, '') : s));
  if (!bare.every((s) => /^-?\d+(\.\d+)?$/.test(s))) return false;
  const places = new Set(bare.filter((s) => s.includes('.')).map((s) => s.split('.')[1].length));
  return bare.every((s) => String(Number(s)) === (places.size === 1 && s.includes('.') ? s.replace(/\.?0+$/, '') : s));
}

export function inferType(values: string[]): ColumnType {
  const v = values.map((x) => x.trim()).filter(Boolean);
  if (!v.length) return 'text';
  if (v.every((x) => x === 'Yes' || x === 'No')) return 'checkbox';
  if (areNumbers(v)) return 'number';
  if (v.every((x) => parseNotionDateOrRange(x) !== null)) return 'date';
  if (v.every((x) => /^https?:\/\/\S+$/.test(x))) return 'url';
  const distinct = new Set(v);
  if (v.length >= 4 && distinct.size <= 12 && distinct.size < v.length && [...distinct].every((x) => x.length <= 40 && !x.includes(',')))
    return 'select';
  return 'text';
}

export function convertValue(type: ColumnType, raw: string): PropValue {
  const s = raw.trim();
  if (!s) return type === 'checkbox' ? false : null;
  switch (type) {
    case 'checkbox':
      return s === 'Yes';
    case 'number':
      return Number(s.replace(/,/g, ''));
    case 'date':
      return parseNotionDateOrRange(s) ?? s;
    case 'multi_select':
    case 'person':
      return s.split(/,\s*/).filter(Boolean);
    default:
      return s;
  }
}

// ---------- the importer ----------

export class NotionImporter {
  nodes = new Map<string, Node>();
  private byPath = new Map<string, Node>(); // abs file path -> node
  private attached = new Map<string, string>(); // abs file path -> url
  private order = new Map<string, number>();
  report: ImportReport = { rootId: null, openId: null, pages: 0, databases: 0, rows: 0, inlineDatabases: 0, attachments: 0, warnings: [], format: 'empty', columns: [] };
  private sawMd = false;
  private sawHtml = false;

  constructor(private store: Store, private files: Files, private root: string) {
    this.root = path.resolve(root);
  }

  private node(key: string, parentKey: string | null, title: string, notionId: string | null): Node {
    let n = this.nodes.get(key);
    if (!n) {
      n = { key, notionId, kind: 'page', title, parentKey, newId: randomUUID(), order: Number.MAX_SAFE_INTEGER };
      this.nodes.set(key, n);
    }
    if (!n.title && title) n.title = title;
    return n;
  }

  private orderById = new Map<string, number>();

  private readOrder() {
    // index.html lists the export in Notion's sidebar order, by Notion id (id="id::<uuid>") and by link.
    // Big exports come in parts, each with its own index.html: read them all, first mention wins.
    let i = 0;
    for (const idx of this.findFiles(this.root, 'index.html', 3)) {
      const html = fs.readFileSync(idx, 'utf8');
      for (const m of html.matchAll(/id="id::([0-9a-f-]{32,36})|href="([^"]+)"/gi)) {
        if (m[1]) {
          const id = m[1].replace(/-/g, '').toLowerCase();
          if (!this.orderById.has(id)) this.orderById.set(id, i++);
          continue;
        }
        const rel = safeDecode(m[2]);
        if (/^https?:/.test(rel)) continue;
        const abs = path.resolve(path.dirname(idx), rel);
        if (!this.order.has(abs)) this.order.set(abs, i++);
      }
    }
  }

  private findFiles(dir: string, name: string, depth: number, out: string[] = []): string[] {
    if (fs.existsSync(path.join(dir, name))) out.push(path.join(dir, name));
    if (depth > 0) {
      for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))) {
        if (e.isDirectory()) this.findFiles(path.join(dir, e.name), name, depth - 1, out);
      }
    }
    return out;
  }

  /** Where each page's own file links to other files, in order. Keys are the page file and the linked file, joined by a newline. */
  private linkOrder(): Map<string, number> {
    const pos = new Map<string, number>();
    for (const n of this.nodes.values()) {
      if (!n.file) continue;
      let text: string;
      try {
        text = fs.readFileSync(n.file, 'utf8');
      } catch {
        continue;
      }
      let i = 0;
      for (const m of text.matchAll(/href="([^"]+)"|\]\(([^)\s]+)\)/g)) {
        const rel = safeDecode((m[1] ?? m[2]).split('#')[0]);
        if (!rel || /^[a-z]+:/i.test(rel)) continue;
        const key = `${n.file}\n${path.resolve(path.dirname(n.file), rel)}`;
        if (!pos.has(key)) pos.set(key, i++);
      }
    }
    return pos;
  }


  scan(dir = this.root, parentKey: string | null = null) {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        const { title, id } = splitName(e.name);
        if (id) {
          this.node(id, parentKey, title, id);
          this.scan(abs, id);
        } else {
          this.scan(abs, parentKey);
        }
        continue;
      }
      const { title, id, all, ext } = splitName(e.name);
      if (e.name === 'index.html') continue;
      const key = id ?? `path:${abs}`;
      if (ext === '.md') {
        const n = this.node(key, parentKey, title, id);
        n.file = abs;
        this.byPath.set(abs, n);
        this.sawMd = true;
      } else if (ext === '.html') {
        const n = this.node(key, parentKey, title, id);
        const head = fs.readFileSync(abs, 'utf8');
        if (head.includes('class="collection-content"')) {
          n.kind = 'database';
          n.dbHtml = abs;
        }
        n.file = abs;
        this.byPath.set(abs, n);
        this.sawHtml = true;
      } else if (ext === '.csv' && id) {
        const n = this.node(key, parentKey, title, id);
        n.kind = 'database';
        if (!n.csv || all) {
          n.csv = abs;
          n.csvAll = all;
        }
        this.byPath.set(abs, n);
      }
    }
  }

  /**
   * Map a link found in a page to an in-app link or an uploaded attachment. undefined leaves the link
   * as it is; null means it points at an export file that Notion left out, so there is nothing to open.
   */
  private resolveLink(href: string, baseDir: string, pageId: string): string | null | undefined {
    const notion = href.match(/^https?:\/\/(?:www\.)?notion\.so\/.*?([0-9a-f]{32})(?:[?#].*)?$/i);
    if (notion) {
      const n = this.nodes.get(notion[1].toLowerCase());
      return n ? `/p/${n.newId}` : undefined;
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#') || href.startsWith('/')) return undefined;
    const clean = safeDecode(href.split('#')[0].split('?')[0]);
    if (!clean) return undefined;
    const abs = path.resolve(baseDir, clean);
    if (!abs.startsWith(this.root + path.sep)) return undefined;
    const n = this.byPath.get(abs);
    if (n) return `/p/${n.newId}`;
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      const cached = this.attached.get(abs);
      if (cached) return cached;
      const row = this.files.put(fs.readFileSync(abs), path.basename(abs), pageId);
      const url = Files.url(row);
      this.attached.set(abs, url);
      this.report.attachments++;
      return url;
    }
    const idm = path.basename(clean).match(/([0-9a-f]{32})/i);
    if (idm) {
      const n2 = this.nodes.get(idm[1].toLowerCase());
      if (n2) return `/p/${n2.newId}`;
    }
    this.report.warnings.push(`Link not found: "${clean}" in ${path.relative(this.root, baseDir) || 'top level'}`);
    // Only paths written by Notion's export: anything else (say "example.com") may be an address someone typed.
    return idm && /\.(md|csv|html)$/i.test(clean) ? null : undefined;
  }

  private async pageContent(n: Node, columns: Column[] | null): Promise<{ blocks: Block[]; propLines: Record<string, string> }> {
    const propLines: Record<string, string> = {};
    if (!n.file || n.dbHtml) return { blocks: [], propLines };
    const raw = fs.readFileSync(n.file, 'utf8').replace(/^﻿/, '');
    const baseDir = path.dirname(n.file);
    let blocks: Block[];
    try {
      if (n.file.endsWith('.html')) {
        const dom = new JSDOM(raw);
        const doc = dom.window.document;
        const t = doc.querySelector('.page-title')?.textContent?.trim();
        if (t) n.title = t;
        // Page icon and cover from the header (the Markdown export has neither).
        const head = doc.querySelector('.page-header-icon');
        const emoji = head?.querySelector('.icon:not(img)')?.textContent?.trim();
        if (emoji) n.icon = emoji;
        else if (head?.querySelector('img')) this.report.warnings.push(`"${n.title}" has a picture as its icon; only emoji icons are kept, so it has no icon here.`);
        const coverSrc = doc.querySelector('img.page-cover-image')?.getAttribute('src')?.trim();
        if (coverSrc) n.cover = /^https?:\/\//i.test(coverSrc) ? coverSrc : (this.resolveLink(coverSrc, baseDir, n.newId) ?? null);
        for (const tr of doc.querySelectorAll('table.properties tr')) {
          const k = tr.querySelector('th')?.textContent?.trim();
          const td = tr.querySelector('td');
          if (k) propLines[k] = td ? htmlCell(td as unknown as Element, baseDir).text : '';
        }
        const body = doc.querySelector('.page-body');
        if (body) {
          // Notion's to-do markup -> standard checkbox list items the editor understands.
          for (const ul of body.querySelectorAll('ul.to-do-list')) {
            for (const li of ul.querySelectorAll(':scope > li')) {
              const on = !!li.querySelector('.checkbox-on');
              li.querySelector('.checkbox')?.remove();
              const input = doc.createElement('input');
              input.setAttribute('type', 'checkbox');
              if (on) input.setAttribute('checked', '');
              li.insertBefore(input, li.firstChild);
            }
          }
        }
        // Callouts, equations, table of contents and columns are kept as such.
        blocks = body ? await notionHtmlToBlocks(body) : [];
      } else {
        let md = raw;
        const lines = md.split(/\r?\n/);
        if (lines[0]?.startsWith('# ')) {
          n.title = lines[0].slice(2).trim() || n.title;
          lines.shift();
        }
        // Database rows: "Key: Value" lines right after the title.
        if (columns) {
          const names = new Set(columns.map((c) => c.name));
          while (lines.length && lines[0].trim() === '') lines.shift();
          while (lines.length) {
            const m = lines[0].match(/^([^:]{1,200}): ?(.*)$/);
            if (!m || !names.has(m[1])) break;
            propLines[m[1]] = m[2];
            lines.shift();
          }
        }
        md = lines.join('\n');
        // Notion's Markdown export writes callouts as raw <aside> HTML and block equations as $$ fences.
        // Both are swapped for a marker line, parsed, then turned back into callout and equation blocks.
        const special: Block[] = [];
        const mark = (b: Block) => `\n\nOYNBLOCK${special.push(b) - 1}X\n\n`;
        const asides: { i: number; inner: string }[] = [];
        md = md.replace(/<aside>([\s\S]*?)<\/aside>/g, (_, inner: string) => {
          const text = inner.replace(/<[^>]+>/g, '').trim();
          const b = { type: 'callout', props: { icon: '💡', tone: 'gray' }, content: [], children: [] } as unknown as Block;
          const icon = text.match(/^(\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*)\s*/u);
          if (icon) b.props!.icon = icon[1];
          asides.push({ i: special.length, inner: icon ? text.slice(icon[0].length) : text });
          return mark(b);
        });
        md = md.replace(/^\$\$[ \t]*\n([\s\S]*?)\n\$\$[ \t]*$/gm, (_, latex: string) =>
          mark({ type: 'equation', props: { latex: latex.trim() }, content: undefined, children: [] } as unknown as Block),
        );
        for (const a of asides) {
          const inner = await markdownToBlocks(a.inner);
          const first = inner[0];
          const b = special[a.i];
          if (first && Array.isArray(first.content) && (first.type === 'paragraph' || first.type === 'heading')) {
            b.content = first.content;
            b.children = inner.slice(1);
          } else b.children = inner;
        }
        blocks = await markdownToBlocks(md);
        const swap = (bs: Block[]) => {
          for (let i = 0; i < bs.length; i++) {
            const c = bs[i].content as { type: string; text?: string }[] | undefined;
            const m = bs[i].type === 'paragraph' && Array.isArray(c) && c.length === 1 && c[0].type === 'text' ? c[0].text?.trim().match(/^OYNBLOCK(\d+)X$/) : null;
            if (m && special[Number(m[1])]) {
              bs[i] = special[Number(m[1])];
              special[Number(m[1])] = undefined as never;
            } else if (bs[i].children?.length) swap(bs[i].children!);
          }
        };
        swap(blocks);
        // A marker that didn't land on its own line (inside a list or table): keep its words as text.
        if (special.some(Boolean)) {
          const back = (b: Block) => (b.type === 'equation' ? `$$${String(b.props?.latex)}$$` : blocksToText([b]));
          const fix = (bs: Block[]) => {
            for (const b of bs) {
              eachText(b, (t) => t.replace(/OYNBLOCK(\d+)X/g, (all, n) => (special[Number(n)] ? back(special[Number(n)]) : all)));
              if (b.children?.length) fix(b.children);
            }
          };
          fix(blocks);
        }
      }
    } catch (e) {
      this.report.warnings.push(`Could not format "${n.title}", imported as plain text: ${(e as Error).message}`);
      blocks = [{ type: 'codeBlock', props: { language: 'text' }, content: [{ type: 'text', text: raw, styles: {} }] as never }];
    }
    rewriteUrls(blocks, (url) => this.resolveLink(url, baseDir, n.newId));
    this.embedChildDatabases(blocks, n);
    return { blocks, propLines };
  }

  /**
   * Notion's export writes a database that sits inside a page as a line holding only a link
   * to it. That line becomes a database block, so the table shows in the page as it did in
   * Notion. Only this page's own databases: a lone link to a database elsewhere stays a link.
   * The database itself is imported as usual either way, so nothing can be lost here.
   */
  private embedChildDatabases(blocks: Block[], n: Node): void {
    const mine = new Map<string, Node>();
    for (const c of this.nodes.values()) if (c.kind === 'database' && c.parentKey === n.key) mine.set(`/p/${c.newId}`, c);
    if (!mine.size) return;
    const walk = (bs: Block[]) => {
      for (let i = 0; i < bs.length; i++) {
        const b = bs[i];
        const parts = Array.isArray(b.content) ? (b.content as { type?: string; href?: string; content?: unknown }[]) : null;
        const only = parts?.filter((p) => !(p.type === 'text' && !String((p as { text?: string }).text ?? '').trim()));
        const db = b.type === 'paragraph' && only?.length === 1 && only[0].type === 'link' ? mine.get(only[0].href ?? '') : undefined;
        if (db && !b.children?.length) {
          bs[i] = { type: 'database', props: { dbId: db.newId, viewId: '' }, children: [] } as unknown as Block;
          this.report.inlineDatabases++;
        } else if (b.children?.length) walk(b.children);
      }
    };
    walk(blocks);
  }

  /** Read just the "Key: Value" lines under a Markdown row page's title. */
  private quickProps(n: Node, schema: Column[]): Record<string, string> {
    const out: Record<string, string> = {};
    if (!n.file || !n.file.endsWith('.md')) return out;
    const names = new Set(schema.map((c) => c.name));
    const lines = fs.readFileSync(n.file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
    let i = lines[0]?.startsWith('# ') ? 1 : 0;
    while (i < lines.length && lines[i].trim() === '') i++;
    for (; i < lines.length; i++) {
      const m = lines[i].match(/^([^:]{1,200}): ?(.*)$/);
      if (!m || !names.has(m[1])) break;
      out[m[1]] = m[2];
    }
    return out;
  }

  private databaseFromCsv(n: Node): { columns: Column[]; rows: Record<string, string>[]; typed: Record<string, PropValue>[] } {
    const table = parseCsv(fs.readFileSync(n.csv!, 'utf8'));
    const header = table[0] ?? ['Name'];
    const rows = table.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])));
    // A cell that lists pages of the export as "Title (path/to/page.md)" may be a relation.
    const dir = path.dirname(n.csv!);
    const cells = rows.map((r) => Object.fromEntries(header.map((h) => [h, { text: r[h], links: mdLinks(r[h], dir) } as Cell])));
    return this.typeColumns(n, header, rows, cells, 'csv');
  }

  private databaseFromHtml(n: Node): { columns: Column[]; rows: Record<string, string>[]; typed: Record<string, PropValue>[]; links: (string | null)[] } {
    const doc = new JSDOM(fs.readFileSync(n.dbHtml!, 'utf8')).window.document;
    const t = doc.querySelector('.page-title')?.textContent?.trim();
    if (t) n.title = t;
    const table = doc.querySelector('table.collection-content');
    const header = [...(table?.querySelectorAll('thead th') ?? [])].map((th) => th.textContent?.trim() || 'Column');
    const titleIdx = Math.max(0, [...(table?.querySelectorAll('tbody tr:first-child td') ?? [])].findIndex((td) => td.classList.contains('cell-title')));
    if (titleIdx > 0) header.unshift(header.splice(titleIdx, 1)[0]);
    const rows: Record<string, string>[] = [];
    const cells: Record<string, Cell>[] = [];
    const links: (string | null)[] = [];
    const dir = path.dirname(n.dbHtml!);
    for (const tr of table?.querySelectorAll('tbody tr') ?? []) {
      const tds = [...tr.querySelectorAll('td')];
      if (titleIdx > 0) tds.unshift(tds.splice(titleIdx, 1)[0]);
      const row: Record<string, Cell> = {};
      header.forEach((h, i) => (row[h] = tds[i] ? htmlCell(tds[i] as unknown as Element, dir) : { text: '' }));
      cells.push(row);
      rows.push(Object.fromEntries(header.map((h) => [h, row[h].text])));
      const a = tds[0]?.querySelector('a')?.getAttribute('href');
      links.push(a ? path.resolve(dir, safeDecode(a)) : null);
    }
    return { ...this.typeColumns(n, header, rows, cells, 'html'), links };
  }

  /** The database a page of the export is a row of, if any. */
  private rowDatabase(file: string): Node | undefined {
    const page = this.byPath.get(file);
    if (!page || page.kind !== 'page' || !page.parentKey) return undefined;
    const db = this.nodes.get(page.parentKey);
    return db?.kind === 'database' ? db : undefined;
  }

  /**
   * Column types from the values in the export. Notion's export holds values, not property types:
   * plain values get conservative types (inferType); HTML cells whose markup shows separate options
   * or people become select/multi-select/person columns; cells that only link to rows of one
   * imported database become a relation to it.
   */
  private typeColumns(n: Node, header: string[], rows: Record<string, string>[], cells: Record<string, Cell>[], from: 'csv' | 'html') {
    const columns = this.makeColumns(header, rows);
    const typed: Record<string, PropValue>[] = rows.map(() => ({}));
    const report: DatabaseColumnsReport = { database: n.title || 'Untitled', columns: [] };
    for (const col of columns) {
      const filled = cells.map((r) => r[col.name]).filter((c) => c && (c.text.trim() || c.items?.length || c.links?.length));
      let note: string | undefined;
      if (col.type !== 'title' && filled.length) {
        // Relation: every filled cell is links to rows of one database (and nothing else).
        const targets = new Set(filled.flatMap((c) => (c.links ?? []).map((l) => this.rowDatabase(l)?.key ?? '')));
        if (filled.every((c) => c.links?.length && c.links.every((l) => this.rowDatabase(l))) && targets.size === 1) {
          const target = this.nodes.get([...targets][0])!;
          col.type = 'relation';
          col.relation = target.newId;
          delete col.options;
          cells.forEach((r, i) => (typed[i][col.id] = r[col.name]?.links?.length ? r[col.name].links!.map((l) => this.byPath.get(l)!.newId) : null));
          note = `links to rows of "${target.title}"`;
        } else if (from === 'html' && filled.every((c) => c.itemKind === 'select')) {
          const multi = filled.some((c) => c.items!.length > 1);
          col.type = multi ? 'multi_select' : 'select';
          col.options = [...new Set(filled.flatMap((c) => c.items!))];
          cells.forEach((r, i) => (typed[i][col.id] = r[col.name]?.items?.length ? (multi ? r[col.name].items! : r[col.name].items![0]) : null));
        } else if (from === 'html' && filled.every((c) => c.itemKind === 'person')) {
          col.type = 'person';
          delete col.options;
          cells.forEach((r, i) => (typed[i][col.id] = r[col.name]?.items?.length ? r[col.name].items! : null));
        }
      }
      report.columns.push({ name: col.name, notion: 'unknown', type: col.type, ...(note ? { note } : {}) });
    }
    this.report.columns.push(report);
    return { columns, rows, typed };
  }

  /** Relation values written as "Title (path.md)" in a row page's property lines. */
  private relationIds(raw: string, dir: string, col: Column): string[] | null {
    const links = mdLinks(raw, dir);
    if (!links?.length) return null;
    const ids: string[] = [];
    for (const l of links) {
      const p = this.byPath.get(l);
      if (!p || this.rowDatabase(l)?.newId !== col.relation) return null;
      ids.push(p.newId);
    }
    return ids;
  }

  private makeColumns(header: string[], rows: Record<string, string>[]): Column[] {
    return header.map((name, i) => {
      if (i === 0) return { id: 'title', name: name || 'Name', type: 'title' as const };
      const type = inferType(rows.map((r) => r[name] ?? ''));
      const col: Column = { id: `c${i}`, name, type };
      if (type === 'select') col.options = [...new Set(rows.map((r) => (r[name] ?? '').trim()).filter(Boolean))];
      return col;
    });
  }

  async run(opts: { parentId?: string | null; onPage?: (done: number, total: number) => unknown } = {}): Promise<ImportReport> {
    this.readOrder();
    this.scan();
    this.report.format = this.sawMd && this.sawHtml ? 'mixed' : this.sawMd ? 'markdown' : this.sawHtml ? 'html' : 'empty';
    // Sidebar order. In Notion a subpage sits where its page block sits in the parent, so where the parent's
    // own file links to it comes first. Then index.html (by Notion id, then by file): it is the only record of
    // top-level order, but the Markdown export's index lists subpages by id, not in the page's order.
    const linked = this.linkOrder();
    const INDEXED = 1e12;
    for (const n of this.nodes.values()) {
      const paths = [n.file, n.csv, n.dbHtml].filter((p): p is string => !!p);
      const parent = n.parentKey ? this.nodes.get(n.parentKey) : undefined;
      const byLink = parent?.file ? paths.map((p) => linked.get(`${parent.file}\n${p}`)).find((v) => v !== undefined) : undefined;
      const byId = n.notionId ? this.orderById.get(n.notionId.replace(/-/g, '').toLowerCase()) : undefined;
      const byPath = paths.map((p) => this.order.get(p)).find((v) => v !== undefined);
      if (byLink !== undefined) n.order = byLink;
      else if (byId !== undefined) n.order = INDEXED + byId;
      else if (byPath !== undefined) n.order = INDEXED + byPath;
    }

    // Put the import under one page unless the workspace is empty.
    let parentId = opts.parentId ?? null;
    if (opts.parentId === undefined && this.store.stats().pages > 0) {
      const root = this.store.create({
        title: `Imported from Notion (${new Date().toISOString().slice(0, 10)})`,
        source: 'import',
      });
      parentId = root.id;
    }
    this.report.rootId = parentId;

    const kids = new Map<string | null, Node[]>();
    for (const n of this.nodes.values()) {
      const pk = n.parentKey && this.nodes.has(n.parentKey) ? n.parentKey : null;
      if (!kids.has(pk)) kids.set(pk, []);
      kids.get(pk)!.push(n);
    }
    for (const list of kids.values()) list.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));

    const create = async (n: Node, parentNewId: string | null, columns: Column[] | null, rowValues?: Record<string, string>, rowTyped?: Record<string, PropValue>) => {
      try {
        const keepTitle = rowValues ? n.title : null;
        const { blocks, propLines } = await this.pageContent(n, columns);
        if (keepTitle) n.title = keepTitle;
        let props: Record<string, PropValue> | null = null;
        if (columns) {
          const values = rowValues ?? propLines;
          props = {};
          for (const c of columns) {
            if (c.type === 'title') continue;
            if (rowTyped && c.id in rowTyped) {
              props[c.id] = rowTyped[c.id];
              continue;
            }
            const raw = values[c.name];
            if (raw === undefined) continue;
            if (c.type === 'relation') {
              const ids = n.file ? this.relationIds(raw, path.dirname(n.file), c) : null;
              props[c.id] = ids;
              if (!ids && raw.trim()) {
                // Can't tell which pages these are: keep the text in the page so nothing is lost.
                blocks.unshift({ type: 'paragraph', content: [{ type: 'text', text: `${c.name}: ${raw}`, styles: {} }] as never, children: [] } as Block);
                this.report.warnings.push(`"${n.title}": couldn't match "${c.name}" (${raw.slice(0, 80)}) to imported pages; kept it as text at the top of the page.`);
              }
              continue;
            }
            props[c.id] = convertValue(c.type, raw);
          }
          if (!n.title && rowValues) n.title = (rowValues[columns[0].name] ?? '').trim();
        }
        let schema: Column[] | null = null;
        let dbRows: Record<string, string>[] = [];
        let dbTyped: Record<string, PropValue>[] = [];
        let dbLinks: (string | null)[] = [];
        if (n.kind === 'database') {
          if (n.csv) ({ columns: schema, rows: dbRows, typed: dbTyped } = this.databaseFromCsv(n));
          else if (n.dbHtml) ({ columns: schema, rows: dbRows, typed: dbTyped, links: dbLinks } = this.databaseFromHtml(n));
        }
        this.store.create({
          id: n.newId,
          parentId: parentNewId,
          kind: n.kind,
          title: n.title,
          icon: n.icon ?? null,
          cover: n.cover ?? null,
          content: blocks,
          props,
          schema,
          sourceRef: n.notionId ? `notion:${n.notionId}` : null,
          source: 'import',
        });
        if (n.kind === 'database') this.report.databases++;
        else if (columns) this.report.rows++;
        else this.report.pages++;

        await opts.onPage?.(this.report.pages + this.report.databases + this.report.rows, this.nodes.size);

        const children = kids.get(n.key) ?? [];
        if (n.kind === 'database' && schema) {
          // Match CSV rows to row pages by link (HTML) or by title (Markdown), in order.
          const pool = children.filter((c) => c.kind === 'page');
          const used = new Set<Node>();
          const csvTitles = new Set(dbRows.map((r) => (r[schema[0].name] ?? '').trim()));
          // Pages whose title isn't in the CSV (Notion writes "@Today" in the page but the
          // real date in the CSV) are matched by their property values instead.
          const orphanProps = new Map<Node, Record<string, string>>();
          for (const c of pool) if (!csvTitles.has(c.title.trim())) orphanProps.set(c, this.quickProps(c, schema));
          for (let i = 0; i < dbRows.length; i++) {
            const r = dbRows[i];
            const title = (r[schema[0].name] ?? '').trim();
            let match = dbLinks[i] ? pool.find((c) => !used.has(c) && c.file === dbLinks[i]) : undefined;
            match ??= pool.find((c) => !used.has(c) && c.title.trim() === title);
            match ??= [...orphanProps.entries()].find(
              ([c, pl]) => !used.has(c) && Object.keys(pl).length > 0 && schema!.slice(1).every((col) => (pl[col.name] ?? '').trim() === (r[col.name] ?? '').trim()),
            )?.[0];
            if (match) {
              used.add(match);
              if (match.title.trim() !== title && title) match.title = title;
            }
            const rowNode = match ?? { key: `row:${randomUUID()}`, notionId: null, kind: 'page' as const, title, parentKey: n.key, newId: randomUUID(), order: i };
            if (match) this.byPath.set(match.file ?? '', match);
            await create(rowNode, n.newId, schema, r, dbTyped[i]);
          }
          for (const c of pool) if (!used.has(c)) await create(c, n.newId, schema);
          for (const c of children) if (c.kind === 'database') await create(c, n.newId, null);
        } else {
          for (const c of children) await create(c, n.newId, null);
        }
      } catch (e) {
        this.report.warnings.push(`Skipped "${n.title}": ${(e as Error).message}`);
      }
    };
    for (const n of kids.get(null) ?? []) await create(n, parentId, null);
    this.report.openId = parentId ?? kids.get(null)?.find((n) => this.store.row(n.newId))?.newId ?? null;
    if (this.report.databases > 0)
      this.report.warnings.push(
        "Notion's export holds the values of database properties but not their types, so formulas and rollups came in as their values (text, numbers or dates; Notion's export doesn't include formulas), status as plain choices, and relations only where the export links to the related pages. Importing through Notion's API keeps formulas, rollups, status and relations working.",
      );
    return this.report;
  }
}

export async function importNotionFolder(store: Store, files: Files, dir: string, opts: { parentId?: string | null; onPage?: (done: number, total: number) => unknown } = {}) {
  return new NotionImporter(store, files, dir).run(opts);
}

/** A database cell of Notion's HTML export: its text, separate values and links to exported pages. */
function htmlCell(td: Element, dir: string): Cell {
  // Checkboxes have no text in HTML (the export's stylesheet styles .checkbox-on / .checkbox-off).
  if (td.querySelector('.checkbox-on')) return { text: 'Yes' };
  if (td.querySelector('.checkbox-off')) return { text: 'No' };
  const texts = (sel: string) => [...td.querySelectorAll(sel)].map((e) => e.textContent?.trim() ?? '').filter(Boolean);
  const links = [...td.querySelectorAll('a[href]')]
    .map((a) => a.getAttribute('href') ?? '')
    .filter((h) => h && !/^[a-z][a-z0-9+.-]*:/i.test(h) && !h.startsWith('#'))
    .map((h) => path.resolve(dir, safeDecode(h.split('#')[0])));
  const cell: Cell = { text: td.textContent?.trim() ?? '', ...(links.length ? { links } : {}) };
  // Values that sit in separate elements would run together in textContent.
  const selected = texts('.selected-value');
  const people = texts('.user');
  const anchors = texts('a[href]');
  if (selected.length) Object.assign(cell, { text: selected.join(', '), items: selected, itemKind: 'select' });
  else if (people.length) Object.assign(cell, { text: people.join(', '), items: people, itemKind: 'person' });
  else if (anchors.length > 1 && anchors.join('').replace(/\s/g, '') === cell.text.replace(/\s/g, '')) cell.text = anchors.join(', ');
  return cell;
}

/**
 * Exported pages listed in a Markdown & CSV export value as "Title (path/to/page.md)", comma
 * separated. Undefined when the value has anything else in it.
 */
function mdLinks(raw: string, dir: string): string[] | undefined {
  const re = /\(([^()]+?\.(?:md|html))\)/g;
  const paths = [...raw.matchAll(re)].map((m) => m[1]);
  if (!paths.length) return undefined;
  if (raw.replace(/[^,()]*\([^()]+?\.(?:md|html)\)/g, '').replace(/[\s,]/g, '')) return undefined;
  return paths.map((p) => path.resolve(dir, safeDecode(p)));
}
