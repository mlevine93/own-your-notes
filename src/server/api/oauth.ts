// OAuth 2.1 authorization server so Claude, ChatGPT and other apps can sign in to this server.
//
// What's here:
//   GET  /.well-known/oauth-protected-resource[/mcp]   RFC 9728: where to sign in for /mcp
//   GET  /.well-known/oauth-authorization-server       RFC 8414: endpoints and what we support
//   POST /oauth/register                               RFC 7591: dynamic client registration (open, capped)
//   GET  /oauth/authorize                              consent page (server-rendered HTML)
//   POST /oauth/authorize                              Allow / Deny, then 302 back to the app with iss
//   POST /oauth/token                                  authorization_code (PKCE S256) and refresh_token (rotating)
//   POST /oauth/revoke                                 RFC 7009: signs the app out (the whole grant)
//
// Clients are either registered (random id, stored in oauth_clients) or identified by an https URL that
// points at a client metadata document (CIMD), which we fetch and cache in the same table.
// Codes and consent nonces live in memory only: a restart in the middle of a sign-in just means trying again.
import type { Context, Hono } from 'hono';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { OAuthDeps } from './deps.js';
import { hashToken, parseScopes, type Scope, type TokenRow } from './tokens.js';

const ACCESS_TTL_MS = 3600_000;
const REFRESH_TTL_MS = 90 * 86400_000;
const CODE_TTL_MS = 60_000;
const USED_CODE_KEEP_MS = 10 * 60_000;
const NONCE_TTL_MS = 10 * 60_000;
const MAX_NONCES = 10_000;
const MAX_CODES = 10_000;
const MAX_CLIENTS = 1000;
const MAX_BODY = 16 * 1024;
const CIMD_MAX_BYTES = 64 * 1024;
const CIMD_TIMEOUT_MS = 5000;
const CIMD_MAX_AGE_MS = 86400_000;

// ---------- fetch for client metadata documents (tests swap it) ----------
let oauthFetch: typeof fetch = (input, init) => fetch(input, init);
/** Tests only: replace the fetch used for client metadata documents. Call with no argument to restore. */
export function setOAuthFetch(f?: typeof fetch) {
  oauthFetch = f ?? ((input, init) => fetch(input, init));
}

// ---------- 401 / 403 for bearer-protected routes (mcp.ts, v1.ts) ----------
/**
 * The answer to a request with no usable token. Claude only starts sign-in on a 401 with this header,
 * and reads the resource metadata URL from it.
 */
export function unauthorized(c: Context, base: string, opts: { scope?: string; insufficient?: boolean } = {}) {
  const meta = `resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`;
  if (opts.insufficient) {
    c.header('WWW-Authenticate', `Bearer error="insufficient_scope", scope="${opts.scope ?? 'read write'}", ${meta}`);
    return c.json({ error: 'insufficient_scope', message: 'This app may only read your notes. Connect it again and allow changes.' }, 403);
  }
  c.header('WWW-Authenticate', `Bearer ${meta}${opts.scope ? `, scope="${opts.scope}"` : ''}`);
  return c.json({ error: 'Sign in first' }, 401);
}

// ---------- helpers ----------
type ClientMeta = {
  client_name?: string;
  redirect_uris: string[];
  token_endpoint_auth_method: 'none' | 'client_secret_post' | 'client_secret_basic';
  grant_types?: string[];
  response_types?: string[];
  client_uri?: string;
  client_secret_hash?: string;
  cimd?: boolean;
};
type Client = { id: string; name: string; redirectUris: string[]; meta: ClientMeta; createdAt: number };
type ClientRow = { id: string; name: string; redirect_uris: string; metadata: string; created_at: number };

type AuthRequest = {
  clientId: string;
  redirectUri: string;
  state: string | null;
  codeChallenge: string;
  scopes: Scope[];
  resource: string;
};
type CodeEntry = AuthRequest & { exp: number; used: boolean; grantId: string | null; userId: string };

