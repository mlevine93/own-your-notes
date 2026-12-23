import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { createApp, type AppOptions } from '../src/server/app.js';
import { startFakeOidc, type FakeOidc } from './fake-oidc.js';
import { fakeAnthropic } from './fake-anthropic.js';
import { MIGRATIONS, migrate } from '../src/server/schema.js';
import { Store } from '../src/server/store.js';
import { Access } from '../src/server/access.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-access-'));
const para = (t: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t, styles: {} }], children: [] });
const cookieOf = (res: Response) => /oyn_s=([^;]+)/.exec(res.headers.get('set-cookie') ?? '')?.[1] ?? '';

function server(opts: Partial<AppOptions> = {}) {
  const made = createApp({ ...opts, dataDir: opts.dataDir ?? tmp() });
  const call = async (cookie: string | null, method: string, url: string, body?: unknown, extra: Record<string, string> = {}) => {
    const res = await made.app.request(url, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie.includes('=') ? cookie : `oyn_s=${cookie}` } : {}), ...extra },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => null);
    return { status: res.status, data: data as any, res };
  };
  return { made, call };
}

/** Owner turns on accounts, then people join through member (or guest) invite links. */
async function team(names: string[], opts: Parameters<typeof server>[0] = {}) {
  const s = server(opts);
  const setup = await s.call(null, 'POST', '/api/setup', { name: 'Olive Owner', email: 'olive@example.com', password: 'owner-password-1' });
  expect(setup.status).toBe(200);
  const people: Record<string, { id: string; cookie: string }> = { owner: { id: 'owner', cookie: cookieOf(setup.res) } };
  for (const n of names) {
    const inv = await s.call(people.owner.cookie, 'POST', '/api/workspaces/default/invites', { role: 'member' });
    const acc = await s.call(null, 'POST', `/api/invites/${inv.data.token}/accept`, { name: n, email: `${n.toLowerCase()}@example.com`, password: 'member-password-1' });
    expect(acc.status).toBe(200);
    const cookie = cookieOf(acc.res);
    people[n] = { id: (await s.call(cookie, 'GET', '/api/session')).data.me.id, cookie };
  }
  return { ...s, people };
}

describe('upgrading an existing single-user install', () => {
  it('keeps every page, version and favorite, and the owner still sees everything', () => {
    // A data folder from before accounts: run only the migrations that existed then.
    const dir = tmp();
    const raw = new Database(path.join(dir, 'notes.db'));
    const before = MIGRATIONS.findIndex((m) => m.includes('CREATE TABLE users'));
    expect(before).toBeGreaterThan(0);
    for (let v = 0; v < before; v++) {
      raw.exec(MIGRATIONS[v]);
      raw.pragma(`user_version = ${v + 1}`);
    }
    const t = Date.now();
    raw.prepare(`INSERT INTO pages (id, parent_id, kind, title, position, head_rev, created_at, updated_at, favorite) VALUES ('a', NULL, 'page', 'Deal pipeline', 1, 2, ?, ?, 1)`).run(t, t);
    raw.prepare(`INSERT INTO pages (id, parent_id, kind, title, position, head_rev, created_at, updated_at) VALUES ('b', 'a', 'page', 'Austin', 1, 1, ?, ?)`).run(t, t);
    for (const [pid, rev, body] of [['a', 1, 'old words'], ['a', 2, 'new words'], ['b', 1, 'rent roll']] as const)
      raw.prepare(`INSERT INTO revisions (page_id, rev_no, title, content, source, created_at, updated_at) VALUES (?, ?, 'x', ?, 'edit', ?, ?)`).run(pid, rev, JSON.stringify([para(body)]), t, t);
    raw.close();

    const db = new Database(path.join(dir, 'notes.db'));
    migrate(db as never);
    const store = new Store(db as never);
    expect((store.get('a').content[0] as any).content[0].text).toBe('new words');
    expect(store.history('a')).toHaveLength(2);
    expect(store.get('b').workspace_id).toBe('default');
    const tree = store.tree('owner');
    expect(tree.map((x: any) => x.title).sort()).toEqual(['Austin', 'Deal pipeline']);
    expect(tree.find((x: any) => x.id === 'a')!.favorite).toBe(1);
    const access = new Access(store);
    expect(access.accountsOn()).toBe(false);
    expect(access.role('owner', 'b')).toBe('full');
    // Old pages are private to the owner: shown under Private, nobody else can see them.
    expect(access.visible('owner', 'default').get('a')!.section).toBe('private');
    db.close();
  });

  it('with no accounts and a password, the old password sign-in still works and acts as the owner', async () => {
    const s = server({ password: 'hunter2-hunter2' });
    expect((await s.call(null, 'GET', '/api/tree')).status).toBe(401);
    const login = await s.call(null, 'POST', '/api/login', { password: 'hunter2-hunter2' });
    expect(login.status).toBe(200);
    const legacy = /oyn=([^;]+)/.exec(login.res.headers.get('set-cookie') ?? '')![1];
    const ses = await s.call(`oyn=${legacy}`, 'GET', '/api/session');
    expect(ses.data).toMatchObject({ signedIn: true, accounts: false, needsPassword: true, me: null, isAdmin: true });
    const p = await s.call(`oyn=${legacy}`, 'POST', '/api/pages', { title: 'Still mine' });
    expect(p.status).toBe(201);
    expect((await s.call(`oyn=${legacy}`, 'GET', '/api/tree')).data.map((x: any) => x.title)).toContain('Still mine');
    s.made.close();
  });

  it('turning on accounts: the old password stops working, the owner signs in with email', async () => {
    const s = server({ password: 'hunter2-hunter2' });
    const login = await s.call(null, 'POST', '/api/login', { password: 'hunter2-hunter2' });
    const legacy = 'oyn=' + /oyn=([^;]+)/.exec(login.res.headers.get('set-cookie') ?? '')![1];
    const short = await s.call(legacy, 'POST', '/api/setup', { name: 'Olive', email: 'olive@example.com', password: 'short' });
    expect(short.status).toBe(400);
    const setup = await s.call(legacy, 'POST', '/api/setup', { name: 'Olive', email: 'olive@example.com', password: 'a-good-password' });
    expect(setup.status).toBe(200);
    expect((await s.call(legacy, 'GET', '/api/tree')).status).toBe(401);
    expect((await s.call(null, 'POST', '/api/login', { password: 'hunter2-hunter2' })).status).toBe(401);
    expect((await s.call(null, 'POST', '/api/login', { email: 'olive@example.com', password: 'wrong-password' })).status).toBe(401);
    const ok = await s.call(null, 'POST', '/api/login', { email: 'OLIVE@example.com', password: 'a-good-password' });
    expect(ok.status).toBe(200);
    const ses = await s.call(cookieOf(ok.res), 'GET', '/api/session');
    expect(ses.data.me).toMatchObject({ id: 'owner', name: 'Olive', email: 'olive@example.com' });
    expect((await s.call(cookieOf(ok.res), 'POST', '/api/setup', { name: 'x', email: 'x@example.com', password: 'another-pass' })).status).toBe(400);
    // Signing out ends the session on the server too.
    await s.call(cookieOf(ok.res), 'POST', '/api/logout');
    expect((await s.call(cookieOf(ok.res), 'GET', '/api/tree')).status).toBe(401);
    s.made.close();
  });
});

