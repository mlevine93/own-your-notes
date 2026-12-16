import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as Y from 'yjs';
import { ServerBlockNoteEditor } from '@blocknote/server-util';
import { getDocument } from '@blocknote/server-util/dom';
import { openDb } from '../src/server/db.js';
import { Store } from '../src/server/store.js';
import { Collab, FRAGMENT } from '../src/server/collab.js';

const p = (text: string) => [{ type: 'paragraph', content: [{ type: 'text', text, styles: {} }], children: [] }];
const ed = ServerBlockNoteEditor.create({}, getDocument());
const texts = (doc: Y.Doc) => ed.yDocToBlocks(doc, FRAGMENT).map((b: any) => b.content?.map((c: any) => c.text).join('') ?? '');

function setup() {
  const store = new Store(openDb(fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-collab-'))));
  return { store, collab: new Collab(store, () => true) };
}

describe('live editing storage', () => {
  it('the shared document starts from the page content and keeps one generation id', () => {
    const { store, collab } = setup();
    const page = store.create({ title: 'A', content: [...p('one'), ...p('two')] });
    const gen = collab.gen(page.id);
    expect(collab.gen(page.id)).toBe(gen);
    const row: any = store.db.prepare('SELECT state FROM ydocs WHERE page_id = ?').get(page.id);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, new Uint8Array(row.state));
    expect(texts(doc)).toEqual(['one', 'two']);
  });

  it('saving the live document makes a normal version, and only when content changed', () => {
    const { store, collab } = setup();
    const page = store.create({ title: 'A', content: p('one') });
    collab.gen(page.id);
    const row: any = store.db.prepare('SELECT state FROM ydocs WHERE page_id = ?').get(page.id);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, new Uint8Array(row.state));
    collab.persist(page.id, doc, 'x');
    expect((store.history(page.id) as any[]).length).toBe(1); // nothing changed, no new version
    doc.transact(() => ed.blocksToYXmlFragment([...p('one'), ...p('added live')] as any, doc.getXmlFragment(FRAGMENT)));
    collab.persist(page.id, doc, 'x');
    expect((store.history(page.id) as any[]).length).toBe(2);
    expect(JSON.stringify(store.get(page.id).content)).toContain('added live');
  });

  it('a change made outside live editing (restore) updates the stored document in place, no duplicates', async () => {
    const { store, collab } = setup();
    const page = store.create({ title: 'A', content: p('first') });
    const gen = collab.gen(page.id);
    store.save(page.id, { baseRev: 1, content: [...p('first'), ...p('second')], clientId: 'rest' });
    const first = (store.history(page.id) as any[]).find((h) => h.source === 'create');
    store.restoreRevision(page.id, first.id);
    // Open it the way a browser connection would.
    const doc = await collab.hocuspocus.openDirectConnection(page.id).then(async (c) => {
      const d = c.document!;
      await c.disconnect();
      return d;
    });
    expect(texts(doc)).toEqual(['first']);
    expect(collab.gen(page.id)).toBe(gen);
  });
});
