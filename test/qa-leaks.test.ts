// QA 2026-12-16 (teams stress test): two ways a page could be seen by someone it wasn't shared with.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/server/db.js';
import { Store } from '../src/server/store.js';
import { Ai } from '../src/server/ai.js';
import { Publisher } from '../src/server/publish.js';
import { PublicPages } from '../src/server/publish-html.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-leak-'));
const para = (t: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t, styles: {} }], children: [] });

describe('AI reads notes as the asking person', () => {
  it('a note sent to Claude does not list child pages the person cannot open', async () => {
    const dir = tmp();
    const store = new Store(openDb(dir));
    const wiki = store.create({ title: 'Team wiki', content: [para('welcome')] });
    const open = store.create({ title: 'Onboarding', parentId: wiki.id });
    const hidden = store.create({ title: 'Board salaries', parentId: wiki.id });
    const ai = new Ai({ store, dataDir: dir, refresh: () => undefined, flush: () => undefined });
    const asMember = ai.notes((id) => id !== hidden.id);
    const text = JSON.stringify(await asMember.get(wiki.id, { rowLimit: 0 }));
    expect(text).toContain(open.id);
    expect(text).not.toContain('Board salaries');
    expect(text).not.toContain(hidden.id);
  });
});

describe('publishing with subpages', () => {
  it('a restricted page inside a published page stays off the public link', async () => {
    const store = new Store(openDb(tmp()));
    const wiki = store.create({ title: 'Team wiki', content: [para('public words')] });
    const kid = store.create({ title: 'Public child', parentId: wiki.id });
    const hidden = store.create({ title: 'Board only', parentId: wiki.id, content: [para('secret words')] });
    const under = store.create({ title: 'Under the hidden one', parentId: hidden.id });
    store.db.prepare('UPDATE pages SET restricted = 1 WHERE id = ?').run(hidden.id);
    const pub = new Publisher(store);
    const slug = pub.publish(wiki.id, { subpages: true });
    const html = new PublicPages(store);
    const root = await html.render(slug);
    expect(root.html).toContain('Public child');
    expect(root.html).not.toContain('Board only');
    expect((await html.render(slug, kid.id)).status).toBe(200);
    expect((await html.render(slug, hidden.id)).status).toBe(404);
    expect((await html.render(slug, under.id)).status).toBe(404);
  });
});