describe('who can see and change which page', () => {
  let t: Awaited<ReturnType<typeof team>>;
  const as = (n: string) => t.people[n].cookie;
  let priv: string, shared: string, child: string, legacy: string;
  beforeAll(async () => {
    t = await team(['Maya', 'Gus']);
    legacy = t.made.store.create({ title: 'Imported long ago' }).id; // no grants at all, like every page from before accounts
    priv = (await t.call(as('owner'), 'POST', '/api/pages', { title: 'My diary' })).data.id;
    shared = (await t.call(as('owner'), 'POST', '/api/pages', { title: 'Team plan', section: 'workspace' })).data.id;
    child = (await t.call(as('owner'), 'POST', '/api/pages', { title: 'Plan details', parentId: shared })).data.id;
  });
  afterAll(() => t.made.close());

  it('private pages stay private; workspace pages and everything inside them are shared', async () => {
    const titles = async (n: string) => (await t.call(as(n), 'GET', '/api/tree')).data.map((x: any) => x.title).sort();
    expect(await titles('owner')).toEqual(['Imported long ago', 'My diary', 'Plan details', 'Team plan']);
    expect(await titles('Maya')).toEqual(['Plan details', 'Team plan']);
    expect((await t.call(as('Maya'), 'GET', `/api/pages/${priv}`)).status).toBe(404);
    expect((await t.call(as('Maya'), 'GET', `/api/pages/${legacy}`)).status).toBe(404);
    const tree = (await t.call(as('Maya'), 'GET', '/api/tree')).data;
    expect(tree.find((x: any) => x.id === shared)).toMatchObject({ section: 'workspace', role: 'edit' });
    expect((await t.call(as('Maya'), 'GET', `/api/pages/${child}`)).data.role).toBe('edit');
    // Search never shows what you can't open.
    expect((await t.call(as('Maya'), 'GET', '/api/search?q=diary')).data).toEqual([]);
    expect((await t.call(as('owner'), 'GET', '/api/search?q=diary')).data.map((x: any) => x.id)).toEqual([priv]);
  });

  it('view-only people can read but not change; only full access can share', async () => {
    await t.call(as('owner'), 'PUT', `/api/pages/${priv}/sharing`, { subject: `user:${t.people.Gus.id}`, role: 'view' });
    const page = await t.call(as('Gus'), 'GET', `/api/pages/${priv}`);
    expect(page.status).toBe(200);
    expect(page.data.role).toBe('view');
    expect((await t.call(as('Gus'), 'PATCH', `/api/pages/${priv}`, { title: 'hacked' })).status).toBe(403);
    expect((await t.call(as('Gus'), 'PUT', `/api/pages/${priv}`, { baseRev: page.data.head_rev, content: [] })).status).toBe(403);
    expect((await t.call(as('Gus'), 'DELETE', `/api/pages/${priv}`)).status).toBe(403);
    expect((await t.call(as('Gus'), 'POST', '/api/pages', { parentId: priv, title: 'inside' })).status).toBe(403);
    expect((await t.call(as('Gus'), 'PUT', `/api/pages/${priv}/sharing`, { subject: 'workspace', role: 'edit' })).status).toBe(403);
    expect((await t.call(as('Gus'), 'POST', `/api/pages/${priv}/publish`, {})).status).toBe(403);
    expect(t.made.store.get(priv).title).toBe('My diary');
    // It shows under "Shared with you" for Gus.
    expect((await t.call(as('Gus'), 'GET', '/api/tree')).data.find((x: any) => x.id === priv).section).toBe('shared');
    // Members of the workspace (shared page) can edit but not reshare.
    expect((await t.call(as('Maya'), 'PATCH', `/api/pages/${shared}`, { title: 'Team plan v2' })).status).toBe(200);
    expect((await t.call(as('Maya'), 'PUT', `/api/pages/${shared}/sharing`, { subject: `user:${t.people.Gus.id}`, role: 'full' })).status).toBe(403);
  });

  it('a page shared with one person is not visible to the rest of the workspace', async () => {
    expect((await t.call(as('Maya'), 'GET', `/api/pages/${priv}`)).status).toBe(404);
  });

  it('the only person with full access cannot lock themselves out', async () => {
    const r = await t.call(as('owner'), 'PUT', `/api/pages/${priv}/sharing`, { subject: 'user:owner', role: 'view' });
    expect(r.status).toBe(400);
  });

  it('moving a private page into a shared one shares it; trash only lists what you can edit', async () => {
    const mine = (await t.call(as('owner'), 'POST', '/api/pages', { title: 'Draft memo' })).data.id;
    expect((await t.call(as('Maya'), 'GET', `/api/pages/${mine}`)).status).toBe(404);
    expect((await t.call(as('owner'), 'POST', `/api/pages/${mine}/move`, { parentId: shared })).status).toBe(200);
    expect((await t.call(as('Maya'), 'GET', `/api/pages/${mine}`)).status).toBe(200);
    await t.call(as('owner'), 'DELETE', `/api/pages/${priv}`);
    expect((await t.call(as('Maya'), 'GET', '/api/trash')).data.map((x: any) => x.id)).not.toContain(priv);
    expect((await t.call(as('owner'), 'GET', '/api/trash')).data.map((x: any) => x.id)).toContain(priv);
    // Maya emptying the trash can't delete the owner's page.
    expect((await t.call(as('Maya'), 'POST', '/api/trash/empty', { confirm: 'DELETE' })).data.deleted).toBe(0);
    expect(t.made.store.row(priv)).toBeTruthy();
    await t.call(as('owner'), 'POST', `/api/pages/${priv}/restore`);
  });

  it('files on a page are only served to people who can open it', async () => {
    const fd = new FormData();
    fd.append('file', new File([new Uint8Array([137, 80, 78, 71])], 'x.png', { type: 'image/png' }));
    fd.append('pageId', priv);
    const up = await t.made.app.request('/api/files', { method: 'POST', body: fd, headers: { Cookie: `oyn_s=${as('owner')}` } });
    const { url } = (await up.json()) as { url: string };
    expect((await t.made.app.request(url, { headers: { Cookie: `oyn_s=${as('owner')}` } })).status).toBe(200);
    expect((await t.made.app.request(url, { headers: { Cookie: `oyn_s=${as('Maya')}` } })).status).toBe(404);
    // Gus can view it, but can't upload to it.
    const fd2 = new FormData();
    fd2.append('file', new File([new Uint8Array([1])], 'y.bin'));
    fd2.append('pageId', priv);
    expect((await t.made.app.request('/api/files', { method: 'POST', body: fd2, headers: { Cookie: `oyn_s=${as('Gus')}` } })).status).toBe(403);
  });

  it('server tools (backups, export, import) are only for the server admin; API tokens are per person', async () => {
    for (const [m, u] of [['GET', '/api/status'], ['POST', '/api/snapshots'], ['GET', '/api/export'], ['POST', '/api/import/notion']] as const)
      expect((await t.call(as('Maya'), m, u)).status).toBe(403);
    expect((await t.call(as('owner'), 'GET', '/api/status')).status).toBe(200);
    // Tokens act as their person (test/token-access.test.ts), so everyone may have their own.
    expect((await t.call(as('Maya'), 'GET', '/api/tokens')).status).toBe(200);
  });

  it('favorites belong to each person', async () => {
    await t.call(as('Maya'), 'POST', `/api/pages/${shared}/favorite`, { on: true });
    const fav = async (n: string) => (await t.call(as(n), 'GET', '/api/tree')).data.find((x: any) => x.id === shared).favorite;
    expect(await fav('Maya')).not.toBeNull();
    expect(await fav('owner')).toBeNull();
  });
});

