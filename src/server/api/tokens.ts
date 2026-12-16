// API tokens: personal tokens (made in Settings) and OAuth tokens (Claude, ChatGPT and other apps).
// Only SHA-256 hashes are stored. A token is shown once, when it is made.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { DB } from '../db.js';

export type Scope = 'read' | 'write';
export const ALL_SCOPES: Scope[] = ['read', 'write'];

export type TokenRow = {
  id: string;
  kind: 'personal' | 'access' | 'refresh';
  name: string;
  hash: string;
  hint: string;
  scope: string;
  grant_id: string | null;
  user_id: string;
  client_id: string | null;
  resource: string | null;
  created_at: number;
  last_used_at: number | null;
  expires_at: number | null;
  revoked_at: number | null;
};

export type Caller = { userId: string; tokenId: string; name: string; scopes: Scope[]; kind: TokenRow['kind']; grantId: string | null; clientId: string | null; resource: string | null };

export const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');
/** "oyn_" + 43 random characters (256 bits). The prefix lets secret scanners and people recognise it. */
export const newSecret = (prefix = 'oyn') => `${prefix}_${randomBytes(32).toString('base64url')}`;

export function parseScopes(s: string | undefined | null, fallback: Scope[] = ['read']): Scope[] {
  if (!s) return fallback;
  const got = s.split(/[\s,]+/).filter((x): x is Scope => (ALL_SCOPES as string[]).includes(x));
  // write without read makes no sense for notes; write always includes read.
  if (got.includes('write') && !got.includes('read')) got.unshift('read');
  return got.length ? [...new Set(got)] : fallback;
}

export class Tokens {
  constructor(private db: DB, private now: () => number = Date.now) {}

  private insert(r: Omit<TokenRow, 'hash' | 'hint' | 'created_at' | 'last_used_at' | 'revoked_at'>, secret: string) {
    this.db
      .prepare(
        `INSERT INTO api_tokens (id, kind, name, hash, hint, scope, grant_id, client_id, resource, created_at, expires_at, user_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(r.id, r.kind, r.name, hashToken(secret), secret.slice(-4), r.scope, r.grant_id, r.client_id, r.resource, this.now(), r.expires_at, r.user_id);
  }

  /** A personal token. The returned `token` is never stored and can't be shown again. */
  createPersonal(name: string, scopes: Scope[], expiresAt: number | null = null, userId = 'owner') {
    const clean = name.trim().slice(0, 80) || 'API token';
    const token = newSecret('oyn');
    const id = randomUUID();
    this.insert({ id, kind: 'personal', name: clean, scope: scopes.join(' '), grant_id: null, client_id: null, resource: null, expires_at: expiresAt, user_id: userId }, token);
    return { token, id, name: clean, scopes };
  }

  /** OAuth: one access + one refresh token for a grant. */
  issuePair(o: { grantId: string; clientId: string; name: string; scopes: Scope[]; resource: string | null; accessTtlMs: number; refreshTtlMs: number; userId: string }) {
    const access = newSecret('oyn_at');
    const refresh = newSecret('oyn_rt');
    const t = this.now();
    this.db.transaction(() => {
      this.insert({ id: randomUUID(), kind: 'access', name: o.name, scope: o.scopes.join(' '), grant_id: o.grantId, client_id: o.clientId, resource: o.resource, expires_at: t + o.accessTtlMs, user_id: o.userId }, access);
      this.insert({ id: randomUUID(), kind: 'refresh', name: o.name, scope: o.scopes.join(' '), grant_id: o.grantId, client_id: o.clientId, resource: o.resource, expires_at: t + o.refreshTtlMs, user_id: o.userId }, refresh);
    })();
    return { access, refresh, expiresIn: Math.floor(o.accessTtlMs / 1000) };
  }

  /** Look up a live token of one of the given kinds. Returns null if unknown, revoked or expired. */
  find(secret: string, kinds: TokenRow['kind'][]): TokenRow | null {
    if (!secret || secret.length > 200) return null;
    const r = this.db.prepare('SELECT * FROM api_tokens WHERE hash = ?').get(hashToken(secret)) as TokenRow | undefined;
    if (!r || !kinds.includes(r.kind) || r.revoked_at) return null;
    if (r.expires_at && r.expires_at <= this.now()) return null;
    return r;
  }

  /** Check a bearer token for API or MCP use, and note when it was last used (at most once a minute). */
  verify(secret: string): Caller | null {
    const r = this.find(secret, ['personal', 'access']);
    if (!r) return null;
    const t = this.now();
    if (!r.last_used_at || t - r.last_used_at > 60_000) {
      this.db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run(t, r.id);
      if (r.grant_id) this.db.prepare(`UPDATE api_tokens SET last_used_at = ? WHERE grant_id = ? AND kind = 'refresh'`).run(t, r.grant_id);
    }
    return { userId: r.user_id, tokenId: r.id, name: r.name, scopes: parseScopes(r.scope, []), kind: r.kind, grantId: r.grant_id, clientId: r.client_id, resource: r.resource };
  }

  /** With userId: only that person's own token. */
  revoke(id: string, userId?: string) {
    const r = this.db.prepare('SELECT * FROM api_tokens WHERE id = ?').get(id) as TokenRow | undefined;
    if (!r || (userId !== undefined && r.user_id !== userId)) return false;
    if (r.grant_id) this.revokeGrant(r.grant_id);
    else this.db.prepare('UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(this.now(), id);
    return true;
  }

  /** Signs an app out: every token from that sign-in stops working. */
  revokeGrant(grantId: string, userId?: string) {
    if (userId !== undefined)
      return this.db.prepare('UPDATE api_tokens SET revoked_at = ? WHERE grant_id = ? AND user_id = ? AND revoked_at IS NULL').run(this.now(), grantId, userId).changes > 0;
    return this.db.prepare('UPDATE api_tokens SET revoked_at = ? WHERE grant_id = ? AND revoked_at IS NULL').run(this.now(), grantId).changes > 0;
  }

  /** For Settings: personal tokens, and one line per connected app (OAuth sign-in). Never includes hashes. */
  /** Everything belonging to one person (each person sees and revokes only their own). */
  list(userId = 'owner') {
    const t = this.now();
    const personal = (this.db.prepare(`SELECT * FROM api_tokens WHERE kind = 'personal' AND user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC`).all(userId) as TokenRow[])
      .filter((r) => !r.expires_at || r.expires_at > t)
      .map((r) => ({ id: r.id, name: r.name, hint: r.hint, scopes: parseScopes(r.scope, []), created_at: r.created_at, last_used_at: r.last_used_at, expires_at: r.expires_at }));
    const apps = (this.db
      .prepare(
        `SELECT grant_id, client_id, MAX(name) name, MAX(scope) scope, MIN(created_at) created_at, MAX(last_used_at) last_used_at
         FROM api_tokens WHERE kind = 'refresh' AND user_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)
         GROUP BY grant_id ORDER BY created_at DESC`,
      )
      .all(userId, t) as any[]).map((r) => ({ id: r.grant_id as string, name: r.name as string, client_id: r.client_id as string, scopes: parseScopes(r.scope, []), created_at: r.created_at as number, last_used_at: r.last_used_at as number | null }));
    return { personal, apps };
  }
}
