// Hosted service (many customers on one server): one customer never sees another's notes through the
// app, the API, MCP, live editing, AI, exports or backups; billing changes never delete anything and
// a lapsed customer can still sign in and get everything out; a backup restores one customer completely.
// Uses stand-ins for Stripe, S3 and Claude (no accounts, no money). Run with: npx tsx qa/hosted.ts
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { gunzipSync } from 'node:zlib';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { serve } from '@hono/node-server';
import { createHost } from '../src/server/hosted/host.js';
import { Bucket, backupAll, restoreTenant } from '../src/server/hosted/backup.js';
import { createApp } from '../src/server/app.js';
import { fakeStripe } from '../test/fake-stripe.js';
import { fakeS3 } from '../test/fake-s3.js';
import { fakeAnthropic } from '../test/fake-anthropic.js';
import { report, tmpDir, sleep, port as nextPort } from './lib.mjs';

const R = report('hosted');
const DOMAIN = 'notes.test';
const AIPORT = nextPort();
const ai = fakeAnthropic(AIPORT); await ai.listen();
process.env.OYN_AI_MANAGED = '1';
process.env.OYN_ANTHROPIC_API_KEY = 'sk-ant-api03-host-key-000000000000hhhh';
process.env.OYN_AI_MONTHLY_LIMIT_USD = '2';
const stripe = await fakeStripe();
const s3 = await fakeS3();
const dir = tmpDir('hosted');
const host = createHost({ dir, domain: DOMAIN, scheme: 'http', sweepMs: 3600_000, stripe: stripe.options, appOptions: { anthropicBaseUrl: `http://127.0.0.1:${AIPORT}` } as never });
const server = serve({ fetch: host.fetch, port: 0, hostname: '127.0.0.1' }) as unknown as http.Server;
server.on('upgrade', host.upgrade);
await new Promise((r) => (server.listening ? r(null) : server.once('listening', r)));
const PORT = (server.address() as AddressInfo).port;

type Res = { s: number; text: string; headers: Headers };
/** A request to <sub>.notes.test (or the sign-up site for sub ''). */
async function call(sub: string, method: string, p: string, body?: unknown, headers: Record<string, string> = {}): Promise<Res> {
  const r = await host.fetch(new Request(`http://${sub ? sub + '.' : ''}${DOMAIN}${p}`, {
    method, redirect: 'manual',
    body: body === undefined ? undefined : body instanceof FormData ? body : typeof body === 'string' ? body : JSON.stringify(body),
    headers: { ...(body !== undefined && !(body instanceof FormData) ? { 'content-type': 'application/json' } : {}), ...headers },
  }));
  return { s: r.status, text: Buffer.from(await r.arrayBuffer()).toString('latin1'), headers: r.headers };
}
const cookieOf = (r: Res) => /oyn_s=([^;]+)/.exec(r.headers.get('set-cookie') ?? '')?.[1] ?? '';
const as = (cookie: string) => ({ cookie: `oyn_s=${cookie}` });
const hook = (type: string, object: unknown, created?: number) => {
  const ev = stripe.event(type, object, { created });
  return call('', 'POST', '/stripe/webhook', ev.payload, { 'stripe-signature': ev.header });
};
const para = (t: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t, styles: {} }] });

/** Sign up, pay (Stripe stand-in), sign in. Returns the owner's cookie. */
async function customer(slug: string) {
  const s = await call('', 'POST', '/api/hosted/signup', { slug, name: slug, email: `${slug}@example.com`, password: 'correct horse battery' });
  stripe.addSub(`sub_${slug}`, slug);
  await hook('checkout.session.completed', { object: 'checkout.session', mode: 'subscription', client_reference_id: slug, subscription: `sub_${slug}`, metadata: { slug } });
  const login = await call(slug, 'POST', '/api/login', { email: `${slug}@example.com`, password: 'correct horse battery' });
  if (s.s !== 200 || login.s !== 200) throw new Error(`sign-up for ${slug} failed: ${s.s} ${s.text} / ${login.s} ${login.text}`);
  return cookieOf(login);
}

