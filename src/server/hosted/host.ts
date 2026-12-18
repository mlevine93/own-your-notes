// Hosted mode: one program serves many customers. Each customer gets an address
// (<slug>.<domain>) and their own data folder (<dir>/tenants/<slug>) with its own notes.db,
// Markdown mirror and files, exactly like a self-hosted install. A customer's notes are
// opened on their first request and closed again after they've been idle for a while, so
// memory grows with the people using it right now, not with everyone who ever signed up.
import fs from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { Hono } from 'hono';
import Stripe from 'stripe';
import { createApp, type AppOptions } from '../app.js';
import { addAiCredit } from '../ai.js';
import { checkPassword, hashPassword, Sessions, SESSION_COOKIE, SESSION_DAYS } from '../auth.js';
import { BadRequest } from '../store.js';
import { Control, accessFor, checkSlug, type TenantRow, type TenantStatus } from './control.js';
import { signupPage, tenantMessagePage } from './pages.js';

type TenantApp = ReturnType<typeof createApp>;

export interface StripeOptions {
  secretKey: string;
  webhookSecret: string;
  /** Price ids for the monthly and yearly plans (made in the Stripe dashboard). */
  priceMonthly: string;
  priceYearly?: string;
  trialDays?: number;
  /** One-time price for extra AI use, and how many dollars of Claude use it adds (less than the price: Stripe's fees come out of it). */
  priceAiTopup?: string;
  aiTopupLabel?: string;
  aiTopupAddsUsd?: number;
  /** Tests point the SDK at a stand-in server. */
  host?: string;
  port?: number;
  protocol?: 'http' | 'https';
}

export interface HostOptions {
  /** Holds control.db and tenants/<slug>/. */
  dir: string;
  /** Customers live at <slug>.<domain>; the sign-up page is at <domain>. May include a port. */
  domain: string;
  /** 'https' in production; tests use 'http'. */
  scheme?: 'http' | 'https';
  webDir?: string;
  /** Close a customer's notes after this long with no requests and no live editors. Default 10 minutes. */
  idleMs?: number;
  sweepMs?: number;
  stripe?: StripeOptions;
  /** No billing at all: new customers can use the app right away (private beta). */
  freeSignups?: boolean;
  /** Passed to every customer's app (mail settings, Claude address in tests, ...). */
  appOptions?: Partial<AppOptions>;
  /** Sign-ups allowed per address per hour. */
  signupsPerHour?: number;
  /** Tests only: how TXT records are looked up for custom domains. */
  resolveTxt?: (name: string) => Promise<string[][]>;
}

interface Open {
  slug: string;
  t: TenantApp;
  lastUsed: number;
  inflight: number;
}

const SIGNUP_LABEL = 'oyn_hosted_signup_qkzvtwhd';
const TOPUP_LABEL = 'oyn_hosted_ai_topup_rmxbtcpa';
const READ_ONLY = 'Your plan has ended, so your notes are read-only. Nothing was deleted: you can still read and export everything, or restart your plan to keep writing.';

/**
 * Requests that still work after a plan ends: signing in and out, resetting a forgotten password,
 * and the connector's sign-in and MCP calls (the app refuses MCP changes while read-only).
 */
export function readOnlyAllowed(path: string): boolean {
  if (['/api/login', '/api/logout', '/api/password/forgot', '/mcp', '/oauth/token', '/oauth/register', '/oauth/authorize', '/oauth/revoke'].includes(path)) return true;
  return /^\/api\/password\/reset\/[^/]+$/.test(path) || /^\/mail\/unsubscribe\/[^/]+\/[^/]+$/.test(path);
}

