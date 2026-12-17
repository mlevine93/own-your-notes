// The hosted service's own small database: one row per customer (their address, billing state).
// Customers' notes never go in here; each customer has their own data folder with its own notes.db.
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export type TenantStatus = 'pending' | 'trialing' | 'active' | 'past_due' | 'canceled' | 'unpaid' | 'incomplete' | 'paused';

export interface TenantRow {
  slug: string;
  email: string;
  status: TenantStatus;
  stripe_customer: string | null;
  stripe_subscription: string | null;
  /** Time of the newest Stripe event applied, so an older event that arrives late can't undo a newer one. */
  stripe_at: number;
  created_at: number;
}

/** What each billing state lets a customer do. Notes are never deleted because of billing. */
export function accessFor(status: TenantStatus): 'full' | 'read' | 'none' {
  if (status === 'trialing' || status === 'active') return 'full';
  // Stripe retries a failed card for a while: keep working during that time, like most apps do.
  if (status === 'past_due') return 'full';
  if (status === 'pending' || status === 'incomplete') return 'none';
  return 'read'; // canceled, unpaid, paused: notes stay readable and exportable
}

export const RESERVED = new Set(['www', 'app', 'api', 'admin', 'mail', 'email', 'smtp', 'status', 'help', 'docs', 'blog', 'billing', 'stripe', 'support', 'static', 'assets', 'cdn', 'dev', 'staging', 'test', 'root', 'own', 'ownyour', 'notes']);

/** Checks a requested address ("acme" in acme.example.com). Returns the cleaned slug or an error message. */
export function checkSlug(raw: unknown): { slug: string } | { error: string } {
  const slug = String(raw ?? '').trim().toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9-]{1,28}[a-z0-9])$/.test(slug)) return { error: 'Use 3 to 30 lowercase letters, numbers or dashes (not at the start or end).' };
  if (slug.includes('--')) return { error: 'Use single dashes only.' };
  if (RESERVED.has(slug)) return { error: 'That address is taken. Try another.' };
  return { slug };
}

export class Control {
  db: Database.Database;
  constructor(dir: string) {
    fs.mkdirSync(dir, { recursive: true });
    this.db = new Database(path.join(dir, 'control.db'));
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous = FULL');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS tenants (
        slug TEXT PRIMARY KEY,
        email TEXT NOT NULL,
        status TEXT NOT NULL,
        stripe_customer TEXT,
        stripe_subscription TEXT UNIQUE,
        stripe_at INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS tenants_email ON tenants(email COLLATE NOCASE);
      CREATE TABLE IF NOT EXISTS stripe_events (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        slug TEXT,
        received_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS backup_files (
        slug TEXT NOT NULL,
        key TEXT NOT NULL,
        size INTEGER NOT NULL,
        uploaded_at INTEGER NOT NULL,
        PRIMARY KEY (slug, key)
      );
      -- Customers' own domains for published pages, added once the DNS check passes. One customer per domain.
      CREATE TABLE IF NOT EXISTS custom_domains (
        domain TEXT PRIMARY KEY COLLATE NOCASE,
        slug TEXT NOT NULL,
        added_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS backup_runs (
        slug TEXT NOT NULL,
        at INTEGER NOT NULL,
        ok INTEGER NOT NULL,
        db_key TEXT,
        uploaded INTEGER NOT NULL DEFAULT 0,
        bytes INTEGER NOT NULL DEFAULT 0,
        error TEXT
      );
    `);
  }

  get(slug: string): TenantRow | undefined {
    return this.db.prepare('SELECT * FROM tenants WHERE slug = ?').get(slug) as TenantRow | undefined;
  }
  bySubscription(id: string): TenantRow | undefined {
    return this.db.prepare('SELECT * FROM tenants WHERE stripe_subscription = ?').get(id) as TenantRow | undefined;
  }
  byEmail(email: string): TenantRow[] {
    return this.db.prepare('SELECT * FROM tenants WHERE email = ? COLLATE NOCASE ORDER BY created_at').all(email.trim()) as TenantRow[];
  }
  list(): TenantRow[] {
    return this.db.prepare('SELECT * FROM tenants ORDER BY created_at, slug').all() as TenantRow[];
  }
  create(slug: string, email: string, status: TenantStatus) {
    this.db.prepare('INSERT INTO tenants (slug, email, status, created_at) VALUES (?, ?, ?, ?)').run(slug, email.trim(), status, Date.now());
  }
  /** Removes a sign-up whose folder couldn't be set up (it never had any notes). */
  forget(slug: string) {
    this.db.prepare('DELETE FROM tenants WHERE slug = ?').run(slug);
  }
  setStatus(slug: string, status: TenantStatus) {
    this.db.prepare('UPDATE tenants SET status = ? WHERE slug = ?').run(status, slug);
  }
  /** Applies billing state from Stripe unless a newer event already did. Returns false if ignored. */
  applyStripe(slug: string, p: { status?: TenantStatus; customer?: string | null; subscription?: string | null; at: number }): boolean {
    const t = this.get(slug);
    if (!t || p.at < t.stripe_at) return false;
    this.db
      .prepare('UPDATE tenants SET status = COALESCE(?, status), stripe_customer = COALESCE(?, stripe_customer), stripe_subscription = COALESCE(?, stripe_subscription), stripe_at = ? WHERE slug = ?')
      .run(p.status ?? null, p.customer ?? null, p.subscription ?? null, p.at, slug);
    return true;
  }
  /** Records a Stripe event id; false if it was seen before (Stripe can send an event more than once). */
  firstTime(id: string, type: string, slug: string | null): boolean {
    return this.db.prepare('INSERT OR IGNORE INTO stripe_events (id, type, slug, received_at) VALUES (?, ?, ?, ?)').run(id, type, slug, Date.now()).changes === 1;
  }
  /** The customer a custom domain belongs to. */
  domainSlug(domain: string): string | undefined {
    return (this.db.prepare('SELECT slug FROM custom_domains WHERE domain = ?').get(domain) as { slug: string } | undefined)?.slug;
  }
  /** Reserves a domain for a customer; false if another customer already has it. */
  claimDomain(domain: string, slug: string): boolean {
    this.db.prepare('INSERT OR IGNORE INTO custom_domains (domain, slug, added_at) VALUES (?, ?, ?)').run(domain, slug, Date.now());
    return this.domainSlug(domain) === slug;
  }
  releaseDomain(domain: string, slug: string) {
    this.db.prepare('DELETE FROM custom_domains WHERE domain = ? AND slug = ?').run(domain, slug);
  }
  close() {
    this.db.close();
  }
}
