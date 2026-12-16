// Renaming a select, multi-select or status option renames it in every row that uses it, keeps
// the old value as a version, and keeps saved filters on that option working.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/server/db.js';
import { Store } from '../src/server/store.js';
import { databaseCsv } from '../src/server/render.js';
import { optionRenames, type Column, type View } from '../src/shared/dbcore.js';

describe('optionRenames', () => {
  it('treats a line changed in place as a rename', () => {
    expect(optionRenames(['Red', 'Green'], ['Crimson', 'Green'])).toEqual({ Red: 'Crimson' });
  });
  it('ignores added, removed, reordered and swapped lines', () => {
    expect(optionRenames(['Red', 'Green'], ['Red', 'Green', 'Blue'])).toEqual({});
    expect(optionRenames(['Red', 'Green'], ['Green'])).toEqual({});
    expect(optionRenames(['Red', 'Green'], ['Green', 'Red'])).toEqual({});
  });
});

describe('renaming an option', () => {
  it('updates rows, keeps the old value as a version, and fixes saved filters', () => {
    const store = new Store(openDb(fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-ren-'))));
    const db = store.create({ kind: 'database', title: 'Tasks' });
    const schema: Column[] = [
      { id: 'title', name: 'Name', type: 'title' },
      { id: 'pri', name: 'Priority', type: 'select', options: ['High', 'Low'] },
      { id: 'tags', name: 'Tags', type: 'multi_select', options: ['Home', 'Work', 'Errand'] },
      { id: 'st', name: 'Status', type: 'status', options: ['Not started', 'In progress', 'Done'], groups: { 'Not started': 'todo', 'In progress': 'doing', Done: 'done' } },
    ];
    store.setSchema(db.id, schema);
    const views: View[] = [{ id: 'v1', name: 'Urgent', type: 'table', where: { mode: 'and', rules: [{ col: 'pri', op: 'is', value: 'High' }, { mode: 'or', rules: [{ col: 'tags', op: 'contains', value: 'Work' }] }] } }];
    store.setViews(db.id, views);
    const a = store.create({ parentId: db.id, title: 'Taxes', props: { pri: 'High', tags: ['Work', 'Errand'], st: 'In progress' } });
    const b = store.create({ parentId: db.id, title: 'Plants', props: { pri: 'Low', tags: ['Home'] } });
    const bRev = store.get(b.id).head_rev;

    store.setSchema(db.id, [
      schema[0],
      { ...schema[1], options: ['Urgent', 'Low'], renames: { High: 'Urgent' } },
      // Renaming onto a name the row already has leaves one copy.
      { ...schema[2], options: ['Home', 'Job', 'Errand'], renames: { Work: 'Job' } },
      { ...schema[3], options: ['Not started', 'Doing', 'Done'], groups: { 'Not started': 'todo', Doing: 'doing', Done: 'done' }, renames: { 'In progress': 'Doing' } },
    ]);

    expect(store.get(a.id).props).toMatchObject({ pri: 'Urgent', tags: ['Job', 'Errand'], st: 'Doing' });
    expect(store.get(b.id).head_rev).toBe(bRev); // untouched rows get no new version
    const saved = store.get(db.id);
    expect(saved.schema!.some((c) => 'renames' in c)).toBe(false); // never stored
    const where = saved.views![0].where!;
    expect(where.rules[0]).toMatchObject({ value: 'Urgent' });
    expect((where.rules[1] as any).rules[0]).toMatchObject({ value: 'Job' });
    expect(databaseCsv(store, db.id)).toContain('Urgent');
    // The old value is still in history.
    const old = (store.history(a.id) as any[]).map((r) => (store.revision(a.id, r.id) as any)?.props?.pri);
    expect(old).toContain('High');
  });
});