describe('workspaces, members and invite links', () => {
  let t: Awaited<ReturnType<typeof team>>;
  const as = (n: string) => t.people[n].cookie;
  beforeAll(async () => {
    t = await team(['Maya']);
  });
  afterAll(() => t.made.close());

  it('invite links work once and expire', async () => {
    const inv = await t.call(as('owner'), 'POST', '/api/workspaces/default/invites', { role: 'member', email: 'pat@example.com' });
    const info = await t.call(null, 'GET', `/api/invites/${inv.data.token}`);
    expect(info.data).toMatchObject({ usable: true, workspace: 'My notes', role: 'member', inviter: 'Olive Owner', email: 'pat@example.com' });
    expect((await t.call(null, 'GET', '/api/invites/not-a-real-token')).status).toBe(404);
    // A link made for pat@ doesn't work for anyone else, signed in or new, and leaves no account behind.
    const wrong = await t.call(null, 'POST', `/api/invites/${inv.data.token}/accept`, { name: 'Eve', email: 'eve@example.com', password: 'eve-password-11' });
    expect(wrong.status).toBe(400);
    expect(wrong.data.error).toContain('pat@example.com');
    expect((await t.call(null, 'POST', '/api/login', { email: 'eve@example.com', password: 'eve-password-11' })).status).toBe(401);
    expect((await t.call(as('Maya'), 'POST', `/api/invites/${inv.data.token}/accept`)).status).toBe(400);
    expect((await t.call(null, 'GET', `/api/invites/${inv.data.token}`)).data.usable).toBe(true);
    const a = await t.call(null, 'POST', `/api/invites/${inv.data.token}/accept`, { name: 'Pat', email: 'pat@example.com', password: 'pat-password-1' });
    expect(a.status).toBe(200);
    const again = await t.call(null, 'POST', `/api/invites/${inv.data.token}/accept`, { name: 'Pat 2', email: 'pat2@example.com', password: 'pat-password-1' });
    expect(again.status).toBe(400);
    // The failed second use did not leave an account behind.
    expect((await t.call(null, 'POST', '/api/login', { email: 'pat2@example.com', password: 'pat-password-1' })).status).toBe(401);
    // Revoked links stop working.
    const inv2 = await t.call(as('owner'), 'POST', '/api/workspaces/default/invites', { role: 'member' });
    await t.call(as('owner'), 'DELETE', `/api/workspaces/default/invites/${inv2.data.id}`);
    expect((await t.call(null, 'GET', `/api/invites/${inv2.data.token}`)).data.usable).toBe(false);
    // Members can't make invite links.
    expect((await t.call(as('Maya'), 'POST', '/api/workspaces/default/invites', { role: 'member' })).status).toBe(403);
  });

  it('a guest invited to one page sees only that page and the pages inside it', async () => {
    const plan = (await t.call(as('owner'), 'POST', '/api/pages', { title: 'Client plan', section: 'workspace' })).data.id;
    const inside = (await t.call(as('owner'), 'POST', '/api/pages', { title: 'Client budget', parentId: plan })).data.id;
    await t.call(as('owner'), 'POST', '/api/pages', { title: 'Internal only', section: 'workspace' });
    const r = await t.call(as('owner'), 'POST', `/api/pages/${plan}/sharing/invite`, { email: 'client@example.org', role: 'comment' });
    expect(r.status).toBe(201);
    expect(r.data.shared).toBe(false);
    const token = r.data.invite.path.split('/invite/')[1];
    const acc = await t.call(null, 'POST', `/api/invites/${token}/accept`, { name: 'Cleo Client', email: 'client@example.org', password: 'client-pass-1' });
    expect(acc.data).toMatchObject({ workspaceId: 'default', pageId: plan });
    const c = cookieOf(acc.res);
    const tree = (await t.call(c, 'GET', '/api/tree')).data;
    expect(tree.map((x: any) => x.title).sort()).toEqual(['Client budget', 'Client plan']);
    expect(tree.find((x: any) => x.id === plan)).toMatchObject({ section: 'shared', role: 'comment', parent_id: null });
    expect((await t.call(c, 'GET', `/api/pages/${inside}`)).data.role).toBe('comment');
    // Guests can't add top-level pages, see the member list, or make workspaces.
    expect((await t.call(c, 'POST', '/api/pages', { title: 'x' })).status).toBe(403);
    expect((await t.call(c, 'GET', '/api/workspaces/default/members')).status).toBe(403);
    expect((await t.call(c, 'POST', '/api/workspaces', { name: 'Mine' })).status).toBe(403);
    // Sharing with an email that already has an account gives access right away.
    const again = await t.call(as('owner'), 'POST', `/api/pages/${inside}/sharing/invite`, { email: 'CLIENT@example.org', role: 'edit' });
    expect(again.data.shared).toBe(true);
    expect((await t.call(c, 'GET', `/api/pages/${inside}`)).data.role).toBe('edit');
  });

  it('roles: a workspace keeps an owner; admins see shared pages; removed people lose access', async () => {
    expect((await t.call(as('owner'), 'PATCH', '/api/workspaces/default/members/owner', { role: 'member' })).status).toBe(400);
    // Self-change goes through the same route: the last owner can't step down.
    const page = (await t.call(as('owner'), 'POST', '/api/pages', { title: 'Roadmap', section: 'workspace' })).data.id;
    expect((await t.call(as('Maya'), 'PATCH', '/api/workspaces/default/members/owner', { role: 'guest' })).status).toBe(403);
    expect((await t.call(as('owner'), 'PATCH', `/api/workspaces/default/members/${t.people.Maya.id}`, { role: 'admin' })).status).toBe(200);
    expect((await t.call(as('Maya'), 'GET', `/api/pages/${page}`)).data.role).toBe('full');
    expect((await t.call(as('Maya'), 'GET', '/api/workspaces/default/invites')).status).toBe(200);
    // An admin can't change the owner.
    expect((await t.call(as('Maya'), 'PATCH', '/api/workspaces/default/members/owner', { role: 'member' })).status).toBe(403);
    expect((await t.call(as('owner'), 'DELETE', `/api/workspaces/default/members/${t.people.Maya.id}`)).status).toBe(200);
    expect((await t.call(as('Maya'), 'GET', `/api/pages/${page}`)).status).toBe(404);
    expect((await t.call(as('Maya'), 'GET', '/api/session')).data.workspaces).toEqual([]);
  });

  it('a second workspace keeps its pages apart', async () => {
    const w = await t.call(as('owner'), 'POST', '/api/workspaces', { name: 'Side project' });
    expect(w.status).toBe(201);
    const hdr = { 'X-Workspace': w.data.id };
    const p = await t.call(as('owner'), 'POST', '/api/pages', { title: 'Only in side project' }, hdr);
    expect(t.made.store.row(p.data.id)!.workspace_id).toBe(w.data.id);
    const inner = await t.call(as('owner'), 'POST', '/api/pages', { title: 'Inner', parentId: p.data.id });
    expect(t.made.store.row(inner.data.id)!.workspace_id).toBe(w.data.id);
    const side = (await t.call(as('owner'), 'GET', '/api/tree', undefined, hdr)).data.map((x: any) => x.title);
    expect(side.sort()).toEqual(['Inner', 'Only in side project']);
    const main = (await t.call(as('owner'), 'GET', '/api/tree')).data.map((x: any) => x.title);
    expect(main).not.toContain('Only in side project');
    // Asking for a workspace you aren't in falls back to your own.
    const sess = await t.call(as('owner'), 'GET', '/api/session');
    expect(sess.data.workspaces.map((x: any) => x.name)).toEqual(['My notes', 'Side project']);
    const pat = await t.call(null, 'POST', '/api/login', { email: 'pat@example.com', password: 'pat-password-1' });
    const patTree = (await t.call(cookieOf(pat.res), 'GET', '/api/tree', undefined, hdr)).data.map((x: any) => x.title);
    expect(patTree).not.toContain('Only in side project');
    // Moving a page under a page in another workspace takes it (and its children) there.
    const home = (await t.call(as('owner'), 'POST', '/api/pages', { title: 'Moves over' })).data.id;
    const kid = (await t.call(as('owner'), 'POST', '/api/pages', { title: 'Its child', parentId: home })).data.id;
    expect((await t.call(as('owner'), 'POST', `/api/pages/${home}/move`, { parentId: p.data.id })).status).toBe(200);
    expect(t.made.store.row(kid)!.workspace_id).toBe(w.data.id);
  });

  it('changing your password signs out your other devices', async () => {
    const a = await t.call(null, 'POST', '/api/login', { email: 'pat@example.com', password: 'pat-password-1' });
    const b = await t.call(null, 'POST', '/api/login', { email: 'pat@example.com', password: 'pat-password-1' });
    expect((await t.call(cookieOf(a.res), 'PATCH', '/api/account', { password: 'new-pat-pass', currentPassword: 'wrong' })).status).toBe(400);
    expect((await t.call(cookieOf(a.res), 'PATCH', '/api/account', { password: 'new-pat-pass', currentPassword: 'pat-password-1' })).status).toBe(200);
    expect((await t.call(cookieOf(a.res), 'GET', '/api/tree')).status).toBe(200);
    expect((await t.call(cookieOf(b.res), 'GET', '/api/tree')).status).toBe(401);
  });
});

