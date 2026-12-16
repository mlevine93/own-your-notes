// Notion importer. Reads Notion's own export (Markdown & CSV, or HTML), keeps the
// page tree, databases (as real tables), attachments and links between pages.
// Rule: if a page can't be converted, its raw text is still imported, never dropped.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { JSDOM } from 'jsdom';
import type { Store, Column, ColumnType, PropValue } from '../store.js';
import { Files } from '../files.js';
import { markdownToBlocks, rewriteUrls, type Block } from '../convert.js';
import { parseCsv } from './csv.js';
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
  pages: number;
  databases: number;
  rows: number;
  attachments: number;
  warnings: string[];
  format: 'markdown' | 'html' | 'mixed' | 'empty';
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

export function inferType(values: string[]): ColumnType {
  const v = values.map((x) => x.trim()).filter(Boolean);
  if (!v.length) return 'text';
  if (v.every((x) => x === 'Yes' || x === 'No')) return 'checkbox';
  if (v.every((x) => /^-?\d+(\.\d+)?$/.test(x.replace(/,/g, '')) && x.length < 20)) return 'number';
  if (v.every((x) => parseNotionDate(x) !== null)) return 'date';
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
      return parseNotionDate(s) ?? s;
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
  report: ImportReport = { rootId: null, pages: 0, databases: 0, rows: 0, attachments: 0, warnings: [], format: 'empty' };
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

  private readOrder() {
    // index.html lists the export in Notion's sidebar order.
    const idx = this.findFile(this.root, 'index.html', 2);
    if (!idx) return;
    const html = fs.readFileSync(idx, 'utf8');
    let i = 0;
    for (const m of html.matchAll(/href="([^"]+)"/g)) {
      const rel = safeDecode(m[1]);
      if (/^https?:/.test(rel)) continue;
      const abs = path.resolve(path.dirname(idx), rel);
      if (!this.order.has(abs)) this.order.set(abs, i++);
    }
  }

  private findFile(dir: string, name: string, depth: number): string | null {
    if (fs.existsSync(path.join(dir, name))) return path.join(dir, name);
    if (depth <= 0) return null;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) {
        const f = this.findFile(path.join(dir, e.name), name, depth - 1);
        if (f) return f;
      }
    }
    return null;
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

  /** Map a link found in a page to an in-app link or an uploaded attachment. */
  private resolveLink(href: string, baseDir: string, pageId: string): string | undefined {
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
    return undefined;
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
          const v = tr.querySelector('td')?.textContent?.trim() ?? '';
          if (k) propLines[k] = v;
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
        // Notion exports callouts as raw <aside> HTML; keep their text as a quote.
        md = md.replace(/<aside>([\s\S]*?)<\/aside>/g, (_, inner: string) =>
          inner
            .replace(/<[^>]+>/g, '')
            .trim()
            .split('\n')
            .map((l) => '> ' + l.trim())
            .join('\n'),
        );
        blocks = await markdownToBlocks(md);
      }
    } catch (e) {
      this.report.warnings.push(`Could not format "${n.title}", imported as plain text: ${(e as Error).message}`);
      blocks = [{ type: 'codeBlock', props: { language: 'text' }, content: [{ type: 'text', text: raw, styles: {} }] as never }];
    }
    rewriteUrls(blocks, (url) => this.resolveLink(url, baseDir, n.newId));
    return { blocks, propLines };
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

  private databaseFromCsv(n: Node): { columns: Column[]; rows: Record<string, string>[] } {
    const table = parseCsv(fs.readFileSync(n.csv!, 'utf8'));
    const header = table[0] ?? ['Name'];
    const rows = table.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])));
    return { columns: this.makeColumns(header, rows), rows };
  }

  private databaseFromHtml(n: Node): { columns: Column[]; rows: Record<string, string>[]; links: (string | null)[] } {
    const doc = new JSDOM(fs.readFileSync(n.dbHtml!, 'utf8')).window.document;
    const t = doc.querySelector('.page-title')?.textContent?.trim();
    if (t) n.title = t;
    const table = doc.querySelector('table.collection-content');
    const header = [...(table?.querySelectorAll('thead th') ?? [])].map((th) => th.textContent?.trim() || 'Column');
    const titleIdx = Math.max(0, [...(table?.querySelectorAll('tbody tr:first-child td') ?? [])].findIndex((td) => td.classList.contains('cell-title')));
    if (titleIdx > 0) header.unshift(header.splice(titleIdx, 1)[0]);
    const rows: Record<string, string>[] = [];
    const links: (string | null)[] = [];
    for (const tr of table?.querySelectorAll('tbody tr') ?? []) {
      const tds = [...tr.querySelectorAll('td')];
      if (titleIdx > 0) tds.unshift(tds.splice(titleIdx, 1)[0]);
      rows.push(Object.fromEntries(header.map((h, i) => [h, tds[i]?.textContent?.trim() ?? ''])));
      const a = tds[0]?.querySelector('a')?.getAttribute('href');
      links.push(a ? path.resolve(path.dirname(n.dbHtml!), safeDecode(a)) : null);
    }
    return { columns: this.makeColumns(header, rows), rows, links };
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

  async run(opts: { parentId?: string | null } = {}): Promise<ImportReport> {
    this.readOrder();
    this.scan();
    this.report.format = this.sawMd && this.sawHtml ? 'mixed' : this.sawMd ? 'markdown' : this.sawHtml ? 'html' : 'empty';
    for (const n of this.nodes.values()) {
      const p = n.file ?? n.csv;
      if (p && this.order.has(p)) n.order = this.order.get(p)!;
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

    const create = async (n: Node, parentNewId: string | null, columns: Column[] | null, rowValues?: Record<string, string>) => {
      try {
        const keepTitle = rowValues ? n.title : null;
        const { blocks, propLines } = await this.pageContent(n, columns);
        if (keepTitle) n.title = keepTitle;
        let props: Record<string, PropValue> | null = null;
        if (columns) {
          const values = rowValues ?? propLines;
          props = {};
          for (const c of columns) if (c.type !== 'title' && values[c.name] !== undefined) props[c.id] = convertValue(c.type, values[c.name]);
          if (!n.title && rowValues) n.title = (rowValues[columns[0].name] ?? '').trim();
        }
        let schema: Column[] | null = null;
        let dbRows: Record<string, string>[] = [];
        let dbLinks: (string | null)[] = [];
        if (n.kind === 'database') {
          if (n.csv) ({ columns: schema, rows: dbRows } = this.databaseFromCsv(n));
          else if (n.dbHtml) ({ columns: schema, rows: dbRows, links: dbLinks } = this.databaseFromHtml(n));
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
            await create(rowNode, n.newId, schema, r);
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
    return this.report;
  }
}

export async function importNotionFolder(store: Store, files: Files, dir: string, opts: { parentId?: string | null } = {}) {
  return new NotionImporter(store, files, dir).run(opts);
}
