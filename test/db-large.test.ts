// Big databases: the Markdown mirror rewrites only what changed and works out computed values
// once per run, and a cached value is never used after the notes change.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/server/db.js';
import { Store } from '../src/server/store.js';
import { Files } from '../src/server/files.js';
import { Mirror } from '../src/server/mirror.js';
import { computerFor, withComputerCache } from '../src/server/render.js';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-large-'));
  const db = openDb(dir);
  const store = new Store(db);
  const mirror = new Mirror(store, new Files(db, dir), dir, 10_000);
  return { store, mirror, db };
}
const sigs = (db: any) => new Map((db.prepare('SELECT page_id, sig FROM mirror').all() as { page_id: string; sig: string }[]).map((r) => [r.page_id, r.sig]));

describe('mirror of a big database', () => {
  it('editing one row rewrites that row and the CSV, not every other row', async () => {
    const { store, mirror, db } = setup();
    const t = store.create({ kind: 'database', title: 'Inventory' });
    store.setSchema(t.id, [{ id: 'title', name: 'Item', type: 'title' }, { id: 'q', name: 'Qty', type: 'number' }, { id: 'f', name: 'Double', type: 'formula', formula: 'prop("Qty") * 2' }]);
    const rows = Array.from({ length: 300 }, (_, i) => store.create({ parentId: t.id, title: `Item ${i}`, props: { q: i } }));
    await mirror.sync();
    expect(mirror.lastRun?.written).toBe(301);
    const before = sigs(db);
    store.save(rows[7].id, { baseRev: store.row(rows[7].id)!.head_rev, props: { q: 1000 }, clientId: 't' });
    await mirror.sync();
    expect(mirror.lastRun?.written).toBe(2);
    const after = sigs(db);
    expect(after.get(rows[8].id)).toBe(before.get(rows[8].id));
    expect(fs.readFileSync(path.join(mirror.dir, 'Inventory/Item 7.md'), 'utf8')).toContain('"Double": "2000"');
    expect(fs.readFileSync(path.join(mirror.dir, 'Inventory.csv'), 'utf8')).toContain('Item 7,1000,2000');
  });

  it('with a relation, a change in the linked database still updates the rows that show it', async () => {
    const { store, mirror } = setup();
    const people = store.create({ kind: 'database', title: 'People' });
    const tasks = store.create({ kind: 'database', title: 'Tasks' });
    store.setSchema(tasks.id, [{ id: 'title', name: 'Task', type: 'title' }, { id: 'who', name: 'Owner', type: 'relation', relation: people.id }]);
    const sam = store.create({ parentId: people.id, title: 'Sam' });
    store.create({ parentId: tasks.id, title: 'Ship it', props: { who: [sam.id] } });
    await mirror.sync();
    expect(fs.readFileSync(path.join(mirror.dir, 'Tasks/Ship it.md'), 'utf8')).toContain('Sam');
    store.save(sam.id, { baseRev: store.row(sam.id)!.head_rev, title: 'Samira', clientId: 't' });
    await mirror.sync();
    expect(fs.readFileSync(path.join(mirror.dir, 'Tasks/Ship it.md'), 'utf8')).toContain('Samira');
  });

  it('cached values are dropped as soon as anything changes', async () => {
    const { store } = setup();
    const t = store.create({ kind: 'database', title: 'T' });
    store.setSchema(t.id, [{ id: 'title', name: 'Name', type: 'title' }, { id: 'q', name: 'Q', type: 'number' }]);
    const r = store.create({ parentId: t.id, title: 'A', props: { q: 1 } });
    const col = { id: 'q', name: 'Q', type: 'number' as const };
    await withComputerCache(store, async () => {
      const c1 = computerFor(store, t.id);
      expect(computerFor(store, t.id)).toBe(c1); // one per run
      expect(c1.value(r.id, col)).toBe(1);
      store.save(r.id, { baseRev: store.row(r.id)!.head_rev, props: { q: 5 }, clientId: 't' });
      expect(computerFor(store, t.id).value(r.id, col)).toBe(5);
    });
    // Outside a run nothing is cached.
    expect(computerFor(store, t.id)).not.toBe(computerFor(store, t.id));
  });
});