// ---- two customers, each with a secret page, a file, an API token and a published page ----
const acme = await customer('acme'), beta = await customer('beta');
const ASECRET = 'acmequokka', BSECRET = 'betawombat';
const ap = JSON.parse((await call('acme', 'POST', '/api/pages', { title: 'Acme plan', section: 'workspace', content: [para(`acme words ${ASECRET}`)] }, as(acme))).text);
const bp = JSON.parse((await call('beta', 'POST', '/api/pages', { title: 'Beta plan', section: 'workspace', content: [para(`beta words ${BSECRET}`)] }, as(beta))).text);
const fd = new FormData(); fd.set('file', new File([`${ASECRET} attachment`], 'a.txt', { type: 'text/plain' })); fd.set('pageId', ap.id);
const afile = JSON.parse((await call('acme', 'POST', '/api/files', fd, as(acme))).text);
const atoken = JSON.parse((await call('acme', 'POST', '/api/tokens', { name: 'qa', scopes: ['read', 'write'] }, as(acme))).text).token;
const btoken = JSON.parse((await call('beta', 'POST', '/api/tokens', { name: 'qa', scopes: ['read', 'write'] }, as(beta))).text).token;
await call('acme', 'POST', `/api/pages/${ap.id}/publish`, {}, as(acme));
const aslug = JSON.parse((await call('acme', 'GET', `/api/pages/${ap.id}/publish`, undefined, as(acme))).text).slug;
R.ok('two customers signed up, paid (stand-in) and wrote notes (control)', !!ap.id && !!bp.id && !!afile.url && !!atoken && !!aslug);

// ---- isolation ----
const leaks = (r: Res) => r.text.includes(ASECRET) || r.text.includes('Acme plan');
const bad: string[] = [];
// refuse = true: the request must not succeed at all. Otherwise it may answer, but never with acme's words.
for (const [label, m, p, h, refuse] of [
  ['acme’s sign-in cookie on beta: page list', 'GET', '/api/tree', as(acme), true],
  ['acme’s cookie on beta: acme’s page id', 'GET', `/api/pages/${ap.id}`, as(acme), true],
  ['beta’s cookie: acme’s page id on beta', 'GET', `/api/pages/${ap.id}`, as(beta), true],
  ['beta’s cookie: acme’s file on beta', 'GET', afile.url, as(beta), true],
  ['beta’s cookie: search beta for acme’s words', 'GET', `/api/search?q=${ASECRET}`, as(beta), false],
  ['acme’s API token on beta', 'GET', `/api/v1/search?q=${ASECRET}`, { authorization: `Bearer ${atoken}` }, true],
  ['acme’s API token on beta: page', 'GET', `/api/v1/pages/${ap.id}`, { authorization: `Bearer ${atoken}` }, true],
  ['acme’s public page through beta’s address', 'GET', `/pub/${aslug}`, {}, true],
  ['beta’s export', 'GET', '/api/export', as(beta), false],
] as [string, string, string, Record<string, string>, boolean][]) {
  const r = await call('beta', m, p, undefined, h);
  if (leaks(r) || (refuse && r.s === 200)) bad.push(`${label}: HTTP ${r.s}${leaks(r) ? ', leaked' : ''}`);
}
const mcp = await call('beta', 'POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search', arguments: { query: ASECRET } } }, { authorization: `Bearer ${atoken}`, accept: 'application/json, text/event-stream' });
if (mcp.s === 200 || leaks(mcp)) bad.push(`acme’s token on beta’s MCP: HTTP ${mcp.s}`);
for (const h of [`acme.${DOMAIN}.evil.test`, `ACME.${DOMAIN}`, `x.acme.${DOMAIN}`, `acme.${DOMAIN}:443`]) {
  const r = await host.fetch(new Request(`http://${h}/api/tree`, { headers: as(beta) }));
  if ((await r.text()).includes('Acme plan')) bad.push(`Host ${h} with beta’s cookie reached acme`);
}
R.ok('one customer can’t reach another’s notes, files, search, API, MCP, public pages or export (14 ways)', bad.length === 0, bad.join('; '));
R.ok('control: each customer still sees their own', (await call('acme', 'GET', `/api/pages/${ap.id}`, undefined, as(acme))).text.includes(ASECRET) && (await call('acme', 'GET', `/pub/${aslug}`)).text.includes(ASECRET));