export function createHost(opts: HostOptions) {
  const control = new Control(opts.dir);
  const tenantsDir = path.join(opts.dir, 'tenants');
  fs.mkdirSync(tenantsDir, { recursive: true });
  const scheme = opts.scheme ?? 'https';
  const domain = opts.domain.toLowerCase();
  /** The service's domain without a port, for comparing with customers' own domains. */
  const domainHost = domain.replace(/:\d+$/, '');
  const idleMs = opts.idleMs ?? 10 * 60_000;
  const rootUrl = `${scheme}://${domain}`;
  const urlOf = (slug: string) => `${scheme}://${slug}.${domain}`;
  const folderOf = (slug: string) => path.join(tenantsDir, slug);
  const stripe = opts.stripe
    ? new Stripe(opts.stripe.secretKey, {
        ...(opts.stripe.host ? { host: opts.stripe.host, port: opts.stripe.port, protocol: opts.stripe.protocol } : {}),
        maxNetworkRetries: 2,
        appInfo: { name: 'Own Your Notes' },
      })
    : null;

  const open = new Map<string, Open>();
  const closing = new Map<string, Promise<void>>();

  /** "acme" for acme.<domain>, '' for the root, null for anything else. */
  const slugOf = (hostHeader: string | undefined | null): string | null => {
    const h = (hostHeader ?? '').toLowerCase();
    if (h === domain) return '';
    if (!h.endsWith('.' + domain)) return null;
    const s = h.slice(0, -domain.length - 1);
    return /^[a-z0-9-]+$/.test(s) ? s : null;
  };

  const topupOn = !!stripe && !!opts.stripe?.priceAiTopup;
  const startApp = (slug: string): TenantApp =>
    createApp({
      ...opts.appOptions,
      dataDir: folderOf(slug),
      webDir: opts.webDir,
      publicUrl: urlOf(slug),
      password: undefined,
      readOnly: () => (accessFor(control.get(slug)?.status ?? 'pending') === 'read' ? READ_ONLY : null),
      // Customers prove a domain is theirs with a DNS TXT record; one customer per domain.
      customDomains: {
        requireDns: true,
        check: (d) => {
          if (d === domainHost || d.endsWith('.' + domainHost)) throw new BadRequest('That’s one of our own addresses. Use a domain you own, like notes.example.com.');
          const owner = control.domainSlug(d);
          if (owner && owner !== slug) throw new BadRequest('That domain is already connected to another account.');
        },
        claim: (d) => {
          if (!control.claimDomain(d, slug)) throw new BadRequest('That domain is already connected to another account.');
        },
        release: (d) => control.releaseDomain(d, slug),
      },
      ...(opts.resolveTxt ? { resolveTxt: opts.resolveTxt } : {}),
      aiTopup: topupOn ? { price: opts.stripe!.aiTopupLabel ?? '$5', addsUsd: opts.stripe!.aiTopupAddsUsd ?? 4, start: (userId) => topupCheckout(slug, userId) } : undefined,
    });

  /** A one-time Stripe checkout for extra AI use, credited to the person who pays. */
  async function topupCheckout(slug: string, userId: string): Promise<string> {
    const row = control.get(slug);
    if (!stripe || !opts.stripe?.priceAiTopup || !row || accessFor(row.status) !== 'full') throw new BadRequest('Extra AI credit isn’t available on this account right now.');
    const s = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [{ price: opts.stripe.priceAiTopup, quantity: 1 }],
      ...(row.stripe_customer ? { customer: row.stripe_customer } : { customer_email: row.email }),
      client_reference_id: slug,
      metadata: { slug, user: userId, kind: 'ai_topup' },
      payment_intent_data: { metadata: { slug, user: userId, kind: 'ai_topup' } },
      success_url: `${urlOf(slug)}/?ai-credit=added`,
      cancel_url: `${urlOf(slug)}/`,
      integration_identifier: TOPUP_LABEL,
    } as Stripe.Checkout.SessionCreateParams);
    if (!s.url) throw new Error('Stripe gave no checkout address');
    return s.url;
  }

  async function tenant(slug: string): Promise<Open> {
    const pending = closing.get(slug);
    if (pending) await pending;
    let o = open.get(slug);
    if (!o) {
      const t = startApp(slug);
      // Every hosted customer has accounts on from sign-up. A folder without them would let
      // anyone in as the owner, so it's never served.
      if (!t.access.accountsOn()) {
        await t.close();
        throw new Error(`Customer ${slug} has no account set up`);
      }
      o = { slug, t, lastUsed: Date.now(), inflight: 0 };
      open.set(slug, o);
    }
    o.lastUsed = Date.now();
    return o;
  }

  async function closeTenant(slug: string) {
    const o = open.get(slug);
    if (!o) return closing.get(slug);
    open.delete(slug);
    const p = (async () => {
      try {
        await o.t.collab.flushAll();
        await o.t.mirror.sync();
      } finally {
        await o.t.close();
      }
    })().finally(() => closing.delete(slug));
    closing.set(slug, p);
    return p;
  }

  /** Closes customers who've been idle (no requests, nobody editing live). */
  async function sweep(now = Date.now()) {
    const idle = [...open.values()].filter((o) => now - o.lastUsed >= idleMs && o.inflight === 0 && o.t.collab.connections() === 0);
    for (const o of idle) await closeTenant(o.slug).catch((e) => console.error(`[hosted] closing ${o.slug} failed:`, e));
    return idle.length;
  }
  const sweeper = setInterval(() => void sweep(), opts.sweepMs ?? 60_000);
  sweeper.unref();

  /** Paid seats: people who belong to a workspace as more than a guest, and aren't turned off. */
  function seats(t: TenantApp): number {
    const r = t.db
      .prepare("SELECT COUNT(DISTINCT u.id) AS n FROM users u JOIN members m ON m.user_id = u.id WHERE u.disabled_at IS NULL AND u.password IS NOT NULL AND m.role != 'guest'")
      .get() as { n: number };
    return Math.max(1, r.n);
  }

  // ---------- sign-up (the root address) ----------
  const root = new Hono();
  root.onError((err, c) => {
    if (err instanceof BadRequest) return c.json({ error: err.message }, 400);
    console.error('[hosted]', err);
    return c.json({ error: 'Something went wrong. Nothing was charged.' }, 500);
  });
  const signupsBy = new Map<string, number[]>();
  const limited = (key: string) => {
    const hour = Date.now() - 3600_000;
    const recent = (signupsBy.get(key) ?? []).filter((t) => t > hour);
    signupsBy.set(key, recent);
    if (recent.length >= (opts.signupsPerHour ?? 10)) return true;
    recent.push(Date.now());
    return false;
  };
  const signupsOpen = () => !!stripe || !!opts.freeSignups;

  root.get('/', (c) => c.html(signupPage({ domain, open: signupsOpen(), yearly: !!opts.stripe?.priceYearly, trialDays: opts.stripe?.trialDays ?? 14, free: !stripe && !!opts.freeSignups })));
  root.get('/api/hosted/health', (c) => c.json({ ok: true, open: open.size }));
  // Caddy's on-demand TLS asks here before getting a certificate for a customer's own domain.
  root.get('/api/hosted/domain-allowed', (c) => {
    const d = String(c.req.query('domain') ?? '').toLowerCase();
    const slug = control.domainSlug(d);
    const row = slug ? control.get(slug) : undefined;
    return row && accessFor(row.status) !== 'none' ? c.text('ok') : c.text('not connected here', 404);
  });
  root.get('/api/hosted/check', (c) => {
    const r = checkSlug(c.req.query('slug'));
    if ('error' in r) return c.json({ available: false, error: r.error });
    const taken = !!control.get(r.slug) || fs.existsSync(folderOf(r.slug));
    return c.json({ available: !taken, slug: r.slug, url: urlOf(r.slug), ...(taken ? { error: 'That address is taken. Try another.' } : {}) });
  });

  // One-time sign-in links handed out at sign-up, so a new customer lands in their notes instead of
  // on a sign-in page asking for the password they just typed. Kept in memory (hashed) and used once:
  // after a restart the link just falls back to the normal sign-in page.
  const welcomes = new Map<string, { slug: string; expires: number }>();
  const tokenHash = (t: string) => createHash('sha256').update(t).digest('hex');
  function welcomeUrl(slug: string, ttlMs: number) {
    const now = Date.now();
    for (const [k, w] of welcomes) if (w.expires <= now) welcomes.delete(k);
    const token = randomBytes(32).toString('base64url');
    welcomes.set(tokenHash(token), { slug, expires: now + ttlMs });
    return `${urlOf(slug)}/_hosted/welcome?t=${token}`;
  }

  async function checkout(t: TenantRow, plan: 'month' | 'year', successUrl = `${urlOf(t.slug)}/?welcome=1`) {
    if (!stripe || !opts.stripe) throw new Error('Billing is not set up');
    const price = plan === 'year' && opts.stripe.priceYearly ? opts.stripe.priceYearly : opts.stripe.priceMonthly;
    const s = await stripe.checkout.sessions.create({
      mode: 'subscription',
      line_items: [{ price, quantity: 1 }],
      customer_email: t.email,
      client_reference_id: t.slug,
      metadata: { slug: t.slug },
      subscription_data: { trial_period_days: opts.stripe.trialDays ?? 14, metadata: { slug: t.slug } },
      success_url: successUrl,
      cancel_url: `${rootUrl}/?resume=${t.slug}`,
      integration_identifier: SIGNUP_LABEL,
    } as Stripe.Checkout.SessionCreateParams);
    if (!s.url) throw new Error('Stripe gave no checkout address');
    return s.url;
  }

  root.post('/api/hosted/signup', async (c) => {
    if (!signupsOpen()) return c.json({ error: 'Sign-ups aren’t open yet. Join the waitlist and we’ll email you.' }, 503);
    // The last address is the one our own proxy (Caddy) added; earlier ones can be made up.
    const ip = c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim() || 'direct';
    if (limited(ip)) return c.json({ error: 'Too many sign-ups from here. Try again in an hour.' }, 429);
    const b: any = await c.req.json().catch(() => ({}));
    const r = checkSlug(b.slug);
    if ('error' in r) throw new BadRequest(r.error);
    checkPassword(b.password);
    const email = String(b.email ?? '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequest('Enter a valid email address.');
    const name = String(b.name ?? '').trim() || email.split('@')[0];
    const slug = r.slug;
    const folder = folderOf(slug);
    if (control.get(slug) || fs.existsSync(folder)) throw new BadRequest('That address is taken. Try another.');
    // The row goes in first: its primary key stops two sign-ups racing for one address.
    try {
      control.create(slug, email, stripe ? 'pending' : 'active');
    } catch {
      throw new BadRequest('That address is taken. Try another.');
    }
    try {
      const t = startApp(slug);
      try {
        t.access.updateUser('owner', { name, email, passwordHash: hashPassword(b.password) });
      } finally {
        await t.close();
      }
    } catch (e) {
      // Nothing was written yet but an empty folder: undo so the address can be tried again.
      control.forget(slug);
      fs.rmSync(folder, { recursive: true, force: true });
      throw e;
    }
    // Free: straight in. Paid: the link waits behind checkout (a day, to allow a slow checkout).
    if (!stripe) return c.json({ url: welcomeUrl(slug, 10 * 60_000) });
    const url = await checkout(control.get(slug)!, b.plan === 'year' ? 'year' : 'month', welcomeUrl(slug, 24 * 3600_000));
    return c.json({ url });
  });

  // Someone closed the checkout page and came back: start checkout again for an unpaid sign-up.
  root.post('/api/hosted/checkout', async (c) => {
    const b: any = await c.req.json().catch(() => ({}));
    const t = control.get(String(b.slug ?? ''));
    if (!t || !stripe) return c.json({ error: 'No sign-up waiting for that address.' }, 404);
    if (accessFor(t.status) === 'full') return c.json({ url: urlOf(t.slug) });
    return c.json({ url: await checkout(t, b.plan === 'year' ? 'year' : 'month') });
  });

  // ---------- Stripe webhooks ----------
  const statusOf = (s: string): TenantStatus =>
    (['trialing', 'active', 'past_due', 'canceled', 'unpaid', 'incomplete', 'paused'] as const).includes(s as never) ? (s as TenantStatus) : s === 'incomplete_expired' ? 'canceled' : 'unpaid';

  root.post('/stripe/webhook', async (c) => {
    if (!stripe || !opts.stripe) return c.json({ error: 'Billing is not set up' }, 404);
    const body = await c.req.text();
    let event: Stripe.Event;
    try {
      event = stripe.webhooks.constructEvent(body, c.req.header('stripe-signature') ?? '', opts.stripe.webhookSecret);
    } catch {
      return c.json({ error: 'Bad signature' }, 400);
    }
    const seen = control.db.prepare('SELECT 1 FROM stripe_events WHERE id = ?').get(event.id);
    if (seen) return c.json({ received: true, duplicate: true });
    let slug: string | null = null;
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded': {
        const s = event.data.object as Stripe.Checkout.Session;
        slug = s.client_reference_id ?? s.metadata?.slug ?? null;
        // Extra AI use: credit it once the money is in (some payment methods confirm later).
        if (slug && s.mode === 'payment' && s.metadata?.kind === 'ai_topup' && s.payment_status === 'paid' && s.metadata.user && control.get(slug)) {
          const o = await tenant(slug).catch(() => null);
          if (!o) throw new Error(`Couldn't open ${slug} to add AI credit`); // 500, so Stripe sends it again
          addAiCredit(o.t.db, s.id, s.metadata.user, opts.stripe.aiTopupAddsUsd ?? 4);
        }
        if (slug && s.mode === 'subscription' && s.subscription) {
          const subId = typeof s.subscription === 'string' ? s.subscription : s.subscription.id;
          // Ask Stripe for the subscription as it is now, rather than trusting event order.
          const sub = await stripe.subscriptions.retrieve(subId);
          control.applyStripe(slug, { status: statusOf(sub.status), customer: typeof sub.customer === 'string' ? sub.customer : sub.customer.id, subscription: sub.id, at: event.created });
        }
        break;
      }
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted':
      case 'customer.subscription.paused':
      case 'customer.subscription.resumed': {
        const sub = event.data.object as Stripe.Subscription;
        const t = control.bySubscription(sub.id) ?? (sub.metadata?.slug ? control.get(sub.metadata.slug) : undefined);
        if (!t) break;
        slug = t.slug;
        const status = event.type === 'customer.subscription.deleted' ? 'canceled' : statusOf(sub.status);
        // An old subscription ending must not turn off a newer one.
        if (t.stripe_subscription && t.stripe_subscription !== sub.id && accessFor(status) !== 'full') break;
        control.applyStripe(t.slug, { status, customer: typeof sub.customer === 'string' ? sub.customer : sub.customer.id, subscription: sub.id, at: event.created });
        break;
      }
      case 'invoice.payment_failed':
      case 'charge.dispute.created':
      case 'charge.refunded':
      case 'radar.early_fraud_warning.created':
        // Status changes arrive as subscription events; these are logged for the person running billing.
        console.log(`[hosted] Stripe ${event.type} ${event.id}`);
        break;
    }
    control.firstTime(event.id, event.type, slug);
    return c.json({ received: true });
  });

  // ---------- serving customers ----------
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const html = (status: number, body: string) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });

  async function signedInAdmin(o: Open, req: Request): Promise<boolean> {
    const r = await o.t.app.fetch(new Request(`${urlOf(o.slug)}/api/session`, { headers: { cookie: req.headers.get('cookie') ?? '' } }));
    const s: any = await r.json().catch(() => ({}));
    return !!s.signedIn && !!s.isAdmin;
  }

  async function serveTenant(slug: string, req: Request): Promise<Response> {
    const row = control.get(slug);
    const url = new URL(req.url);
    if (!row) return html(404, tenantMessagePage('No notes here', `Nobody has signed up for ${slug}.${domain} yet.`, rootUrl, 'Get your own'));
    const level = accessFor(row.status);
    if (url.pathname === '/_hosted/status') {
      // Billing state (trial, past due, canceled) is the account owner's business, not the public's.
      // Before checkout there are no notes and no billing yet, so anyone may see that sign-up isn't finished.
      if (level === 'none') return json(200, { status: row.status, access: level });
      if (!(await signedInAdmin(await tenant(slug), req))) return json(200, { signedIn: false });
      return json(200, { status: row.status, access: level, billing: !!stripe && !!row.stripe_customer });
    }
    if (url.pathname === '/_hosted/welcome' && level === 'none') {
      // Back from checkout before Stripe's webhook arrived: wait here a moment instead of asking them to pay again.
      return html(200, tenantMessagePage('Setting up your notes', 'Confirming your sign-up. This page opens your notes in a few seconds.', url.pathname + url.search, 'Try again', 2));
    }
    if (level === 'none') {
      if (url.pathname.startsWith('/api/')) return json(402, { error: 'Finish signing up to open your notes.' });
      return html(402, tenantMessagePage('Almost there', 'Finish checkout to open your notes. Your 14-day free trial starts then.', `${rootUrl}/?resume=${slug}`, 'Finish signing up'));
    }
    const writes = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    if (level === 'read' && writes && !readOnlyAllowed(url.pathname)) return json(402, { error: READ_ONLY });
    const o = await tenant(slug);
    if (url.pathname === '/_hosted/welcome') {
      const key = tokenHash(url.searchParams.get('t') ?? '');
      const w = welcomes.get(key);
      if (w?.slug === slug) welcomes.delete(key);
      const headers = new Headers({ location: '/?welcome=1', 'cache-control': 'no-store' });
      if (w && w.slug === slug && w.expires > Date.now()) {
        const cookie = new Sessions(o.t.db).create('owner');
        headers.set('set-cookie', `${SESSION_COOKIE}=${cookie}; Max-Age=${60 * 60 * 24 * SESSION_DAYS}; Path=/; HttpOnly; SameSite=Lax`);
      }
      // A used, expired or wrong link just lands on the normal sign-in page.
      return new Response(null, { status: 303, headers });
    }
    if (url.pathname === '/_hosted/billing') {
      if (!stripe || !row.stripe_customer) return json(404, { error: 'This account has no billing to manage.' });
      if (!(await signedInAdmin(o, req))) return json(403, { error: 'Only the account owner can manage billing.' });
      const s = await stripe.billingPortal.sessions.create({ customer: row.stripe_customer, return_url: urlOf(slug) });
      return Response.redirect(s.url, 303);
    }
    o.inflight++;
    try {
      return await o.t.app.fetch(req);
    } finally {
      o.inflight--;
      o.lastUsed = Date.now();
    }
  }

  /** A customer's own domain: only their published page answers there, read-only. */
  async function serveDomain(host: string, req: Request): Promise<Response | null> {
    const slug = control.domainSlug(host);
    const row = slug ? control.get(slug) : undefined;
    if (!slug || !row) return null;
    if (accessFor(row.status) === 'none') return html(404, tenantMessagePage('Not found', 'Nothing is published here.', rootUrl, 'Own Your Notes'));
    const o = await tenant(slug);
    o.inflight++;
    try {
      return await o.t.domainFetch(req);
    } finally {
      o.inflight--;
      o.lastUsed = Date.now();
    }
  }

  async function fetchFn(req: Request): Promise<Response> {
    const host = new URL(req.url).host;
    const slug = slugOf(host);
    if (slug === null) {
      const bare = host.toLowerCase().replace(/:\d+$/, '');
      try {
        const r = await serveDomain(bare, req);
        if (r) return r;
      } catch (e) {
        console.error(`[hosted] domain ${bare}:`, e);
        return json(500, { error: 'Something went wrong on the server.' });
      }
      return json(404, { error: 'Unknown address' });
    }
    if (slug === '') return root.fetch(req);
    try {
      return await serveTenant(slug, req);
    } catch (e) {
      console.error(`[hosted] ${slug}:`, e);
      return json(500, { error: 'Something went wrong on the server. Your notes were not changed.' });
    }
  }

  /** Live editing connections: same customer routing as fetch, only for active plans. */
  function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const refuse = (code: string) => {
      socket.write(`HTTP/1.1 ${code}\r\n\r\n`);
      socket.destroy();
    };
    const slug = slugOf(req.headers.host);
    const row = slug ? control.get(slug) : undefined;
    if (!slug || !row) return refuse('404 Not Found');
    if (accessFor(row.status) !== 'full') return refuse('402 Payment Required');
    if (new URL(req.url ?? '/', 'http://x').pathname !== '/collab') return refuse('404 Not Found');
    socket.pause();
    tenant(slug).then(
      (o) => {
        socket.resume();
        o.t.collab.upgrade(req, socket, head);
      },
      () => refuse('500 Internal Server Error'),
    );
  }

  /** Brings each paying customer's seat count in Stripe in line with the people in their notes. */
  async function syncSeats(): Promise<{ slug: string; seats: number; changed: boolean; error?: string }[]> {
    const out: { slug: string; seats: number; changed: boolean; error?: string }[] = [];
    if (!stripe) return out;
    for (const row of control.list()) {
      if (!row.stripe_subscription || accessFor(row.status) !== 'full') continue;
      const wasOpen = open.has(row.slug);
      try {
        const o = await tenant(row.slug);
        const n = seats(o.t);
        if (!wasOpen) await closeTenant(row.slug);
        const sub = await stripe.subscriptions.retrieve(row.stripe_subscription);
        const item = sub.items.data[0];
        const changed = !!item && item.quantity !== n;
        if (changed) await stripe.subscriptions.update(sub.id, { items: [{ id: item.id, quantity: n }], proration_behavior: 'create_prorations' });
        out.push({ slug: row.slug, seats: n, changed });
      } catch (e: any) {
        out.push({ slug: row.slug, seats: 0, changed: false, error: String(e?.message ?? e) });
      }
    }
    return out;
  }

  async function close() {
    clearInterval(sweeper);
    await Promise.all([...open.keys()].map((s) => closeTenant(s)));
    await Promise.all([...closing.values()]);
    control.close();
  }

  return { fetch: fetchFn, upgrade, control, tenant, closeTenant, sweep, syncSeats, seats, urlOf, folderOf, openCount: () => open.size, isOpen: (s: string) => open.has(s), close };
}

export type Host = ReturnType<typeof createHost>;
