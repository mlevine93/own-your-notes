// A stand-in OpenID Connect provider (like Google sign-in) for tests. It runs on this computer only,
// signs real RS256 ID tokens, checks PKCE and the client secret, and shows a small "pick an account" form.
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';

export type FakeOidc = { issuer: string; clientId: string; clientSecret: string; close: () => Promise<void>; codes: number };

export async function startFakeOidc(port = 0, opts: { clientId?: string; clientSecret?: string } = {}): Promise<FakeOidc> {
  const clientId = opts.clientId ?? 'oyn-test-client';
  const clientSecret = opts.clientSecret ?? 'oyn-test-secret';
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const codes = new Map<string, { redirect: string; nonce: string; challenge: string; email: string; name: string; verified: boolean }>();
  let issuer = '';
  const out: FakeOidc = { issuer: '', clientId, clientSecret, close: async () => undefined, codes: 0 };

  const read = (req: http.IncomingMessage) => new Promise<URLSearchParams>((ok) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => ok(new URLSearchParams(b)));
  });
  const json = (res: http.ServerResponse, code: number, body: unknown) => {
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', issuer);
    if (url.pathname === '/.well-known/openid-configuration')
      return json(res, 200, { issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`, response_types_supported: ['code'], id_token_signing_alg_values_supported: ['RS256'] });
    if (url.pathname === '/jwks') return json(res, 200, { keys: [jwk] });
    if (url.pathname === '/authorize' && req.method === 'GET') {
      const q = url.searchParams;
      if (q.get('client_id') !== clientId) return json(res, 400, { error: 'unauthorized_client' });
      const hidden = ['redirect_uri', 'state', 'nonce', 'code_challenge'].map((k) => `<input type="hidden" name="${k}" value="${esc(q.get(k) ?? '')}">`).join('');
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(`<!doctype html><title>Test sign-in</title><h1>Test sign-in provider</h1><form method="post" action="/authorize">${hidden}
        <label>Email <input name="email" type="email"></label><label>Name <input name="name"></label>
        <label><input type="checkbox" name="unverified"> Email not verified</label><button>Sign in</button></form>`);
    }
    if (url.pathname === '/authorize' && req.method === 'POST') {
      const f = await read(req);
      const code = randomBytes(16).toString('base64url');
      codes.set(code, { redirect: f.get('redirect_uri') ?? '', nonce: f.get('nonce') ?? '', challenge: f.get('code_challenge') ?? '', email: f.get('email') ?? '', name: f.get('name') ?? '', verified: !f.get('unverified') });
      const back = new URL(f.get('redirect_uri') ?? '');
      back.searchParams.set('code', code);
      back.searchParams.set('state', f.get('state') ?? '');
      res.writeHead(302, { Location: back.toString() });
      return res.end();
    }
    if (url.pathname === '/token' && req.method === 'POST') {
      const f = await read(req);
      const c = codes.get(f.get('code') ?? '');
      codes.delete(f.get('code') ?? '');
      if (!c) return json(res, 400, { error: 'invalid_grant' });
      if (f.get('client_id') !== clientId || f.get('client_secret') !== clientSecret) return json(res, 401, { error: 'invalid_client' });
      if (f.get('redirect_uri') !== c.redirect) return json(res, 400, { error: 'invalid_grant' });
      const challenge = createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url');
      if (challenge !== c.challenge) return json(res, 400, { error: 'invalid_grant', error_description: 'PKCE' });
      out.codes++;
      const id_token = await new SignJWT({ email: c.email, email_verified: c.verified, name: c.name || undefined, nonce: c.nonce })
        .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
        .setIssuer(issuer)
        .setAudience(clientId)
        .setSubject(`sub-${createHash('sha256').update(c.email.toLowerCase()).digest('hex').slice(0, 16)}`)
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(privateKey);
      return json(res, 200, { access_token: 'unused', token_type: 'Bearer', id_token });
    }
    json(res, 404, { error: 'not_found' });
  });
  await new Promise<void>((ok) => server.listen(port, '127.0.0.1', ok));
  issuer = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  out.issuer = issuer;
  out.close = () => new Promise((ok) => server.close(() => ok()));
  return out;
}
