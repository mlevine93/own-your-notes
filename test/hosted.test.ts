// Hosted mode: many customers in one program, each in their own folder, with Stripe billing
// (stand-in server, test keys only) and off-site backups (stand-in S3 bucket).
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { createHost, type Host, type HostOptions } from '../src/server/hosted/host';
import { checkSlug, accessFor } from '../src/server/hosted/control';
import { Bucket, backupAll, restoreTenant } from '../src/server/hosted/backup';
import { stripeFromEnv, untilHour } from '../src/server/hosted/run';
import { fakeStripe } from './fake-stripe';
import { fakeS3 } from './fake-s3';
import { fakeAnthropic } from './fake-anthropic';

const DOMAIN = 'example.test';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-hosted-'));
const cookieOf = (res: Response) => /oyn_s=([^;]+)/.exec(res.headers.get('set-cookie') ?? '')?.[1] ?? '';

const hosts: Host[] = [];
function make(o: Partial<HostOptions> = {}) {
  const dir = tmp();
  const host = createHost({ dir, domain: DOMAIN, scheme: 'http', sweepMs: 3600_000, ...o });
  hosts.push(host);
  const call = async (sub: string, method: string, p: string, body?: unknown, cookie?: string, extra: Record<string, string> = {}) => {
    const r = await host.fetch(
      new Request(`http://${sub ? sub + '.' : ''}${DOMAIN}${p}`, {
        method,
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
        headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie: `oyn_s=${cookie}` } : {}), ...extra },
        redirect: 'manual',
      }),
    );
    return r;
  };
  const signup = (slug: string, extra: Record<string, unknown> = {}) =>
    call('', 'POST', '/api/hosted/signup', { slug, name: 'Dana', email: `${slug}@example.com`, password: 'correct horse', ...extra });
  const login = async (slug: string, email = `${slug}@example.com`, password = 'correct horse') => {
    const r = await call(slug, 'POST', '/api/login', { email, password });
    expect(r.status).toBe(200);
    return cookieOf(r);
  };
  return { dir, host, call, signup, login };
}

afterEach(async () => {
  while (hosts.length) await hosts.pop()!.close();
});

describe('addresses', () => {
  it('accepts plain addresses and refuses odd or reserved ones', () => {
    expect(checkSlug('Acme-Co')).toEqual({ slug: 'acme-co' });
    for (const bad of ['ab', '-acme', 'acme-', 'a--b', 'has space', 'x'.repeat(31), 'www', 'api', 'billing']) expect('error' in checkSlug(bad)).toBe(true);
  });
  it('what each billing state allows', () => {
    expect(accessFor('trialing')).toBe('full');
    expect(accessFor('active')).toBe('full');
    expect(accessFor('past_due')).toBe('full');
    expect(accessFor('pending')).toBe('none');
    expect(accessFor('canceled')).toBe('read');
    expect(accessFor('unpaid')).toBe('read');
  });
  it('refuses a live Stripe key unless told otherwise', () => {
    const env = { OYN_STRIPE_SECRET_KEY: 'sk_live_abc', OYN_STRIPE_WEBHOOK_SECRET: 'whsec_x', OYN_STRIPE_PRICE_MONTHLY: 'price_x' };
    expect(() => stripeFromEnv(env)).toThrow(/live key/);
    expect(stripeFromEnv({ ...env, OYN_STRIPE_ALLOW_LIVE: '1' })?.secretKey).toBe('sk_live_abc');
    expect(stripeFromEnv({ ...env, OYN_STRIPE_SECRET_KEY: 'sk_test_abc' })?.priceMonthly).toBe('price_x');
    expect(stripeFromEnv({})).toBeUndefined();
  });
  it('nightly timer aims at the next hour', () => {
    const at = Date.UTC(2026, 11, 16, 6, 30);
    expect(untilHour(7, at)).toBe(30 * 60_000);
    expect(untilHour(6, at)).toBe(23.5 * 3600_000);
  });
});

