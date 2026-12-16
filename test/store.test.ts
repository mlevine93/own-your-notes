import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import Database from 'better-sqlite3';
import { openDb } from '../src/server/db.js';
import { Store, COALESCE_MS } from '../src/server/store.js';
import { Files } from '../src/server/files.js';
import { Mirror, Snapshots } from '../src/server/mirror.js';

const p = (text: string) => [{ type: 'paragraph', content: [{ type: 'text', text, styles: {} }], children: [] }];

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-test-'));
}

describe('saving never loses content', () => {
  let clock = 1_000_000;
  let store: Store;
  beforeEach(() => {
    clock = 1_000_000;
    store = new Store(openDb(tmp()), () => clock);
  });

  it('saves a new version and bumps the head', () => {
    const page = store.create({ title: 'A' });
    const r = store.save(page.id, { baseRev: 1, content: p('hello'), clientId: 'x' });
    expect(r).toEqual({ ok: true, rev: 2 });
    expect(store.get(page.id).content[0].content).toEqual(p('hello')[0].content);
  });

  it('keeps a stale save as a conflict version instead of overwriting', () => {
    const page = store.create({ title: 'A' });
    store.save(page.id, { baseRev: 1, content: p('from laptop'), clientId: 'laptop' });
    const r = store.save(page.id, { baseRev: 1, content: p('from phone'), clientId: 'phone' });
    expect(r.ok).toBe(false);
    expect(store.get(page.id).content).toEqual(p('from laptop'));
    const hist = store.history(page.id) as any[];
    const conflict = hist.find((h) => h.source === 'conflict');
    expect(conflict).toBeTruthy();
    expect(store.revision(page.id, conflict.id).content).toEqual(p('from phone'));
  });

  it('folds rapid saves from one device, starts a new version after the window', () => {
    const page = store.create({ title: 'A' });
    let rev = 1;
    for (const t of ['a', 'ab', 'abc']) {
      clock += 1000;
      rev = (store.save(page.id, { baseRev: rev, content: p(t), clientId: 'x' }) as any).rev;
    }
    expect((store.history(page.id) as any[]).length).toBe(2); // create + one folded edit
    clock += COALESCE_MS + 1;
    rev = (store.save(page.id, { baseRev: rev, content: p('abcd'), clientId: 'x' }) as any).rev;
    expect((store.history(page.id) as any[]).length).toBe(3);
    // a different device never folds into someone else's version
    clock += 1000;
    store.save(page.id, { baseRev: rev, content: p('other'), clientId: 'y' });
    expect((store.history(page.id) as any[]).length).toBe(4);
  });

  it('restoring an old version keeps everything in between', () => {
    const page = store.create({ title: 'A' });
    store.save(page.id, { baseRev: 1, content: p('v2'), clientId: 'x' });
    clock += COALESCE_MS + 1;
    store.save(page.id, { baseRev: 2, content: p('v3'), clientId: 'x' });
    const first = (store.history(page.id) as any[]).find((h) => h.rev_no === 2);
    store.restoreRevision(page.id, first.id);
    expect(store.get(page.id).content).toEqual(p('v2'));
    expect((store.history(page.id) as any[]).map((h) => h.source).sort()).toEqual(['create', 'edit', 'edit', 'restore']);
  });

  it('property: any sequence of saves from many devices keeps the last state each device sent', () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ client: fc.constantFrom('a', 'b', 'c'), stale: fc.boolean(), wait: fc.nat(COALESCE_MS * 2), text: fc.string() }), {
          minLength: 1,
          maxLength: 40,
        }),
        (ops) => {
          const s = new Store(openDb(tmp()), () => clock);
          const page = s.create({ title: 'P' });
          const lastSent = new Map<string, string>();
          for (const op of ops) {
            clock += op.wait;
            const head = s.row(page.id)!.head_rev;
            s.save(page.id, { baseRev: op.stale ? head - 1 : head, content: p(op.text), clientId: op.client });
            lastSent.set(op.client, op.text);
          }
          // Invariant: the final text each device sent is in the page's history.
          const all = (s.history(page.id) as any[]).map((h) => JSON.stringify(s.revision(page.id, h.id).content));
          for (const text of lastSent.values()) expect(all).toContain(JSON.stringify(p(text)));
          s.db.close();
        },
      ),
      { numRuns: 150 },
    );
  });
});