describe('private pages inside shared pages', () => {
  it('a restricted page stops access from the pages above; the person who restricts keeps full access', async () => {
    const t = await team(['Maya', 'Gus']);
    const as = (n: string) => t.people[n].cookie;
    const shared = (await t.call(as('owner'), 'POST', '/api/pages', { title: 'Team wiki', section: 'workspace' })).data.id;
    const pay = (await t.call(as('owner'), 'POST', '/api/pages', { title: 'Salaries', parentId: shared })).data.id;
    const deeper = (await t.call(as('owner'), 'POST', '/api/pages', { title: 'Bonus plan', parentId: pay })).data.id;
    expect((await t.call(as('Maya'), 'GET', `/api/pages/${pay}`)).status).toBe(200);
    // Members with edit access can't restrict; that needs full access.
    expect((await t.call(as('Maya'), 'PUT', `/api/pages/${pay}/sharing`, { restricted: true })).status).toBe(403);

    const r = await t.call(as('owner'), 'PUT', `/api/pages/${pay}/sharing`, { restricted: true });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ restricted: true, hasParent: true, everyoneInherited: null, inherited: [] });
    expect(r.data.people.map((p: any) => p.user.id)).toEqual(['owner']);
    for (const id of [pay, deeper]) {
      expect((await t.call(as('Maya'), 'GET', `/api/pages/${id}`)).status).toBe(404);
      expect((await t.call(as('owner'), 'GET', `/api/pages/${id}`)).data.role).toBe('full');
    }
    const mayaTree = (await t.call(as('Maya'), 'GET', '/api/tree')).data.map((x: any) => x.title);
    expect(mayaTree).toContain('Team wiki');
    expect(mayaTree).not.toContain('Salaries');
    expect(mayaTree).not.toContain('Bonus plan');
    expect((await t.call(as('Maya'), 'GET', '/api/search?q=Bonus')).data).toEqual([]);

    // Share it with Gus by name: he gets it (and what's inside), Maya still doesn't.
    await t.call(as('owner'), 'PUT', `/api/pages/${pay}/sharing`, { subject: `user:${t.people.Gus.id}`, role: 'view' });
    expect((await t.call(as('Gus'), 'GET', `/api/pages/${deeper}`)).data.role).toBe('view');
    expect((await t.call(as('Maya'), 'GET', `/api/pages/${pay}`)).status).toBe(404);
    const gusTree = (await t.call(as('Gus'), 'GET', '/api/tree')).data;
    expect(gusTree.find((x: any) => x.id === pay).parent_id).toBe(shared); // still shown inside its parent

    // Turning it off gives the workspace its access back. Nothing was lost along the way.
    await t.call(as('owner'), 'PUT', `/api/pages/${pay}/sharing`, { restricted: false });
    expect((await t.call(as('Maya'), 'GET', `/api/pages/${deeper}`)).data.role).toBe('edit');
    expect(t.made.store.row(deeper)!.deleted_at).toBeNull();
    t.made.close();
  });
});