describe('customers (no billing)', () => {
  it('sign-ups stay closed until billing or free sign-ups are turned on', async () => {
    const { call, signup } = make();
    expect((await signup('acme')).status).toBe(503);
    const page = await (await call('', 'GET', '/')).text();
    expect(page).toContain('Sign-ups aren’t open yet');
  });

  it('each customer gets their own folder, account and notes', async () => {
    const { host, call, signup, login, dir } = make({ freeSignups: true });
    const page = await (await call('', 'GET', '/')).text();
    expect(page).toContain('Create my notes');
    const r = await signup('acme');
    expect(r.status).toBe(200);
    const { url: welcome } = (await r.json()) as { url: string };
    expect(welcome).toMatch(/^http:\/\/acme\.example\.test\/_hosted\/welcome\?t=[\w-]{40,}$/);
    expect((await signup('globex')).status).toBe(200);
    expect(fs.existsSync(path.join(dir, 'tenants', 'acme', 'notes.db'))).toBe(true);

    // Taken, reserved and badly formed addresses.
    expect((await signup('acme')).status).toBe(400);
    expect(await (await call('', 'GET', '/api/hosted/check?slug=acme')).json()).toMatchObject({ available: false });
    expect(await (await call('', 'GET', '/api/hosted/check?slug=initech')).json()).toMatchObject({ available: true, url: 'http://initech.example.test' });
    expect((await signup('www')).status).toBe(400);
    expect((await signup('initech', { password: 'short' })).status).toBe(400);
    expect((await signup('initech', { email: 'nope' })).status).toBe(400);
    expect(host.control.get('initech')).toBeUndefined();
    expect(fs.existsSync(path.join(dir, 'tenants', 'initech'))).toBe(false);

    // The link sign-up hands back signs the new customer in once, then is used up.
    const wPath = new URL(welcome).pathname + new URL(welcome).search;
    expect((await call('globex', 'GET', wPath)).headers.get('set-cookie')).toBeNull(); // another customer's address
    const first = await call('acme', 'GET', wPath);
    expect(first.status).toBe(303);
    expect(first.headers.get('location')).toBe('/?welcome=1');
    const auto = cookieOf(first);
    expect(auto).not.toBe('');
    expect((await call('acme', 'GET', '/api/tree', undefined, auto)).status).toBe(200);
    const again = await call('acme', 'GET', wPath);
    expect(again.status).toBe(303);
    expect(again.headers.get('set-cookie')).toBeNull();
    expect((await call('acme', 'GET', '/_hosted/welcome?t=made-up')).headers.get('set-cookie')).toBeNull();

    // Accounts are on from the start: nobody gets in without signing in.
    expect((await call('acme', 'GET', '/api/tree')).status).toBe(401);
    expect((await call('acme', 'POST', '/api/login', { email: 'acme@example.com', password: 'wrong password' })).status).toBe(401);
    const a = await login('acme');
    const made = await call('acme', 'POST', '/api/pages', { title: 'Acme plans' }, a);
    expect(made.status).toBe(201);

    // Another customer's sign-in doesn't work here, and their notes are separate.
    const g = await login('globex');
    expect((await call('acme', 'GET', '/api/tree', undefined, g)).status).toBe(401);
    const gTree = JSON.stringify(await (await call('globex', 'GET', '/api/tree', undefined, g)).json());
    expect(gTree).not.toContain('Acme plans');
    expect(JSON.stringify(await (await call('acme', 'GET', '/api/tree', undefined, a)).json())).toContain('Acme plans');

    // Unknown customer, unknown domain.
    expect((await call('nobody', 'GET', '/')).status).toBe(404);
    expect((await host.fetch(new Request('http://other.org/'))).status).toBe(404);
  });

  it('closes idle customers and opens them again on the next request, with nothing lost', async () => {
    const { host, call, signup, login } = make({ freeSignups: true, idleMs: 50 });
    await signup('acme');
    const a = await login('acme');
    const p: any = await (await call('acme', 'POST', '/api/pages', { title: 'Still here' }, a)).json();
    expect(host.isOpen('acme')).toBe(true);
    expect(await host.sweep(Date.now())).toBe(0); // just used
    expect(await host.sweep(Date.now() + 100)).toBe(1);
    expect(host.isOpen('acme')).toBe(false);
    expect(host.openCount()).toBe(0);
    const back: any = await (await call('acme', 'GET', `/api/pages/${p.id}`, undefined, a)).json();
    expect(back.title).toBe('Still here');
    expect(host.isOpen('acme')).toBe(true);
  });

  it('never serves a folder that has no account (it would let anyone in as the owner)', async () => {
    const { host, call } = make({ freeSignups: true });
    host.control.create('ghost', 'ghost@example.com', 'active');
    const r = await call('ghost', 'GET', '/api/session');
    expect(r.status).toBe(500);
    expect(host.isOpen('ghost')).toBe(false);
  });
});