describe('trash', () => {
  it('trashes and restores a page with its children', () => {
    const store = new Store(openDb(tmp()));
    const a = store.create({ title: 'A' });
    const b = store.create({ title: 'B', parentId: a.id });
    store.create({ title: 'C', parentId: b.id });
    store.trash(a.id);
    expect(store.tree()).toHaveLength(0);
    expect(store.trashList()).toHaveLength(1);
    store.restore(a.id);
    expect(store.tree()).toHaveLength(3);
  });

  it('a child trashed earlier stays trashed when its parent is restored', () => {
    const store = new Store(openDb(tmp()), (() => { let t = 0; return () => (t += 10); })());
    const a = store.create({ title: 'A' });
    const b = store.create({ title: 'B', parentId: a.id });
    store.trash(b.id);
    store.trash(a.id);
    store.restore(a.id);
    expect(store.tree().map((x: any) => x.title)).toEqual(['A']);
  });

  it('only emptyTrash deletes, and only trashed pages', () => {
    const store = new Store(openDb(tmp()));
    const keep = store.create({ title: 'Keep' });
    const del = store.create({ title: 'Delete me' });
    store.trash(del.id);
    expect(store.emptyTrash()).toBe(1);
    expect(store.get(keep.id).title).toBe('Keep');
    expect(() => store.get(del.id)).toThrow();
  });

  it('refuses to move a page inside itself', () => {
    const store = new Store(openDb(tmp()));
    const a = store.create({ title: 'A' });
    const b = store.create({ title: 'B', parentId: a.id });
    expect(() => store.move(a.id, b.id)).toThrow();
  });
});

describe('search', () => {
  it('finds pages by words in title and body, skips trashed pages', () => {
    const store = new Store(openDb(tmp()));
    const a = store.create({ title: 'Quarterly plan', content: p('Refinance the Austin property') });
    store.create({ title: 'Other', content: p('nothing here') });
    expect((store.search('austin') as any[]).map((r) => r.id)).toEqual([a.id]);
    expect((store.search('quart') as any[]).map((r) => r.id)).toEqual([a.id]);
    store.trash(a.id);
    expect(store.search('austin')).toHaveLength(0);
    expect(store.search('"; DROP TABLE pages; --')).toEqual([]);
  });
});

