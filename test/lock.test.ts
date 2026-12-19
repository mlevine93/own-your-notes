import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/server/db.js';
import { Store } from '../src/server/store.js';

describe('lock page', () => {
  it('turns on and off without a new version; copies start unlocked; trashed pages refuse', () => {
    const s = new Store(openDb(fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-lock-'))));
    const p = s.create({ title: 'Memo' });
    expect(s.get(p.id).locked).toBe(0);
    const revs = s.history(p.id).length;
    s.setLocked(p.id, true);
    expect(s.get(p.id).locked).toBe(1);
    expect(s.history(p.id).length).toBe(revs);
    expect(s.get(s.duplicate(p.id).id).locked).toBe(0);
    s.setLocked(p.id, false);
    expect(s.get(p.id).locked).toBe(0);
    s.trash(p.id);
    expect(() => s.setLocked(p.id, true)).toThrow();
  });
});