describe('billing with Stripe (stand-in, test keys)', () => {
  let stripe: Awaited<ReturnType<typeof fakeStripe>>;
  beforeAll(async () => {
    stripe = await fakeStripe();
  });
  afterAll(async () => {
    await stripe.close();
  });
  const hook = (call: ReturnType<typeof make>['call'], ev: { payload: string; header: string }) =>
    call('', 'POST', '/stripe/webhook', ev.payload, undefined, { 'stripe-signature': ev.header });

  it('sign-up goes to Stripe Checkout with a free trial, and the notes open once checkout is done', async () => {
    const { host, call, signup, login } = make({ stripe: stripe.options });
    const page = await (await call('', 'GET', '/')).text();
    expect(page).toContain('Start free trial');
    expect(page).toContain('Yearly');
    const r = await signup('acme', { plan: 'year' });
    expect(r.status).toBe(200);
    const { url } = (await r.json()) as any;
    const s = stripe.sessions.at(-1);
    expect(url).toBe(s.url);
    expect(s).toMatchObject({
      mode: 'subscription',
      customer_email: 'acme@example.com',
      client_reference_id: 'acme',
      line_items: [{ price: 'price_year', quantity: '1' }],
      subscription_data: { trial_period_days: '14', metadata: { slug: 'acme' } },
      cancel_url: 'http://example.test/?resume=acme',
    });
    expect(s.success_url).toMatch(/^http:\/\/acme\.example\.test\/_hosted\/welcome\?t=[\w-]{40,}$/);
    const back = new URL(s.success_url).pathname + new URL(s.success_url).search;
    // Back from checkout before the webhook: a short wait page, and the link is not used up.
    const early = await call('acme', 'GET', back);
    expect(early.status).toBe(200);
    expect(await early.text()).toContain('Setting up your notes');
    expect(s.payment_method_types).toBeUndefined();
    expect(host.control.get('acme')!.status).toBe('pending');

    // Before checkout: nothing opens, and the page points back to checkout.
    expect((await call('acme', 'POST', '/api/login', { email: 'acme@example.com', password: 'correct horse' })).status).toBe(402);
    const wait = await call('acme', 'GET', '/');
    expect(wait.status).toBe(402);
    expect(await wait.text()).toContain('http://example.test/?resume=acme');
    expect(await (await call('acme', 'GET', '/_hosted/status')).json()).toMatchObject({ status: 'pending', access: 'none' });

    // Coming back to finish: a new checkout for the same sign-up.
    const again: any = await (await call('', 'POST', '/api/hosted/checkout', { slug: 'acme' })).json();
    expect(again.url).toBe(stripe.sessions.at(-1).url);
    expect(stripe.sessions.at(-1).line_items[0].price).toBe('price_month');
    expect((await call('', 'POST', '/api/hosted/checkout', { slug: 'nobody' })).status).toBe(404);

    // A forged webhook is refused.
    stripe.addSub('sub_acme', 'acme');
    const real = stripe.event('checkout.session.completed', { id: 'cs_1', object: 'checkout.session', mode: 'subscription', client_reference_id: 'acme', subscription: 'sub_acme', metadata: { slug: 'acme' } }, { id: 'evt_done' });
    const forged = stripe.event('checkout.session.completed', JSON.parse(real.payload).data.object, { secret: 'whsec_wrong' });
    expect((await hook(call, forged)).status).toBe(400);
    expect(host.control.get('acme')!.status).toBe('pending');

    expect((await hook(call, real)).status).toBe(200);
    expect(host.control.get('acme')).toMatchObject({ status: 'trialing', stripe_customer: 'cus_sub_acme', stripe_subscription: 'sub_acme' });
    // Stripe can send the same event twice.
    expect(await (await hook(call, real)).json()).toMatchObject({ duplicate: true });

    // Now the checkout's return link signs them straight in.
    const inNow = cookieOf(await call('acme', 'GET', back));
    expect((await call('acme', 'GET', '/api/tree', undefined, inNow)).status).toBe(200);

    const a = await login('acme');
    expect((await call('acme', 'POST', '/api/pages', { title: 'Paid notes' }, a)).status).toBe(201);
    expect(await (await call('', 'POST', '/api/hosted/checkout', { slug: 'acme' })).json()).toEqual({ url: 'http://acme.example.test' });
  });

  it('when a plan ends, notes stay readable and exportable but not editable; a late old event changes nothing', async () => {
    const { host, call, signup, login } = make({ stripe: stripe.options });
    await signup('acme');
    stripe.addSub('sub_end', 'acme');
    const t0 = Math.floor(Date.now() / 1000);
    await hook(call, stripe.event('checkout.session.completed', { object: 'checkout.session', mode: 'subscription', client_reference_id: 'acme', subscription: 'sub_end' }, { created: t0 }));
    const a = await login('acme');
    const p: any = await (await call('acme', 'POST', '/api/pages', { title: 'Keep me' }, a)).json();

    const sub = stripe.subs.get('sub_end')!;
    await hook(call, stripe.event('customer.subscription.deleted', { ...sub, status: 'canceled' }, { created: t0 + 10 }));
    expect(host.control.get('acme')!.status).toBe('canceled');
    expect((await call('acme', 'GET', `/api/pages/${p.id}`, undefined, a)).status).toBe(200);
    const exp = await call('acme', 'GET', '/api/export', undefined, a);
    expect(exp.status).toBe(200);
    expect((await exp.arrayBuffer()).byteLength).toBeGreaterThan(100);
    const blocked = await call('acme', 'PATCH', `/api/pages/${p.id}`, { title: 'Changed' }, a);
    expect(blocked.status).toBe(402);
    expect(((await blocked.json()) as any).error).toContain('Nothing was deleted');
    // Signing in still works so people can get their notes out.
    await login('acme');

    // An "active" update that was sent before the cancel but arrives after it is ignored.
    await hook(call, stripe.event('customer.subscription.updated', { ...sub, status: 'active' }, { created: t0 + 5 }));
    expect(host.control.get('acme')!.status).toBe('canceled');

    // Restarting the plan (a new subscription) opens writing again; the old one's events can't undo it.
    stripe.addSub('sub_new', 'acme', 'active');
    await hook(call, stripe.event('customer.subscription.created', stripe.subs.get('sub_new'), { created: t0 + 20 }));
    expect(host.control.get('acme')).toMatchObject({ status: 'active', stripe_subscription: 'sub_new' });
    await hook(call, stripe.event('customer.subscription.updated', { ...sub, status: 'canceled' }, { created: t0 + 30 }));
    expect(host.control.get('acme')!.status).toBe('active');
    expect((await call('acme', 'PATCH', `/api/pages/${p.id}`, { title: 'Changed' }, a)).status).toBe(200);
  });

  it('the account owner can open the Stripe billing page; nobody else can', async () => {
    const { host, call, signup, login } = make({ stripe: stripe.options });
    await signup('acme');
    stripe.addSub('sub_bill', 'acme');
    await hook(call, stripe.event('checkout.session.completed', { object: 'checkout.session', mode: 'subscription', client_reference_id: 'acme', subscription: 'sub_bill' }));
    expect((await call('acme', 'GET', '/_hosted/billing')).status).toBe(403);
    const a = await login('acme');
    const r = await call('acme', 'GET', '/_hosted/billing', undefined, a);
    expect(r.status).toBe(303);
    expect(r.headers.get('location')).toBe(stripe.portals.at(-1).url);
    expect(stripe.portals.at(-1)).toMatchObject({ customer: 'cus_sub_bill', return_url: 'http://acme.example.test' });
    expect(await (await call('acme', 'GET', '/_hosted/status', undefined, a)).json()).toMatchObject({ status: 'trialing', access: 'full', billing: true });
    expect(await (await call('acme', 'GET', '/_hosted/status')).json()).toEqual({ signedIn: false });

    // A teammate (not an admin) can't.
    const t = await host.tenant('acme');
    const { hashPassword } = await import('../src/server/auth');
    const u = t.t.access.createUser({ name: 'Sam', email: 'sam@example.com', passwordHash: hashPassword('teammate pw') });
    t.t.access.addMember('default', u.id, 'member');
    const s = await login('acme', 'sam@example.com', 'teammate pw');
    expect((await call('acme', 'GET', '/_hosted/billing', undefined, s)).status).toBe(403);
  });

  it('seat count in Stripe follows the people in the notes (guests are free)', async () => {
    const { host, call, signup } = make({ stripe: stripe.options });
    await signup('acme');
    stripe.addSub('sub_seats', 'acme');
    await hook(call, stripe.event('checkout.session.completed', { object: 'checkout.session', mode: 'subscription', client_reference_id: 'acme', subscription: 'sub_seats' }));
    expect(await host.syncSeats()).toEqual([{ slug: 'acme', seats: 1, changed: false }]);

    const t = await host.tenant('acme');
    const { hashPassword } = await import('../src/server/auth');
    const sam = t.t.access.createUser({ name: 'Sam', email: 'sam@example.com', passwordHash: hashPassword('teammate pw') });
    t.t.access.addMember('default', sam.id, 'member');
    const guest = t.t.access.createUser({ name: 'Gil', email: 'gil@example.com', passwordHash: hashPassword('guest pw 123') });
    t.t.access.addMember('default', guest.id, 'guest');
    await host.closeTenant('acme');

    expect(await host.syncSeats()).toEqual([{ slug: 'acme', seats: 2, changed: true }]);
    expect(stripe.subs.get('sub_seats')!.items.data[0].quantity).toBe(2);
    expect(stripe.updates.at(-1)).toMatchObject({ proration_behavior: 'create_prorations' });
    expect(host.isOpen('acme')).toBe(false); // it was closed before, so it's closed again
  });
});