class OAuthError extends Error {
  constructor(public code: string, message: string, public status: 400 | 401 = 400) {
    super(message);
  }
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
const sha256 = (s: string) => createHash('sha256').update(s).digest();
const sameHash = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
const isLoopback = (u: URL) => u.protocol === 'http:' && LOOPBACK.has(u.hostname);

/** https URLs, or http on a loopback address (any port). No fragments, no user:pass. */
function validRedirect(s: unknown): s is string {
  if (typeof s !== 'string' || s.length > 2000) return false;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return false;
  }
  if (u.hash || u.username || u.password) return false;
  return u.protocol === 'https:' || isLoopback(u);
}

/** Exact match, except loopback redirects match on any port (RFC 8252 7.3). */
function redirectMatches(registered: string[], given: string) {
  if (registered.includes(given)) return true;
  let g: URL;
  try {
    g = new URL(given);
  } catch {
    return false;
  }
  if (!isLoopback(g)) return false;
  return registered.some((r) => {
    try {
      const u = new URL(r);
      return isLoopback(u) && u.hostname === g.hostname && u.pathname === g.pathname && u.search === g.search;
    } catch {
      return false;
    }
  });
}

/** An https URL with a path, usable as a client id that points at a metadata document. */
function cimdUrl(id: string): URL | null {
  if (!id.startsWith('https://') || id.length > 2000) return null;
  let u: URL;
  try {
    u = new URL(id);
  } catch {
    return null;
  }
  if (u.href !== id || u.hash || u.username || u.password || u.pathname === '/' || /\/\.\.?(\/|$)/.test(u.pathname)) return null;
  const h = u.hostname;
  // Don't let a client id make this server fetch from itself or its own network.
  if (h === 'localhost' || h.endsWith('.localhost') || h.startsWith('[') || /^\d+\.\d+\.\d+\.\d+$/.test(h)) return null;
  return u;
}

function addParams(uri: string, params: Record<string, string | null | undefined>) {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, v);
  return u.href;
}

function randomToken() {
  return randomBytes(32).toString('base64url');
}

async function readBody(c: Context): Promise<Record<string, string>> {
  const len = Number(c.req.header('content-length') ?? 0);
  if (len > MAX_BODY) throw new OAuthError('invalid_request', 'Request body is too large.');
  const text = await c.req.text();
  if (text.length > MAX_BODY) throw new OAuthError('invalid_request', 'Request body is too large.');
  const type = c.req.header('content-type') ?? '';
  if (type.includes('application/json')) {
    let j: unknown;
    try {
      j = JSON.parse(text || '{}');
    } catch {
      throw new OAuthError('invalid_request', 'The body is not valid JSON.');
    }
    if (!j || typeof j !== 'object' || Array.isArray(j)) throw new OAuthError('invalid_request', 'The body must be a JSON object.');
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(j)) if (typeof v === 'string') out[k] = v;
    return out;
  }
  return Object.fromEntries(new URLSearchParams(text));
}

// ---------- pages ----------
const CSS = `*{box-sizing:border-box}
body{margin:0;background:#fff;color:#111;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:420px;margin:0 auto;padding:32px 20px 48px}
.logo{color:#a00;font-weight:700;font-size:18px;margin:0 0 28px}
h1{font-size:22px;line-height:1.3;margin:0 0 12px}
p{margin:0 0 12px}
.box{border:1px solid #ddd;border-radius:8px;padding:14px 16px;margin:16px 0}
.host{font-weight:600;word-break:break-all}
.warn{border:1px solid #111;border-radius:8px;padding:10px 12px;margin:12px 0}
.can{margin:0 0 6px;font-weight:600}
.check{display:flex;gap:10px;align-items:flex-start;margin-top:12px}
.check input{margin-top:5px;width:18px;height:18px;flex:none;accent-color:#755b1c}
label.pw{display:block;font-weight:600;margin:16px 0 6px}
input[type=password]{width:100%;font:inherit;padding:10px 12px;border:1px solid #111;border-radius:6px}
.error{border:1px solid #111;border-radius:8px;padding:10px 12px;margin:12px 0;font-weight:600}
.buttons{display:flex;gap:10px;margin-top:20px}
button{flex:1;font:inherit;font-weight:600;padding:12px;border-radius:6px;border:1px solid #111;background:#fff;color:#111;cursor:pointer}
button.primary{background:#a00;color:#fff}
.small{font-size:14px;color:#555;margin-top:20px}`;

