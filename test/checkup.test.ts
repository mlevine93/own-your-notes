// The Notion Checkup's zip reader and block count, against two real Notion exports and hand-made zips.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import yazl from 'yazl';
import { readExport, readZip, cleanPath, ZipError } from '../src/shared/unzip-web.js';
import { checkExport, htmlBlocks, htmlRows, markdownBlocks, share, NotAnExport } from '../src/shared/checkup.js';
import { extractNotionExport } from '../src/server/import/unzip.js';
import { openDb } from '../src/server/db.js';
import { Store } from '../src/server/store.js';
import { Files } from '../src/server/files.js';
import { importNotionFolder } from '../src/server/import/notion.js';

const fx = (n: string) => path.join(__dirname, 'fixtures', n);
const load = (n: string) => new Blob([fs.readFileSync(fx(n))]);

async function zip(files: Record<string, string | Buffer>, opts: { compress?: boolean; forceZip64Format?: boolean } = {}): Promise<Buffer<ArrayBuffer>> {
  const z = new yazl.ZipFile();
  for (const [k, v] of Object.entries(files)) z.addBuffer(Buffer.from(v), k, { compress: opts.compress ?? true, forceZip64Format: opts.forceZip64Format });
  z.end({ forceZip64Format: opts.forceZip64Format } as never);
  const out: Buffer[] = [];
  for await (const c of z.outputStream) out.push(c as Buffer);
  return Buffer.concat(out) as Buffer<ArrayBuffer>;
}
const A = 'a'.repeat(32), B = 'b'.repeat(32), C = 'c'.repeat(32), D = 'd'.repeat(32);
const uuid = (c: string) => [8, 4, 4, 4, 12].map((n) => c.repeat(n)).join('-');
const count = async (files: Record<string, string>) => checkExport(await readExport([new Blob([await zip(files)])]));

describe('reading zips in the browser', () => {
  for (const n of ['notion-markdown-export.zip', 'notion-html-export.zip'])
    it(`finds the same files with the same bytes as the server's unzip: ${n}`, async () => {
      const dir = await extractNotionExport(fx(n), fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-unz-')));
      const disk = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name)));
      const mine = await readExport([load(n)]);
      expect(mine.map((e) => e.path).sort()).toEqual(disk.sort());
      for (const e of mine) expect(Buffer.from(await (await e.blob()).arrayBuffer()).equals(fs.readFileSync(path.join(dir, e.path)))).toBe(true);
    });

  it('opens parts nested in one zip or chosen together, stored or packed, and zip64', async () => {
    const p1 = await zip({ [`One ${A}.md`]: '# One', 'index.html': 'x' });
    const p2 = await zip({ [`Two ${B}.md`]: '# Two', 'index.html': 'y' }, { forceZip64Format: true });
    const names = (es: { path: string }[]) => es.map((e) => e.path).filter((p) => p.endsWith('.md')).sort();
    for (const compress of [true, false]) {
      const one = await readExport([new Blob([await zip({ 'Export-1-Part-1.zip': p1, 'Export-1-Part-2.zip': p2 }, { compress })])]);
      expect(names(one)).toEqual([`One ${A}.md`, `Two ${B}.md`]);
      expect(await one.find((e) => e.path === 'index.html')!.text()).toBe('x\ny'); // both parts' page lists
    }
    const two = await readExport([new Blob([p1]), new Blob([p2])]);
    expect(names(two)).toEqual([`One ${A}.md`, `Two ${B}.md`]);
    expect(await two.find((e) => e.path.startsWith('Two'))!.text()).toBe('# Two');
  });

  it("leaves someone's attached .zip alone", async () => {
    const es = await readExport([new Blob([await zip({ [`One ${A}.md`]: '# One', [`One ${A}/photos.zip`]: await zip({ 'a.jpg': 'x' }) })])]);
    expect(es.map((e) => e.path).sort()).toEqual([`One ${A}.md`, `One ${A}/photos.zip`].sort());
  });

  it('refuses a file that is not a zip, or is cut short', async () => {
    await expect(readZip(new Blob(['hello']))).rejects.toThrow(ZipError);
    const z = fs.readFileSync(fx('notion-markdown-export.zip'));
    await expect(readExport([new Blob([z.subarray(0, 5000)])])).rejects.toThrow(ZipError);
    await expect(readExport([new Blob([z.subarray(5000)])])).rejects.toThrow(ZipError);
  });

  it('keeps paths inside the export', () => {
    expect(cleanPath('../../etc/passwd')).toBe('etc/passwd');
    expect(cleanPath('a\\b/./c/../d')).toBe('a/b/d');
  });
});

