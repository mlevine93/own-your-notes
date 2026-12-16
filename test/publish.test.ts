import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/server/db.js';
import { Store } from '../src/server/store.js';
import { Files } from '../src/server/files.js';
import { Publisher, slugify } from '../src/server/publish.js';
import { PublicPages } from '../src/server/publish-html.js';
import { createApp } from '../src/server/app.js';
import { Hono } from 'hono';
import { pageRoutes } from '../src/server/routes.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-pub-'));
const para = (...content: unknown[]) => ({ type: 'paragraph', content, children: [] });
const t = (text: string) => ({ type: 'text', text, styles: {} });
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');

function setup() {
  const dir = tmp();
  const db = openDb(dir);
  const store = new Store(db);
  const files = new Files(db, dir);
  return { store, files, pub: new Publisher(store), html: new PublicPages(store) };
}

describe('publishing rules', () => {
  it('makes a readable slug that stays the same when published again or renamed', () => {
    const { store, pub } = setup();
    const page = store.create({ title: 'Q1 plan: Austin & Café' });
    const slug = pub.publish(page.id, { subpages: true });
    expect(slug).toMatch(/^q1-plan-austin-cafe-[a-z0-9]{6}$/);
    expect(pub.publish(page.id, { indexable: true })).toBe(slug);
    store.save(page.id, { baseRev: store.row(page.id)!.head_rev, title: 'Renamed', clientId: 'x' });
    expect(pub.publish(page.id)).toBe(slug);
    expect(pub.status(page.id)).toMatchObject({ slug, subpages: true, indexable: true });
    // Unpublishing forgets the link, so a link shared before stops working for good.
    expect(pub.unpublish(page.id)).toBe(true);
    expect(pub.resolve(slug)).toBeNull();
    expect(pub.publish(page.id)).not.toBe(slug);
    expect(slugify('')).toBe('page');
    expect(slugify('***')).toBe('page');
  });

  it('serves pages under the published one only when subpages are on, and never trashed ones', () => {
    const { store, pub } = setup();
    const root = store.create({ title: 'Root' });
    const child = store.create({ title: 'Child', parentId: root.id });
    const grand = store.create({ title: 'Grand', parentId: child.id });
    const outside = store.create({ title: 'Outside' });
    const slug = pub.publish(root.id, { subpages: true });
    expect(pub.resolve(slug)!.page.id).toBe(root.id);
    expect(pub.resolve(slug, grand.id)!.trail.map((p) => p.title)).toEqual(['Root', 'Child', 'Grand']);
    expect(pub.resolve(slug, outside.id)).toBeNull();
    expect(pub.resolve(slug, 'not-an-id')).toBeNull();
    expect(pub.resolve('nope-abcdef')).toBeNull();

    pub.publish(root.id, { subpages: false });
    expect(pub.resolve(slug, child.id)).toBeNull();
    expect(pub.resolve(slug)!.page.id).toBe(root.id);

    pub.publish(root.id, { subpages: true });
    store.trash(child.id);
    expect(pub.resolve(slug, child.id)).toBeNull();
    expect(pub.resolve(slug, grand.id)).toBeNull();
    expect(pub.pageIds(pub.status(root.id)!)).toEqual(new Set([root.id]));
    store.trash(root.id);
    expect(pub.resolve(slug)).toBeNull();
    expect(() => pub.publish(root.id)).toThrow('Page not found');
  });

  it('shares a file only if it belongs to or is used by a page in the published set', () => {
    const { store, files, pub } = setup();
    const root = store.create({ title: 'Root' });
    const other = store.create({ title: 'Private' });
    const mine = files.put(PNG, 'mine.png', root.id);
    const theirs = files.put(PNG, 'theirs.png', other.id);
    const copied = files.put(PNG, 'copied.png', other.id);
    store.save(root.id, { baseRev: 1, content: [{ type: 'image', props: { url: Files.url(copied) }, children: [] }], clientId: 'x' });
    pub.publish(root.id);
    const p = pub.status(root.id)!;
    expect(pub.fileAllowed(p, mine.id)).toBe(true);
    expect(pub.fileAllowed(p, copied.id)).toBe(true);
    expect(pub.fileAllowed(p, theirs.id)).toBe(false);
    expect(pub.fileAllowed(p, '../../etc/passwd')).toBe(false);
  });
});