function pageHtml(title: string, body: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>${CSS}</style></head><body><main><div class="logo">Own Your Notes</div>${body}</main></body></html>`;
}

function setPageHeaders(c: Context, redirectOrigin?: string) {
  c.header('Content-Security-Policy', `default-src 'none'; style-src 'unsafe-inline'; form-action 'self'${redirectOrigin ? ' ' + redirectOrigin : ''}; frame-ancestors 'none'`);
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('Cache-Control', 'no-store');
}

function signInFirst(c: Context, base: string) {
  setPageHeaders(c);
  return c.html(
    pageHtml('Sign in first', `<h1>Sign in to Own Your Notes first</h1><p>This app will use your notes as you, so open <a href="${esc(base)}/">${esc(base)}</a> in this browser, sign in, then connect the app again.</p>`),
    401,
  );
}

function errorPage(c: Context, message: string, status: 400 | 404 = 400) {
  setPageHeaders(c);
  return c.html(pageHtml('Sign-in problem', `<h1>This sign-in link does not work</h1><p>${esc(message)}</p><p class="small">Go back to the app and try connecting again.</p>`), status);
}

// ---------- routes ----------
export function oauthRoutes(app: Hono, deps: OAuthDeps) {
  const db = deps.store.db;
  const { tokens } = deps;
  const codes = new Map<string, CodeEntry>(); // key: sha256 of the code
  const nonces = new Map<string, { req: AuthRequest; exp: number }>();

  const sweep = () => {
    const t = Date.now();
    for (const [k, v] of codes) if (v.exp + (v.used ? USED_CODE_KEEP_MS : 0) < t) codes.delete(k);
    for (const [k, v] of nonces) if (v.exp < t) nonces.delete(k);
  };
  const capMap = (m: Map<string, unknown>, max: number) => {
    while (m.size >= max) m.delete(m.keys().next().value!);
  };

  const resourceOf = (base: string) => `${base}/mcp`;

  // CORS for browser-based clients. No cookies are read on these routes.
  const cors = (c: Context) => {
    c.header('Access-Control-Allow-Origin', '*');
    c.header('Access-Control-Allow-Headers', 'Authorization, Content-Type, MCP-Protocol-Version');
    c.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  };
  for (const p of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-authorization-server', '/oauth/register', '/oauth/token', '/oauth/revoke']) {
    app.options(p, (c) => {
      cors(c);
      return c.body(null, 204);
    });
  }

  // ----- metadata -----
  const protectedResource = (c: Context) => {
    cors(c);
    const base = deps.baseUrl(c);
    return c.json({
      resource: resourceOf(base),
      authorization_servers: [base],
      scopes_supported: ['read', 'write'],
      bearer_methods_supported: ['header'],
      resource_name: 'Own Your Notes',
    });
  };
  app.get('/.well-known/oauth-protected-resource', protectedResource);
  app.get('/.well-known/oauth-protected-resource/mcp', protectedResource);

  app.get('/.well-known/oauth-authorization-server', (c) => {
    cors(c);
    const base = deps.baseUrl(c);
    return c.json({
      issuer: base,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      registration_endpoint: `${base}/oauth/register`,
      revocation_endpoint: `${base}/oauth/revoke`,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
      revocation_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
      scopes_supported: ['read', 'write', 'offline_access'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
  });

  // ----- clients -----
  const rowToClient = (r: ClientRow): Client => ({ id: r.id, name: r.name, redirectUris: JSON.parse(r.redirect_uris), meta: JSON.parse(r.metadata), createdAt: r.created_at });
  const getStored = (id: string) => {
    const r = db.prepare('SELECT * FROM oauth_clients WHERE id = ?').get(id) as ClientRow | undefined;
    return r ? rowToClient(r) : null;
  };

  /** Keeps the open registration endpoint from filling the database: drop the oldest clients that never signed in. */
  const makeRoom = () => {
    const n = (db.prepare('SELECT COUNT(*) n FROM oauth_clients').get() as { n: number }).n;
    if (n < MAX_CLIENTS) return true;
    db.prepare(
      `DELETE FROM oauth_clients WHERE id IN (
         SELECT id FROM oauth_clients WHERE id NOT IN (SELECT client_id FROM api_tokens WHERE client_id IS NOT NULL)
         ORDER BY created_at LIMIT ?)`,
    ).run(n - MAX_CLIENTS + 1 + Math.floor(MAX_CLIENTS / 10));
    return (db.prepare('SELECT COUNT(*) n FROM oauth_clients').get() as { n: number }).n < MAX_CLIENTS;
  };

  const saveClient = (id: string, name: string, meta: ClientMeta) => {
    db.prepare(
      `INSERT INTO oauth_clients (id, name, redirect_uris, metadata, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, redirect_uris = excluded.redirect_uris, metadata = excluded.metadata, created_at = excluded.created_at`,
    ).run(id, name, JSON.stringify(meta.redirect_uris), JSON.stringify(meta), Date.now());
  };

  const cleanName = (s: unknown) => (typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 100) : '');

  async function fetchCimd(url: URL): Promise<ClientMeta & { client_name?: string }> {
    let res: Response;
    try {
      res = await oauthFetch(url.href, { headers: { Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(CIMD_TIMEOUT_MS) });
    } catch {
      throw new Error('Could not load the app details from its address.');
    }
    if (!res.ok) throw new Error(`The app details address answered ${res.status}.`);
    if (Number(res.headers.get('content-length') ?? 0) > CIMD_MAX_BYTES) throw new Error('The app details are too large.');
    const chunks: Uint8Array[] = [];
    let size = 0;
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > CIMD_MAX_BYTES) {
          await reader.cancel().catch(() => undefined);
          throw new Error('The app details are too large.');
        }
        chunks.push(value);
      }
    }
    let doc: any;
    try {
      doc = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw new Error('The app details are not valid JSON.');
    }
    if (!doc || typeof doc !== 'object') throw new Error('The app details are not valid JSON.');
    if (doc.client_id !== url.href) throw new Error('The app details name a different app.');
    if (!Array.isArray(doc.redirect_uris) || !doc.redirect_uris.length || doc.redirect_uris.length > 20 || !doc.redirect_uris.every(validRedirect))
      throw new Error('The app details have no usable return addresses.');
    if (doc.token_endpoint_auth_method && doc.token_endpoint_auth_method !== 'none') throw new Error('Apps identified by an address must sign in without a secret.');
    return { client_name: cleanName(doc.client_name) || undefined, redirect_uris: doc.redirect_uris, token_endpoint_auth_method: 'none', client_uri: typeof doc.client_uri === 'string' ? doc.client_uri : undefined, cimd: true };
  }

  /** Find a client for the consent step. CIMD clients are fetched (or refreshed if a day old). */
  async function clientForAuthorize(id: string): Promise<Client | string> {
    const url = cimdUrl(id);
    if (!url) return getStored(id) ?? 'This app is not registered with this server.';
    const cached = getStored(id);
    if (cached && Date.now() - cached.createdAt < CIMD_MAX_AGE_MS) return cached;
    try {
      const meta = await fetchCimd(url);
      if (!cached && !makeRoom()) return 'Too many apps are waiting to connect. Try again later.';
      const name = meta.client_name || url.hostname;
      saveClient(id, name, meta);
      return getStored(id)!;
    } catch (e) {
      // A cached copy that is a bit old is better than failing because the app's site is slow.
      if (cached) return cached;
      return (e as Error).message;
    }
  }

  app.post('/oauth/register', async (c) => {
    cors(c);
    c.header('Cache-Control', 'no-store');
    const bad = (error: string, description: string) => c.json({ error, error_description: description }, 400);
    let raw: unknown;
    try {
      const len = Number(c.req.header('content-length') ?? 0);
      const text = await c.req.text();
      if (len > MAX_BODY || text.length > MAX_BODY) return bad('invalid_client_metadata', 'Request body is too large.');
      raw = JSON.parse(text);
    } catch {
      return bad('invalid_client_metadata', 'The body must be JSON.');
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return bad('invalid_client_metadata', 'The body must be a JSON object.');
    const b = raw as Record<string, unknown>;
    const uris = b.redirect_uris;
    if (!Array.isArray(uris) || !uris.length || uris.length > 20) return bad('invalid_redirect_uri', 'redirect_uris must list 1 to 20 addresses.');
    if (!uris.every(validRedirect)) return bad('invalid_redirect_uri', 'Each redirect URI must be https, or http on 127.0.0.1, localhost or [::1].');
    const method = (b.token_endpoint_auth_method ?? 'none') as string;
    if (!['none', 'client_secret_post', 'client_secret_basic'].includes(method)) return bad('invalid_client_metadata', 'token_endpoint_auth_method must be none, client_secret_post or client_secret_basic.');
    const grants = (b.grant_types ?? ['authorization_code', 'refresh_token']) as unknown;
    if (!Array.isArray(grants) || !grants.every((g) => g === 'authorization_code' || g === 'refresh_token')) return bad('invalid_client_metadata', 'grant_types may only be authorization_code and refresh_token.');
    const responses = (b.response_types ?? ['code']) as unknown;
    if (!Array.isArray(responses) || !responses.every((r) => r === 'code')) return bad('invalid_client_metadata', 'response_types may only be code.');
    if (!makeRoom()) return c.json({ error: 'temporarily_unavailable', error_description: 'Too many apps are registered. Try again later.' }, 429);

    const id = randomUUID();
    const name = cleanName(b.client_name);
    const meta: ClientMeta = {
      client_name: name || undefined,
      redirect_uris: uris as string[],
      token_endpoint_auth_method: method as ClientMeta['token_endpoint_auth_method'],
      grant_types: grants as string[],
      response_types: responses as string[],
      client_uri: typeof b.client_uri === 'string' && b.client_uri.length < 2000 ? b.client_uri : undefined,
    };
    let secret: string | undefined;
    if (method !== 'none') {
      secret = `oyn_cs_${randomToken()}`;
      meta.client_secret_hash = hashToken(secret);
    }
    saveClient(id, name || 'An app', meta);
    const now = Math.floor(Date.now() / 1000);
    const { client_secret_hash: _h, cimd: _c, ...shown } = meta;
    return c.json({ client_id: id, client_id_issued_at: now, ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}), ...shown }, 201);
  });

  // ----- authorize -----
  /** Checks that never redirect: unknown app, or a return address it didn't register. */
  async function checkClient(q: Record<string, string | undefined>): Promise<{ client: Client; redirectUri: string } | string> {
    const id = q.client_id;
    if (!id) return 'The link has no client_id.';
    const client = await clientForAuthorize(id);
    if (typeof client === 'string') return client;
    let redirectUri = q.redirect_uri;
    if (!redirectUri) {
      if (client.redirectUris.length !== 1) return 'The link has no redirect_uri.';
      redirectUri = client.redirectUris[0];
    }
    if (!validRedirect(redirectUri) || !redirectMatches(client.redirectUris, redirectUri)) return 'The return address is not one this app registered.';
    return { client, redirectUri };
  }

  function consentPage(c: Context, client: Client, req: AuthRequest, needPassword: boolean, error?: string) {
    sweep();
    capMap(nonces, MAX_NONCES);
    const nonce = randomToken();
    nonces.set(nonce, { req, exp: Date.now() + NONCE_TTL_MS });
    const ru = new URL(req.redirectUri);
    const name = client.name || 'An app';
    const loop = isLoopback(ru);
    const from = client.meta.cimd ? new URL(client.id).hostname : null;
    const wantsWrite = req.scopes.includes('write');
    const body = `<h1>Allow ${esc(name)} to use your notes?</h1>
<div class="box">
<p>After you choose, you go back to <span class="host">${esc(ru.host)}</span></p>
${loop ? '<p class="warn">This is an app on this computer. Only allow this if you just started it on this computer.</p>' : ''}
${from ? `<p class="small">App details from <span class="host">${esc(from)}</span></p>` : ''}
</div>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
<form method="post" action="/oauth/authorize">
<input type="hidden" name="nonce" value="${esc(nonce)}">
<p class="can">It will be able to:</p>
<div class="check"><span aria-hidden="true">&#10003;</span><span>Read your pages and databases</span></div>
<label class="check"><input type="checkbox" name="write" value="1"${wantsWrite ? ' checked' : ''}><span>Create and change pages and database rows. Every change is saved as a version you can undo in History.</span></label>
${needPassword ? '<label class="pw" for="pw">Your Own Your Notes password</label><input id="pw" type="password" name="password" autocomplete="current-password" required>' : ''}
<div class="buttons"><button class="primary" type="submit" name="action" value="allow">Allow</button><button type="submit" name="action" value="deny" formnovalidate>Deny</button></div>
</form>
<p class="small">You can disconnect it any time in Settings, under Connect apps.</p>`;
    setPageHeaders(c, ru.origin);
    return c.html(pageHtml(`Allow ${name}?`, body), error ? 401 : 200);
  }

  app.get('/oauth/authorize', async (c) => {
    const q = c.req.query();
    const base = deps.baseUrl(c);
    const checked = await checkClient(q);
    if (typeof checked === 'string') return errorPage(c, checked);
    const { client, redirectUri } = checked;
    const state = q.state ?? null;
    const fail = (error: string, description: string) => {
      c.header('Cache-Control', 'no-store');
      return c.redirect(addParams(redirectUri, { error, error_description: description, state, iss: base }), 302);
    };
    if (q.response_type !== 'code') return fail('unsupported_response_type', 'Only response_type=code is supported.');
    if (!q.code_challenge) return fail('invalid_request', 'code_challenge is required (PKCE).');
    if ((q.code_challenge_method ?? 'plain') !== 'S256') return fail('invalid_request', 'code_challenge_method must be S256.');
    if (!/^[A-Za-z0-9_-]{43}$/.test(q.code_challenge)) return fail('invalid_request', 'code_challenge is not a valid S256 challenge.');
    let resource = resourceOf(base);
    if (q.resource) {
      const r = q.resource.replace(/\/+$/, '');
      if (r !== resourceOf(base) && r !== base) return fail('invalid_target', `resource must be ${resourceOf(base)}.`);
      resource = r;
    }
    const scopes = parseScopes(q.scope, ['read', 'write']);
    const req: AuthRequest = { clientId: client.id, redirectUri, state, codeChallenge: q.code_challenge, scopes, resource };
    // With accounts on, the app's tokens act as the person signed in here, so they must sign in first.
    if (!deps.signedInUser(c) && !deps.passwordSignIn()) return signInFirst(c, base);
    return consentPage(c, client, req, !deps.signedInUser(c));
  });

  app.post('/oauth/authorize', async (c) => {
    const base = deps.baseUrl(c);
    let f: Record<string, string>;
    try {
      f = await readBody(c);
    } catch {
      return errorPage(c, 'The form could not be read.');
    }
    sweep();
    const entry = f.nonce ? nonces.get(f.nonce) : undefined;
    if (!entry || entry.exp < Date.now()) return errorPage(c, 'This page has expired.');
    nonces.delete(f.nonce);
    const { req } = entry;
    const client = getStored(req.clientId);
    if (!client) return errorPage(c, 'This app is not registered with this server.');
    c.header('Cache-Control', 'no-store');
    c.header('Referrer-Policy', 'no-referrer');

    if (f.action !== 'allow') return c.redirect(addParams(req.redirectUri, { error: 'access_denied', error_description: 'The person said no.', state: req.state, iss: base }), 302);

    let userId = deps.signedInUser(c);
    if (!userId) {
      if (!deps.passwordSignIn()) return signInFirst(c, base);
      userId = 'owner'; // the app password belongs to the owner (only while accounts are off)
      const want = Buffer.from(deps.password ?? '');
      const got = Buffer.from(f.password ?? '');
      if (deps.passwordWait?.(c)) return consentPage(c, client, req, true, 'Too many wrong passwords. Try again in 15 minutes.');
      if (!deps.password || want.length !== got.length || !timingSafeEqual(want, got)) {
        deps.passwordFailed?.(c);
        return consentPage(c, client, req, true, 'Wrong password');
      }
    }

    const scopes: Scope[] = f.write === '1' ? ['read', 'write'] : ['read'];
    const code = randomToken();
    capMap(codes, MAX_CODES);
    codes.set(sha256(code).toString('hex'), { ...req, scopes, exp: Date.now() + CODE_TTL_MS, used: false, grantId: null, userId });
    return c.redirect(addParams(req.redirectUri, { code, state: req.state, iss: base }), 302);
  });

  // ----- token -----
  /** Client authentication at the token and revoke endpoints. Public clients only send client_id. */
  function authClient(c: Context, f: Record<string, string>): Client {
    let id = f.client_id;
    let secret = f.client_secret;
    const auth = c.req.header('authorization');
    let basic = false;
    if (auth?.toLowerCase().startsWith('basic ')) {
      basic = true;
      const decoded = Buffer.from(auth.slice(6).trim(), 'base64').toString('utf8');
      const i = decoded.indexOf(':');
      if (i < 0) throw new OAuthError('invalid_client', 'Malformed Basic credentials.', 401);
      let bid: string, bsecret: string;
      try {
        bid = decodeURIComponent(decoded.slice(0, i).replace(/\+/g, ' '));
        bsecret = decodeURIComponent(decoded.slice(i + 1).replace(/\+/g, ' '));
      } catch {
        throw new OAuthError('invalid_client', 'Malformed Basic credentials.', 401);
      }
      if (id && id !== bid) throw new OAuthError('invalid_client', 'client_id does not match the credentials.', 401);
      id = bid;
      secret = bsecret;
    }
    if (!id) throw new OAuthError('invalid_client', 'client_id is required.', 401);
    const client = getStored(id);
    if (!client) throw new OAuthError('invalid_client', 'Unknown client.', 401);
    if (client.meta.client_secret_hash) {
      if (!secret || !sameHash(hashToken(secret), client.meta.client_secret_hash)) {
        if (basic) c.header('WWW-Authenticate', 'Basic realm="Own Your Notes"');
        throw new OAuthError('invalid_client', 'Client authentication failed.', 401);
      }
    }
    return client;
  }

  const tokenResponse = (c: Context, pair: { access: string; refresh: string; expiresIn: number }, scopes: Scope[]) =>
    c.json({ access_token: pair.access, token_type: 'Bearer', expires_in: pair.expiresIn, refresh_token: pair.refresh, scope: scopes.join(' ') });

  app.post('/oauth/token', async (c) => {
    cors(c);
    c.header('Cache-Control', 'no-store');
    c.header('Pragma', 'no-cache');
    try {
      const f = await readBody(c);
      const base = deps.baseUrl(c);
      if (f.grant_type === 'authorization_code') {
        if (!f.code) throw new OAuthError('invalid_request', 'code is required.');
        const client = authClient(c, f);
        sweep();
        const key = sha256(f.code).toString('hex');
        const entry = codes.get(key);
        if (!entry) throw new OAuthError('invalid_grant', 'The code is not valid or has expired.');
        if (entry.used) {
          // A second use means the code leaked: sign out whatever was made from it.
          if (entry.grantId) tokens.revokeGrant(entry.grantId);
          codes.delete(key);
          throw new OAuthError('invalid_grant', 'The code was already used.');
        }
        if (entry.exp < Date.now()) {
          codes.delete(key);
          throw new OAuthError('invalid_grant', 'The code has expired.');
        }
        if (entry.clientId !== client.id) throw new OAuthError('invalid_grant', 'The code was issued to another client.');
        if ((f.redirect_uri ?? entry.redirectUri) !== entry.redirectUri) throw new OAuthError('invalid_grant', 'redirect_uri does not match.');
        const verifier = f.code_verifier ?? '';
        if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) throw new OAuthError('invalid_grant', 'code_verifier is missing or malformed.');
        if (!sameHash(sha256(verifier).toString('base64url'), entry.codeChallenge)) throw new OAuthError('invalid_grant', 'code_verifier does not match.');
        if (f.resource && f.resource.replace(/\/+$/, '') !== entry.resource) throw new OAuthError('invalid_target', 'resource does not match the sign-in.');
        const grantId = randomUUID();
        entry.used = true;
        entry.grantId = grantId;
        const pair = tokens.issuePair({ grantId, clientId: client.id, name: client.name || 'An app', scopes: entry.scopes, resource: entry.resource, accessTtlMs: ACCESS_TTL_MS, refreshTtlMs: REFRESH_TTL_MS, userId: entry.userId });
        return tokenResponse(c, pair, entry.scopes);
      }

      if (f.grant_type === 'refresh_token') {
        if (!f.refresh_token || f.refresh_token.length > 200) throw new OAuthError('invalid_request', 'refresh_token is required.');
        const row = db.prepare('SELECT * FROM api_tokens WHERE hash = ?').get(hashToken(f.refresh_token)) as TokenRow | undefined;
        if (!row || row.kind !== 'refresh' || !row.grant_id) throw new OAuthError('invalid_grant', 'The refresh token is not valid.');
        const client = authClient(c, { ...f, client_id: f.client_id ?? (c.req.header('authorization') ? '' : row.client_id ?? '') });
        if (client.id !== row.client_id) throw new OAuthError('invalid_grant', 'The refresh token was issued to another client.');
        if (row.revoked_at) {
          // An old refresh token came back: someone may have copied it. Sign out the whole grant.
          tokens.revokeGrant(row.grant_id);
          throw new OAuthError('invalid_grant', 'The refresh token was already used.');
        }
        if (row.expires_at && row.expires_at <= Date.now()) throw new OAuthError('invalid_grant', 'The refresh token has expired.');
        const had = parseScopes(row.scope, []);
        let scopes = had;
        if (f.scope) {
          const want = f.scope.split(/[\s,]+/).filter((s) => s && s !== 'offline_access');
          if (!want.every((s) => (had as string[]).includes(s))) throw new OAuthError('invalid_scope', 'Asked for more than was allowed.');
          scopes = parseScopes(want.join(' '), had).filter((s) => had.includes(s));
        }
        if (f.resource && f.resource.replace(/\/+$/, '') !== (row.resource ?? resourceOf(base))) throw new OAuthError('invalid_target', 'resource does not match the sign-in.');
        // Rotate: this refresh token is spent. Only one request can win the race.
        const spent = db.prepare('UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(Date.now(), row.id).changes;
        if (!spent) {
          tokens.revokeGrant(row.grant_id);
          throw new OAuthError('invalid_grant', 'The refresh token was already used.');
        }
        const pair = tokens.issuePair({ grantId: row.grant_id, clientId: client.id, name: row.name, scopes, resource: row.resource, accessTtlMs: ACCESS_TTL_MS, refreshTtlMs: REFRESH_TTL_MS, userId: row.user_id });
        return tokenResponse(c, pair, scopes);
      }

      if (!f.grant_type) throw new OAuthError('invalid_request', 'grant_type is required.');
      throw new OAuthError('unsupported_grant_type', 'Only authorization_code and refresh_token are supported.');
    } catch (e) {
      if (e instanceof OAuthError) return c.json({ error: e.code, error_description: e.message }, e.status);
      throw e;
    }
  });

  // ----- revoke (RFC 7009): always 200, even for unknown tokens -----
  app.post('/oauth/revoke', async (c) => {
    cors(c);
    c.header('Cache-Control', 'no-store');
    let f: Record<string, string>;
    try {
      f = await readBody(c);
    } catch (e) {
      if (e instanceof OAuthError) return c.json({ error: e.code, error_description: e.message }, 400);
      throw e;
    }
    if (!f.token) return c.json({ error: 'invalid_request', error_description: 'token is required.' }, 400);
    if (f.token.length <= 200) {
      const row = db.prepare('SELECT * FROM api_tokens WHERE hash = ?').get(hashToken(f.token)) as TokenRow | undefined;
      // Only tokens from an app sign-in. Personal tokens are managed in Settings.
      if (row && row.grant_id && (row.kind === 'access' || row.kind === 'refresh')) tokens.revokeGrant(row.grant_id);
    }
    return c.body(null, 200);
  });
}