{ // Live editing: beta's cookie on beta's socket asking for acme's page id gets nothing; acme's cookie on beta's socket is refused.
  const ws = (sub: string, cookie: string) => class extends WebSocket { constructor(u: string, p?: string | string[]) { super(u, p, { headers: { host: `${sub}.${DOMAIN}`, cookie: `oyn_s=${cookie}` } }); } };
  const url = `ws://127.0.0.1:${PORT}/collab?client=qa`;
  const own = new Y.Doc(), cross = new Y.Doc(), stolen = new Y.Doc();
  const p1 = new HocuspocusProvider({ url, name: ap.id, document: own, WebSocketPolyfill: ws('acme', acme) });
  const p2 = new HocuspocusProvider({ url, name: ap.id, document: cross, WebSocketPolyfill: ws('beta', beta) });
  const p3 = new HocuspocusProvider({ url, name: bp.id, document: stolen, WebSocketPolyfill: ws('beta', acme) });
  await sleep(3000);
  const txt = (d: Y.Doc) => d.getXmlFragment('document-store').toString();
  R.ok('live editing: control, acme’s editor gets acme’s page', txt(own).includes(ASECRET));
  R.ok('live editing: beta’s socket never serves acme’s page, and acme’s cookie can’t open beta’s', !txt(cross).includes(ASECRET) && !txt(stolen).includes(BSECRET));
  for (const p of [p1, p2, p3]) p.destroy();
}
{ // AI on the host's key: beta's questions never carry acme's notes.
  const before = ai.seen.length;
  await call('beta', 'POST', '/api/ai/ask', { question: `search for ${ASECRET}` }, as(beta));
  await call('beta', 'POST', '/api/ai/ask', { question: 'what is on this page?', pageId: ap.id }, as(beta));
  await call('beta', 'POST', '/api/ai/ask', { question: 'summarize my plan', pageId: bp.id }, as(beta));
  const sent = JSON.stringify(ai.seen.slice(before).map((x) => x.body.messages));
  R.ok('AI: beta’s questions reach Claude (control) but never with acme’s notes', sent.includes(BSECRET) && !sent.includes('acme words'), `${ai.seen.length - before} requests`);
}
{ // Free guests must not get the host's AI allowance (a 1-seat customer could invite unlimited guests).
  const inv = JSON.parse((await call('acme', 'POST', `/api/pages/${ap.id}/sharing/invite`, { email: 'guest@example.com', role: 'view' }, as(acme))).text);
  const g = await call('acme', 'POST', `/api/invites/${inv.invite.token}/accept`, { name: 'Gus', email: 'guest@example.com', password: 'guest password 1' });
  const before = ai.seen.length;
  const r = await call('acme', 'POST', '/api/ai/ask', { question: 'summarize', pageId: ap.id }, as(cookieOf(g)));
  R.ok('a free guest can’t spend the host’s AI allowance (they can add their own key)', ai.seen.length === before, `HTTP ${r.s}, ${ai.seen.length - before} requests to Claude`);
}

