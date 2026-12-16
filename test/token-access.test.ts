import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { createApp } from '../src/server/app.js';

// API tokens and app sign-ins act as the person who made them: same pages, same roles.

const BASE = 'https://notes.example.com';
const cookieOf = (res: Response) => /oyn_s=([^;]+)/.exec(res.headers.get('set-cookie') ?? '')?.[1] ?? '';
const nonceOf = (html: string) => /name="nonce" value="([^"]+)"/.exec(html)?.[1] ?? '';
const form = (o: Record<string, string>) => ({ method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(o).toString() });

let dir: string;
let made: ReturnType<typeof createApp>;
const people: Record<string, { id: string; cookie: string }> = {};

async function call(auth: { cookie?: string; token?: string }, method: string, url: string, body?: unknown) {
  const res = await made.app.request(url, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(auth.cookie ? { Cookie: `oyn_s=${auth.cookie}` } : {}),
      ...(auth.token ? { Authorization: `Bearer ${auth.token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: (await res.json().catch(() => null)) as any, res };
}
const as = (n: string) => ({ cookie: people[n].cookie });
const tokenFor = async (n: string, scopes: string[]) => (await call(as(n), 'POST', '/api/tokens', { name: `${n} script`, scopes })).data;

let diary: string, plan: string, viewOnly: string;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-token-access-'));
  made = createApp({ dataDir: dir, publicUrl: BASE });
  const setup = await call({}, 'POST', '/api/setup', { name: 'Olive Owner', email: 'olive@example.com', password: 'owner-password-1' });
  people.owner = { id: 'owner', cookie: cookieOf(setup.res) };
  for (const n of ['Maya', 'Gus']) {
    const inv = await call(as('owner'), 'POST', '/api/workspaces/default/invites', { role: 'member' });
    const acc = await call({}, 'POST', `/api/invites/${inv.data.token}/accept`, { name: n, email: `${n.toLowerCase()}@example.com`, password: 'member-password-1' });
    const cookie = cookieOf(acc.res);
    people[n] = { id: (await call({ cookie }, 'GET', '/api/session')).data.me.id, cookie };
  }
  diary = (await call(as('owner'), 'POST', '/api/pages', { title: 'Owner diary' })).data.id;
  plan = (await call(as('owner'), 'POST', '/api/pages', { title: 'Team plan', section: 'workspace' })).data.id;
  viewOnly = (await call(as('owner'), 'POST', '/api/pages', { title: 'Read only memo' })).data.id;
  await call(as('owner'), 'PUT', `/api/pages/${viewOnly}/sharing`, { subject: `user:${people.Maya.id}`, role: 'view' });
});
afterAll(async () => {
  await made.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('API tokens belong to a person', () => {
  it('any signed-in person can make tokens, and each sees only their own', async () => {
    const mine = await tokenFor('Maya', ['read', 'write']);
    expect(mine.token).toMatch(/^oyn_/);
    await tokenFor('owner', ['read']);
    const mayaList = (await call(as('Maya'), 'GET', '/api/tokens')).data;
    expect(mayaList.personal.map((t: any) => t.name)).toEqual(['Maya script']);
    const ownerList = (await call(as('owner'), 'GET', '/api/tokens')).data;
    expect(ownerList.personal.map((t: any) => t.name)).not.toContain('Maya script');
    // Gus can't revoke Maya's token.
    expect((await call(as('Gus'), 'DELETE', `/api/tokens/${mayaList.personal[0].id}`)).status).toBe(404);
    expect((await call({}, 'GET', '/api/tokens')).status).toBe(401);
  });

  it("a member's token can't see or search the owner's private pages", async () => {
    const { token } = await tokenFor('Maya', ['read']);
    expect((await call({ token }, 'GET', `/api/v1/pages/${diary}`)).status).toBe(404);
    const top = (await call({ token }, 'GET', '/api/v1/pages')).data.pages.map((p: any) => p.title);
    expect(top).toContain('Team plan');
    expect(top).not.toContain('Owner diary');
    expect((await call({ token }, 'GET', '/api/v1/search?q=diary')).data.results).toEqual([]);
    // The owner's own token still sees it.
    const own = await tokenFor('owner', ['read']);
    expect((await call({ token: own.token }, 'GET', `/api/v1/pages/${diary}`)).status).toBe(200);
  });

  it('a token can only change what its person can change', async () => {
    const { token } = await tokenFor('Maya', ['read', 'write']);
    expect((await call({ token }, 'GET', `/api/v1/pages/${viewOnly}`)).status).toBe(200);
    expect((await call({ token }, 'PATCH', `/api/v1/pages/${viewOnly}`, { title: 'changed' })).status).toBe(403);
    expect((await call({ token }, 'POST', '/api/v1/pages', { title: 'inside', parent_id: viewOnly })).status).toBe(403);
    expect((await call({ token }, 'PATCH', `/api/v1/pages/${plan}`, { title: 'Team plan v2' })).status).toBe(200);
    // A new top-level page is private to Maya.
    const made2 = await call({ token }, 'POST', '/api/v1/pages', { title: 'Maya scratch' });
    expect(made2.status).toBe(201);
    expect((await call(as('Gus'), 'GET', `/api/pages/${made2.data.id}`)).status).toBe(404);
    expect((await call(as('Maya'), 'GET', `/api/pages/${made2.data.id}`)).status).toBe(200);
  });

  it("a turned-off person's tokens stop working", async () => {
    const { token } = await tokenFor('Gus', ['read']);
    expect((await call({ token }, 'GET', `/api/v1/pages/${plan}`)).status).toBe(200);
    made.db.prepare('UPDATE users SET disabled_at = ? WHERE id = ?').run(Date.now(), people.Gus.id);
    expect((await call({ token }, 'GET', `/api/v1/pages/${plan}`)).status).toBe(404);
    made.db.prepare('UPDATE users SET disabled_at = NULL WHERE id = ?').run(people.Gus.id);
  });
});

describe('app sign-ins (OAuth) belong to a person', () => {
  async function connect(cookie: string | null) {
    const reg = await made.app.request('/oauth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_name: 'Test app', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] }) });
    const clientId = ((await reg.json()) as any).client_id;
    const verifier = randomBytes(32).toString('base64url');
    const q = new URLSearchParams({ response_type: 'code', code_challenge_method: 'S256', state: 's', scope: 'read write', client_id: clientId, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', code_challenge: createHash('sha256').update(verifier).digest('base64url'), resource: `${BASE}/mcp` });
    const headers: Record<string, string> = cookie ? { Cookie: `oyn_s=${cookie}` } : {};
    const page = await made.app.request('/oauth/authorize?' + q, { headers });
    return { page, clientId, verifier, headers };
  }

  it('with accounts on, you must sign in before you can allow an app', async () => {
    const { page } = await connect(null);
    expect(page.status).toBe(401);
    expect(await page.text()).toContain('Sign in');
  });

  it("the app's access token reaches only the signer's pages, and shows in their list", async () => {
    const { page, clientId, verifier, headers } = await connect(people.Maya.cookie);
    expect(page.status).toBe(200);
    const f = { nonce: nonceOf(await page.text()), action: 'allow', write: '1' };
    const r = await made.app.request('/oauth/authorize', { ...form(f), headers: { ...form(f).headers, ...headers } });
    expect(r.status).toBe(302);
    const code = new URL(r.headers.get('location')!).searchParams.get('code')!;
    const t = await made.app.request('/oauth/token', form({ grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', code_verifier: verifier }));
    const token = ((await t.json()) as any).access_token;
    expect((await call({ token }, 'GET', `/api/v1/pages/${diary}`)).status).toBe(404);
    expect((await call({ token }, 'GET', `/api/v1/pages/${plan}`)).status).toBe(200);
    expect((await call(as('Maya'), 'GET', '/api/tokens')).data.apps.map((a: any) => a.name)).toContain('Test app');
    expect((await call(as('owner'), 'GET', '/api/tokens')).data.apps.map((a: any) => a.name)).not.toContain('Test app');
  });
});