describe('after a plan ends, and what strangers see (found by qa/hosted.ts)', () => {
  let stripe: Awaited<ReturnType<typeof fakeStripe>>;
  beforeAll(async () => {
    stripe = await fakeStripe();
  });
  afterAll(async () => {
    await stripe.close();
  });
  const ended = async () => {
    const m = make({ stripe: stripe.options });
    await m.signup('acme');
    stripe.addSub('sub_ro', 'acme');
    const ev = (type: string, obj: unknown) => stripe.event(type, obj);
    const hook = (e: { payload: string; header: string }) => m.call('', 'POST', '/stripe/webhook', e.payload, undefined, { 'stripe-signature': e.header });
    await hook(ev('checkout.session.completed', { object: 'checkout.session', mode: 'subscription', client_reference_id: 'acme', subscription: 'sub_ro' }));
    const a = await m.login('acme');
    const p: any = await (await m.call('acme', 'POST', '/api/pages', { title: 'Plan notes', content: [] }, a)).json();
    const token: string = ((await (await m.call('acme', 'POST', '/api/tokens', { name: 'connector', scopes: ['read', 'write'] }, a)).json()) as any).token;
    await hook(ev('customer.subscription.deleted', { ...stripe.subs.get('sub_ro')!, status: 'canceled' }));
    expect(m.host.control.get('acme')!.status).toBe('canceled');
    return { ...m, a, p, token };
  };

  it('a lapsed customer can still reset a forgotten password', async () => {
    const { call } = await ended();
    const r = await call('acme', 'POST', '/api/password/forgot', { email: 'acme@example.com' });
    expect(r.status).not.toBe(402);
    expect((await call('acme', 'POST', '/api/password/reset/not-a-real-token', { password: 'new password 123' })).status).not.toBe(402);
    // Other changes stay refused.
    expect((await call('acme', 'POST', '/api/pages', { title: 'x' })).status).toBe(402);
  });

  it('a lapsed customer’s Claude/ChatGPT connector can still read, but can’t change anything', async () => {
    const { call, a, p, token } = await ended();
    const mcp = (name: string, args: unknown) =>
      call('acme', 'POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, undefined, { authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream' });
    const read = await mcp('search', { query: 'Plan notes' });
    expect(read.status).toBe(200);
    expect(await read.text()).toContain(p.id);
    const write: any = await (await mcp('create_page', { title: 'Written while lapsed', markdown: 'x' })).json();
    expect(write.result.isError).toBe(true);
    expect(write.result.content[0].text).toContain('Nothing was deleted');
    const tree = await (await call('acme', 'GET', '/api/tree', undefined, a)).text();
    expect(tree).not.toContain('Written while lapsed');
    // The REST API's changes are still refused at the door.
    expect((await call('acme', 'POST', '/api/v1/pages', { title: 'x' }, undefined, { authorization: `Bearer ${token}` })).status).toBe(402);
  });

  it('strangers can’t see whether a customer’s plan ended', async () => {
    const { call, a } = await ended();
    expect(await (await call('acme', 'GET', '/_hosted/status')).json()).toEqual({ signedIn: false });
    expect(await (await call('acme', 'GET', '/_hosted/status', undefined, a)).json()).toMatchObject({ status: 'canceled', access: 'read' });
  });
});