// ---- billing: lapse, read-only, never deleted ----
const sub = stripe.subs.get('sub_beta')!;
await hook('customer.subscription.deleted', { ...sub, status: 'canceled' });
R.ok('a canceled plan turns read-only', host.control.get('beta')!.status === 'canceled');
const ro = {
  read: (await call('beta', 'GET', `/api/pages/${bp.id}`, undefined, as(beta))).text.includes(BSECRET),
  search: (await call('beta', 'GET', `/api/search?q=${BSECRET}`, undefined, as(beta))).text.includes(bp.id),
  export: (await call('beta', 'GET', '/api/export', undefined, as(beta))).s === 200,
  login: (await call('beta', 'POST', '/api/login', { email: 'beta@example.com', password: 'correct horse battery' })).s === 200,
  write: (await call('beta', 'PATCH', `/api/pages/${bp.id}`, { title: 'x' }, as(beta))).s === 402,
};
R.ok('read-only: read, search, export and sign in work; changes are refused', Object.values(ro).every(Boolean), JSON.stringify(ro));
const forgot = await call('beta', 'POST', '/api/password/forgot', { email: 'beta@example.com' });
R.ok('read-only: “forgot password” still works, so nobody is locked out of their own notes', forgot.s < 400, `HTTP ${forgot.s}`);
const mcpCall = (name: string, args: unknown) => call('beta', 'POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { authorization: `Bearer ${btoken}`, accept: 'application/json, text/event-stream' });
const mcpRead = await mcpCall('search', { query: BSECRET });
const mcpWrite = await mcpCall('create_page', { title: 'Written while read-only', markdown: 'x' });
const sneaked = (await call('beta', 'GET', '/api/search?q=Written', undefined, as(beta))).text.includes('Written while read-only');
R.ok('read-only: the Claude/ChatGPT connector can still read, but can’t change anything', mcpRead.s === 200 && mcpRead.text.includes(bp.id) && /"isError":\s*true/.test(mcpWrite.text) && !sneaked, `read HTTP ${mcpRead.s}, write ${mcpWrite.text.slice(0, 120)}`);
await host.sweep(Date.now() + 3 * 3600_000);
const s3b = new Bucket(s3.options);
const day = Date.UTC(2027, 0, 1, 7);
for (let d = 0; d < 70; d++) await backupAll(s3b, host.control, host.folderOf, { now: day + d * 86400_000 });
const betaDb = [...s3.objects.keys()].filter((k) => k.startsWith('tenants/beta/db/'));
R.ok('70 nights after canceling: folder still there, nothing deleted', fs.existsSync(path.join(host.folderOf('beta'), 'notes.db')) && (await call('beta', 'GET', `/api/pages/${bp.id}`, undefined, as(beta))).text.includes(BSECRET));
R.ok('…and the off-site backups keep 30 days plus the first of each month', betaDb.length >= 30 && betaDb.length <= 33 && betaDb.includes('tenants/beta/db/2027-01-01.db.gz') && betaDb.includes('tenants/beta/db/2027-02-01.db.gz'), `${betaDb.length} copies`);
// Old events can't reopen, newer plan reopens.
await hook('customer.subscription.updated', { ...sub, status: 'active' }, Math.floor(Date.now() / 1000) - 3600);
R.ok('a late, older “active” event doesn’t undo the cancel', host.control.get('beta')!.status === 'canceled');
stripe.addSub('sub_beta2', 'beta', 'active');
await hook('customer.subscription.created', stripe.subs.get('sub_beta2'));
R.ok('restarting the plan opens writing again, with every note still there', (await call('beta', 'PATCH', `/api/pages/${bp.id}`, { title: 'Beta plan v2' }, as(beta))).s === 200);
await hook('customer.subscription.updated', { ...stripe.subs.get('sub_beta2')!, status: 'past_due' });
R.ok('a failed card (past due) keeps everything working while Stripe retries', (await call('beta', 'PATCH', `/api/pages/${bp.id}`, { title: 'Beta plan v3' }, as(beta))).s === 200);
const st = await call('beta', 'GET', '/_hosted/status');
R.ok('strangers can’t see a customer’s billing state', !/past_due|canceled|trialing|active/.test(st.text) || st.s >= 400, st.text.slice(0, 80));

// ---- per-customer backup and restore ----
{
  const dayN = day + 80 * 86400_000;
  const run = await backupAll(s3b, host.control, host.folderOf, { now: dayN });
  const acmeDb = [...s3.objects.entries()].filter(([k]) => k.startsWith('tenants/acme/'));
  const crossed = acmeDb.some(([, v]) => { const b = Buffer.from(v as Uint8Array); let t = b.toString('latin1'); try { t += gunzipSync(b).toString('latin1'); } catch {} return t.includes(BSECRET); });
  R.ok('backups: every customer backed up, acme’s copies hold none of beta’s notes', run.every((x) => x.ok) && !crossed, run.map((x) => `${x.slug} ${x.ok}`).join(', '));
  const into = path.join(tmpDir('restore'), 'acme');
  const check = await restoreTenant(s3b, 'acme', into, { restoreFiles: true });
  const app = createApp({ dataDir: into });
  const page = app.store.get(ap.id);
  const file = fs.readdirSync(path.join(into, 'files')).length;
  await app.close();
  R.ok('restore: acme comes back complete in a new folder (pages, file) and opens as a normal install', check.ok && JSON.stringify(page.content).includes(ASECRET) && file >= 1, `integrity ${check.integrity}, files ${file}`);
  // A damaged notes.db must never be uploaded as "today's backup".
  const f = path.join(host.folderOf('acme'), 'notes.db');
  await host.closeTenant('acme');
  const size = fs.statSync(f).size;
  const fdw = fs.openSync(f, 'r+'); fs.writeSync(fdw, Buffer.alloc(4096, 0x41), 0, 4096, Math.floor(size / 2 / 4096) * 4096); fs.closeSync(fdw);
  const dmg = await backupAll(s3b, host.control, host.folderOf, { now: dayN + 86400_000 });
  const a = dmg.find((x) => x.slug === 'acme')!;
  R.ok('a damaged database is reported and not uploaded over the good copies', !a.ok && !s3.objects.has('tenants/acme/db/' + new Date(dayN + 86400_000).toISOString().slice(0, 10) + '.db.gz'), a.error ?? 'uploaded');
}
server.closeAllConnections?.();
await new Promise((r) => server.close(r));
await host.close(); await stripe.close(); await s3.close(); ai.server.close();
R.finish();
process.exit(process.exitCode ?? 0);