describe('public HTML', () => {
  it('escapes everything, has no scripts, and rewrites links to pages inside and outside the set', async () => {
    const { store, files, html } = setup();
    const root = store.create({ title: 'Plan <script>alert(1)</script>', parentId: null });
    const sub = store.create({ title: 'Sub page', parentId: root.id });
    const secret = store.create({ title: 'Secret salaries' });
    store.save(root.id, {
      baseRev: 1,
      icon: '🚀',
      content: [
        para(t('<img src=x onerror=alert(1)> and <script>alert(2)</script>')),
        para({ type: 'mention', props: { pageId: sub.id, title: 'old title' } }, t(' / '), { type: 'mention', props: { pageId: secret.id, title: 'Secret salaries' } }),
        para({ type: 'link', href: `/p/${secret.id}`, content: [t('private link')] }, { type: 'link', href: 'javascript:alert(3)', content: [t('js link')] }, { type: 'link', href: 'https://example.com/x', content: [t('web link')] }),
        { type: 'image', props: { url: 'http://tracker.example/x.png' }, children: [] },
        { type: 'image', props: { url: '/files/00000000-0000-4000-8000-000000000000/gone.png' }, children: [] },
      ],
      clientId: 'x',
    } as never);
    const slug = new Publisher(store).publish(root.id, { subpages: true });
    const r = await html.render(slug);
    expect(r.status).toBe(200);
    expect(r.html).not.toMatch(/<script|<img src=x|javascript:/i);
    expect(r.html).toContain('Plan &lt;script&gt;alert(1)&lt;/script&gt;');
    expect(r.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    // mention of a published page: a public link with its current title
    expect(r.html).toContain(`<a href="/pub/${slug}/${sub.id}"`);
    expect(r.html).toContain('>Sub page</a>');
    // private page: plain text, no link, no id
    expect(r.html).toContain('Secret salaries');
    expect(r.html).not.toContain(secret.id);
    expect(r.html).toContain('private link');
    expect(r.html).not.toContain(`/p/`);
    expect(r.html).toContain('href="https://example.com/x"');
    expect(r.html).not.toContain('<img'); // pictures that aren't shared (or not over https) are left out
    expect(r.html).toContain('<meta name="robots" content="noindex">');
    expect(r.html).toContain('🚀');
    expect(r.html).toContain('Pages inside');
    expect(r.html).toContain('Published with');

    // subpage view has breadcrumbs back to the published page
    const s = await html.render(slug, sub.id);
    expect(s.html).toContain(`<a href="/pub/${slug}">🚀 Plan &lt;script&gt;`);
    expect((await html.render(slug, secret.id)).status).toBe(404);
  });

  it('shows a database as a table whose titles link to row pages only when subpages are on', async () => {
    const { store, html } = setup();
    const db = store.create({ title: 'Deals', kind: 'database' });
    const schema = store.get(db.id).schema as any[];
    store.setSchema(db.id, [...schema, { id: 'units', name: 'Units', type: 'number' }]);
    const row = store.create({ title: 'Austin <b>', parentId: db.id, props: { units: 240 } });
    const pub = new Publisher(store);
    const slug = pub.publish(db.id, { subpages: true, indexable: true });
    const r = await html.render(slug);
    expect(r.html).toContain('<table class="db">');
    expect(r.html).toContain('<th scope="col">Units</th>');
    expect(r.html).toContain('<td>240</td>');
    expect(r.html).toContain(`<a href="/pub/${slug}/${row.id}">Austin &lt;b&gt;</a>`);
    expect(r.html).not.toContain('noindex');
    const rowPage = await html.render(slug, row.id);
    expect(rowPage.html).toContain('<dt>Units</dt><dd>240</dd>');
    pub.publish(db.id, { subpages: false });
    const flat = await html.render(slug);
    expect(flat.html).toContain('Austin &lt;b&gt;');
    expect(flat.html).not.toContain(`/pub/${slug}/${row.id}`);
  });
});

describe('public routes', () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await close?.();
    close = undefined;
  });

  it('serve published pages without sign-in, with a CSP that blocks scripts; private things stay private', async () => {
    const made = createApp({ dataDir: tmp(), password: 'hunter2-long-enough' });
    close = made.close;
    const { app, store, files } = made;
    const root = store.create({ title: 'Public notes' });
    const secret = store.create({ title: 'Secret' });
    const mine = files.put(PNG, 'pic.png', root.id);
    const theirs = files.put(PNG, 'pic.png', secret.id);

    // The API itself still needs sign-in.
    expect((await app.request(`/api/pages/${root.id}/publish`, { method: 'POST' })).status).toBe(401);
    const slug = new Publisher(store).publish(root.id);

    const res = await app.request(`/pub/${slug}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(res.headers.get('content-security-policy')).not.toContain('script-src');
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
    expect(await res.text()).toContain('Public notes');
    expect((await app.request('/pub/site.css')).headers.get('content-type')).toContain('text/css');

    expect((await app.request(`/pub/${slug}/files/${mine.id}/pic.png`)).status).toBe(200);
    expect((await app.request(`/pub/${slug}/files/${theirs.id}/pic.png`)).status).toBe(404);
    expect((await app.request(`/pub/${slug}/${secret.id}`)).status).toBe(404);
    expect((await app.request(`/files/${mine.id}/pic.png`)).status).toBe(401);

    store.trash(root.id);
    const gone = await app.request(`/pub/${slug}`);
    expect(gone.status).toBe(404);
    expect(await gone.text()).toContain('This page isn’t published');
    expect((await app.request(`/pub/${slug}/files/${mine.id}/pic.png`)).status).toBe(404);
  });

  it('publish API: publish, change settings, unpublish; canPublish can refuse', async () => {
    const made = createApp({ dataDir: tmp() });
    close = made.close;
    const { app, store } = made;
    const page = store.create({ title: 'Hello' });
    const json = (method: string, body?: unknown) =>
      app.request(`/api/pages/${page.id}/publish`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    expect(await (await json('GET')).json()).toEqual({ published: false });
    const on: any = await (await json('POST', { subpages: false })).json();
    expect(on).toMatchObject({ published: true, subpages: false, indexable: false, url: `/pub/${on.slug}` });
    const again: any = await (await json('POST', { indexable: true })).json();
    expect(again).toMatchObject({ slug: on.slug, subpages: false, indexable: true });
    expect((await json('POST', { indexable: 'yes' })).status).toBe(400);
    expect((await app.request(on.url)).status).toBe(200);
    expect(await (await json('DELETE')).json()).toEqual({ published: false });
    expect((await app.request(on.url)).status).toBe(404);
    expect((await app.request('/api/pages/00000000-0000-0000-0000-000000000000/publish', { method: 'POST' })).status).toBe(404);
  });

  it('canPublish can refuse publishing and unpublishing', async () => {
    const { store } = setup();
    const page = store.create({ title: 'Locked' });
    const app = new Hono();
    pageRoutes(app, store, { gen: () => undefined, refresh: () => undefined, beforeEmptyTrash: () => undefined, canPublish: () => false });
    expect((await app.request(`/api/pages/${page.id}/publish`, { method: 'POST' })).status).toBe(403);
    new Publisher(store).publish(page.id);
    expect((await app.request(`/api/pages/${page.id}/publish`, { method: 'DELETE' })).status).toBe(403);
    expect(new Publisher(store).status(page.id)).not.toBeNull();
  });
});
