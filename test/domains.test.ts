// A published page on its own domain: self-hosted (the server admin connects it) and hosted
// (the customer proves it with a DNS TXT record; DNS answers come from a stand-in).
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkDomain } from '../src/server/publish.js';
import { createApp } from '../src/server/app.js';
import { createHost, type Host } from '../src/server/hosted/host.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-domains-'));
const cookieOf = (res: Response) => /oyn_s=([^;]+)/.exec(res.headers.get('set-cookie') ?? '')?.[1] ?? '';
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
const closers: (() => unknown)[] = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!();
});
const para = (text: string, href?: string) => ({ type: 'paragraph', props: {}, content: [href ? { type: 'link', href, content: [{ type: 'text', text, styles: {} }] } : { type: 'text', text, styles: {} }], children: [] });

describe('checking a typed domain', () => {
  it('cleans what people paste and refuses what isn’t a public domain', () => {
    expect(checkDomain('https://Notes.Example.com/some/page?x=1')).toBe('notes.example.com');
    expect(checkDomain(' notes.example.com:443 ')).toBe('notes.example.com');
    expect(checkDomain('example.co.uk.')).toBe('example.co.uk');
    expect(checkDomain('xn--bcher-kva.example')).toBe('xn--bcher-kva.example');
    for (const bad of ['', 'localhost', 'notes.local', 'nas.internal', '192.168.1.5', 'no_underscores.example.com', '-bad.example.com', 'bücher.example', 'example']) expect(() => checkDomain(bad)).toThrow();
  });
});

