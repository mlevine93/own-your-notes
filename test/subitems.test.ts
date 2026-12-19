import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/server/db.js';
import { Store } from '../src/server/store.js';
import { nestRows, subItemsCol } from '../src/shared/dbcore.js';

const r = (id: string, parent?: string) => ({ id, props: parent ? { p: [parent] } : {} });

describe('sub-items', () => {
  it('nest rows under parents; missing parents and loops go on top; order kept', () => {
    const { top, kids } = nestRows([r('a'), r('b', 'a'), r('c', 'a'), r('d', 'b'), r('e', 'gone'), r('x', 'y'), r('y', 'x')], 'p');
    expect(top.map((t) => t.id)).toEqual(['a', 'e', 'x', 'y']);
    expect(kids.get('a')!.map((t) => t.id)).toEqual(['b', 'c']);
    expect(kids.get('b')!.map((t) => t.id)).toEqual(['d']);
    // A row pointing at itself is just a top row.
    expect(nestRows([{ id: 's', props: { p: ['s'] } }], 'p').top.map((t) => t.id)).toEqual(['s']);
  });

  it('turning them on makes a Parent item / Sub-items pair on the same database, kept in step', () => {
    const s = new Store(openDb(fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-sub-'))));
    const db = s.create({ title: 'Tasks', kind: 'database' });
    const schema = s.get(db.id).schema!;
    s.setSchema(db.id, [...schema, { id: 'par', name: 'Parent item', type: 'relation', relation: db.id, twoWay: true, backName: 'Sub-items', subItems: true }]);
    const after = s.get(db.id).schema!;
    const par = subItemsCol(after, db.id)!;
    expect(par.id).toBe('par');
    expect(par).not.toHaveProperty('backName');
    const back = after.find((c) => c.id === par.backCol)!;
    expect(back).toMatchObject({ name: 'Sub-items', type: 'relation', relation: db.id, backCol: 'par' });
    expect(back).not.toHaveProperty('subItems');

    const top = s.create({ parentId: db.id, title: 'Launch' });
    const kid = s.create({ parentId: db.id, title: 'Write post', props: { par: [top.id] } });
    expect(s.get(top.id).props![back.id]).toEqual([kid.id]);

    // subItems only sticks on a relation to the same database.
    const other = s.create({ title: 'Other', kind: 'database' });
    s.setSchema(db.id, [...after, { id: 'x', name: 'X', type: 'relation', relation: other.id, subItems: true }]);
    expect(s.get(db.id).schema!.find((c) => c.id === 'x')).not.toHaveProperty('subItems');
  });
});
