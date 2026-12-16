import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/server/db.js';
import { Store } from '../src/server/store.js';

const fresh = () => new Store(openDb(fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-tpl-'))));
const p = (text: string) => [{ type: 'paragraph', content: [{ type: 'text', text, styles: {} }], children: [] }];
const top = (s: Store) => s.tree().filter((t: any) => !t.parent_id).map((t: any) => t.title);

describe('duplicate', () => {
  it('copies a page right below the original, with content, icon and cover', () => {
    const s = fresh();
    const a = s.create({ title: 'A', content: p('hello'), icon: '🎯', cover: 'color:teal' });
    s.create({ title: 'B' });
    const c = s.duplicate(a.id);
    expect(top(s)).toEqual(['A', 'B'].flatMap((t) => (t === 'A' ? ['A', 'A (copy)'] : [t])));
    expect((c.content[0] as any).content).toEqual(p('hello')[0].content);
    expect([c.icon, c.cover]).toEqual(['🎯', 'color:teal']);
    // editing the copy leaves the original alone
    s.save(c.id, { baseRev: c.head_rev, content: p('changed') });
    expect((s.get(a.id).content[0] as any).content[0].text).toBe('hello');
  });

  it('copies a database with its columns, views and rows', () => {
    const s = fresh();
    const db = s.create({ title: 'Tasks', kind: 'database', schema: [{ id: 'title', name: 'Name', type: 'title' }, { id: 'st', name: 'Status', type: 'select', options: ['Todo', 'Done'] }] });
    s.setViews(db.id, [{ id: 'table', name: 'Table', type: 'table' }, { id: 'b', name: 'Board', type: 'board', groupBy: 'st' } as any]);
    s.create({ parentId: db.id, title: 'Row 1', props: { st: 'Todo' } });
    const copy = s.duplicate(db.id);
    const d = s.database(copy.id);
    expect(d.page.schema?.map((c: any) => c.name)).toEqual(['Name', 'Status']);
    expect(d.page.views?.map((v: any) => v.name)).toEqual(['Table', 'Board']);
    expect(d.rows.map((r) => [r.title, r.props.st])).toEqual([['Row 1', 'Todo']]);
    expect(s.database(db.id).rows).toHaveLength(1);
  });

  it('a copied database keeps formulas and its links, but its relations become one-way', () => {
    const s = fresh();
    const people = s.create({ title: 'People', kind: 'database' });
    const ann = s.create({ parentId: people.id, title: 'Ann' });
    const db = s.create({ title: 'Jobs', kind: 'database' });
    s.setSchema(db.id, [
      { id: 'title', name: 'Job', type: 'title' },
      { id: 'h', name: 'Hours', type: 'number' },
      { id: 'x', name: 'Double', type: 'formula', formula: 'prop("Hours") * 2' },
      { id: 'who', name: 'Who', type: 'relation', relation: people.id, twoWay: true },
    ]);
    s.create({ parentId: db.id, title: 'Roof', props: { h: 3, who: [ann.id] } });
    const back = (s.get(people.id).schema as any[]).find((c) => c.relation === db.id).id;
    expect(s.get(ann.id).props?.[back]).toHaveLength(1);
    const copy = s.duplicate(db.id);
    const cols = s.get(copy.id).schema as any[];
    expect(cols.find((c) => c.id === 'x').formula).toBe('prop("Hours") * 2');
    expect(cols.find((c) => c.id === 'who').backCol).toBeUndefined();
    expect(s.database(copy.id).rows[0].props.who).toEqual([ann.id]);
    // Ann still lists only the original job; the copy didn't add itself to her back links.
    expect(s.get(ann.id).props?.[back]).toHaveLength(1);
  });
});

describe('templates', () => {
  it('saves a page as a template that stays out of the sidebar, and makes new pages from it', () => {
    const s = fresh();
    const a = s.create({ title: 'Meeting notes', content: p('Agenda'), icon: '📝' });
    const tpl = s.duplicate(a.id, { asTemplate: true });
    expect(tpl.template).toBe(1);
    expect(tpl.title).toBe('Meeting notes');
    expect(s.templates().map((t) => t.title)).toEqual(['Meeting notes']);
    expect(s.tree().some((t: any) => t.id === tpl.id)).toBe(false);
    const made = s.duplicate(tpl.id);
    expect(made.template).toBe(0);
    expect(made.title).toBe('Meeting notes');
    expect((made.content[0] as any).content[0].text).toBe('Agenda');
    expect(s.tree().some((t: any) => t.id === made.id)).toBe(true);
  });

  it('only pages can be templates for now', () => {
    const s = fresh();
    const db = s.create({ title: 'DB', kind: 'database' });
    expect(() => s.duplicate(db.id, { asTemplate: true })).toThrow();
  });
});
