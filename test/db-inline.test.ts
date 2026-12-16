import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/server/db.js';
import { Store } from '../src/server/store.js';
import { layout, pageMarkdown, embeddedDatabases } from '../src/server/render.js';
import { blocksToText } from '../src/server/text.js';
import { blocksToMarkdown } from '../src/server/convert.js';
import { MD_COLUMNS, MD_ROWS } from '../src/shared/dbblock.js';
import { serverEditor } from '../src/server/editor.js';

const para = (text: string) => ({ type: 'paragraph', props: {}, content: [{ type: 'text', text, styles: {} }], children: [] });
const dbBlock = (dbId: string) => ({ type: 'database', props: { dbId, viewId: '' }, children: [] });

function setup() {
  const store = new Store(openDb(fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-dbi-'))));
  const page = store.create({ title: 'Deal notes' });
  const db = store.create({ parentId: page.id, kind: 'database', title: 'Showings' });
  store.setSchema(db.id, [
    { id: 'title', name: 'Name', type: 'title' },
    { id: 'units', name: 'Units', type: 'number' },
    { id: 'double', name: 'Double', type: 'formula', formula: 'prop("Units") * 2' },
    { id: 'notes', name: 'Notes', type: 'text' },
  ] as never);
  store.create({ parentId: db.id, title: 'Oak Ridge', props: { units: 120, notes: 'has | pipe\nand a new line' } });
  store.create({ parentId: db.id, title: 'Pine Court', props: { units: 340 } });
  const save = (content: unknown[]) =>
    store.save(page.id, { baseRev: store.row(page.id)!.head_rev, content: content as never, clientId: 'x' });
  return { store, page, db, save };
}

describe('inline database block', () => {
  it('Markdown: a link to the CSV next to the page, titled with the database, then a table of rows', async () => {
    const { store, page, db, save } = setup();
    save([para('Before'), dbBlock(db.id), para('After')]);
    const md = await pageMarkdown(store, page.id, layout(store), () => '');
    // The database lives inside the page, so its CSV is in the page's folder.
    expect(md).toContain('[Showings](Deal%20notes/Showings.csv)');
    expect(md).toMatch(/\|\s*Name\s*\|\s*Units\s*\|\s*Double\s*\|\s*Notes\s*\|/);
    expect(md).toMatch(/\|\s*Oak Ridge\s*\|\s*120\s*\|\s*240\s*\|/); // the formula is computed by the engine
    expect(md).toMatch(/\|\s*Pine Court\s*\|\s*340\s*\|\s*680\s*\|/);
    expect(md).toContain('has \\| pipe and a new line'); // a cell never breaks the table
    expect(md.indexOf('Before')).toBeLessThan(md.indexOf('[Showings]'));
    expect(md.indexOf('Pine Court')).toBeLessThan(md.indexOf('After'));
    // The stored page itself is untouched.
    expect(store.get(page.id).content[1]).toMatchObject({ type: 'database', props: { dbId: db.id } });
  });

  it('a linked view of a database elsewhere links to that CSV with a path relative to the page', async () => {
    const { store, db } = setup();
    const folder = store.create({ title: 'Folder' });
    const other = store.create({ parentId: folder.id, title: 'Weekly' });
    store.save(other.id, { baseRev: 1, content: [dbBlock(db.id)] as never, clientId: 'x' });
    const md = await pageMarkdown(store, other.id, layout(store), () => '');
    expect(md).toContain('[Showings](../Deal%20notes/Showings.csv)');
    expect(md).toContain('Oak Ridge');
  });

  it(`shows the title plus at most ${MD_COLUMNS} columns and ${MD_ROWS} rows`, async () => {
    const { store, page, db, save } = setup();
    const cols = Array.from({ length: MD_COLUMNS + 3 }, (_, i) => ({ id: `c${i}`, name: `Col ${i}`, type: 'text' }));
    store.setSchema(db.id, [{ id: 'title', name: 'Name', type: 'title' }, ...cols] as never);
    for (let i = 0; i < MD_ROWS + 5; i++) store.create({ parentId: db.id, title: `Row ${i}` });
    save([dbBlock(db.id)]);
    const md = await pageMarkdown(store, page.id, layout(store), () => '');
    expect(md).toContain(`Col ${MD_COLUMNS - 1}`);
    expect(md).not.toContain(`Col ${MD_COLUMNS}`);
    const total = MD_ROWS + 5 + 2;
    expect(md).toContain(`${total - MD_ROWS} more rows in the CSV.`);
  });

  it('a database in the trash or gone is said plainly, and the page still renders', async () => {
    const { store, page, db, save } = setup();
    save([dbBlock(db.id), dbBlock('00000000-0000-0000-0000-000000000000'), dbBlock('')]);
    store.trash(db.id);
    // The page keeps the block; only the database went to the trash.
    expect(store.get(page.id).content[0]).toMatchObject({ type: 'database' });
    const md = await pageMarkdown(store, page.id, layout(store), () => '');
    expect(md).toContain('Database “Showings” is in the trash.');
    expect(md).toContain('This database no longer exists.');
  });

  it('search text and the plain converters handle the block without crashing', async () => {
    const blocks = [para('Hello'), dbBlock('x'), { ...para('Inside'), children: [dbBlock('y')] }];
    expect(blocksToText(blocks as never)).toBe('Hello\nInside');
    const md = await blocksToMarkdown(blocks as never);
    expect(md).toContain('Hello');
    expect(md).toContain('/p/x');
  });

  it('live editing keeps the block and its props through the shared Yjs document', () => {
    const blocks = [para('a'), { type: 'database', props: { dbId: 'db-1', viewId: 'v-2' }, children: [] }, para('b')];
    const ed = serverEditor();
    const back = ed.yDocToBlocks(ed.blocksToYDoc(blocks as never, 'document-store'), 'document-store') as any[];
    expect(back.map((b) => b.type)).toEqual(['paragraph', 'database', 'paragraph']);
    expect(back[1].props).toEqual({ dbId: 'db-1', viewId: 'v-2' });
  });

  it('lists the databases a page shows, nested blocks included', () => {
    const blocks = [dbBlock('a'), { ...para('x'), children: [dbBlock('b'), dbBlock('')] }, dbBlock('a')];
    expect([...embeddedDatabases(blocks as never)]).toEqual(['a', 'b']);
  });

  it('deleting the block from the page keeps the database and its rows', () => {
    const { store, db, save } = setup();
    save([para('x'), dbBlock(db.id)]);
    save([para('x')]);
    expect(store.row(db.id)!.deleted_at).toBeNull();
    expect(store.database(db.id).rows.map((r) => r.title)).toEqual(['Oak Ridge', 'Pine Court']);
  });
});
