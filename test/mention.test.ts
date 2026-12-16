import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/server/db.js';
import { Store } from '../src/server/store.js';
import { layout, pageMarkdown } from '../src/server/render.js';
import { blocksToText } from '../src/server/text.js';

const mentionPara = (pageId: string, title: string) => [
  { type: 'paragraph', props: {}, content: [{ type: 'text', text: 'See ', styles: {} }, { type: 'mention', props: { pageId, title } }], children: [] },
];

describe('page mentions and backlinks', () => {
  const store = new Store(openDb(fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-m-'))));
  const target = store.create({ title: 'Target' });
  const src = store.create({ title: 'Source' });
  store.save(src.id, { baseRev: 1, content: mentionPara(target.id, 'Target') as never, clientId: 'x' });

  it('lists the linking page as a backlink', () => {
    expect(store.backlinks(target.id).map((b: { id: string }) => b.id)).toEqual([src.id]);
    expect(store.backlinks(src.id)).toEqual([]);
  });

  it('writes the current title as a relative link in Markdown', async () => {
    store.save(target.id, { baseRev: store.row(target.id)!.head_rev, title: 'Renamed target', clientId: 'x' });
    const now = store.row(target.id)!.title;
    expect(now).toBe('Renamed target');
    const md = await pageMarkdown(store, src.id, layout(store), () => '');
    expect(md).toContain(`[${now}](`);
    expect(md).toMatch(/\]\((\.\/)?[^)]*\.md\)/);
    expect(blocksToText(mentionPara(target.id, 'Target') as never)).toContain('Target');
  });

  it('drops a trashed page from backlinks', () => {
    store.trash(src.id);
    expect(store.backlinks(target.id)).toEqual([]);
  });
});