describe('included AI on the hosted plan', () => {
  let stripe: Awaited<ReturnType<typeof fakeStripe>>;
  let claude: ReturnType<typeof fakeAnthropic>;
  let port = 0;
  beforeAll(async () => {
    stripe = await fakeStripe();
    const probe = http.createServer();
    await new Promise<void>((ok) => probe.listen(0, '127.0.0.1', () => ok()));
    port = (probe.address() as AddressInfo).port;
    await new Promise((ok) => probe.close(ok));
    claude = fakeAnthropic(port);
    await claude.listen();
    process.env.OYN_AI_MANAGED = '1';
    process.env.OYN_ANTHROPIC_API_KEY = 'sk-ant-api03-host-key-0000000000000000hhhh';
  });
  afterAll(async () => {
    delete process.env.OYN_AI_MANAGED;
    delete process.env.OYN_ANTHROPIC_API_KEY;
    await new Promise((ok) => claude.server.close(ok));
    await stripe.close();
  });

  it('is for members: a free guest can’t spend it, but can bring their own key', async () => {
    const { call, signup, login } = make({ stripe: stripe.options, appOptions: { anthropicBaseUrl: `http://127.0.0.1:${port}` } as never });
    await signup('acme');
    stripe.addSub('sub_ai_g', 'acme');
    const e = stripe.event('checkout.session.completed', { object: 'checkout.session', mode: 'subscription', client_reference_id: 'acme', subscription: 'sub_ai_g' });
    await call('', 'POST', '/stripe/webhook', e.payload, undefined, { 'stripe-signature': e.header });
    const a = await login('acme');
    const p: any = await (await call('acme', 'POST', '/api/pages', { title: 'Shared with a guest', content: [] }, a)).json();

    // Control: the owner (a paying seat) uses the included AI.
    const before = claude.seen.length;
    const own = await call('acme', 'POST', '/api/ai/ask', { question: 'summarize', pageId: p.id }, a);
    expect(own.status).toBe(200);
    await own.text(); // the answer streams
    expect(claude.seen.length).toBeGreaterThan(before);

    const inv: any = await (await call('acme', 'POST', `/api/pages/${p.id}/sharing/invite`, { email: 'gus@example.com', role: 'view' }, a)).json();
    const g = cookieOf(await call('acme', 'POST', `/api/invites/${inv.invite.token}/accept`, { name: 'Gus', email: 'gus@example.com', password: 'guest password 1' }));
    expect(g).not.toBe('');
    const n = claude.seen.length;
    const refused = await call('acme', 'POST', '/api/ai/ask', { question: 'summarize', pageId: p.id }, g);
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as any).error).toContain('your own Claude API key');
    expect(claude.seen.length).toBe(n);

    // With their own key, the guest's requests go to Claude on that key.
    expect((await call('acme', 'PUT', '/api/ai/my-key', { apiKey: 'sk-ant-api03-guest-key-00000000000000000gggg' }, g)).status).toBe(200);
    const mine = await call('acme', 'POST', '/api/ai/ask', { question: 'summarize', pageId: p.id }, g);
    expect(mine.status).toBe(200);
    await mine.text();
    expect(claude.seen.at(-1)!.key).toBe('sk-ant-api03-guest-key-00000000000000000gggg');
  });
});