describe('markdown mirror and snapshots', () => {
  it('keeps a readable .md copy of every page and follows renames and moves', async () => {
    const dir = tmp();
    const db = openDb(dir);
    const store = new Store(db);
    const files = new Files(db, dir);
    const mirror = new Mirror(store, files, dir, 10_000);
    const a = store.create({ title: 'Projects' });
    const b = store.create({ title: 'Q1 plan', parentId: a.id, content: p('Buy more units') });
    const link = store.create({ title: 'Links', content: [{ type: 'paragraph', content: [{ type: 'link', href: `/p/${b.id}`, content: [{ type: 'text', text: 'plan', styles: {} }] }], children: [] }] as any });
    fs.writeFileSync(path.join(mirror.dir, 'my own file.txt'), 'not ours');
    await mirror.sync();
    const md = fs.readFileSync(path.join(mirror.dir, 'Projects/Q1 plan.md'), 'utf8');
    expect(md).toContain('# Q1 plan');
    expect(md).toContain('Buy more units');
    expect(fs.readFileSync(path.join(mirror.dir, 'Links.md'), 'utf8')).toContain('(Projects/Q1%20plan.md)');

    store.save(b.id, { baseRev: store.row(b.id)!.head_rev, title: 'Q1 plan v2' });
    store.move(b.id, null);
    await mirror.sync();
    expect(fs.existsSync(path.join(mirror.dir, 'Projects/Q1 plan.md'))).toBe(false);
    expect(fs.existsSync(path.join(mirror.dir, 'Q1 plan v2.md'))).toBe(true);
    expect(fs.readFileSync(path.join(mirror.dir, 'Links.md'), 'utf8')).toContain('(Q1%20plan%20v2.md)');

    store.trash(link.id);
    await mirror.sync();
    expect(fs.existsSync(path.join(mirror.dir, 'Links.md'))).toBe(false);
    expect(fs.readFileSync(path.join(mirror.dir, 'my own file.txt'), 'utf8')).toBe('not ours');
  });

  it('two pages with the same title get separate files', async () => {
    const dir = tmp();
    const db = openDb(dir);
    const store = new Store(db);
    const mirror = new Mirror(store, new Files(db, dir), dir, 10_000);
    store.create({ title: 'Notes', content: p('one') });
    store.create({ title: 'Notes', content: p('two') });
    store.create({ title: 'a/b: c?' });
    await mirror.sync();
    expect(fs.readFileSync(path.join(mirror.dir, 'Notes.md'), 'utf8')).toContain('one');
    expect(fs.readFileSync(path.join(mirror.dir, 'Notes (2).md'), 'utf8')).toContain('two');
    expect(fs.existsSync(path.join(mirror.dir, 'a-b- c-.md'))).toBe(true);
  });

  it('a snapshot is a complete, openable copy', () => {
    const dir = tmp();
    const store = new Store(openDb(dir));
    for (let i = 0; i < 25; i++) store.create({ title: `Page ${i}`, content: p('x'.repeat(i)) });
    const snaps = new Snapshots(store, dir, 3, undefined, 3); // 3 days, plus the 3 newest
    const names = [snaps.take(), snaps.take(), snaps.take(), snaps.take()];
    expect(snaps.list()).toHaveLength(3); // pruned to keep=3
    const copy = new Database(path.join(snaps.dir, names[3]), { readonly: true });
    expect((copy.prepare('SELECT COUNT(*) n FROM pages').get() as any).n).toBe(25);
    expect(copy.pragma('integrity_check', { simple: true })).toBe('ok');
  });
});

describe('database views', () => {
  it('a new database has a table view; views save, reload and are validated', async () => {
    const { databaseCsv } = await import('../src/server/render.js');
    const store = new Store(openDb(tmp()));
    const props = store.create({ title: 'Properties', kind: 'database' });
    const oak = store.create({ parentId: props.id, title: 'Oak Ridge' });
    const db = store.create({ title: 'Tasks', kind: 'database' });
    expect(store.get(db.id).views).toEqual([{ id: 'table', name: 'Table', type: 'table' }]);
    expect(store.get(oak.id).views).toBeNull();

    const views = [
      { id: 'table', name: 'Table', type: 'table' as const },
      { id: 'b', name: 'By status', type: 'board' as const, groupBy: 'status', filter: 'x', sort: { col: 'title', dir: -1 as const } },
    ];
    store.setViews(db.id, views);
    expect(store.get(db.id).views).toEqual(views);
    expect(() => store.setViews(db.id, [])).toThrow();
    expect(() => store.setViews(db.id, [views[0], views[0]])).toThrow();
    expect(() => store.setViews(db.id, [{ id: 'z', name: 'Z', type: 'mosaic' as any }])).toThrow();
    expect(() => store.setViews(oak.id, views)).toThrow();
    expect(store.get(db.id).views).toEqual(views);

    // relation values export as the linked rows' titles, not ids
    const schema = [...(store.get(db.id).schema ?? []), { id: 'prop', name: 'Property', type: 'relation' as const, relation: props.id }];
    store.setSchema(db.id, schema);
    store.create({ parentId: db.id, title: 'Tour', props: { prop: [oak.id] } });
    expect(databaseCsv(store, db.id)).toContain('Tour,Oak Ridge');
  });
});
