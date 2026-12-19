import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/server/db.js';
import { Store } from '../src/server/store.js';
import { cleanStyle } from '../src/shared/dbcore.js';

describe('page style', () => {
  it('keeps only known settings; all defaults is null', () => {
    expect(cleanStyle({ font: 'serif', small: true, wide: true, color: 'red' })).toEqual({ font: 'serif', small: true, wide: true });
    expect(cleanStyle({ font: 'comic', small: 'yes' })).toBeNull();
    expect(cleanStyle(null)).toBeNull();
    expect(cleanStyle('wide')).toBeNull();
  });
  it('is saved on the page without a new version', () => {
    const s = new Store(openDb(fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-style-'))));
    const p = s.create({ title: 'Memo' });
    expect(s.get(p.id).style).toBeNull();
    const revs = s.history(p.id).length;
    expect(s.setStyle(p.id, { font: 'mono', wide: true })).toEqual({ font: 'mono', wide: true });
    expect(s.get(p.id).style).toEqual({ font: 'mono', wide: true });
    expect(s.history(p.id).length).toBe(revs);
    s.setStyle(p.id, {});
    expect(s.get(p.id).style).toBeNull();
  });
});