describe('no page is ever left without someone who can manage it', () => {
  it('when the people a private page was kept for leave, the workspace owners and admins get it', async () => {
    const t = await team(['Maya', 'Gus']);
    const as = (n: string) => t.people[n].cookie;
    await t.call(as('owner'), 'PATCH', `/api/workspaces/default/members/${t.people.Gus.id}`, { role: 'admin' });
    const shared = (await t.call(as('owner'), 'POST', '/api/pages', { title: 'Team wiki', section: 'workspace' })).data.id;
    // Maya keeps a page inside the shared one to herself, and has her own private page.
    const hers = (await t.call(as('Maya'), 'POST', '/api/pages', { title: 'Maya notes', parentId: shared })).data.id;
    expect((await t.call(as('Maya'), 'PUT', `/api/pages/${hers}/sharing`, { restricted: true })).status).toBe(403); // edit isn't enough
    await t.call(as('owner'), 'PUT', `/api/pages/${hers}/sharing`, { subject: `user:${t.people.Maya.id}`, role: 'full' });
    expect((await t.call(as('Maya'), 'PUT', `/api/pages/${hers}/sharing`, { restricted: true })).status).toBe(200);
    const diary = (await t.call(as('Maya'), 'POST', '/api/pages', { title: 'Maya diary' })).data.id;
    await t.call(as('Maya'), 'PUT', `/api/pages/${diary}/sharing`, { subject: `user:${t.people.Gus.id}`, role: 'view' });
    // While she's here, they're hers: the owner can't open the restricted one, the admin only reads the diary.
    expect((await t.call(as('owner'), 'GET', `/api/pages/${diary}`)).status).toBe(404);
    expect((await t.call(as('Gus'), 'GET', `/api/pages/${diary}`)).data.role).toBe('view');

    // She leaves. Nobody has full access to either page now, so the owner and the admin get it.
    expect((await t.call(as('owner'), 'DELETE', `/api/workspaces/default/members/${t.people.Maya.id}`)).status).toBe(200);
    for (const id of [hers, diary]) {
      expect((await t.call(as('owner'), 'GET', `/api/pages/${id}`)).data.role).toBe('full');
      expect((await t.call(as('Gus'), 'GET', `/api/pages/${id}`)).data.role).toBe('full');
    }
    const tree = (await t.call(as('owner'), 'GET', '/api/tree')).data.map((x: any) => x.title);
    expect(tree).toEqual(expect.arrayContaining(['Maya notes', 'Maya diary']));
    // Plain members still can't see them.
    const inv = await t.call(as('owner'), 'POST', '/api/workspaces/default/invites', { role: 'member' });
    const acc = await t.call(null, 'POST', `/api/invites/${inv.data.token}/accept`, { name: 'Pat', email: 'pat@example.com', password: 'pat-password-1' });
    expect((await t.call(cookieOf(acc.res), 'GET', `/api/pages/${hers}`)).status).toBe(404);
    expect((await t.call(cookieOf(acc.res), 'GET', `/api/pages/${diary}`)).status).toBe(404);
    t.made.close();
  });
});

describe('password reset', () => {
  it('the server admin makes a one-use link; it sets a new password and signs out other devices', async () => {
    const t = await team(['Maya']);
    const as = (n: string) => t.people[n].cookie;
    const maya = t.people.Maya.id;
    // Only the server admin can make one.
    expect((await t.call(as('Maya'), 'POST', `/api/users/owner/reset-link`)).status).toBe(403);
    const made = await t.call(as('owner'), 'POST', `/api/users/${maya}/reset-link`);
    expect(made.status).toBe(200);
    expect(made.data.path).toMatch(/^\/reset\/[A-Za-z0-9_-]{40,}$/);
    const token = made.data.path.split('/reset/')[1];
    // The token itself is never stored, only its hash.
    expect(JSON.stringify(t.made.store.db.prepare('SELECT * FROM password_resets').all())).not.toContain(token);

    const info = await t.call(null, 'GET', `/api/password/reset/${token}`);
    expect(info.data).toEqual({ usable: true, email: 'maya@example.com', name: 'Maya' });
    expect((await t.call(null, 'POST', `/api/password/reset/${token}`, { password: 'short' })).status).toBe(400);
    const done = await t.call(null, 'POST', `/api/password/reset/${token}`, { password: 'maya-new-password' });
    expect(done.status).toBe(200);
    expect((await t.call(cookieOf(done.res), 'GET', '/api/session')).data.me.id).toBe(maya);
    // Her old session and old password stop working; the new one works.
    expect((await t.call(as('Maya'), 'GET', '/api/tree')).status).toBe(401);
    expect((await t.call(null, 'POST', '/api/login', { email: 'maya@example.com', password: 'member-password-1' })).status).toBe(401);
    expect((await t.call(null, 'POST', '/api/login', { email: 'maya@example.com', password: 'maya-new-password' })).status).toBe(200);
    // Used once, it's gone.
    expect((await t.call(null, 'GET', `/api/password/reset/${token}`)).data).toEqual({ usable: false });
    expect((await t.call(null, 'POST', `/api/password/reset/${token}`, { password: 'another-password' })).status).toBe(400);
    // A newer link replaces an older one.
    const a = (await t.call(as('owner'), 'POST', `/api/users/${maya}/reset-link`)).data.path.split('/reset/')[1];
    const b = (await t.call(as('owner'), 'POST', `/api/users/${maya}/reset-link`)).data.path.split('/reset/')[1];
    expect((await t.call(null, 'GET', `/api/password/reset/${a}`)).data.usable).toBe(false);
    expect((await t.call(null, 'GET', `/api/password/reset/${b}`)).data.usable).toBe(true);
    t.made.close();
  });

  it('without email set up, "forgot password" sends nothing and says so', async () => {
    const t = await team([]);
    expect((await t.call(null, 'GET', '/api/session')).data.mailResets).toBe(false);
    expect((await t.call(null, 'POST', '/api/password/forgot', { email: 'olive@example.com' })).data).toEqual({ mail: false });
    expect(t.made.store.db.prepare('SELECT COUNT(*) n FROM password_resets').get()).toEqual({ n: 0 });
    t.made.close();
  });

  it('with SMTP set up, "forgot password" emails a link, and answers the same for unknown emails', async () => {
    const mails: string[] = [];
    const smtp = await fakeSmtp(mails);
    const t = await team([], { smtpUrl: `smtp://127.0.0.1:${smtp.port}/?ignoreTLS=true`, publicUrl: 'https://notes.example.com/' });
    expect((await t.call(null, 'GET', '/api/session')).data.mailResets).toBe(true);
    const unknown = await t.call(null, 'POST', '/api/password/forgot', { email: 'nobody@example.com' });
    const known = await t.call(null, 'POST', '/api/password/forgot', { email: 'Olive@Example.com' });
    expect(unknown.data).toEqual({ mail: true });
    expect(known.data).toEqual(unknown.data);
    expect(mails).toHaveLength(1);
    expect(mails[0]).toContain('To: olive@example.com');
    const link = /https:\/\/notes\.example\.com\/reset\/([A-Za-z0-9_-]+)/.exec(mails[0].replace(/=\r\n/g, ''));
    expect(link).not.toBeNull();
    expect((await t.call(null, 'GET', `/api/password/reset/${link![1]}`)).data.usable).toBe(true);
    smtp.close();
    t.made.close();
  });
});

