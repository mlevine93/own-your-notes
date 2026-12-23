// Runs the importer against two real Notion exports (see test/fixtures/NOTICE.md).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/server/db.js';
import { Store } from '../src/server/store.js';
import { Files } from '../src/server/files.js';
import { extractNotionExport } from '../src/server/import/unzip.js';
import { importNotionFolder, parseNotionDate, inferType } from '../src/server/import/notion.js';
import { parseCsv } from '../src/server/import/csv.js';
import { blocksToText } from '../src/server/convert.js';

const fx = (n: string) => path.join(__dirname, 'fixtures', n);

async function run(zip: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-imp-'));
  const db = openDb(dir);
  const store = new Store(db);
  const files = new Files(db, dir);
  const src = await extractNotionExport(zip, path.join(dir, 'x'));
  const report = await importNotionFolder(store, files, src);
  return { store, files, report };
}

describe('Notion Markdown & CSV export', () => {
  it('imports every page, the database and its rows', async () => {
    const { store, report } = await run(fx('notion-markdown-export.zip'));
    expect(report.format).toBe('markdown');
    // 281 files in the zip: 1 index.html, 2 CSVs for one database, 278 .md files
    // (8 normal pages + 270 row pages). The CSV has 269 rows; 11 row pages use relative
    // dates like "@Today" as titles and are matched to CSV rows by their values.
    expect(report.databases).toBe(1);
    expect(report.rows).toBe(270);
    expect(report.pages).toBe(8);
    const tree = store.tree() as any[];
    expect(tree.filter((p) => !p.parent_id).map((p) => p.title)).toEqual(
      expect.arrayContaining(['Home', 'Journal', 'Project Planner', 'Weekly To-do List', 'Getting Started on Mobile', 'Habit Tracker']),
    );
  });

  it('keeps database columns with sensible types and values', async () => {
    const { store } = await run(fx('notion-markdown-export.zip'));
    const dbPage = (store.tree() as any[]).find((p) => p.kind === 'database');
    const { page, rows } = store.database(dbPage.id);
    expect(page.schema!.map((c) => [c.name, c.type])).toEqual([
      ['Date', 'title'],
      ['Ran today', 'checkbox'],
      ['Meditated', 'checkbox'],
      ['Practiced guitar', 'checkbox'],
      ['Full date', 'date'],
    ]);
    const row = rows.find((r) => r.title === '@May 2, 2025')!;
    expect(row.props).toMatchObject({ c1: false, c2: false, c3: false, c4: '2025-05-02T06:10' });
    // Property lines are moved into columns, not left in the page body.
    expect(blocksToText(store.get(row.id).content)).not.toContain('Ran today: No');
  });

  it('turns links between exported pages into in-app links', async () => {
    const { store } = await run(fx('notion-markdown-export.zip'));
    const home = (store.tree() as any[]).find((p) => p.title === 'Home' && !p.parent_id);
    const json = JSON.stringify(store.get(home.id).content);
    const myTasks = (store.tree() as any[]).find((p) => p.title === 'My tasks');
    expect(json).toContain(`/p/${myTasks.id}`);
  });

  it('fills "Linked from" on imported pages', async () => {
    const { store } = await run(fx('notion-markdown-export.zip'));
    const id = (t: string) => (store.tree() as any[]).find((p) => p.title === t).id;
    const from = (t: string) => store.backlinks(id(t)).map((b) => b.title);
    // Read off the export's own files: Home links to these two, Getting Started on Mobile to this one.
    expect(from('My tasks')).toEqual(['Home']);
    expect(from('Home views')).toEqual(['Home']);
    expect(from('Example sub page')).toEqual(['Getting Started on Mobile']);
    expect(from('Journal')).toEqual([]);
  });

  it('keeps the words of a link to a file Notion left out, and reports it', async () => {
    const { store, report } = await run(fx('notion-markdown-export.zip'));
    const home = (store.tree() as any[]).find((p) => p.title === 'Home');
    const content = store.get(home.id).content;
    // Two linked views named "Untitled" are linked from Home, but their .csv files are not in the zip.
    expect(blocksToText(content).match(/Untitled/g)).toHaveLength(2);
    expect(JSON.stringify(content)).not.toContain('.csv');
    expect(report.warnings.filter((w) => w.startsWith('Link not found'))).toHaveLength(2);
  });

  it('keeps an address someone typed without https://', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-addr-'));
    const src = path.join(dir, 'export');
    fs.mkdirSync(src);
    fs.writeFileSync(path.join(src, `Links ${'a'.repeat(32)}.md`), '# Links\n\nSee [our site](example.com/about) and **[gone](Gone%20' + 'b'.repeat(32) + '.md)** today.\n');
    const db = openDb(dir);
    const store = new Store(db);
    await importNotionFolder(store, new Files(db, dir), src);
    const content = store.get((store.tree() as any[])[0].id).content;
    expect(JSON.stringify(content)).toContain('example.com/about');
    expect(JSON.stringify(content)).not.toContain('Gone%20');
    expect(blocksToText(content)).toContain('See our site and gone today.');
  });

  it('names the page to open afterwards, in an empty workspace or not', async () => {
    const { store, files, report } = await run(fx('notion-markdown-export.zip'));
    expect(report.rootId).toBeNull();
    const first = (store.tree() as any[]).find((p) => !p.parent_id);
    expect(report.openId).toBe(first.id);
    const src = await extractNotionExport(fx('notion-html-export.zip'), fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-again-')));
    const again = await importNotionFolder(store, files, src);
    expect(again.openId).toBe(again.rootId);
    // The page that holds a second import is ours, so it isn't in the count.
    expect(again.pages).toBe(4);
  });

  it('puts databases that sit inside a page back inside it', async () => {
    // Laid out as Notion's Markdown export lays out a page with an inline database:
    // the page's .md holds a line with only a link to the database's CSV in the page's folder.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-inl-'));
    const src = path.join(dir, 'export');
    const pid = 'a'.repeat(32), did = 'b'.repeat(32), oid = 'c'.repeat(32);
    fs.mkdirSync(path.join(src, `Plans ${pid}`), { recursive: true });
    fs.writeFileSync(
      path.join(src, `Plans ${pid}.md`),
      `# Plans\n\nBefore the table.\n\n[Tasks](Plans%20${pid}/Tasks%20${did}.csv)\n\nSee [Tasks](Plans%20${pid}/Tasks%20${did}.csv) for more.\n\n[Other](Other%20${oid}.csv)\n`,
    );
    fs.writeFileSync(path.join(src, `Plans ${pid}`, `Tasks ${did}.csv`), '\uFEFFName,Done\nBuy milk,Yes\nCall Sam,No\n');
    fs.writeFileSync(path.join(src, `Other ${oid}.csv`), 'Name\nOne\n');
    const db = openDb(dir);
    const store = new Store(db);
    const report = await importNotionFolder(store, new Files(db, dir), src);
    const tree = store.tree() as any[];
    const plans = tree.find((p) => p.title === 'Plans');
    const tasks = tree.find((p) => p.title === 'Tasks' && p.kind === 'database');
    const other = tree.find((p) => p.title === 'Other' && p.kind === 'database');
    expect(tasks.parent_id).toBe(plans.id);
    const blocks = store.get(plans.id).content as any[];
    expect(blocks.map((b) => b.type)).toEqual(['paragraph', 'database', 'paragraph', 'paragraph']);
    expect(blocks[1].props).toEqual({ dbId: tasks.id, viewId: '' });
    // A link inside a sentence stays a link; so does a lone link to a database that isn't this page's.
    expect(JSON.stringify(blocks[2].content)).toContain(`/p/${tasks.id}`);
    expect(JSON.stringify(blocks[3].content)).toContain(`/p/${other.id}`);
    expect(report.inlineDatabases).toBe(1);
    expect(store.database(tasks.id).rows).toHaveLength(2);
  });
});

