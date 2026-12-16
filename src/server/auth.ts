// Sign-in: passwords (scrypt) and sessions (random cookie, only its hash is stored).
import { scryptSync, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import type { DB } from './db.js';
import { BadRequest } from './store.js';

const N = 16384, R = 8, P = 1, LEN = 32;
export const SESSION_DAYS = 90;
export const SESSION_COOKIE = 'oyn_s';

export function hashPassword(pw: string): string {
  checkPassword(pw);
  const salt = randomBytes(16);
  const key = scryptSync(pw, salt, LEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

export function verifyPassword(pw: string, stored: string | null | undefined): boolean {
  if (!stored) return false;
  const [kind, n, r, p, salt, key] = stored.split('$');
  if (kind !== 'scrypt') return false;
  const want = Buffer.from(key, 'base64url');
  const got = scryptSync(String(pw), Buffer.from(salt, 'base64url'), want.length, { N: Number(n), r: Number(r), p: Number(p) });
  return got.length === want.length && timingSafeEqual(got, want);
}

export function checkPassword(pw: unknown) {
  if (typeof pw !== 'string' || pw.length < 8) throw new BadRequest('Use at least 8 characters for the password');
  if (pw.length > 200) throw new BadRequest('That password is too long');
}

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

export class Sessions {
  constructor(private db: DB, private now: () => number = Date.now) {}

  create(userId: string): string {
    const token = randomBytes(32).toString('base64url');
    const t = this.now();
    this.db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(hash(token), userId, t, t + SESSION_DAYS * 86400_000);
    return token;
  }

  /** The signed-in person for this cookie value, or null. */
  user(token: string | undefined | null): string | null {
    if (!token) return null;
    const r = this.db
      .prepare('SELECT s.user_id FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.expires_at > ? AND u.disabled_at IS NULL')
      .get(hash(token), this.now()) as { user_id: string } | undefined;
    return r?.user_id ?? null;
  }

  end(token: string | undefined | null) {
    if (token) this.db.prepare('DELETE FROM sessions WHERE id = ?').run(hash(token));
  }

  /** Sign this person out everywhere (after a password change, keeping the current session). */
  endOthers(userId: string, keepToken?: string) {
    this.db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(userId, keepToken ? hash(keepToken) : '');
  }
}

export function cookieValue(header: string | undefined, name: string): string | undefined {
  const m = (header ?? '').match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : undefined;
}

export const RESET_HOURS = 24;

/** One-use password reset links. Only a hash of the secret is stored. */
export class PasswordResets {
  constructor(private db: DB, private now: () => number = Date.now) {}

  create(userId: string, createdBy: string | null): { token: string; expires_at: number } {
    const token = randomBytes(32).toString('base64url');
    const t = this.now();
    const expires_at = t + RESET_HOURS * 3600_000;
    // A new link replaces any older unused one.
    this.db.prepare('UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL').run(t, userId);
    this.db.prepare('INSERT INTO password_resets (token, user_id, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)').run(hash(token), userId, createdBy, t, expires_at);
    return { token, expires_at };
  }

  /** The person this link is for, if it is still usable. */
  check(token: string): string | null {
    const r = this.db.prepare('SELECT user_id, expires_at, used_at FROM password_resets WHERE token = ?').get(hash(token)) as { user_id: string; expires_at: number; used_at: number | null } | undefined;
    return r && !r.used_at && r.expires_at > this.now() ? r.user_id : null;
  }

  use(token: string) {
    this.db.prepare('UPDATE password_resets SET used_at = ? WHERE token = ?').run(this.now(), hash(token));
  }
}
