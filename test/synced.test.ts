import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/server/db.js';
import { Store } from '../src/server/store.js';
import { Files } from '../src/server/files.js';
import { Mirror } from '../src/server/mirror.js';

const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text, styles: {} }], children: [] });
const syncedBlock = (sourceId: string) => ({ type: 'synced', props: { sourceId }, children: [] });

describe('synced blocks', () => {
  it('stay out of the sidebar, list where they are used, and show their current content in every Markdown copy', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-sync-'));
    const db = openDb(dir);
    const store = new Store(db);
    const mirror = new Mirror(store, new Files(db, dir), dir, 10_000);
    const src = store.create({ kind: 'synced', title: 'Synced block', content: [p('Wire instructions: call first')] });
    const a = store.create({ title: 'Deal A', content: [p('Before'), syncedBlock(src.id) as never, p('After')] });
    const b = store.create({ title: 'Deal B', content: [syncedBlock(src.id) as never] });
    const tpl = store.create({ title: 'Deal A', template: true, content: [p('template body')] });

    expect(store.tree().map((t: any) => t.id)).toEqual([a.id, b.id]);
    const list = store.syncedList();
    expect(list).toHaveLength(1);
    expect(list[0].preview).toBe('Wire instructions: call first');
    expect(list[0].usedIn.map((u) => u.title).sort()).toEqual(['Deal A', 'Deal B']);

    await mirror.sync();
    const read = (f: string) => fs.readFileSync(path.join(mirror.dir, f), 'utf8');
    expect(read('Deal A.md')).toMatch(/Before\s+Wire instructions: call first\s+After/);
    expect(read('Deal B.md')).toContain('Wire instructions: call first');
    // the synced content and templates have their own folders
    expect(read('_synced/Synced block.md')).toContain('Wire instructions');
    expect(read('_templates/Deal A.md')).toContain('template body');
    expect(fs.existsSync(path.join(mirror.dir, 'Deal A (2).md'))).toBe(false);

    // edit the synced content: both pages' Markdown copies follow
    store.save(src.id, { baseRev: store.row(src.id)!.head_rev, content: [p('Wire instructions: verify by phone')] });
    await mirror.sync();
    expect(read('Deal A.md')).toContain('verify by phone');
    expect(read('Deal B.md')).toContain('verify by phone');
    expect(tpl.id).toBeTruthy();
  });

  it('removing a copy never deletes the content', () => {
    const store = new Store(openDb(fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-sync-'))));
    const src = store.create({ kind: 'synced', title: 'Synced block', content: [p('keep me')] });
    const a = store.create({ title: 'A', content: [syncedBlock(src.id) as never] });
    store.save(a.id, { baseRev: store.row(a.id)!.head_rev, content: [p('no more synced block')] });
    expect(store.get(src.id).content).toHaveLength(1);
    expect(store.syncedList()[0].usedIn).toEqual([]);
  });
});