describe('extra AI credit (Stripe stand-in, test keys)', () => {
  let stripe: Awaited<ReturnType<typeof fakeStripe>>;
  beforeAll(async () => {
    stripe = await fakeStripe();
    process.env.OYN_AI_MONTHLY_LIMIT_USD = '2';
  });
  afterAll(async () => {
    delete process.env.OYN_AI_MONTHLY_LIMIT_USD;
    await stripe.close();
  });

  it('a person buys a top-up; once Stripe says it’s paid, their credit goes up once', async () => {
    const { host, call, signup, login } = make({ stripe: { ...stripe.options, priceAiTopup: 'price_topup' } });
    await signup('acme');
    stripe.addSub('sub_ai', 'acme');
    await call('', 'POST', '/stripe/webhook', ...((e) => [e.payload, undefined, { 'stripe-signature': e.header }] as const)(stripe.event('checkout.session.completed', { object: 'checkout.session', mode: 'subscription', client_reference_id: 'acme', subscription: 'sub_ai' })));
    const a = await login('acme');
    const settings: any = await (await call('acme', 'GET', '/api/ai/settings', undefined, a)).json();
    expect(settings.topup).toEqual({ price: '$5', addsUsd: 4 });
    expect((await call('acme', 'POST', '/api/ai/topup')).status).toBe(401);

    const r: any = await (await call('acme', 'POST', '/api/ai/topup', undefined, a)).json();
    const s = stripe.sessions.at(-1);
    expect(r.url).toBe(s.url);
    expect(s).toMatchObject({ mode: 'payment', customer: 'cus_sub_ai', line_items: [{ price: 'price_topup', quantity: '1' }], metadata: { slug: 'acme', user: 'owner', kind: 'ai_topup' }, success_url: 'http://acme.example.test/?ai-credit=added' });
    expect(s.payment_method_types).toBeUndefined();

    const send = (type: string, obj: object) => {
      const e = stripe.event(type, { id: 'cs_topup_1', object: 'checkout.session', mode: 'payment', client_reference_id: 'acme', metadata: { slug: 'acme', user: 'owner', kind: 'ai_topup' }, ...obj });
      return call('', 'POST', '/stripe/webhook', e.payload, undefined, { 'stripe-signature': e.header });
    };
    const credit = async () => ((await (await call('acme', 'GET', '/api/ai/settings', undefined, a)).json()) as any).usage.creditUsd;
    expect((await send('checkout.session.completed', { payment_status: 'unpaid' })).status).toBe(200); // bank payment still pending
    expect(await credit()).toBe(0);
    expect((await send('checkout.session.async_payment_succeeded', { payment_status: 'paid' })).status).toBe(200);
    expect(await credit()).toBe(4);
    await send('checkout.session.completed', { payment_status: 'paid' }); // same payment, reported again
    expect(await credit()).toBe(4);

    // It works on a closed customer too (the webhook opens their notes to add it).
    await host.closeTenant('acme');
    const e = stripe.event('checkout.session.completed', { id: 'cs_topup_2', object: 'checkout.session', mode: 'payment', payment_status: 'paid', client_reference_id: 'acme', metadata: { slug: 'acme', user: 'owner', kind: 'ai_topup' } });
    expect((await call('', 'POST', '/stripe/webhook', e.payload, undefined, { 'stripe-signature': e.header })).status).toBe(200);
    expect(await credit()).toBe(8);
  });

  it('isn’t offered when no top-up price is set', async () => {
    const { call, signup, login } = make({ stripe: stripe.options });
    await signup('acme');
    stripe.addSub('sub_np', 'acme');
    const e = stripe.event('checkout.session.completed', { object: 'checkout.session', mode: 'subscription', client_reference_id: 'acme', subscription: 'sub_np' });
    await call('', 'POST', '/stripe/webhook', e.payload, undefined, { 'stripe-signature': e.header });
    const a = await login('acme');
    expect(((await (await call('acme', 'GET', '/api/ai/settings', undefined, a)).json()) as any).topup).toBeNull();
    expect((await call('acme', 'POST', '/api/ai/topup', undefined, a)).status).toBe(404);
  });
});

