import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import { openDb } from '../src/server/db.js';
import { Store } from '../src/server/store.js';

const fresh = () => new Store(openDb(fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-order-'))));
const titles = (s: Store, parent: string | null = null) =>
  s.tree().filter((t: any) => (t.parent_id ?? null) === parent).map((t: any) => t.title);

describe('page order in the sidebar', () => {
  it('places a page just above another, or last', () => {
    const s = fresh();
    const [a, b, c] = ['A', 'B', 'C'].map((title) => s.create({ title }));
    s.move(c.id, null, { before: a.id });
    expect(titles(s)).toEqual(['C', 'A', 'B']);
    s.move(c.id, null, { before: null });
    expect(titles(s)).toEqual(['A', 'B', 'C']);
    s.move(a.id, null, { before: c.id });
    expect(titles(s)).toEqual(['B', 'A', 'C']);
    expect(b).toBeTruthy();
  });

  it('moves a page into another list at an exact spot', () => {
    const s = fresh();
    const p = s.create({ title: 'Parent' });
    const x = s.create({ title: 'X', parentId: p.id });
    s.create({ title: 'Y', parentId: p.id });
    const z = s.create({ title: 'Z' });
    s.move(z.id, p.id, { before: x.id });
    expect(titles(s, p.id)).toEqual(['Z', 'X', 'Y']);
    expect(titles(s)).toEqual(['Parent']);
  });

  it('works even when old positions tie (imported pages)', () => {
    const s = fresh();
    const ids = ['A', 'B', 'C'].map((title) => s.create({ title, position: 0 }).id);
    s.move(ids[2], null, { before: ids[1] });
    expect(titles(s)).toEqual(['A', 'C', 'B']);
  });

  it('refuses a spot in a list the page is not in', () => {
    const s = fresh();
    const a = s.create({ title: 'A' });
    const p = s.create({ title: 'P' });
    const child = s.create({ title: 'Child', parentId: p.id });
    expect(() => s.move(a.id, null, { before: child.id })).toThrow();
    expect(titles(s)).toEqual(['A', 'P']);
  });

  it('any series of moves keeps every page exactly once, in the order asked', () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.nat(5), fc.option(fc.nat(5), { nil: null })), { maxLength: 25 }), (moves) => {
        const s = fresh();
        const names = ['A', 'B', 'C', 'D', 'E', 'F'];
        const ids = names.map((title) => s.create({ title }).id);
        let model = [...names];
        for (const [who, before] of moves) {
          if (before === who) continue;
          s.move(ids[who], null, { before: before === null ? null : ids[before] });
          model = model.filter((n) => n !== names[who]);
          const at = before === null ? model.length : model.indexOf(names[before]);
          model.splice(at, 0, names[who]);
        }
        expect(titles(s)).toEqual(model);
      }),
      { numRuns: 60 },
    );
  });
});

describe('favorites', () => {
  it('adds in order, keeps the spot when added twice, and removes', () => {
    const s = fresh();
    const a = s.create({ title: 'A' });
    const b = s.create({ title: 'B' });
    s.setFavorite(b.id, true);
    s.setFavorite(a.id, true);
    s.setFavorite(b.id, true);
    const fav = () => s.tree().filter((t: any) => t.favorite != null).sort((x: any, y: any) => x.favorite - y.favorite).map((t: any) => t.title);
    expect(fav()).toEqual(['B', 'A']);
    s.setFavorite(b.id, false);
    expect(fav()).toEqual(['A']);
  });
});