/** A tiny SMTP server that keeps each message it receives. Nothing leaves this computer. */
async function fakeSmtp(mails: string[]) {
  const net = await import('node:net');
  const srv = net.createServer((sock) => {
    let data = false;
    let buf = '';
    sock.write('220 fake ESMTP\r\n');
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      for (;;) {
        if (data) {
          const end = buf.indexOf('\r\n.\r\n');
          if (end < 0) return;
          mails.push(buf.slice(0, end));
          buf = buf.slice(end + 5);
          data = false;
          sock.write('250 OK\r\n');
          continue;
        }
        const nl = buf.indexOf('\r\n');
        if (nl < 0) return;
        const line = buf.slice(0, nl).toUpperCase();
        buf = buf.slice(nl + 2);
        if (line.startsWith('EHLO') || line.startsWith('HELO')) sock.write('250 fake\r\n');
        else if (line.startsWith('DATA')) { data = true; sock.write('354 go\r\n'); }
        else if (line.startsWith('QUIT')) { sock.end('221 bye\r\n'); return; }
        else sock.write('250 OK\r\n');
      }
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  return { port: (srv.address() as any).port as number, close: () => srv.close() };
}

describe('sign in with Google or another OpenID Connect provider', () => {
  let idp: FakeOidc;
  beforeAll(async () => {
    idp = await startFakeOidc();
  });
  afterAll(() => idp.close());
  const withOidc = (names: string[], extra: Partial<NonNullable<AppOptions['oidc']>> = {}) =>
    team(names, { publicUrl: 'http://notes.test', oidc: { issuer: idp.issuer, clientId: idp.clientId, clientSecret: idp.clientSecret, ...extra } });

  /** Click "Continue with ...", sign in at the provider, come back. Returns where the app sends the browser. */
  async function viaProvider(t: Awaited<ReturnType<typeof team>>, email: string, o: { name?: string; invite?: string; unverified?: boolean; cookie?: string | null; replay?: boolean } = {}) {
    const start = await t.made.app.request(`/api/oidc/start${o.invite ? `?invite=${o.invite}` : ''}`);
    expect(start.status).toBe(302);
    const to = new URL(start.headers.get('location')!, 'http://notes.test');
    if (!to.href.startsWith(idp.issuer)) return { location: to.pathname + to.search, cookie: '' };
    expect(to.searchParams.get('redirect_uri')).toBe('http://notes.test/api/oidc/callback');
    expect(to.searchParams.get('code_challenge_method')).toBe('S256');
    const state = /oyn_oidc=([^;]+)/.exec(start.headers.get('set-cookie') ?? '')![1];
    const form = new URLSearchParams({ email, name: o.name ?? '' });
    for (const k of ['redirect_uri', 'state', 'nonce', 'code_challenge']) form.set(k, to.searchParams.get(k)!);
    if (o.unverified) form.set('unverified', 'on');
    const back = await fetch(`${idp.issuer}/authorize`, { method: 'POST', body: form, redirect: 'manual' });
    const cb = new URL(back.headers.get('location')!);
    const call = () => t.made.app.request(cb.pathname + cb.search, { headers: o.cookie === null ? {} : { Cookie: `oyn_oidc=${o.cookie ?? state}` } });
    let res = await call();
    if (o.replay) res = await call();
    return { location: decodeURIComponent(res.headers.get('location') ?? ''), cookie: cookieOf(res) };
  }

  it('is offered only when set up, and only once accounts are on', async () => {
    const plain = await team([]);
    expect((await plain.call(null, 'GET', '/api/session')).data.oidc).toBeNull();
    expect((await viaProvider(plain, 'x@example.com')).location).toContain('signin_error=');
    plain.made.close();
    const off = server({ publicUrl: 'http://notes.test', oidc: { issuer: idp.issuer, clientId: idp.clientId } });
    expect((await off.call(null, 'GET', '/api/session')).data.oidc).toBeNull();
    off.made.close();
    const t = await withOidc([], { name: 'Google' });
    expect((await t.call(null, 'GET', '/api/session')).data.oidc).toEqual({ name: 'Google' });
    t.made.close();
  });

  it('signs in an existing account by its verified email, and remembers the link', async () => {
    const t = await withOidc([]);
    const r = await viaProvider(t, 'Olive@Example.com', { name: 'Olive' });
    expect(r.location).toBe('/');
    expect((await t.call(r.cookie, 'GET', '/api/session')).data.me).toMatchObject({ id: 'owner', hasPassword: true });
    expect(t.made.store.db.prepare('SELECT user_id, email FROM user_identities').all()).toEqual([{ user_id: 'owner', email: 'olive@example.com' }]);
    // Later the provider says the email isn't verified: the saved link still works (it matches the provider's id, not the email).
    const again = await viaProvider(t, 'olive@example.com', { unverified: true });
    expect((await t.call(again.cookie, 'GET', '/api/session')).data.me.id).toBe('owner');
    t.made.close();
  });

  it('refuses unknown people, unverified emails, a sign-in started in another browser, and replays', async () => {
    const t = await withOidc(['Maya']);
    const unknown = await viaProvider(t, 'stranger@example.com');
    expect(unknown.location).toContain('There’s no account here for stranger@example.com');
    expect(unknown.cookie).toBe('');
    expect((await viaProvider(t, 'maya@example.com', { unverified: true })).location).toContain('didn’t confirm an email address');
    expect((await viaProvider(t, 'maya@example.com', { cookie: 'someone-elses-state' })).location).toContain('didn’t start in this browser');
    expect((await viaProvider(t, 'maya@example.com', { cookie: null })).location).toContain('didn’t start in this browser');
    expect((await viaProvider(t, 'maya@example.com', { replay: true })).location).toContain('signin_error=');
    expect(t.made.store.db.prepare('SELECT COUNT(*) n FROM users').get()).toEqual({ n: 2 });
    t.made.close();
  });

  it('a wrong client secret is refused by the provider and nobody is signed in', async () => {
    const t = await withOidc([], { clientSecret: 'wrong' });
    const r = await viaProvider(t, 'olive@example.com');
    expect(r.location).toContain('The sign-in provider refused');
    expect(r.cookie).toBe('');
    t.made.close();
  });

  it('an invite link can be used with the provider: the account is made without a password, and can add one', async () => {
    const t = await withOidc([]);
    const owner = t.people.owner.cookie;
    const page = (await t.call(owner, 'POST', '/api/pages', { title: 'Client brief' })).data.id;
    const inv = await t.call(owner, 'POST', `/api/pages/${page}/sharing/invite`, { email: 'cleo@client.test', role: 'comment' });
    const token = inv.data.invite.path.split('/invite/')[1];
    expect((await t.call(null, 'GET', `/api/invites/${token}`)).data.oidc).toBe('single sign-on');
    const r = await viaProvider(t, 'cleo@client.test', { name: 'Cleo Client', invite: token });
    expect(r.location).toBe(`/p/${page}`);
    const me = (await t.call(r.cookie, 'GET', '/api/session')).data.me;
    expect(me).toMatchObject({ name: 'Cleo Client', email: 'cleo@client.test', hasPassword: false });
    expect((await t.call(r.cookie, 'GET', `/api/pages/${page}`)).data.role).toBe('comment');
    // The invite is used up.
    expect((await t.call(null, 'GET', `/api/invites/${token}`)).data.usable).toBe(false);
    // No password yet: password sign-in fails, and she can set one without a current password.
    expect((await t.call(null, 'POST', '/api/login', { email: 'cleo@client.test', password: '' })).status).toBe(401);
    expect((await t.call(r.cookie, 'PATCH', '/api/account', { email: 'other@client.test' })).status).toBe(400);
    expect((await t.call(r.cookie, 'PATCH', '/api/account', { password: 'cleo-password-1' })).status).toBe(200);
    expect((await t.call(null, 'POST', '/api/login', { email: 'cleo@client.test', password: 'cleo-password-1' })).status).toBe(200);
    // From now on changing it needs the current one.
    expect((await t.call(r.cookie, 'PATCH', '/api/account', { password: 'cleo-password-2' })).status).toBe(400);
    t.made.close();
  });

  it('people from an allowed email domain join the first workspace as members without an invite', async () => {
    const t = await withOidc([], { domains: ['acme.test'] });
    const shared = (await t.call(t.people.owner.cookie, 'POST', '/api/pages', { title: 'Acme handbook', section: 'workspace' })).data.id;
    const r = await viaProvider(t, 'dan@acme.test', { name: 'Dan' });
    expect(r.location).toBe('/');
    expect((await t.call(r.cookie, 'GET', '/api/session')).data.workspaces).toEqual([expect.objectContaining({ id: 'default', role: 'member' })]);
    expect((await t.call(r.cookie, 'GET', `/api/pages/${shared}`)).data.role).toBe('edit');
    expect((await viaProvider(t, 'eve@not-acme.test')).location).toContain('no account here');
    t.made.close();
  });
});

describe('AI only sees what the person asking can open', () => {
  it('private pages are never sent to Claude for someone else, and only the server admin sets the key', async () => {
    const fake = fakeAnthropic(3962);
    await fake.listen();
    const t = await team(['Maya'], { anthropicBaseUrl: 'http://127.0.0.1:3962' });
    const as = (n: string) => t.people[n].cookie;
    const secret = (await t.call(as('owner'), 'POST', '/api/pages', { title: 'Salary bands zebra', content: [para('zebra pay is private')] })).data.id;
    await t.call(as('owner'), 'POST', '/api/pages', { title: 'Roadmap zebra', section: 'workspace', content: [para('zebra launch in March')] });
    expect((await t.call(as('Maya'), 'PUT', '/api/ai/settings', { apiKey: 'sk-ant-test-0000000000000000wxyz' })).status).toBe(403);
    // "Test" checks the key her own requests would use: there is none yet.
    expect((await t.call(as('Maya'), 'POST', '/api/ai/test')).data).toMatchObject({ ok: false });
    expect((await t.call(as('owner'), 'PUT', '/api/ai/settings', { apiKey: 'sk-ant-test-0000000000000000wxyz' })).status).toBe(200);

    const ask = async (who: string, question = 'What about zebra?') => {
      fake.seen.length = 0;
      const r = await t.made.app.request('/api/ai/ask', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: `oyn_s=${as(who)}` }, body: JSON.stringify({ question }) });
      await r.text();
      return JSON.stringify(fake.seen.map((x) => x.body));
    };
    const maya = await ask('Maya');
    expect(maya).toContain('zebra launch in March');
    expect(maya).not.toContain('zebra pay is private');
    expect(maya).not.toContain('Salary bands');
    expect(await ask('owner')).toContain('zebra pay is private');
    // A search that finds nothing lists the databases, and only the ones she can see.
    await t.call(as('owner'), 'POST', '/api/pages', { title: 'Severance tracker', kind: 'database' });
    await t.call(as('owner'), 'POST', '/api/pages', { title: 'Team tasks', section: 'workspace', kind: 'database' });
    const none = await ask('Maya', 'search for nothingmatches');
    expect(none).toContain('Team tasks');
    expect(none).not.toContain('Severance tracker');
    expect(await ask('owner', 'search for nothingmatches')).toContain('Severance tracker');
    // She can't make AI touch a page she can't open either.
    expect((await t.call(as('Maya'), 'POST', '/api/ai/checkpoint', { pageId: secret })).status).toBe(404);
    t.made.close();
    fake.server.close();
  });

  it('each person can use their own key; the server key is shared unless the admin turns that off', async () => {
    const fake = fakeAnthropic(3963);
    await fake.listen();
    const dataDir = tmp();
    const t = await team(['Maya', 'Ravi'], { anthropicBaseUrl: 'http://127.0.0.1:3963', dataDir });
    const as = (n: string) => t.people[n].cookie;
    const MAYA_KEY = 'sk-ant-maya-00000000000000000mmmm';
    const SERVER_KEY = 'sk-ant-srv-000000000000000000ssss';
    await t.call(as('owner'), 'POST', '/api/pages', { title: 'Roadmap', section: 'workspace', content: [para('launch in March')] });
    const keyUsed = async (n: string) => {
      fake.seen.length = 0;
      const r = await t.call(as(n), 'POST', '/api/ai/test');
      return { ...r.data, key: fake.seen.at(-1)?.key };
    };

    // Nobody has a key: AI says where to add one.
    const none = await t.made.app.request('/api/ai/ask', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: `oyn_s=${as('Maya')}` }, body: JSON.stringify({ question: 'launch?' }) });
    expect(none.status).toBe(400);
    expect((await none.json()).error).toMatch(/AI settings/);

    // Maya adds her own key. Only its last 4 characters ever come back.
    const saved = await t.call(as('Maya'), 'PUT', '/api/ai/my-key', { apiKey: MAYA_KEY });
    expect(saved.status).toBe(200);
    expect(saved.data).toMatchObject({ configured: true, source: 'yours', mine: { keyHint: '…mmmm' }, keyHint: '…mmmm' });
    expect(JSON.stringify(saved.data)).not.toContain('sk-ant-maya');
    expect(await keyUsed('Maya')).toMatchObject({ ok: true, source: 'yours', key: MAYA_KEY });
    // Ravi can't use Maya's key.
    expect((await t.call(as('Ravi'), 'GET', '/api/ai/settings')).data).toMatchObject({ configured: false, mine: null });
    expect((await keyUsed('Ravi')).ok).toBe(false);

    // Stored encrypted: the key isn't in the database file, and the database alone can't decrypt it.
    const raw = new Database(path.join(dataDir, 'notes.db'), { readonly: true });
    const row = raw.prepare('SELECT * FROM ai_keys').all() as any[];
    raw.close();
    expect(row).toHaveLength(1);
    expect(JSON.stringify(row)).not.toContain('sk-ant-maya');
    expect(fs.readFileSync(path.join(dataDir, 'notes.db')).includes('sk-ant-maya')).toBe(false);
    expect(fs.statSync(path.join(dataDir, 'ai-keys.secret')).mode & 0o077).toBe(0);

    // The admin adds the server key: shared by default, so Ravi (no key of his own) uses it; Maya keeps hers.
    await t.call(as('owner'), 'PUT', '/api/ai/settings', { apiKey: SERVER_KEY });
    const ravi = (await t.call(as('Ravi'), 'GET', '/api/ai/settings')).data;
    expect(ravi).toMatchObject({ configured: true, source: 'server', admin: false, server: { configured: true, keyHint: null, shared: true } });
    expect(JSON.stringify(ravi)).not.toContain('ssss'); // non-admins never see the server key's hint
    expect(await keyUsed('Ravi')).toMatchObject({ ok: true, source: 'server', key: SERVER_KEY });
    expect((await keyUsed('Maya')).key).toBe(MAYA_KEY);
    // Ravi can't change the server key or whether it's shared.
    expect((await t.call(as('Ravi'), 'PUT', '/api/ai/settings', { shared: false })).status).toBe(403);

    // Admin turns sharing off: Ravi must add his own key; the admin and Maya still work.
    await t.call(as('owner'), 'PUT', '/api/ai/settings', { shared: false });
    const off = await t.made.app.request('/api/ai/write', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: `oyn_s=${as('Ravi')}` }, body: JSON.stringify({ action: 'fix', text: 'teh' }) });
    expect(off.status).toBe(400);
    expect((await off.json()).error).toMatch(/your own Claude API key/);
    expect(await keyUsed('owner')).toMatchObject({ ok: true, key: SERVER_KEY });
    expect((await keyUsed('Maya')).key).toBe(MAYA_KEY);

    // Her own model, used only for her requests.
    await t.call(as('Maya'), 'PUT', '/api/ai/my-key', { model: 'claude-haiku-5-5' });
    fake.seen.length = 0;
    await (await t.made.app.request('/api/ai/write', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: `oyn_s=${as('Maya')}` }, body: JSON.stringify({ action: 'fix', text: 'teh' }) })).text();
    expect(fake.seen.at(-1)).toMatchObject({ key: MAYA_KEY, body: { model: 'claude-haiku-5-5' } });
    expect((await t.call(as('Ravi'), 'PUT', '/api/ai/my-key', { model: 'gpt-4' })).status).toBe(400);

    // Removing her key: back to the server key once sharing is on again.
    await t.call(as('owner'), 'PUT', '/api/ai/settings', { shared: true });
    expect((await t.call(as('Maya'), 'PUT', '/api/ai/my-key', { apiKey: null })).data).toMatchObject({ source: 'server', mine: null });

    // A restored database without data/secret.key: the saved key shows as unusable instead of failing silently.
    await t.call(as('Maya'), 'PUT', '/api/ai/my-key', { apiKey: MAYA_KEY });
    t.made.close();
    fs.rmSync(path.join(dataDir, 'ai-keys.secret'));
    const again = createApp({ dataDir, anthropicBaseUrl: 'http://127.0.0.1:3963' });
    const r = await again.app.request('/api/ai/settings', { headers: { Cookie: `oyn_s=${as('Maya')}` } });
    expect(await r.json()).toMatchObject({ source: 'server', mine: { keyHint: '…mmmm', broken: true } });
    again.close();
    fake.server.close();
  });
});