describe('counting a real export', () => {
  it('Markdown & CSV: pages, database and rows match the importer', async () => {
    const r = await checkExport(await readExport([load('notion-markdown-export.zip')]));
    // The same 8 pages, 1 database and 270 rows the importer brings in (notion-import.test.ts).
    expect(r).toMatchObject({ format: 'markdown', pages: 8, databases: 1, rows: 270, files: 0 });
    // Home links to three databases and two pages; the export left four of those files out.
    expect(r.missingLinks).toBe(4);
  });

  it('Markdown & CSV: page content is close to what the importer builds, block for block', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-chk-'));
    const db = openDb(dir);
    const store = new Store(db);
    await importNotionFolder(store, new Files(db, dir), await extractNotionExport(fx('notion-markdown-export.zip'), path.join(dir, 'x')));
    const size = (bs: any[]): number => bs.reduce((n, b) => n + (b.type === 'paragraph' && !b.content?.length ? 0 : 1) + size(b.children ?? []), 0); // the editor ends each page with an empty line
    const imported = (store.tree() as any[]).reduce((n, p) => n + size(store.get(p.id).content as any[]), 0);
    const r = await checkExport(await readExport([load('notion-markdown-export.zip')]));
    const content = r.blocks - r.pages - r.databases - r.rows;
    expect(content).toBeGreaterThan(40);
    // The importer adds a line for each link to a page inside a page; the count has that page already.
    expect(Math.abs(imported - content)).toBeLessThanOrEqual(8);
  });

  it('HTML: counts every block id Notion wrote, once', async () => {
    const es = await readExport([load('notion-html-export.zip')]);
    const want = new Set<string>();
    let toggles = 0;
    for (const e of es.filter((x) => x.path.endsWith('.html') && !x.path.endsWith('index.html'))) {
      const doc = new JSDOM(await e.text()).window.document;
      for (const el of doc.querySelectorAll('[id]')) if (/^[0-9a-f-]{36}$/.test(el.id)) want.add(el.id);
      toggles += [...doc.querySelectorAll('details')].filter((d) => d.parentElement!.tagName !== 'LI').length;
    }
    const r = await checkExport(es);
    expect(toggles).toBeGreaterThan(0);
    expect(r.blocks).toBe(want.size + toggles);
    expect(r).toMatchObject({ format: 'html', pages: 4, databases: 0, rows: 0, files: 5, missingLinks: 0 });
  });
});

describe('counting rules', () => {
  it('Markdown: one per block, the way Notion splits them', () => {
    const md = (s: string, o = {}) => markdownBlocks(`# Title\n\n${s}`, o);
    expect(md('')).toBe(0);
    expect(md('One\nstill one\n\nTwo')).toBe(2);
    expect(md('## H\n\n- a\n    - b\n\n        under b\n- [ ]  todo\n1. n')).toBe(6);
    expect(md('```js\n# not a heading\n\n- not a list\n```')).toBe(1);
    expect(md('$$\nx\n$$\n\n---')).toBe(2);
    expect(md('| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |')).toBe(4); // the table and its 3 rows
    expect(md('> a\n> b')).toBe(1);
    expect(md('<aside>\n💡 note\n\nsecond line\n\n</aside>')).toBe(2);
    expect(md('![cat.png](x/cat.png)\n\ncat.png\n\nAfter')).toBe(2); // the caption isn't its own block
    expect(md('Name: x\nDue: May 1, 2025\n\nBody', { row: true })).toBe(1);
    expect(md('[Kid](Title/Kid.md)', { isChild: () => true })).toBe(0); // the page is counted as a page
    expect(md('[Elsewhere](Other.md)', { isChild: () => false })).toBe(1);
  });

  it('HTML: words that look like markup are not blocks', () => {
    const r = htmlBlocks(`<style><p id="${uuid('9')}"></style><body><p id="${uuid('1')}" class="">&lt;p id="${uuid('2')}"&gt;</p><h1 id="nope">x</h1></body>`);
    expect(r).toEqual({ ids: ['1'.repeat(32)], extra: 0 });
  });

  it('a database counts itself and each row once, with or without row pages', async () => {
    const r = await count({
      [`Tasks ${A}.csv`]: 'Name,Done\nOne,No\n',
      [`Tasks ${A}_all.csv`]: 'Name,Done\nOne,No\nTwo,Yes\nThree,No\n',
      [`Tasks ${A}/One ${B}.md`]: '# One\n\nDone: No\n\nHello',
    });
    expect(r).toMatchObject({ databases: 1, rows: 3, pages: 0, blocks: 1 + 3 + 1, missingLinks: 0 });
  });

  it('HTML databases: full page and inside a page', async () => {
    const table = (c: string) => `<table class="collection-content"><thead><tr><th>Name</th></tr></thead><tbody><tr id="${uuid(c)}"><td class="cell-title"><a href="x">R</a></td></tr><tr><td class="cell-title">S</td></tr></tbody></table>`;
    expect(htmlRows(table('b'))).toEqual({ tables: 1, rows: 2, ids: [B], plain: 1 });
    const page = (c: string, body: string) => `<html><body><article id="${uuid(c)}" class="page sans"><header></header><div class="page-body">${body}</div></article></body></html>`;
    const r = await count({
      [`Db ${A}.html`]: page('a', table('b')),
      [`Db ${A}/R ${B}.html`]: page('b', `<p id="${uuid('1')}">x</p>`),
      [`Page ${C}.html`]: page('c', `<p id="${uuid('2')}">x</p><div id="${uuid('e')}">${table('d')}</div>`),
      [`Page ${C}/R ${D}.html`]: page('d', ''),
    });
    // Db + 2 rows + a paragraph, then Page + a paragraph + an inline database + 2 rows.
    expect(r).toMatchObject({ pages: 1, databases: 2, rows: 4, blocks: 4 + 5 });
  });

  it('counts links to pages the export left out, once per page', async () => {
    const r = await count({ [`One ${A}.md`]: `# One\n\n[a](Two%20${B}.md) [a](Two%20${B}.md) [w](https://x.com/${C}.md) [f](One/pic.png)` });
    expect(r.missingLinks).toBe(1);
  });

  it('refuses a zip with no Notion pages', async () => {
    await expect(count({ 'photo.txt': 'x' })).rejects.toThrow(NotAnExport);
  });

  it('never rounds to "0%" or up to the cap', () => {
    expect([share(1), share(338), share(4999), share(5000), share(5001), share(7600), share(12000), share(123456)]).toEqual(['1%', '7%', '99%', '100%', '100%', '152%', '2.4×', '24×']);
  });
});
