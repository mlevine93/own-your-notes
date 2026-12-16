import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { Hono } from 'hono';
import { createApp } from '../src/server/app.js';
import { setOAuthFetch, unauthorized } from '../src/server/api/oauth.js';

const BASE = 'https://notes.example.com';
const CLAUDE_CB = 'https://claude.ai/api/mcp/auth_callback';

let dir: string;
let made: ReturnType<typeof createApp>;
let app: ReturnType<typeof createApp>['app'];
let tokens: ReturnType<typeof createApp>['tokens'];

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-oauth-'));
  made = createApp({ dataDir: dir, publicUrl: BASE, password: 'pw' });
  app = made.app;
  tokens = made.tokens;
});
afterAll(async () => {
  await made.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
afterEach(() => setOAuthFetch());

const pkce = () => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};
const form = (o: Record<string, string>) => ({ method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(o).toString() });

async function register(body: Record<string, unknown>) {
  const r = await app.request('/oauth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as any };
}

function authorizeUrl(p: Record<string, string>) {
  return '/oauth/authorize?' + new URLSearchParams({ response_type: 'code', code_challenge_method: 'S256', state: 'st8', scope: 'read write', ...p }).toString();
}
const nonceOf = (html: string) => html.match(/name="nonce" value="([^"]+)"/)![1];

/** GET the consent page and press Allow (or Deny). Returns the redirect Location as a URL. */
async function consent(p: Record<string, string>, opts: { action?: 'allow' | 'deny'; write?: boolean; password?: string; cookie?: string } = {}) {
  const headers: Record<string, string> = opts.cookie ? { Cookie: opts.cookie } : {};
  const page = await app.request(authorizeUrl(p), { headers });
  expect(page.status).toBe(200);
  const html = await page.text();
  const f: Record<string, string> = { nonce: nonceOf(html), action: opts.action ?? 'allow' };
  if (opts.write ?? true) f.write = '1';
  if (opts.password !== undefined) f.password = opts.password;
  else if (!opts.cookie) f.password = 'pw';
  const r = await app.request('/oauth/authorize', { ...form(f), headers: { ...form(f).headers, ...headers } });
  return r;
}

async function fullFlow(clientId: string, redirectUri: string, extra: { write?: boolean } = {}) {
  const { verifier, challenge } = pkce();
  const r = await consent({ client_id: clientId, redirect_uri: redirectUri, code_challenge: challenge, resource: `${BASE}/mcp` }, extra);
  expect(r.status).toBe(302);
  const loc = new URL(r.headers.get('location')!);
  const code = loc.searchParams.get('code')!;
  const t = await app.request('/oauth/token', form({ grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: redirectUri, code_verifier: verifier }));
  return { loc, code, verifier, t, json: (await t.json()) as any };
}

describe('metadata', () => {
  it('protected resource metadata at both paths', async () => {
    for (const p of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
      const r = await app.request(p);
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({ resource: `${BASE}/mcp`, authorization_servers: [BASE], scopes_supported: ['read', 'write'], bearer_methods_supported: ['header'], resource_name: 'Own Your Notes' });
    }
  });

  it('authorization server metadata', async () => {
    const m: any = await (await app.request('/.well-known/oauth-authorization-server')).json();
    expect(m).toMatchObject({
      issuer: BASE,
      authorization_endpoint: `${BASE}/oauth/authorize`,
      token_endpoint: `${BASE}/oauth/token`,
      registration_endpoint: `${BASE}/oauth/register`,
      revocation_endpoint: `${BASE}/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
      scopes_supported: ['read', 'write', 'offline_access'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
    const oidc = await app.request('/.well-known/openid-configuration');
    expect(oidc.headers.get('content-type') ?? '').not.toContain('application/json');
  });
});

describe('unauthorized() helper', () => {
  it('401 with resource_metadata, and 403 insufficient_scope', async () => {
    const h = new Hono();
    h.get('/a', (c) => unauthorized(c, BASE));
    h.get('/b', (c) => unauthorized(c, BASE, { insufficient: true }));
    const a = await h.request('/a');
    expect(a.status).toBe(401);
    expect(a.headers.get('www-authenticate')).toBe(`Bearer resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`);
    expect(((await a.json()) as any).error).toBe('Sign in first');
    const b = await h.request('/b');
    expect(b.status).toBe(403);
    expect(b.headers.get('www-authenticate')).toBe(`Bearer error="insufficient_scope", scope="read write", resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`);
  });
});

describe('registration and sign-in', () => {
  it('rejects bad redirect URIs and accepts https + loopback', async () => {
    expect((await register({ redirect_uris: ['http://evil.example.com/cb'] })).status).toBe(400);
    expect((await register({ redirect_uris: ['https://x.example.com/cb#frag'] })).status).toBe(400);
    expect((await register({})).status).toBe(400);
    const ok = await register({ client_name: 'X', redirect_uris: ['https://x.example.com/cb', 'http://127.0.0.1/cb', 'http://[::1]:9/cb'] });
    expect(ok.status).toBe(201);
    expect(ok.json.client_secret).toBeUndefined();
    expect(ok.json.token_endpoint_auth_method).toBe('none');
  });

  it('DCR + full PKCE code flow as a public client with the claude.ai callback', async () => {
    const reg = await register({ client_name: 'Claude', redirect_uris: [CLAUDE_CB], token_endpoint_auth_method: 'none' });
    const { loc, t, json } = await fullFlow(reg.json.client_id, CLAUDE_CB);
    expect(`${loc.origin}${loc.pathname}`).toBe(CLAUDE_CB);
    expect(loc.searchParams.get('state')).toBe('st8');
    expect(loc.searchParams.get('iss')).toBe(BASE);
    expect(t.status).toBe(200);
    expect(t.headers.get('cache-control')).toBe('no-store');
    expect(json).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'read write' });
    const caller = tokens.verify(json.access_token)!;
    expect(caller.scopes).toEqual(['read', 'write']);
    expect(caller.name).toBe('Claude');
    expect(caller.resource).toBe(`${BASE}/mcp`);
    expect(tokens.list().apps.some((a) => a.client_id === reg.json.client_id)).toBe(true);
  });

  it('unticking changes gives a read-only token', async () => {
    const reg = await register({ client_name: 'ChatGPT', redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'] });
    const { json } = await fullFlow(reg.json.client_id, 'https://chatgpt.com/connector_platform_oauth_redirect', { write: false });
    expect(json.scope).toBe('read');
    expect(tokens.verify(json.access_token)!.scopes).toEqual(['read']);
  });

  it('confidential client: secret is checked (post and Basic)', async () => {
    const reg = await register({ client_name: 'Server app', redirect_uris: ['https://app.example.com/cb'], token_endpoint_auth_method: 'client_secret_basic' });
    expect(reg.json.client_secret).toMatch(/^oyn_cs_/);
    const id = reg.json.client_id;
    const { verifier, challenge } = pkce();
    const r = await consent({ client_id: id, redirect_uri: 'https://app.example.com/cb', code_challenge: challenge });
    const code = new URL(r.headers.get('location')!).searchParams.get('code')!;
    const bad = await app.request('/oauth/token', form({ grant_type: 'authorization_code', code, client_id: id, client_secret: 'nope', redirect_uri: 'https://app.example.com/cb', code_verifier: verifier }));
    expect(bad.status).toBe(401);
    expect(((await bad.json()) as any).error).toBe('invalid_client');
    const f = form({ grant_type: 'authorization_code', code, redirect_uri: 'https://app.example.com/cb', code_verifier: verifier });
    const good = await app.request('/oauth/token', { ...f, headers: { ...f.headers, Authorization: 'Basic ' + Buffer.from(`${id}:${reg.json.client_secret}`).toString('base64') } });
    expect(good.status).toBe(200);
  });

  it('Claude Code style loopback redirect on another port, for localhost and 127.0.0.1', async () => {
    for (const host of ['localhost', '127.0.0.1']) {
      const reg = await register({ client_name: 'Claude Code', redirect_uris: [`http://${host}:3118/callback`] });
      const ru = `http://${host}:54321/callback`;
      const page = await app.request(authorizeUrl({ client_id: reg.json.client_id, redirect_uri: ru, code_challenge: pkce().challenge }));
      const html = await page.text();
      expect(html).toContain('Only allow this if you just started it on this computer.');
      expect(page.headers.get('content-security-policy')).toContain(`form-action 'self' http://${host}:54321`);
      const { loc, json } = await fullFlow(reg.json.client_id, ru);
      expect(loc.host).toBe(`${host}:54321`);
      expect(tokens.verify(json.access_token)).not.toBeNull();
      // Different path still refused.
      const wrong = await app.request(authorizeUrl({ client_id: reg.json.client_id, redirect_uri: `http://${host}:54321/other`, code_challenge: pkce().challenge }));
      expect(wrong.status).toBe(400);
      expect(wrong.headers.get('location')).toBeNull();
    }
  });

  it('unregistered redirect_uri or unknown client gets an error page, never a redirect', async () => {
    const reg = await register({ client_name: 'A', redirect_uris: [CLAUDE_CB] });
    const r = await app.request(authorizeUrl({ client_id: reg.json.client_id, redirect_uri: 'https://evil.example.com/cb', code_challenge: pkce().challenge }));
    expect(r.status).toBe(400);
    expect(r.headers.get('location')).toBeNull();
    expect(await r.text()).toContain('not one this app registered');
    const u = await app.request(authorizeUrl({ client_id: 'nope', redirect_uri: CLAUDE_CB, code_challenge: pkce().challenge }));
    expect(u.status).toBe(400);
    expect(u.headers.get('location')).toBeNull();
  });

  it('missing PKCE or a wrong resource redirects with an error and iss', async () => {
    const reg = await register({ client_name: 'A', redirect_uris: [CLAUDE_CB] });
    const r = await app.request('/oauth/authorize?' + new URLSearchParams({ response_type: 'code', client_id: reg.json.client_id, redirect_uri: CLAUDE_CB, state: 's' }));
    expect(r.status).toBe(302);
    const loc = new URL(r.headers.get('location')!);
    expect(loc.searchParams.get('error')).toBe('invalid_request');
    expect(loc.searchParams.get('iss')).toBe(BASE);
    expect(loc.searchParams.get('state')).toBe('s');
    const t = await app.request(authorizeUrl({ client_id: reg.json.client_id, redirect_uri: CLAUDE_CB, code_challenge: pkce().challenge, resource: 'https://other.example.com/mcp' }));
    expect(new URL(t.headers.get('location')!).searchParams.get('error')).toBe('invalid_target');
  });

  it('wrong verifier fails', async () => {
    const reg = await register({ client_name: 'A', redirect_uris: [CLAUDE_CB] });
    const { challenge } = pkce();
    const r = await consent({ client_id: reg.json.client_id, redirect_uri: CLAUDE_CB, code_challenge: challenge });
    const code = new URL(r.headers.get('location')!).searchParams.get('code')!;
    const t = await app.request('/oauth/token', form({ grant_type: 'authorization_code', code, client_id: reg.json.client_id, redirect_uri: CLAUDE_CB, code_verifier: pkce().verifier }));
    expect(t.status).toBe(400);
    expect(((await t.json()) as any).error).toBe('invalid_grant');
  });

  it('code reuse fails and revokes the tokens made from it', async () => {
    const reg = await register({ client_name: 'A', redirect_uris: [CLAUDE_CB] });
    const { code, verifier, json } = await fullFlow(reg.json.client_id, CLAUDE_CB);
    expect(tokens.verify(json.access_token)).not.toBeNull();
    const again = await app.request('/oauth/token', form({ grant_type: 'authorization_code', code, client_id: reg.json.client_id, redirect_uri: CLAUDE_CB, code_verifier: verifier }));
    expect(again.status).toBe(400);
    expect(((await again.json()) as any).error).toBe('invalid_grant');
    expect(tokens.verify(json.access_token)).toBeNull();
    const ref = await app.request('/oauth/token', form({ grant_type: 'refresh_token', refresh_token: json.refresh_token, client_id: reg.json.client_id }));
    expect(ref.status).toBe(400);
  });

  it('refresh rotates, can narrow scope, and a replayed refresh token revokes the grant', async () => {
    const reg = await register({ client_name: 'A', redirect_uris: [CLAUDE_CB] });
    const id = reg.json.client_id;
    const { json: first } = await fullFlow(id, CLAUDE_CB);
    const r1 = await app.request('/oauth/token', form({ grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: id }));
    expect(r1.status).toBe(200);
    const second: any = await r1.json();
    expect(second.refresh_token).not.toBe(first.refresh_token);
    expect(tokens.verify(second.access_token)!.scopes).toEqual(['read', 'write']);
    expect(tokens.verify(second.access_token)!.grantId).toBe(tokens.verify(first.access_token)!.grantId);

    // Asking for more than was granted fails; narrower works.
    const narrow = await app.request('/oauth/token', form({ grant_type: 'refresh_token', refresh_token: second.refresh_token, client_id: id, scope: 'read' }));
    const third: any = await narrow.json();
    expect(third.scope).toBe('read');

    // The old one comes back: the whole sign-in ends.
    const replay = await app.request('/oauth/token', form({ grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: id }));
    expect(replay.status).toBe(400);
    expect(((await replay.json()) as any).error).toBe('invalid_grant');
    expect(tokens.verify(third.access_token)).toBeNull();
    const after = await app.request('/oauth/token', form({ grant_type: 'refresh_token', refresh_token: third.refresh_token, client_id: id }));
    expect(after.status).toBe(400);
  });

  it('JSON token requests work too, and unknown grant types are refused', async () => {
    const r = await app.request('/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ grant_type: 'password' }) });
    expect(r.status).toBe(400);
    expect(((await r.json()) as any).error).toBe('unsupported_grant_type');
  });

  it('revoke signs the app out and always answers 200', async () => {
    const reg = await register({ client_name: 'A', redirect_uris: [CLAUDE_CB] });
    const { json } = await fullFlow(reg.json.client_id, CLAUDE_CB);
    expect((await app.request('/oauth/revoke', form({ token: json.refresh_token }))).status).toBe(200);
    expect(tokens.verify(json.access_token)).toBeNull();
    expect((await app.request('/oauth/revoke', form({ token: 'unknown' }))).status).toBe(200);
  });
});

describe('consent page', () => {
  it('wrong password re-shows the form with an error and no redirect', async () => {
    const reg = await register({ client_name: 'A', redirect_uris: [CLAUDE_CB] });
    const r = await consent({ client_id: reg.json.client_id, redirect_uri: CLAUDE_CB, code_challenge: pkce().challenge }, { password: 'wrong' });
    expect(r.headers.get('location')).toBeNull();
    const html = await r.text();
    expect(html).toContain('Wrong password');
    expect(html).toContain('name="password"');
    // The nonce was single use: the old one is gone, and the new one works.
    const f = { nonce: nonceOf(html), action: 'allow', write: '1', password: 'pw' };
    const ok = await app.request('/oauth/authorize', form(f));
    expect(ok.status).toBe(302);
    expect(new URL(ok.headers.get('location')!).searchParams.get('code')).toBeTruthy();
    const replay = await app.request('/oauth/authorize', form(f));
    expect(replay.status).toBe(400);
  });

  it('a signed-in browser is not asked for the password', async () => {
    const login = await app.request('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'pw' }) });
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    const reg = await register({ client_name: 'A', redirect_uris: [CLAUDE_CB] });
    const page = await app.request(authorizeUrl({ client_id: reg.json.client_id, redirect_uri: CLAUDE_CB, code_challenge: pkce().challenge }), { headers: { Cookie: cookie } });
    expect(await page.text()).not.toContain('name="password"');
    const r = await consent({ client_id: reg.json.client_id, redirect_uri: CLAUDE_CB, code_challenge: pkce().challenge }, { cookie });
    expect(r.status).toBe(302);
    expect(new URL(r.headers.get('location')!).searchParams.get('code')).toBeTruthy();
  });

  it('deny redirects with access_denied, state and iss', async () => {
    const reg = await register({ client_name: 'A', redirect_uris: [CLAUDE_CB] });
    const r = await consent({ client_id: reg.json.client_id, redirect_uri: CLAUDE_CB, code_challenge: pkce().challenge }, { action: 'deny', password: '' });
    expect(r.status).toBe(302);
    const loc = new URL(r.headers.get('location')!);
    expect(loc.searchParams.get('error')).toBe('access_denied');
    expect(loc.searchParams.get('state')).toBe('st8');
    expect(loc.searchParams.get('iss')).toBe(BASE);
    expect(loc.searchParams.get('code')).toBeNull();
  });

  it('escapes a malicious client_name, shows the redirect host, sets security headers', async () => {
    const reg = await register({ client_name: '<script>alert(1)</script>"x', redirect_uris: [CLAUDE_CB] });
    const page = await app.request(authorizeUrl({ client_id: reg.json.client_id, redirect_uri: CLAUDE_CB, code_challenge: pkce().challenge }));
    const html = await page.text();
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;&quot;x');
    expect(html).toContain('claude.ai');
    expect(html).toContain('Read your pages and databases');
    expect(html).toMatch(/name="write" value="1" checked/);
    expect(html).not.toContain('—');
    expect(page.headers.get('content-security-policy')).toBe("default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://claude.ai; frame-ancestors 'none'");
    expect(page.headers.get('x-frame-options')).toBe('DENY');
    expect(page.headers.get('referrer-policy')).toBe('no-referrer');
  });
});

describe('client metadata documents (CIMD)', () => {
  const CID = 'https://app.example.org/oauth/client.json';
  const CB = 'https://app.example.org/callback';

  it('fetches the document, caches it, and signs in', async () => {
    let calls = 0;
    setOAuthFetch((async (url: string) => {
      calls++;
      expect(url).toBe(CID);
      return new Response(JSON.stringify({ client_id: CID, client_name: 'Doc App', redirect_uris: [CB] }), { headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch);
    const page = await app.request(authorizeUrl({ client_id: CID, redirect_uri: CB, code_challenge: pkce().challenge }));
    const html = await page.text();
    expect(html).toContain('Allow Doc App to use your notes?');
    expect(html).toContain('app.example.org');
    const { json } = await fullFlow(CID, CB);
    expect(tokens.verify(json.access_token)!.clientId).toBe(CID);
    expect(calls).toBe(1); // cached after the first fetch
  });

  it('refuses a document whose client_id does not match its URL', async () => {
    const other = 'https://bad.example.org/client.json';
    setOAuthFetch((async () => new Response(JSON.stringify({ client_id: 'https://someone-else.example.org/client.json', redirect_uris: [CB] }))) as typeof fetch);
    const r = await app.request(authorizeUrl({ client_id: other, redirect_uri: CB, code_challenge: pkce().challenge }));
    expect(r.status).toBe(400);
    expect(r.headers.get('location')).toBeNull();
    expect(await r.text()).toContain('different app');
  });

  it('refuses client ids pointing at private addresses without fetching', async () => {
    let called = false;
    setOAuthFetch((async () => {
      called = true;
      return new Response('{}');
    }) as typeof fetch);
    const r = await app.request(authorizeUrl({ client_id: 'https://127.0.0.1/client.json', redirect_uri: CB, code_challenge: pkce().challenge }));
    expect(r.status).toBe(400);
    expect(called).toBe(false);
  });
});