describe('self-hosted', () => {
  async function setup(withAccounts = false) {
    const made = createApp({ dataDir: tmp(), publicUrl: 'https://app.example.com' });
    closers.push(made.close);
    let cookie = '';
    const call = async (method: string, url: string, body?: unknown, c = cookie) => {
      const res = await made.app.request(url, { method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(c ? { Cookie: `oyn_s=${c}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, data: (await res.clone().json().catch(() => null)) as any, res };
    };
    if (withAccounts) cookie = cookieOf((await call('POST', '/api/setup', { name: 'Olive', email: 'olive@example.com', password: 'owner-password-1' })).res);
    const root = made.store.create({ title: 'Field notes' });
    const child = made.store.create({ title: 'Day one', parentId: root.id });
    const secret = made.store.create({ title: 'Private' });
    const file = made.files.put(PNG, 'pic.png', root.id);
    made.store.save(root.id, { baseRev: made.store.row(root.id)!.head_rev, clientId: 't', content: [para('Read ', `/p/${child.id}`), { type: 'image', props: { url: `/files/${file.id}/pic.png` }, content: [], children: [] }] as any });
    made.store.save(child.id, { baseRev: made.store.row(child.id)!.head_rev, clientId: 't', content: [para('Hello from day one')] as any });
    expect((await call('POST', `/api/pages/${root.id}/publish`, { subpages: true })).status).toBe(200);
    return { made, call, root, child, secret, file, cookie };
  }
  const at = (made: { app: { request: (u: string, i?: RequestInit) => Response | Promise<Response> } }, url: string, init?: RequestInit) => made.app.request(url, init);

  it('serves the page at / on its domain, pages inside at /<id>, and nothing else', async () => {
    const s = await setup();
    const set = await s.call('PUT', `/api/pages/${s.root.id}/publish/domain`, { domain: 'https://Notes.Example.org/' });
    expect(set.status).toBe(200);
    expect(set.data.domain).toMatchObject({ name: 'notes.example.org', verified: true, txtName: '_own-your-notes.notes.example.org' });

    const home = await at(s.made, 'http://notes.example.org/');
    expect(home.status).toBe(200);
    expect(home.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(home.headers.get('x-robots-tag')).toBe('noindex');
    const html = await home.text();
    expect(html).toContain('Field notes');
    expect(html).toContain(`href="/${s.child.id}"`); // links stay on the domain
    expect(html).toContain(`/files/${s.file.id}/pic.png`);
    expect(html).not.toMatch(/href="\/pub\/(?!site\.css)/);
    // Port in the Host header doesn't matter (a proxy may pass it on).
    expect((await at(s.made, '/', { headers: { host: 'notes.example.org:8080' } })).status).toBe(200);

    const child = await at(s.made, `http://notes.example.org/${s.child.id}`);
    expect(await child.text()).toContain('Hello from day one');
    expect((await at(s.made, `http://notes.example.org/${s.secret.id}`)).status).toBe(404);
    expect((await at(s.made, `http://notes.example.org/files/${s.file.id}/pic.png`)).status).toBe(200);
    expect((await at(s.made, 'http://notes.example.org/pub/site.css')).status).toBe(200);
    expect(await (await at(s.made, 'http://notes.example.org/robots.txt')).text()).toContain('Disallow: /');

    // The app, its API and other published pages are never reachable on the domain.
    for (const p of ['/api/tree', '/api/session', `/p/${s.root.id}`, '/pub/anything', '/login', '/mcp']) expect((await at(s.made, `http://notes.example.org${p}`)).status, p).toBe(404);
    expect((await at(s.made, 'http://notes.example.org/', { method: 'POST' })).status).toBe(404);
    // The app still works on its own address.
    expect((await at(s.made, 'http://app.example.com/api/tree')).status).toBe(200);

    // HTTPS: Caddy asks before getting a certificate.
    expect((await at(s.made, '/api/domains/allowed?domain=notes.example.org')).status).toBe(200);
    expect((await at(s.made, '/api/domains/allowed?domain=other.example.org')).status).toBe(404);

    // Search engines: only when the page allows it.
    await s.call('POST', `/api/pages/${s.root.id}/publish`, { indexable: true });
    expect(await (await at(s.made, 'http://notes.example.org/robots.txt')).text()).toContain('Allow: /');
  });

  it('refuses the server’s own address and a domain already used by another page', async () => {
    const s = await setup();
    expect((await s.call('PUT', `/api/pages/${s.root.id}/publish/domain`, { domain: 'app.example.com' })).status).toBe(400);
    expect((await s.call('PUT', `/api/pages/${s.secret.id}/publish/domain`, { domain: 'a.example.org' })).data.error).toMatch(/Publish the page first/);
    await s.call('PUT', `/api/pages/${s.root.id}/publish/domain`, { domain: 'a.example.org' });
    await s.call('POST', `/api/pages/${s.secret.id}/publish`, {});
    const clash = await s.call('PUT', `/api/pages/${s.secret.id}/publish/domain`, { domain: 'A.example.org' });
    expect(clash.status).toBe(400);
    expect(clash.data.error).toMatch(/already connected/);
  });

  it('disconnecting or unpublishing takes the domain down at once', async () => {
    const s = await setup();
    await s.call('PUT', `/api/pages/${s.root.id}/publish/domain`, { domain: 'notes.example.org' });
    expect((await at(s.made, 'http://notes.example.org/')).status).toBe(200);
    expect((await s.call('DELETE', `/api/pages/${s.root.id}/publish/domain`)).data.domain).toBeNull();
    expect(await (await at(s.made, 'http://notes.example.org/')).text()).not.toContain('Field notes');
    await s.call('PUT', `/api/pages/${s.root.id}/publish/domain`, { domain: 'notes.example.org' });
    await s.call('DELETE', `/api/pages/${s.root.id}/publish`);
    expect(await (await at(s.made, 'http://notes.example.org/')).text()).not.toContain('Field notes');
    expect((await at(s.made, '/api/domains/allowed?domain=notes.example.org')).status).toBe(404);
  });

  it('with accounts on, only the server admin connects domains', async () => {
    const s = await setup(true);
    const own = await s.call('PUT', `/api/pages/${s.root.id}/publish/domain`, { domain: 'notes.example.org' });
    expect(own.data).toMatchObject({ domain: { verified: true } });
    await s.call('DELETE', `/api/pages/${s.root.id}/publish/domain`);
    const inv = await s.call('POST', '/api/workspaces/default/invites', { role: 'member' });
    const ana = cookieOf((await s.call('POST', `/api/invites/${inv.data.token}/accept`, { name: 'Ana', email: 'ana@example.com', password: 'member-password-1' }, '')).res);
    // Ana gets full access to the page, which is enough to publish but not to point a domain at this server.
    const anaId = (await s.call('GET', '/api/session', undefined, ana)).data.me.id;
    expect((await s.call('PUT', `/api/pages/${s.root.id}/sharing`, { subject: `user:${anaId}`, role: 'full' })).status).toBe(200);
    expect((await s.call('POST', `/api/pages/${s.root.id}/publish`, {}, ana)).status).toBe(200);
    const r = await s.call('PUT', `/api/pages/${s.root.id}/publish/domain`, { domain: 'notes.example.org' }, ana);
    expect(r.status).toBe(403);
    expect(r.data.error).toMatch(/person who runs this server/);
  });
});

describe('hosted', () => {
  const DOMAIN = 'example.test';
  const txt = new Map<string, string[][]>();
  async function make() {
    const host = createHost({ dir: tmp(), domain: DOMAIN, scheme: 'http', sweepMs: 3600_000, freeSignups: true, resolveTxt: async (n) => {
      const r = txt.get(n);
      if (!r) throw Object.assign(new Error('queryTxt ENOTFOUND'), { code: 'ENOTFOUND' });
      return r;
    } });
    closers.push(() => host.close());
    const call = async (h: string, method: string, p: string, body?: unknown, cookie?: string) =>
      host.fetch(new Request(`http://${h}${p}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie: `oyn_s=${cookie}` } : {}) } }));
    const customer = async (slug: string) => {
      expect((await call(DOMAIN, 'POST', '/api/hosted/signup', { slug, name: 'Dana', email: `${slug}@example.com`, password: 'correct horse' })).status).toBe(200);
      const cookie = cookieOf(await call(`${slug}.${DOMAIN}`, 'POST', '/api/login', { email: `${slug}@example.com`, password: 'correct horse' }));
      const page = await (await call(`${slug}.${DOMAIN}`, 'POST', '/api/pages', { title: `${slug} handbook` }, cookie)).json();
      expect((await call(`${slug}.${DOMAIN}`, 'POST', `/api/pages/${page.id}/publish`, {}, cookie)).status).toBe(200);
      const api = async (method: string, p: string, body?: unknown) => {
        const r = await call(`${slug}.${DOMAIN}`, method, p, body, cookie);
        return { status: r.status, data: (await r.json().catch(() => null)) as any };
      };
      return { slug, page, api };
    };
    return { host, call, customer };
  }

  it('a domain answers only after its TXT record is found, then shows that customer’s page', async () => {
    txt.clear();
    const h = await make();
    const acme = await h.customer('acme');
    const set = await acme.api('PUT', `/api/pages/${acme.page.id}/publish/domain`, { domain: 'docs.acme.org' });
    expect(set.data.domain).toMatchObject({ name: 'docs.acme.org', verified: false, txtName: '_own-your-notes.docs.acme.org' });
    const value = set.data.domain.txtValue as string;
    expect(value).toMatch(/^own-your-notes-verify=[a-z0-9]{24}$/);
    expect((await h.call('docs.acme.org', 'GET', '/')).status).toBe(404);
    expect((await h.call(DOMAIN, 'GET', '/api/hosted/domain-allowed?domain=docs.acme.org')).status).toBe(404);

    const early = await acme.api('POST', `/api/pages/${acme.page.id}/publish/domain/check`);
    expect(early.data.domain.verified).toBe(false);
    expect(early.data.check).toMatch(/No TXT record named _own-your-notes\.docs\.acme\.org/);

    // DNS can split a TXT value into pieces; they're joined before comparing.
    txt.set('_own-your-notes.docs.acme.org', [['v=spf1 -all'], [value.slice(0, 10), value.slice(10)]]);
    const ok = await acme.api('POST', `/api/pages/${acme.page.id}/publish/domain/check`);
    expect(ok.data.domain.verified).toBe(true);

    const home = await h.call('docs.acme.org', 'GET', '/');
    expect(home.status).toBe(200);
    expect(await home.text()).toContain('acme handbook');
    expect((await h.call('docs.acme.org:443', 'GET', '/')).status).toBe(200);
    expect((await h.call('docs.acme.org', 'GET', '/api/session')).status).toBe(404);
    expect((await h.call('docs.acme.org', 'GET', '/_hosted/status')).status).toBe(404);
    expect((await h.call('docs.acme.org', 'POST', '/api/login', { email: 'acme@example.com', password: 'correct horse' })).status).toBe(404);
    expect((await h.call(DOMAIN, 'GET', '/api/hosted/domain-allowed?domain=docs.acme.org')).status).toBe(200);
    expect((await h.call('unknown.example.org', 'GET', '/')).status).toBe(404);

    // Another customer can't take it, even with the right TXT record for their own token.
    const beta = await h.customer('beta');
    const b = await beta.api('PUT', `/api/pages/${beta.page.id}/publish/domain`, { domain: 'docs.acme.org' });
    expect(b.status).toBe(400);
    expect(b.data.error).toMatch(/another account/);
    // Nor our own addresses.
    for (const d of [DOMAIN, `acme.${DOMAIN}`, `x.y.${DOMAIN}`]) expect((await beta.api('PUT', `/api/pages/${beta.page.id}/publish/domain`, { domain: d })).status, d).toBe(400);

    // Unpublishing frees the domain for someone else.
    await acme.api('DELETE', `/api/pages/${acme.page.id}/publish`);
    expect((await h.call('docs.acme.org', 'GET', '/')).status).toBe(404);
    expect((await h.call(DOMAIN, 'GET', '/api/hosted/domain-allowed?domain=docs.acme.org')).status).toBe(404);
    expect((await beta.api('PUT', `/api/pages/${beta.page.id}/publish/domain`, { domain: 'docs.acme.org' })).status).toBe(200);
  });

  it('a pending claim by one customer doesn’t block the real owner', async () => {
    txt.clear();
    const h = await make();
    const squat = await h.customer('squat');
    await squat.api('PUT', `/api/pages/${squat.page.id}/publish/domain`, { domain: 'shop.real.org' });
    const real = await h.customer('real');
    const set = await real.api('PUT', `/api/pages/${real.page.id}/publish/domain`, { domain: 'shop.real.org' });
    expect(set.status).toBe(200);
    txt.set('_own-your-notes.shop.real.org', [[set.data.domain.txtValue]]);
    expect((await real.api('POST', `/api/pages/${real.page.id}/publish/domain/check`)).data.domain.verified).toBe(true);
    // The squatter's token isn't in DNS, and the domain is taken now anyway.
    const s = await squat.api('POST', `/api/pages/${squat.page.id}/publish/domain/check`);
    expect(s.data.domain.verified).toBe(false);
    expect(await (await h.call('shop.real.org', 'GET', '/')).text()).toContain('real handbook');
  });
});
