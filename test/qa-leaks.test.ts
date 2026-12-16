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

describe('"anyone in the workspace with the link"', () => {
  it('opens for someone with the link, but search through their API token never finds it', async () => {
    const { createApp } = await import('../src/server/app.js');
    const made = createApp({ dataDir: tmp() });
    const call = async (cookie: string | null, method: string, url: string, body?: unknown, auth?: string) => {
      const res = await made.app.request(url, {
        method,
        headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: `oyn_s=${cookie}` } : {}), ...(auth ? { Authorization: `Bearer ${auth}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, text: await res.text(), res };
    };
    const cookieOf = (res: Response) => /oyn_s=([^;]+)/.exec(res.headers.get('set-cookie') ?? '')?.[1] ?? '';
    const owner = cookieOf((await call(null, 'POST', '/api/setup', { name: 'Olive', email: 'olive@example.com', password: 'owner-password-1' })).res);
    const inv = JSON.parse((await call(owner, 'POST', '/api/workspaces/default/invites', { role: 'member' })).text);
    const ana = cookieOf((await call(null, 'POST', `/api/invites/${inv.token}/accept`, { name: 'Ana', email: 'ana@example.com', password: 'member-password-1' })).res);
    const page = JSON.parse((await call(owner, 'POST', '/api/pages', { title: 'Link-only memo', content: [para('narwhal term sheet')] })).text);
    expect((await call(owner, 'PUT', `/api/pages/${page.id}/sharing`, { subject: 'wslink', role: 'view' })).status).toBe(200);
    const token = JSON.parse((await call(ana, 'POST', '/api/tokens', { name: 't', scopes: ['read'] })).text).token;
    expect((await call(null, 'GET', `/api/v1/pages/${page.id}`, undefined, token)).status).toBe(200); // has the link
    expect((await call(null, 'GET', '/api/v1/search?q=narwhal', undefined, token)).text).not.toContain(page.id);
    expect((await call(null, 'GET', '/api/v1/pages', undefined, token)).text).not.toContain(page.id);
    expect((await call(ana, 'GET', '/api/search?q=narwhal')).text).not.toContain(page.id);
    await made.close();
  });
});

describe('sign-in', () => {
  it('stops answering wrong passwords after 10 tries', async () => {
    const { createApp } = await import('../src/server/app.js');
    const made = createApp({ dataDir: tmp() });
    const post = (body: unknown) => made.app.request('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    await made.app.request('/api/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'O', email: 'o@example.com', password: 'owner-password-1' }) });
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await post({ email: 'o@example.com', password: 'nope-' + i })).status);
    expect(codes).toEqual([...Array(10).fill(401), 429, 429]);
    expect((await post({ email: 'o@example.com', password: 'owner-password-1' })).status).toBe(429);
    await made.close();
  });
});