describe('live editing through the hosted server', () => {
  it('routes the WebSocket to the right customer, and refuses ended plans', async () => {
    const { host, signup, login } = make({ freeSignups: true });
    await signup('acme');
    await signup('globex');
    const a = await login('acme');
    host.control.setStatus('globex', 'canceled');
    const { serve } = await import('@hono/node-server');
    const server = serve({ fetch: host.fetch, port: 0, hostname: '127.0.0.1' }) as unknown as http.Server;
    server.on('upgrade', host.upgrade);
    await new Promise((r) => server.once('listening', r).listening && r(null));
    const port = (server.address() as AddressInfo).port;
    const open = (sub: string, cookie?: string) =>
      new Promise<number>((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/collab?client=t`, { headers: { host: `${sub}.${DOMAIN}`, ...(cookie ? { cookie: `oyn_s=${cookie}` } : {}) } });
        ws.on('open', () => {
          ws.close();
          resolve(101);
        });
        ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
        ws.on('error', () => resolve(-1));
      });
    try {
      expect(await open('acme', a)).toBe(101);
      expect(await open('acme')).toBe(401);
      expect(await open('globex', a)).toBe(402);
      expect(await open('nobody', a)).toBe(404);
    } finally {
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r));
    }
  });
});

describe('off-site backups (stand-in S3 bucket)', () => {
  let s3: Awaited<ReturnType<typeof fakeS3>>;
  beforeAll(async () => {
    s3 = await fakeS3({ pageSize: 2 }); // small pages so listing has to follow continuation tokens
  });
  afterAll(async () => {
    await s3.close();
  });

  it('backs up every customer, sends each file once, and a restore drill gets everything back', async () => {
    const { host, call, signup, login } = make({ freeSignups: true });
    await signup('acme');
    await signup('globex');
    const a = await login('acme');
    for (const title of ['One', 'Two', 'Three']) expect((await call('acme', 'POST', '/api/pages', { title }, a)).status).toBe(201);
    const fd = new FormData();
    fd.set('file', new File([Buffer.from('a picture, honestly')], 'pic.png', { type: 'image/png' }));
    const up = await host.fetch(new Request(`http://acme.${DOMAIN}/api/files`, { method: 'POST', body: fd, headers: { cookie: `oyn_s=${a}` } }));
    expect(up.status).toBe(200);
    const bucket = new Bucket(s3.options);

    const day1 = Date.UTC(2026, 11, 16, 7);
    const first = await backupAll(bucket, host.control, host.folderOf, { now: day1 });
    expect(first.map((x) => [x.slug, x.ok])).toEqual([['acme', true], ['globex', true]]);
    const acme1 = first.find((x) => x.slug === 'acme')!;
    expect(acme1.dbKey).toBe('tenants/acme/db/2026-12-16.db.gz');
    expect(acme1.uploaded).toBe(2); // database + the file
    expect([...s3.objects.keys()].filter((k) => k.startsWith('tenants/acme/files/'))).toHaveLength(1);

    // Next night: only the database goes up again.
    const second = await backupAll(bucket, host.control, host.folderOf, { now: day1 + 86400_000 });
    expect(second.find((x) => x.slug === 'acme')!.uploaded).toBe(1);

    // Restore drill into a new folder.
    const into = path.join(tmp(), 'restored');
    const check = await restoreTenant(bucket, 'acme', into, { liveFolder: host.folderOf('acme'), restoreFiles: true });
    expect(check).toMatchObject({ ok: true, integrity: 'ok', dbKey: 'tenants/acme/db/2026-12-17.db.gz', files: 1, missingFiles: [] });
    expect(check.pages).toBe(check.livePages);
    expect(check.pages).toBeGreaterThanOrEqual(3);
    expect(fs.readdirSync(path.join(into, 'files'))).toHaveLength(1);
    // The restored folder is a working Own Your Notes data folder.
    const { createApp } = await import('../src/server/app');
    const restored = createApp({ dataDir: into });
    try {
      const titles = restored.store.tree().map((n: any) => n.title);
      expect(titles).toEqual(expect.arrayContaining(['One', 'Two', 'Three']));
    } finally {
      await restored.close();
    }

    // A drill notices a missing file, and refuses to restore over a folder that has things in it.
    s3.objects.delete([...s3.objects.keys()].find((k) => k.startsWith('tenants/acme/files/'))!);
    const broken = await restoreTenant(bucket, 'acme', path.join(tmp(), 'r2'));
    expect(broken.ok).toBe(false);
    expect(broken.missingFiles).toHaveLength(1);
    expect((await restoreTenant(bucket, 'acme', into)).error).toMatch(/isn't empty/);
    expect((await restoreTenant(bucket, 'nobody', path.join(tmp(), 'r3'))).error).toMatch(/No backups/);
  });

  it('keeps 30 days of copies plus the first of each month', async () => {
    s3.objects.clear();
    const { host, signup } = make({ freeSignups: true });
    await signup('acme');
    const bucket = new Bucket(s3.options);
    const start = Date.UTC(2026, 8, 1, 7); // Sep 1
    let last;
    for (let d = 0; d < 80; d += 3) last = await backupAll(bucket, host.control, host.folderOf, { now: start + d * 86400_000 });
    const days = [...s3.objects.keys()].filter((k) => k.startsWith('tenants/acme/db/')).map((k) => path.basename(k, '.db.gz')).sort();
    const lastDay = days.at(-1)!;
    expect(lastDay).toBe('2026-11-18');
    // Firsts of each month seen: Sep 1, Oct 1, Nov 3 (every 3 days from Sep 1).
    expect(days).toEqual(expect.arrayContaining(['2026-09-01', '2026-10-01', '2026-11-03']));
    const cutoff = '2026-10-19';
    expect(days.filter((d) => d < cutoff && !['2026-09-01', '2026-10-01'].includes(d))).toEqual([]);
    expect(last![0].pruned).toBeGreaterThanOrEqual(0);
  });

  it('a failing bucket is reported per customer, not thrown', async () => {
    const { host, signup } = make({ freeSignups: true });
    await signup('acme');
    const bucket = new Bucket({ ...s3.options, bucket: 'wrong-bucket' });
    const r = await backupAll(bucket, host.control, host.folderOf);
    expect(r[0].ok).toBe(false);
    expect(r[0].error).toMatch(/404/);
    const runs = host.control.db.prepare('SELECT ok, error FROM backup_runs WHERE slug = ?').all('acme') as any[];
    expect(runs.at(-1).ok).toBe(0);
  });
});
