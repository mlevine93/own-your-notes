// Sign in with Google, or any OpenID Connect provider the person running the server sets up
// (Microsoft, Okta, Authentik, Keycloak...). They create the app on the provider's side and give us
// its issuer, client id and secret. Nothing here is a paid service; it's off unless configured.
import { createHash, randomBytes } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';

export type OidcConfig = {
  issuer: string;
  clientId: string;
  clientSecret?: string;
  /** Shown on the button: "Continue with <name>". */
  name?: string;
  /** People with a verified email at these domains may join the first workspace as members without an invite. */
  domains?: string[];
};

export type OidcClaims = { issuer: string; sub: string; email: string | null; emailVerified: boolean; name: string | null };

type Meta = { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string };
type Pending = { nonce: string; verifier: string; invite: string | null; expires: number };

const b64url = (b: Buffer) => b.toString('base64url');
const trim = (s: string) => s.replace(/\/+$/, '');

export class Oidc {
  readonly name: string;
  readonly domains: string[];
  private meta?: Meta;
  private jwks?: ReturnType<typeof createRemoteJWKSet>;
  private pending = new Map<string, Pending>();

  constructor(private cfg: OidcConfig, private publicUrl: string, private fetchImpl: typeof fetch = fetch) {
    this.name = cfg.name || (/accounts\.google\.com/.test(cfg.issuer) ? 'Google' : 'single sign-on');
    this.domains = (cfg.domains ?? []).map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean);
  }

  get redirectUri() {
    return `${trim(this.publicUrl)}/api/oidc/callback`;
  }

  private async discover(): Promise<Meta> {
    if (this.meta) return this.meta;
    const res = await this.fetchImpl(`${trim(this.cfg.issuer)}/.well-known/openid-configuration`);
    if (!res.ok) throw new Error(`Could not read the sign-in provider's settings (${res.status})`);
    const m = (await res.json()) as Meta;
    // The provider must say it is the issuer we were told to trust.
    if (trim(m.issuer) !== trim(this.cfg.issuer)) throw new Error('The sign-in provider names a different issuer than OYN_OIDC_ISSUER');
    this.meta = m;
    this.jwks = createRemoteJWKSet(new URL(m.jwks_uri));
    return m;
  }

  /** Where to send the browser, plus the state value to bind to it (a cookie). */
  async start(invite: string | null): Promise<{ url: string; state: string }> {
    const m = await this.discover();
    const now = Date.now();
    for (const [k, p] of this.pending) if (p.expires < now) this.pending.delete(k);
    const state = b64url(randomBytes(24));
    const nonce = b64url(randomBytes(24));
    const verifier = b64url(randomBytes(32));
    this.pending.set(state, { nonce, verifier, invite, expires: now + 10 * 60_000 });
    const u = new URL(m.authorization_endpoint);
    u.search = new URLSearchParams({
      response_type: 'code',
      client_id: this.cfg.clientId,
      redirect_uri: this.redirectUri,
      scope: 'openid email profile',
      state,
      nonce,
      code_challenge: b64url(createHash('sha256').update(verifier).digest()),
      code_challenge_method: 'S256',
      prompt: 'select_account',
    }).toString();
    return { url: u.toString(), state };
  }

  /** Check the provider's answer and return who signed in. Each state works once. */
  async finish(state: string, code: string): Promise<{ claims: OidcClaims; invite: string | null }> {
    const p = this.pending.get(state);
    this.pending.delete(state);
    if (!p || p.expires < Date.now()) throw new Error('This sign-in took too long or was already used. Try again.');
    const m = await this.discover();
    const body = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: this.redirectUri, client_id: this.cfg.clientId, code_verifier: p.verifier });
    if (this.cfg.clientSecret) body.set('client_secret', this.cfg.clientSecret);
    const res = await this.fetchImpl(m.token_endpoint, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body });
    const tok = (await res.json().catch(() => ({}))) as { id_token?: string; error?: string };
    if (!res.ok || !tok.id_token) throw new Error(`The sign-in provider refused (${tok.error ?? res.status})`);
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(tok.id_token, this.jwks!, { issuer: m.issuer, audience: this.cfg.clientId }));
    } catch (e) {
      throw new Error(`The sign-in answer could not be verified: ${(e as Error).message}`);
    }
    if (payload.nonce !== p.nonce) throw new Error('The sign-in answer was not for this request. Try again.');
    if (!payload.sub) throw new Error('The sign-in provider gave no account id');
    const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : null;
    return {
      claims: { issuer: m.issuer, sub: String(payload.sub), email, emailVerified: payload.email_verified === true || payload.email_verified === 'true', name: typeof payload.name === 'string' ? payload.name : null },
      invite: p.invite,
    };
  }
}