describe('Notion HTML export', () => {
  it('fills "Linked from" on imported pages', async () => {
    const { store } = await run(fx('notion-html-export.zip'));
    const from = (t: string) => store.backlinks((store.tree() as any[]).find((p) => p.title === t).id).map((b) => b.title).sort();
    expect(from('Block Reference')).toEqual(['Formatting Tests', 'Notion-Testspace']);
    expect(from('Attachment Tests')).toEqual(['Notion-Testspace']);
    // It links to itself too, which is not listed.
    expect(from('Formatting Tests')).toEqual(['Notion-Testspace']);
  });

  it('imports pages, attachments, to-dos, toggles and callouts', async () => {
    const { store, report, files } = await run(fx('notion-html-export.zip'));
    expect(report.format).toBe('html');
    expect(report.pages).toBe(4);
    expect(report.attachments).toBe(5);
    expect(files.all()).toHaveLength(5);
    const ref = (store.tree() as any[]).find((p) => p.title === 'Block Reference');
    const types = store.get(ref.id).content.map((b) => b.type);
    for (const t of ['heading', 'checkListItem', 'toggleListItem', 'bulletListItem', 'numberedListItem', 'codeBlock', 'quote', 'callout', 'equation', 'toc']) expect(types).toContain(t);
    const refJson = JSON.stringify(store.get(ref.id).content);
    expect(refJson).not.toContain('\u27e6oyn'); // no marker left behind
    const callouts = store.get(ref.id).content.filter((b) => b.type === 'callout') as any[];
    expect(callouts[0].props).toEqual({ icon: '💡', tone: 'gray' });
    expect(callouts[0].content[0].text).toBe('This is a callout block with an emoji icon…');
    expect(callouts.find((c) => c.content[0]?.text === 'This is a callout block with no icon…').props.icon).toBe('');
    const eq = store.get(ref.id).content.find((b) => b.type === 'equation') as any;
    expect(eq.props.latex).toContain('f(\\theta)=e^{i\\theta}');
    // inline equations inside text, and callouts nested in callouts
    const fmt = (store.tree() as any[]).find((p) => p.title === 'Formatting Tests');
    const fc = JSON.stringify(store.get(fmt.id).content);
    expect(fc).toContain('{"type":"text","text":"where ","styles":{}},{"type":"math","props":{"latex":"t"}},{"type":"text","text":" is time.","styles":{}}');
    expect(fc).toContain('Title for Double-Nested Callout');
    expect(fc).not.toContain('\u27e6oyn');
    const att = (store.tree() as any[]).find((p) => p.title === 'Attachment Tests');
    const urls = JSON.stringify(store.get(att.id).content).match(/\/files\/[0-9a-f-]{36}\//g) ?? [];
    expect(urls.length).toBeGreaterThanOrEqual(5);
    // A web bookmark keeps its card; an embedded webpage stays an embed with its caption.
    const media = store.get(ref.id).content as any[];
    const bm = media.find((b) => b.type === 'bookmark');
    expect(bm.props).toMatchObject({ url: 'https://w.wiki/Wz6', title: 'Cat', site: 'w.wiki' });
    expect(bm.props.description).toMatch(/^The cat, also referred to as the domestic cat/);
    expect(bm.props.image).toMatch(/^https:\/\/upload\.wikimedia\.org\/.+Cat_August_2010-4\.jpg$/);
    expect(media.find((b) => b.type === 'embed').props).toEqual({ url: 'https://w.wiki/Wz6', caption: 'Embedded webpage', height: 0 });
    expect(refJson).not.toContain('bookmark-title');
    // Pages link to each other in-app.
    const top = (store.tree() as any[]).find((p) => p.title === 'Notion-Testspace');
    expect(JSON.stringify(store.get(top.id).content)).toContain(`/p/${ref.id}`);
  });
});

describe('Notion HTML export: page icons and covers', () => {
  // Header markup as Notion's HTML export writes it (class names match the export's own CSS in
  // the real fixture: .page-header-icon, .page-header-icon-with-cover, .icon, .page-cover-image).
  it('keeps emoji icons, covers from inside the export and cover links', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-imp-'));
    const src = path.join(dir, 'export');
    const a = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const b = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    fs.mkdirSync(path.join(src, `Deals ${a}`), { recursive: true });
    fs.writeFileSync(path.join(src, `Deals ${a}`, 'cover.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const page = (title: string, header: string) =>
      `<html><head><meta charset="utf-8"/></head><body><article class="page sans">` +
      `<header>${header}<h1 class="page-title">${title}</h1></header><div class="page-body"><p>Body of ${title}</p></div></article></body></html>`;
    fs.writeFileSync(
      path.join(src, `Deals ${a}.html`),
      page('Deals', `<img class="page-cover-image" src="Deals%20${a}/cover.png" style="object-position:center 50%"/><div class="page-header-icon page-header-icon-with-cover"><span class="icon">🏢</span></div>`),
    );
    fs.writeFileSync(
      path.join(src, `Brokers ${b}.html`),
      page('Brokers', `<img class="page-cover-image" src="https://www.notion.so/images/page-cover/gradients_8.png"/><div class="page-header-icon page-header-icon-with-cover"><img class="icon" src="Brokers%20${b}/logo.png"/></div>`),
    );
    const db = openDb(dir);
    const store = new Store(db);
    const files = new Files(db, dir);
    const report = await importNotionFolder(store, files, src);
    const get = (t: string) => store.get((store.tree() as any[]).find((p) => p.title === t).id);
    expect(get('Deals').icon).toBe('🏢');
    expect(get('Deals').cover).toMatch(/^\/files\/[0-9a-f-]{36}\/cover\.png$/);
    expect(get('Brokers').cover).toBe('https://www.notion.so/images/page-cover/gradients_8.png');
    expect(get('Brokers').icon).toBeNull();
    expect(report.warnings.join('\n')).toContain('"Brokers" has a picture as its icon');
  });
});

describe('import helpers', () => {
  it('parses Notion dates', () => {
    expect(parseNotionDate('December 4, 2024 8:45 AM')).toBe('2024-12-04T08:45');
    expect(parseNotionDate('May 2, 2025 12:10 PM')).toBe('2025-05-02T12:10');
    expect(parseNotionDate('January 1, 2025 12:05 AM')).toBe('2025-01-01T00:05');
    expect(parseNotionDate('@March 1, 2025')).toBe('2025-03-01');
    expect(parseNotionDate('Smarch 1, 2025')).toBeNull();
    expect(parseNotionDate('hello')).toBeNull();
  });
  it('infers column types conservatively', () => {
    expect(inferType(['Yes', 'No', ''])).toBe('checkbox');
    expect(inferType(['1', '2.5', '1,000'])).toBe('number');
    expect(inferType(['Todo', 'Done', 'Todo', 'Doing', 'Done'])).toBe('select');
    expect(inferType(['a, b', 'c', 'a, b', 'c'])).toBe('text');
    expect(inferType(['one-off note', 'another'])).toBe('text');
  });
  it('a column is numbers only if no value would lose digits', () => {
    for (const v of [['02139', '10001'], ['1234567890123456789', '1234567890123456788'], ['0617555123'], ['1.10', '1.1'], ['1.9', '1.10', '2.0.1'], ['1,2', '3,4'], ['02139.50']])
      expect(inferType(v)).toBe('text');
    for (const v of [['0', '-3', '0.5'], ['1,234,567.8', '12'], ['12.50', '9.00', '1,250.75', '-3.10', '100'], ['0.00', '100.00'], ['']])
      expect(inferType(v)).toBe(v[0] ? 'number' : 'text');
  });
  it('zip codes and long ids arrive with every digit', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-digits-'));
    fs.writeFileSync(path.join(root, 'Parcels 0123456789abcdef0123456789abcdef.csv'), 'Name,Zip,Parcel,Units\nA,02139,1234567890123456789,"1,200"\nB,10001,1234567890123456788,40\n');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-digits-data-'));
    const sql = openDb(dir);
    const s = new Store(sql);
    try {
      await importNotionFolder(s, new Files(sql, dir), root);
      const db = (s.tree() as any[]).find((x) => x.kind === 'database')!;
      const rows = s.database(db.id).rows as { props: Record<string, unknown> }[];
      expect(rows.map((r) => [r.props.c1, r.props.c2, r.props.c3])).toEqual([['02139', '1234567890123456789', 1200], ['10001', '1234567890123456788', 40]]);
    } finally {
      sql.close();
      for (const d of [root, dir]) fs.rmSync(d, { recursive: true, force: true });
    }
  });
  it('parses CSV with quotes, newlines and BOM', () => {
    expect(parseCsv('﻿a,b\r\n"x, y","line1\nline2"\r\n"he said ""hi""",\r\n')).toEqual([
      ['a', 'b'],
      ['x, y', 'line1\nline2'],
      ['he said "hi"', ''],
    ]);
  });
});

describe('Notion sidebar order', () => {
  it('top level follows index.html; subpages follow where the parent page links them', async () => {
    const { store } = await run(fx('notion-markdown-export.zip'));
    const tree = store.tree() as any[];
    expect(tree.filter((p) => !p.parent_id && !p.is_row).map((p) => p.title)).toEqual([
      'Getting Started on Mobile', 'Habit Tracker', 'Weekly To-do List', 'Journal', 'Project Planner', 'Home',
    ]);
  });

  it('reads every part of a split export, and puts subpages in the order the page shows them', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-order-'));
    const db = openDb(dir);
    const store = new Store(db);
    const files = new Files(db, dir);
    const src = path.join(dir, 'x');
    const id = (n: number) => n.toString(16).padStart(32, '0');
    const md = (rel: string, body: string) => {
      fs.mkdirSync(path.dirname(path.join(src, rel)), { recursive: true });
      fs.writeFileSync(path.join(src, rel), body);
    };
    // Part 1: "Zebra" first, though its name sorts last. Part 2: "Apple", only in its own index.
    md(`Part-1/Zebra ${id(1)}.md`, '# Zebra\n');
    md(`Part-1/Parent ${id(2)}.md`, `# Parent\n\n[Second](Parent%20${id(2)}/Second%20${id(5)}.md)\n\n[First](Parent%20${id(2)}/First%20${id(4)}.md)\n`);
    md(`Part-1/Parent ${id(2)}/First ${id(4)}.md`, '# First\n');
    md(`Part-1/Parent ${id(2)}/Second ${id(5)}.md`, '# Second\n');
    md(`Part-1/index.html`, `<ul><li><ul id="id::${id(1)}"><a href="Zebra ${id(1)}.md">Zebra</a></ul></li><li><ul id="id::${id(2)}"><a href="Parent ${id(2)}.md">Parent</a><li><ul id="id::${id(4)}"></ul></li><li><ul id="id::${id(5)}"></ul></li></ul></li></ul>`);
    md(`Part-2/Apple ${id(3)}.md`, '# Apple\n');
    md(`Part-2/index.html`, `<ul><li><ul id="id::${id(3)}"><a href="Apple ${id(3)}.md">Apple</a></ul></li></ul>`);
    await importNotionFolder(store, files, src);
    const tree = store.tree() as any[];
    const kids = (parent: string | null) => tree.filter((p) => p.parent_id === parent).map((p) => p.title);
    expect(kids(null)).toEqual(['Zebra', 'Parent', 'Apple']);
    const parent = tree.find((p) => p.title === 'Parent');
    // The index lists First before Second (by id); the page shows Second first, and Notion's sidebar follows the page.
    expect(kids(parent.id)).toEqual(['Second', 'First']);
  });
});
