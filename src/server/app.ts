// HTTP API + static web app.
import { mapConfig, type MapConfig } from '../shared/map.js';
import { Hono, type Context } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import yazl from 'yazl';
import { openDb } from './db.js';
import { Store, NotFound, BadRequest, type Column } from './store.js';
import { byteRange, Files } from './files.js';
import { Mirror, Snapshots } from './mirror.js';
import { extractNotionExport } from './import/unzip.js';
import { importNotionFolder, type ImportReport } from './import/notion.js';
import { NotionApiImporter, explain, type ApiImportProgress } from './import/notion-api.js';
import { layout, pageMarkdown, databaseCsv } from './render.js';
import { Collab } from './collab.js';
import { pageRoutes, askedWorkspace } from './routes.js';
import { Ai, aiRoutes, type AiTopup } from './ai.js';
import { teamRoutes } from './team-routes.js';
import { Access, Forbidden, atLeast } from './access.js';
import { Comments, inboxEvents } from './comments.js';
import { Throttle } from './throttle.js';
import { createMailer } from './mail.js';
import { Oidc, type OidcConfig } from './oidc.js';
import { PasswordResets, RESET_HOURS, Sessions, hashPassword, verifyPassword, checkPassword, cookieValue, SESSION_COOKIE, SESSION_DAYS } from './auth.js';
import { PublicPages, PUB_CSS, pubHeaders, esc, notFoundPage } from './publish-html.js';
import { checkDomain, verifyName, verifyValue, type Published } from './publish.js';
import dns from 'node:dns';
import { Tokens, parseScopes } from './api/tokens.js';
import { apiV1 } from './api/v1.js';
import { mcpRoutes } from './api/mcp.js';
import { oauthRoutes } from './api/oauth.js';
import { linkPreview, PreviewError } from './linkpreview.js';
import { Automations, automationRoutes } from './automations.js';
import { Forms, formRoutes, FORM_CSS } from './forms.js';

export type AppOptions = {
  dataDir: string;
  webDir?: string;
  password?: string;
  mirrorDelayMs?: number;
  snapshotEveryMs?: number;
  collabDebounceMs?: number;
  /**
   * The address people and apps use to reach this server from outside, e.g. https://notes.example.com.
   * Needed for Claude / ChatGPT sign-in (OAuth). Without it the address is taken from each request.
   */
  publicUrl?: string;
  /** Optional SMTP server for email (resets, invites, notices), e.g. smtps://user:pass@smtp.example.com:465 */
  smtpUrl?: string;
  /** Optional Resend API key; used instead of SMTP when both are set. */
  resendKey?: string;
  /** Tests only: a stand-in for api.resend.com. */
  resendUrl?: string;
  /** Postal address for the email footer (OYN_MAIL_ADDRESS). */
  mailAddress?: string;
  /** How often to look for repeating templates that are due (default one minute). */
  repeatEveryMs?: number;
  /** tests only: let link previews reach a server on this machine */
  linkPreviewPrivate?: boolean;
  /** let automation webhooks reach private addresses (LAN tools like n8n); default from OYN_ALLOW_PRIVATE_WEBHOOKS=1 */
  webhookPrivate?: boolean;
  /** how long edits are gathered before automations check them (ms, default 3000) */
  automationGatherMs?: number;
  /** map view tiles; default from OYN_MAP_TILES / OYN_MAP_ATTRIBUTION, else OpenStreetMap */
  map?: MapConfig;
  mailFrom?: string;
  /** Optional sign-in with Google or another OpenID Connect provider. Needs publicUrl. */
  oidc?: OidcConfig;
  /** Tests only: how the server reaches the sign-in provider. */
  oidcFetch?: typeof fetch;
  /** Tests only: talk to a stand-in for api.notion.com. */
  /** Tests only: a stand-in for api.anthropic.com. */
  anthropicBaseUrl?: string;
  notionApi?: { fetch?: typeof fetch; baseUrl?: string; retryDelayMs?: number };
  /** Hosted plan: extra AI use people can buy once their monthly allowance runs out. */
  aiTopup?: AiTopup;
  /** Hosted: returns why changes are paused (plan ended), else null. Connectors can still read. */
  readOnly?: () => string | null;
  /**
   * Custom domains for published pages. Self-hosted: a domain answers as soon as the server admin
   * connects it (they control the server and the DNS). Hosted: the customer proves the domain with a
   * DNS TXT record first, and the host keeps one list across customers.
   */
  customDomains?: {
    requireDns?: boolean;
    /** Throws a BadRequest if this domain can't be used here (hosted: the service's own, or another customer's). */
    check?: (domain: string) => void;
    /** The DNS check passed: reserve the domain for this customer (throws if someone else has it). */
    claim?: (domain: string) => void;
    release?: (domain: string) => void;
  };
  /** Tests only: how TXT records are looked up. */
  resolveTxt?: (name: string) => Promise<string[][]>;
};

export function createApp(opts: AppOptions) {
  const map = opts.map ?? mapConfig(process.env.OYN_MAP_TILES, process.env.OYN_MAP_ATTRIBUTION);
  const db = openDb(opts.dataDir);
  const store = new Store(db);
  const files = new Files(db, opts.dataDir);
  const mirror = new Mirror(store, files, opts.dataDir, opts.mirrorDelayMs ?? 1500);
  const snapshots = new Snapshots(store, opts.dataDir, 14, opts.snapshotEveryMs ?? 24 * 3600 * 1000);
  // Attachment bytes go once no file record needs them, live or in a kept snapshot.
  const sweepFiles = () => files.sweep(snapshots.list().map((f) => path.join(snapshots.dir, f.name)));
  snapshots.onTaken = sweepFiles;
  store.on('trashEmptied', () => {
    try {
      sweepFiles();
    } catch (e) {
      console.error('[files] sweep failed:', e);
    }
  });
  const importsDir = path.join(opts.dataDir, 'imports');
  fs.mkdirSync(importsDir, { recursive: true });

  // Signing key for login cookies, created once per data folder.
  const keyFile = path.join(opts.dataDir, 'secret.key');
  if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, randomUUID() + randomUUID(), { mode: 0o600 });
  const secret = fs.readFileSync(keyFile, 'utf8');
  const sign = (v: string) => v + '.' + createHmac('sha256', secret).update(v).digest('base64url');
  const verify = (s?: string) => {
    if (!s) return false;
    const i = s.lastIndexOf('.');
    const good = Buffer.from(sign(s.slice(0, i)));
    const got = Buffer.from(s);
    return good.length === got.length && timingSafeEqual(good, got);
  };

  const access = new Access(store);
  const sessions = new Sessions(db);
  const resets = new PasswordResets(db);
  const mailer = createMailer({ smtpUrl: opts.smtpUrl, resendKey: opts.resendKey, resendUrl: opts.resendUrl, from: opts.mailFrom, postalAddress: opts.mailAddress, publicUrl: opts.publicUrl });
  const pubBase = opts.publicUrl ? opts.publicUrl.replace(/\/+$/, '') : '';
  // One-click "stop these emails" links: signed with the server's key, so nobody can turn off someone else's.
  const unsubSig = (userId: string) => createHmac('sha256', secret).update(`unsubscribe:${userId}`).digest('base64url');
  const unsubscribeUrl = (userId: string) => `${pubBase}/mail/unsubscribe/${encodeURIComponent(userId)}/${unsubSig(userId)}`;
  // Reset emails need a fixed public address, so a forged Host header can't point the link elsewhere.
  const mailResets = mailer.configured && !!opts.publicUrl;
  const oidc = opts.oidc && opts.publicUrl ? new Oidc(opts.oidc, opts.publicUrl, opts.oidcFetch) : null;
  if (opts.oidc && !opts.publicUrl) console.log('OYN_OIDC_ISSUER is set but OYN_PUBLIC_URL is not: sign-in with an outside provider stays off until you set the public address.');
  if (mailer.configured && !opts.publicUrl) console.log('Email is set up but OYN_PUBLIC_URL is not: emails stay off until you set the public address (links in them need it).');
  // Before accounts are turned on, the app works as it always did: one owner, guarded by
  // OYN_PASSWORD if set (else only reachable from this computer). After, everyone signs in.
  const legacyOk = (cookieHeader?: string) => !opts.password || verify(cookieValue(cookieHeader, 'oyn'));
  const whoFromCookies = (cookieHeader?: string): string | null =>
    access.accountsOn() ? sessions.user(cookieValue(cookieHeader, SESSION_COOKIE)) : legacyOk(cookieHeader) ? 'owner' : null;
  const who = (c: Context): string => c.get('userId' as never) as string;
  const startSession = (c: Context, userId: string) => {
    setCookie(c, SESSION_COOKIE, sessions.create(userId), { httpOnly: true, sameSite: 'Lax', path: '/', maxAge: 60 * 60 * 24 * SESSION_DAYS });
  };

  const comments = new Comments(store, access);
  // Email about inbox items: only when the server has email and a fixed public address, and only to
  // people who haven't turned it off. Sending happens after the write; a failure is logged, never retried.
  const mailNotices = mailer.configured && !!opts.publicUrl;
  if (mailNotices) {
    inboxEvents.add((e) => {
      if (e.db !== db || !access.accountsOn()) return;
      const u = access.user(e.userId);
      if (!u?.email || u.disabled_at || u.email_notify === 0) return;
      const page = store.row(e.pageId);
      if (!page) return;
      const actor = e.actorId ? access.user(e.actorId)?.name ?? 'Someone' : 'Someone';
      const title = page.title || 'Untitled';
      const link = `${pubBase}/p/${page.id}`;
      const reminder = e.kind === 'reminder';
      const line = reminder ? `Reminder: “${title}”` : e.kind === 'automation' ? `Automation: “${title}”` : `${actor} ${Comments.what(e.kind)} “${title}”`;
      const text = [`${line}.`, e.snippet ? `\n“${e.snippet}”` : '', `\nOpen it: ${link}`, '\nYou can also turn these off under People > Your account.'].join('\n');
      mailer
        .send({ to: u.email, subject: line, text, kind: 'notice', unsubscribeUrl: unsubscribeUrl(u.id) })
        .catch((err) => console.error('Could not email a notice:', (err as Error).message));
    });
  }
  const collab = new Collab(
    store,
    (cookieHeader) => whoFromCookies(cookieHeader),
    opts.collabDebounceMs ?? 1500,
    (userId, pageId) => access.role(userId, pageId),
    (pageId, userId, before, after) => comments.pageSaved(pageId, userId, before, after),
  );

  const app = new Hono();
  const tokens = new Tokens(db);

  // ----- published pages on their own domain (notes.example.com shows one published page and its subpages) -----
  // Only the published content answers there: no app, no API, no sign-in.
  const pub = new PublicPages(store);
  const hostOnly = (h?: string | null) => (h ?? '').trim().toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
  const publicHost = opts.publicUrl ? new URL(opts.publicUrl).hostname.toLowerCase() : '';
  const domainPage = (host: string): Published | null => (host && host !== publicHost && host.includes('.') ? pub.publisher.byDomain(host) : null);
  const domainApp = new Hono<{ Variables: { pub: Published } }>();
  domainApp.use('*', async (c, next) => {
    const p = domainPage(hostOnly(c.req.header('host') || new URL(c.req.url).host));
    if (!p) return c.body(notFoundPage(), 404, pubHeaders(false));
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return c.text('Not found', 404);
    c.set('pub', p);
    await next();
  });
  domainApp.get('/pub/site.css', (c) => c.body(PUB_CSS, 200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' }));
  domainApp.get('/robots.txt', (c) => c.text(c.get('pub').indexable ? 'User-agent: *\nAllow: /\n' : 'User-agent: *\nDisallow: /\n', 200, { 'Cache-Control': 'no-cache' }));
  domainApp.get('/files/:id/:name', (c) => {
    if (!pub.fileAllowed(c.get('pub').slug, c.req.param('id'))) return c.text('Not found', 404, { 'Cache-Control': 'no-store' });
    return sendFile(c, c.req.param('id'), 'public, max-age=60');
  });
  domainApp.get('/:pageId?', async (c) => {
    const id = c.req.param('pageId');
    if (id !== undefined && !/^[0-9a-f-]{36}$/.test(id)) return c.body(notFoundPage(), 404, pubHeaders(false));
    const r = await pub.render(c.get('pub').slug, id, '');
    return c.body(r.html, r.status, pubHeaders(r.indexable));
  });
  domainApp.all('*', (c) => c.body(notFoundPage(), 404, pubHeaders(false)));
  /** Serves a request for a connected domain (404 if the domain isn't connected here). The hosted service calls this directly. */
  const domainFetch = (req: Request) => domainApp.fetch(req);
  app.use('*', async (c, next) => {
    if (domainPage(hostOnly(c.req.header('host') || new URL(c.req.url).host))) return domainApp.fetch(c.req.raw, c.env);
    return next();
  });
  /** Public address of this server, without a trailing slash. */
  const baseUrl = (c: Context) => {
    if (opts.publicUrl) return opts.publicUrl.replace(/\/+$/, '');
    const u = new URL(c.req.url);
    const proto = c.req.header('x-forwarded-proto')?.split(',')[0].trim() || u.protocol.replace(':', '');
    const host = c.req.header('x-forwarded-host')?.split(',')[0].trim() || c.req.header('host') || u.host;
    return `${proto}://${host}`;
  };

  app.onError((err, c) => {
    if (err instanceof NotFound) return c.json({ error: err.message }, 404);
    if (err instanceof BadRequest) return c.json({ error: err.message }, 400);
    if (err instanceof Forbidden) return c.json({ error: err.message }, 403);
    console.error(err);
    return c.json({ error: 'Something went wrong on the server. Your notes were not changed.' }, 500);
  });

  // Sharing, membership or a move changed: open live editors get the new access right away.
  app.use('/api/*', async (c, next) => {
    await next();
    if (c.req.method !== 'GET' && c.res.status < 400 && /\/sharing|\/members\/|\/move$|\/workspaces\/[^/]+\/members|\/teamspaces\//.test(c.req.path)) collab.recheck();
    if (c.req.method !== 'GET' && c.res.status < 400) collab.trashState();
  });
  app.use('/mcp', async (c, next) => {
    await next();
    if (c.req.method === 'POST') collab.trashState(); // AI apps can move pages to the trash too
  });

  // ----- sign-in -----
  app.get('/api/session', (c) => {
    const accounts = access.accountsOn();
    const userId = whoFromCookies(c.req.header('cookie'));
    const u = userId ? access.user(userId) : undefined;
    return c.json({
      needsPassword: !accounts && !!opts.password,
      accounts,
      signedIn: !!userId,
      // `me` only exists once accounts are on; before that every device is the same owner.
      me: accounts && u ? { ...access.publicUser(u), isAdmin: !!u.is_admin, hasPassword: !!access.userByEmail(u.email ?? '')?.password, emailNotify: u.email_notify !== 0 } : null,
      mailNotices: mailNotices && accounts,
      isAdmin: !!u?.is_admin,
      mailResets,
      oidc: oidc && accounts ? { name: oidc.name } : null,
      workspaces: userId ? access.workspacesOf(userId) : [],
      map,
    });
  });
  // Password guessing: 10 wrong tries for one email from one address, then wait 15 minutes.
  const throttle = new Throttle();
  const ipOf = (c: Context) => String((c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress ?? '');
  app.post('/api/login', async (c) => {
    const b: any = await c.req.json().catch(() => ({}));
    const email = access.accountsOn() && typeof b.email === 'string' ? b.email : '(server password)';
    const wait = throttle.wait(email, ipOf(c));
    if (wait) return c.json({ error: `Too many wrong passwords. Try again in ${wait} minute${wait === 1 ? '' : 's'}, or ask the server admin for a reset link.` }, 429);
    if (access.accountsOn()) {
      const u = typeof b.email === 'string' ? access.userByEmail(b.email) : undefined;
      if (!u || u.disabled_at || !verifyPassword(String(b.password ?? ''), u.password)) {
        throttle.failed(email, ipOf(c));
        return c.json({ error: 'Wrong email or password' }, 401);
      }
      throttle.succeeded(email, ipOf(c));
      startSession(c, u.id);
      return c.json({ ok: true });
    }
    if (!opts.password) return c.json({ ok: true });
    const a = Buffer.from(String(b.password ?? ''));
    const pw = Buffer.from(opts.password);
    if (a.length !== pw.length || !timingSafeEqual(a, pw)) {
      throttle.failed(email, ipOf(c));
      return c.json({ error: 'Wrong password' }, 401);
    }
    throttle.succeeded(email, ipOf(c));
    setCookie(c, 'oyn', sign(`u:${Date.now()}`), { httpOnly: true, sameSite: 'Lax', path: '/', maxAge: 60 * 60 * 24 * 90 });
    return c.json({ ok: true });
  });
  app.post('/api/logout', (c) => {
    sessions.end(getCookie(c, SESSION_COOKIE));
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    deleteCookie(c, 'oyn', { path: '/' });
    return c.json({ ok: true });
  });

  // Invite links work before sign-in: they show who invited you, then make your account.
  app.get('/api/invites/:token', async (c) => {
    const inv = await access.invite(c.req.param('token'));
    if (!inv) return c.json({ error: 'This invite link isn’t valid. Ask for a new one.' }, 404);
    const userId = whoFromCookies(c.req.header('cookie'));
    return c.json({
      usable: inv.usable,
      workspace: inv.workspace,
      role: inv.role,
      page: inv.page,
      pageRole: inv.page_role,
      inviter: inv.inviter,
      email: inv.email,
      signedIn: !!userId && access.accountsOn(),
      me: userId && access.accountsOn() ? access.publicUser(access.user(userId)!) : null,
      oidc: oidc ? oidc.name : null,
    });
  });
  app.post('/api/invites/:token/accept', async (c) => {
    if (!access.accountsOn()) throw new BadRequest('This server doesn’t have accounts turned on.');
    const token = c.req.param('token');
    let userId = whoFromCookies(c.req.header('cookie'));
    if (!userId) {
      const inv = await access.invite(token);
      if (!inv?.usable) throw new BadRequest('This invite link has expired or was already used. Ask for a new one.');
      const b: any = await c.req.json().catch(() => ({}));
      checkPassword(b.password);
      const u = access.createUser({ name: b.name, email: b.email, passwordHash: hashPassword(b.password) });
      userId = u.id;
      try {
        const r = await access.accept(token, userId);
        startSession(c, userId);
        return c.json(r);
      } catch (e) {
        db.prepare('DELETE FROM users WHERE id = ?').run(userId); // nothing else points at it yet
        throw e;
      }
    }
    return c.json(await access.accept(token, userId));
  });

  // ----- sign in with Google / another OpenID Connect provider -----
  const OIDC_COOKIE = 'oyn_oidc';
  const signinError = (c: Context, msg: string) => c.redirect(`/?signin_error=${encodeURIComponent(msg)}`);
  app.get('/api/oidc/start', async (c) => {
    if (!oidc || !access.accountsOn()) return signinError(c, 'Sign-in with an outside account isn’t set up on this server.');
    try {
      const { url, state } = await oidc.start(c.req.query('invite') || null);
      setCookie(c, OIDC_COOKIE, state, { httpOnly: true, sameSite: 'Lax', path: '/api/oidc', maxAge: 600, secure: opts.publicUrl!.startsWith('https:') });
      return c.redirect(url);
    } catch (e) {
      console.error('Sign-in provider:', (e as Error).message);
      return signinError(c, `Couldn’t reach ${oidc.name}. Try again in a moment.`);
    }
  });
  app.get('/api/oidc/callback', async (c) => {
    if (!oidc || !access.accountsOn()) return signinError(c, 'Sign-in with an outside account isn’t set up on this server.');
    const state = c.req.query('state') ?? '';
    const cookieState = getCookie(c, OIDC_COOKIE);
    deleteCookie(c, OIDC_COOKIE, { path: '/api/oidc' });
    if (c.req.query('error')) return signinError(c, `${oidc.name} sign-in was cancelled.`);
    // The state must come back to the same browser that started, or someone could sign you in as them.
    if (!state || state !== cookieState) return signinError(c, 'This sign-in didn’t start in this browser. Try again.');
    let result;
    try {
      result = await oidc.finish(state, c.req.query('code') ?? '');
    } catch (e) {
      return signinError(c, (e as Error).message);
    }
    const { claims, invite } = result;
    let user = access.userByIdentity(claims.issuer, claims.sub);
    if (!user) {
      if (!claims.email || !claims.emailVerified) return signinError(c, `${oidc.name} didn’t confirm an email address for this account, so it can’t be matched to anyone here.`);
      const byEmail = access.userByEmail(claims.email);
      const inv = invite ? await access.invite(invite) : null;
      const domainOk = oidc.domains.includes(claims.email.split('@')[1] ?? '');
      if (byEmail) user = byEmail;
      else if (inv?.usable || (domainOk && access.firstWorkspace())) {
        user = access.createUser({ name: claims.name?.trim() || claims.email.split('@')[0], email: claims.email, passwordHash: null });
        if (!inv?.usable) access.addMember(access.firstWorkspace()!, user.id, 'member');
      } else {
        return signinError(c, `There’s no account here for ${claims.email}. Ask the person who runs this server for an invite link.`);
      }
      access.linkIdentity(user.id, claims.issuer, claims.sub, claims.email);
    }
    if (user.disabled_at) return signinError(c, 'This account is turned off.');
    let to = '/';
    if (invite) {
      try {
        const r = await access.accept(invite, user.id);
        if (r.pageId) to = `/p/${r.pageId}`;
      } catch (e) {
        return signinError(c, (e as Error).message);
      }
    }
    if (!access.workspacesOf(user.id).length) return signinError(c, 'You’re not in any workspace here yet. Ask for an invite link.');
    startSession(c, user.id);
    return c.redirect(to);
  });

  // ----- password reset: a link from the server admin, or by email when the server has SMTP set up -----
  app.post('/api/password/forgot', async (c) => {
    if (!mailResets) return c.json({ mail: false });
    const b: any = await c.req.json().catch(() => ({}));
    const u = typeof b.email === 'string' && access.accountsOn() ? access.userByEmail(b.email) : undefined;
    if (u && !u.disabled_at && u.email) {
      const { token } = resets.create(u.id, null);
      const link = `${pubBase}/reset/${token}`;
      await mailer
        .send({ to: u.email, kind: 'reset', subject: 'Reset your Own Your Notes password', text: `Hi ${u.name},\n\nSomeone asked to reset your password. Open this link to pick a new one (it works once, for ${RESET_HOURS} hours):\n\n${link}\n\nIf it wasn't you, ignore this email. Your password stays the same.\n` })
        .catch((e) => console.error('Could not send the reset email:', (e as Error).message));
    }
    // Same answer either way, so nobody can find out which emails have accounts.
    return c.json({ mail: true });
  });
  // ----- "stop these emails" (the link at the bottom of every notice, and mail apps' Unsubscribe button) -----
  const unsubUser = (c: Context) => {
    const id = c.req.param('uid') ?? '';
    const good = Buffer.from(unsubSig(id));
    const got = Buffer.from(c.req.param('sig') ?? '');
    return good.length === got.length && timingSafeEqual(good, got) ? access.user(id) : undefined;
  };
  const unsubPage = (title: string, body: string, form = '') =>
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><link rel="stylesheet" href="/pub/site.css"></head><body><main class="content" style="max-width:520px;margin:64px auto;padding:0 20px"><h1>${esc(title)}</h1><p>${esc(body)}</p>${form}</main></body></html>`;
  const unsubHeaders = { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'self'; form-action 'self'; frame-ancestors 'none'", 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' };
  // Opening the link only asks: link checkers in mail apps open links on their own.
  app.get('/mail/unsubscribe/:uid/:sig', (c) => {
    const u = unsubUser(c);
    if (!u) return c.body(unsubPage('Link not valid', 'This link doesn’t match any account here. You can turn email notices off under People > Your account.'), 404, unsubHeaders);
    if (u.email_notify === 0) return c.body(unsubPage('You’re unsubscribed', `${u.email ?? 'This account'} gets no email notices. Turn them back on any time under People > Your account.`), 200, unsubHeaders);
    return c.body(unsubPage('Stop email notices?', `${u.email ?? 'This account'} will stop getting emails about comments and mentions. Your inbox in the app still shows them.`, '<form method="post"><button type="submit">Stop email notices</button></form>'), 200, unsubHeaders);
  });
  app.post('/mail/unsubscribe/:uid/:sig', (c) => {
    const u = unsubUser(c);
    if (!u) return c.body(unsubPage('Link not valid', 'This link doesn’t match any account here.'), 404, unsubHeaders);
    db.prepare('UPDATE users SET email_notify = 0 WHERE id = ?').run(u.id);
    return c.body(unsubPage('You’re unsubscribed', `${u.email ?? 'This account'} gets no more email notices. Turn them back on any time under People > Your account.`), 200, unsubHeaders);
  });

  app.get('/api/password/reset/:token', (c) => {
    const id = resets.check(c.req.param('token'));
    const u = id ? access.user(id) : undefined;
    return c.json(u ? { usable: true, email: u.email, name: u.name } : { usable: false });
  });
  app.post('/api/password/reset/:token', async (c) => {
    const token = c.req.param('token');
    const id = resets.check(token);
    if (!id) throw new BadRequest('This reset link has expired or was already used. Ask for a new one.');
    const b: any = await c.req.json().catch(() => ({}));
    access.updateUser(id, { passwordHash: hashPassword(b.password) });
    resets.use(token);
    sessions.endOthers(id); // every device signs in again with the new password
    startSession(c, id);
    return c.json({ ok: true });
  });

  const guard = async (c: Context, next: () => Promise<void>) => {
    const userId = whoFromCookies(c.req.header('cookie'));
    if (!userId) return c.json({ error: 'Sign in first' }, 401);
    c.set('userId' as never, userId as never);
    await next();
  };
  const open = new Set(['/api/session', '/api/login', '/api/logout', '/api/health', '/api/domains/allowed']);
  app.use('/api/*', async (c, next) => {
    if (open.has(c.req.path) || c.req.path.startsWith('/api/invites/') || c.req.path.startsWith('/api/password/') || c.req.path.startsWith('/api/oidc/')) return next();
    // The public API checks its own bearer tokens (see api/v1.ts).
    if (c.req.path === '/api/v1' || c.req.path.startsWith('/api/v1/')) return next();
    return guard(c, next) as never;
  });
  app.use('/files/*', guard as never);
  // Server-wide tools (backups, full export, imports) are for the person who runs the server.
  const serverAdmin = async (c: Context, next: () => Promise<void>) => {
    if (!access.user(who(c))?.is_admin) return c.json({ error: 'Only the person who runs this server can do that.' }, 403);
    await next();
  };
  for (const p of ['/api/import/*', '/api/export', '/api/status', '/api/snapshots']) app.use(p, serverAdmin as never);

  // Turn on accounts: the owner picks their email and password. From then on everyone signs in.
  app.post('/api/setup', async (c) => {
    if (access.accountsOn()) throw new BadRequest('Accounts are already on.');
    if (who(c) !== 'owner') throw new Forbidden('Only the owner can turn on accounts.');
    const b: any = await c.req.json().catch(() => ({}));
    access.updateUser('owner', { name: b.name, email: b.email, passwordHash: hashPassword(b.password) });
    startSession(c, 'owner');
    if (opts.password) console.log('Accounts are on. OYN_PASSWORD is no longer used to sign in; people sign in with their own email and password.');
    return c.json({ ok: true });
  });
  // The server admin can make a one-use reset link for anyone (for people who forgot their password).
  app.post('/api/users/:id/reset-link', (c) => {
    if (!access.user(who(c))?.is_admin) throw new Forbidden('Only the person who runs this server can make reset links.');
    const u = access.user(c.req.param('id'));
    if (!u || !access.accountsOn()) throw new NotFound('No such person');
    const r = resets.create(u.id, who(c));
    return c.json({ path: `/reset/${r.token}`, expires_at: r.expires_at });
  });
  app.patch('/api/account', async (c) => {
    if (!access.accountsOn()) throw new BadRequest('Turn on accounts first.');
    const b: any = await c.req.json().catch(() => ({}));
    const id = who(c);
    const full = access.userByEmail(access.user(id)!.email ?? '')!;
    // People who only ever signed in with Google (or another provider) have no password yet: they can set one.
    const firstPassword = !full.password && b.password !== undefined && b.email === undefined;
    if ((b.password !== undefined || b.email !== undefined) && !firstPassword) {
      if (!verifyPassword(String(b.currentPassword ?? ''), full.password)) throw new BadRequest('Your current password isn’t right.');
    }
    if (typeof b.emailNotify === 'boolean') db.prepare('UPDATE users SET email_notify = ? WHERE id = ?').run(b.emailNotify ? 1 : 0, id);
    access.updateUser(id, {
      ...(b.name !== undefined ? { name: b.name } : {}),
      ...(b.email !== undefined ? { email: b.email } : {}),
      ...(b.password !== undefined ? { passwordHash: hashPassword(b.password) } : {}),
    });
    if (b.password !== undefined) sessions.endOthers(id, getCookie(c, SESSION_COOKIE));
    return c.json(access.publicUser(access.user(id)!));
  });

  app.get('/api/health', (c) => c.json({ ok: true }));

  // ----- access for other apps (Settings > Connect apps). Each person sees and makes only their own; a token reaches only what its person can open. -----
  app.get('/api/tokens', (c) => c.json({ ...tokens.list(who(c)), baseUrl: baseUrl(c), mcpUrl: `${baseUrl(c)}/mcp`, publicUrlSet: !!opts.publicUrl }));
  app.post('/api/tokens', async (c) => {
    const b: any = await c.req.json().catch(() => ({}));
    const days = Number(b.expiresInDays);
    const expiresAt = Number.isFinite(days) && days > 0 ? Date.now() + days * 86400_000 : null;
    return c.json(tokens.createPersonal(String(b.name ?? ''), parseScopes(Array.isArray(b.scopes) ? b.scopes.join(' ') : b.scopes, ['read']), expiresAt, who(c)), 201);
  });
  app.delete('/api/tokens/:id', (c) => {
    if (!tokens.revoke(c.req.param('id'), who(c)) && !tokens.revokeGrant(c.req.param('id'), who(c))) throw new NotFound('Token not found');
    return c.json({ ok: true });
  });

  const pages = pageRoutes(app, store, {
    unpublishing: (id) => {
      const p = pub.publisher.status(id);
      if (p?.domain && p.domain_verified_at) opts.customDomains?.release?.(p.domain);
    },
    userId: who,
    gen: (id) => collab.gen(id),
    refresh: (id) => collab.refresh(id),
    flush: (id) => collab.flush(id),
    beforeEmptyTrash: () => snapshots.take(),
  });
  // Database automations (row added, property edited, schedule).
  const automations = new Automations(store, access, comments, {
    gatherMs: opts.automationGatherMs,
    allowPrivate: opts.webhookPrivate ?? process.env.OYN_ALLOW_PRIVATE_WEBHOOKS === '1',
    publicUrl: opts.publicUrl,
  });
  automationRoutes(app, automations, who, access);
  // Forms: answers at /f/<token> become rows.
  formRoutes(app, new Forms(store, access), who, access, whoFromCookies);
  const runAutomations = () => automations.runDue().catch((e) => (console.error('[automations] failed:', e), 0));

  // Repeating database templates: check each minute for rows that are due.
  const runRepeats = async () => {
    for (const id of store.dueRepeats()) {
      try {
        await collab.flush(id);
        store.runRepeat(id);
      } catch (e) {
        console.error('[repeat] failed:', e);
      }
    }
  };
  // Reminders ("@remind" chips and date-column reminders) that are due go to the inbox (and email, if set up).
  const runReminders = () => {
    try {
      return comments.sendReminders();
    } catch (e) {
      console.error('[reminders] failed:', e);
      return 0;
    }
  };
  const repeatTimer = setInterval(() => {
    void runRepeats();
    runReminders();
    void runAutomations();
  }, opts.repeatEveryMs ?? 60_000);
  repeatTimer.unref();
  void runRepeats();
  runReminders();
  void runAutomations();

  // ----- bookmark cards: the server reads a link's title, description and picture -----
  app.post('/api/link-preview', async (c) => {
    const b: any = await c.req.json().catch(() => ({}));
    if (typeof b.url !== 'string' || !b.url.trim() || b.url.length > 2000) throw new BadRequest('Give a web address');
    try {
      return c.json(await linkPreview(b.url, { allowPrivate: !!opts.linkPreviewPrivate }));
    } catch (e) {
      if (e instanceof PreviewError) return c.json({ error: e.message }, 422);
      throw e;
    }
  });

  // ----- connect a domain to a published page -----
  const requireDns = !!opts.customDomains?.requireDns;
  const resolveTxt = opts.resolveTxt ?? ((name: string) => dns.promises.resolveTxt(name));
  const domainAdmin = (c: Context) => {
    if (!access.user(who(c))?.is_admin) throw new Forbidden('Only the person who runs this server can connect a domain.');
  };
  app.put('/api/pages/:id/publish/domain', async (c) => {
    domainAdmin(c);
    const id = c.req.param('id');
    const b: any = await c.req.json().catch(() => ({}));
    const domain = checkDomain(b.domain);
    if (domain === publicHost || domain === hostOnly(c.req.header('host') || new URL(c.req.url).host)) throw new BadRequest('That’s this server’s own address. Pick another domain for the page, like notes.example.com.');
    opts.customDomains?.check?.(domain);
    const cur = pub.publisher.status(id);
    if (!cur) throw new BadRequest('Publish the page first, then connect a domain.');
    if (cur.domain && cur.domain !== domain && cur.domain_verified_at) opts.customDomains?.release?.(cur.domain);
    pub.publisher.setDomain(id, domain, { verified: !requireDns });
    return c.json(pages.pubStatus(id));
  });
  app.post('/api/pages/:id/publish/domain/check', async (c) => {
    domainAdmin(c);
    const id = c.req.param('id');
    const cur = pub.publisher.status(id);
    if (!cur?.domain) throw new BadRequest('Connect a domain first.');
    if (cur.domain_verified_at) return c.json(pages.pubStatus(id));
    const name = verifyName(cur.domain);
    const want = verifyValue(cur.domain_token ?? '');
    const found = await resolveTxt(name).then((rs) => rs.some((chunks) => chunks.join('').trim() === want), () => false);
    if (!found) return c.json({ ...pages.pubStatus(id), check: `No TXT record named ${name} with the value ${want} yet. New DNS records can take up to an hour to show up.` });
    opts.customDomains?.claim?.(cur.domain);
    pub.publisher.markVerified(id);
    return c.json(pages.pubStatus(id));
  });
  app.delete('/api/pages/:id/publish/domain', (c) => {
    domainAdmin(c);
    const id = c.req.param('id');
    const cur = pub.publisher.status(id);
    if (cur?.domain && cur.domain_verified_at) opts.customDomains?.release?.(cur.domain);
    if (cur) pub.publisher.setDomain(id, null, { verified: false });
    return c.json(pages.pubStatus(id));
  });
  // For HTTPS: Caddy's on-demand TLS asks here before getting a certificate (?domain=...). 200 = yes.
  app.get('/api/domains/allowed', (c) => {
    const d = hostOnly(c.req.query('domain'));
    return d && (d === publicHost || domainPage(d)) ? c.text('ok') : c.text('not connected here', 404);
  });

  // Invites with an email address are emailed when the server can send email (at most 50 per person per hour).
  const invitesSent = new Map<string, number[]>();
  teamRoutes(app, store, who, {
    invited: mailResets
      ? async (inv) => {
          const hour = Date.now() - 3600_000;
          const recent = (invitesSent.get(inv.by) ?? []).filter((t) => t > hour);
          if (recent.length >= 50) return { emailed: false, error: 'You’ve emailed 50 invites in the last hour. Copy this link and send it yourself.' };
          recent.push(Date.now());
          invitesSent.set(inv.by, recent);
          const inviter = access.user(inv.by)?.name || 'Someone';
          const what = inv.pageTitle !== null ? `the page “${inv.pageTitle || 'Untitled'}”` : inv.workspace ? `the ${inv.workspace} workspace` : 'their workspace';
          const text = `Hi,\n\n${inviter} invited you to ${what} on Own Your Notes.\n\nOpen this link to join (it works once, for 7 days, and only for ${inv.email}):\n\n${pubBase}${inv.path}\n`;
          try {
            await mailer.send({ to: inv.email, kind: 'invite', subject: `${inviter} invited you to ${what}`, text, replyTo: access.user(inv.by)?.email ?? undefined });
            return { emailed: true };
          } catch (e) {
            console.error('Could not email an invite:', (e as Error).message);
            return { emailed: false, error: 'The email didn’t go out. Copy this link and send it yourself.' };
          }
        }
      : undefined,
  });
  // A token or app sign-in acts as its person: same pages, same roles. A disabled or removed person's tokens reach nothing.
  const apiAccess = {
    role: (userId: string, pageId: string) => {
      const u = access.user(userId);
      if (access.accountsOn() && (!u || u.disabled_at)) return null;
      return access.role(userId, pageId);
    },
    listed: (userId: string, pageId: string) => {
      const u = access.user(userId);
      if (access.accountsOn() && (!u || u.disabled_at)) return null;
      return access.role(userId, pageId, false);
    },
    pickWorkspace: (userId: string) => access.pickWorkspace(userId),
    placeNewPage: (pageId: string, userId: string, section: 'workspace' | 'private') => access.placeNewPage(pageId, userId, section),
    accountsOn: () => access.accountsOn(),
  };
  const apiDeps = { store, tokens, baseUrl, access: apiAccess, refresh: (id: string) => collab.refresh(id), flush: (id: string) => collab.flush(id), beforeEmptyTrash: () => snapshots.take(), readOnly: opts.readOnly };
  apiV1(app, apiDeps);
  aiRoutes(app, new Ai({ store, dataDir: opts.dataDir, refresh: (id) => collab.refresh(id), flush: (id) => collab.flush(id), baseURL: opts.anthropicBaseUrl, topup: opts.aiTopup }), {
    can: (c, id, need) => atLeast(access.role(who(c), id), need),
    listed: (c, id) => !!access.role(who(c), id, false),
    admin: (c) => !access.accountsOn() || !!access.user(who(c))?.is_admin,
    user: (c) => who(c),
    accounts: () => access.accountsOn(),
    guest: (c) => {
      const u = who(c);
      if (!u || access.user(u)?.is_admin) return false;
      const ws = access.workspacesOf(u);
      return ws.length > 0 && ws.every((w) => w.role === 'guest');
    },
  });
  mcpRoutes(app, apiDeps);
  oauthRoutes(app, { ...apiDeps, password: opts.password, signedInUser: (c: Context) => whoFromCookies(c.req.header('cookie')),
    passwordSignIn: () => !!opts.password && !access.accountsOn(),
    passwordWait: (c: Context) => throttle.wait('(server password)', ipOf(c)),
    passwordFailed: (c: Context) => throttle.failed('(server password)', ipOf(c)),
  });

  app.get('/api/pages/:id/markdown', async (c) => {
    const id = c.req.param('id');
    collab.flush(id);
    const paths = layout(store);
    const md = await pageMarkdown(store, id, paths, (fid, name) => `/files/${fid}/${encodeURIComponent(name)}`);
    return c.text(md);
  });
  app.get('/api/databases/:id/csv', (c) => {
    c.header('Content-Disposition', `attachment; filename="database.csv"`);
    return c.body(databaseCsv(store, c.req.param('id')), 200, { 'Content-Type': 'text/csv; charset=utf-8' });
  });

  // ----- files -----
  app.post('/api/files', async (c) => {
    const form = await c.req.formData();
    const f = form.get('file');
    if (!(f instanceof File)) throw new BadRequest('No file');
    if (f.size > 200 * 1024 * 1024) throw new BadRequest('Files up to 200 MB for now');
    const pageId = (form.get('pageId') as string) || null;
    if (pageId) access.need(who(c), pageId, 'edit');
    const row = files.put(Buffer.from(await f.arrayBuffer()), f.name || 'file', (form.get('pageId') as string) || null, f.type || undefined);
    return c.json({ id: row.id, url: Files.url(row) });
  });
  const sendFile = (c: Context, id: string, cache: string) => {
    const f = files.get(id);
    if (!f || !fs.existsSync(f.path)) return c.text('Not found', 404);
    const safeInline = /^(image\/(png|jpeg|gif|webp)|video\/|audio\/|application\/pdf)/.test(f.mime);
    // Players ask for parts of a sound or video, to jump around in it. Safari won't play one without this.
    const part = byteRange(c.req.header('range'), f.size);
    if (part === 'bad') return c.body(null, 416, { 'Content-Range': `bytes */${f.size}` });
    const stream = Readable.toWeb(fs.createReadStream(f.path, part ? { start: part.start, end: part.end } : {})) as ReadableStream;
    return c.body(stream, part ? 206 : 200, {
      'Content-Type': safeInline ? f.mime : 'application/octet-stream',
      'Content-Length': String(part ? part.end - part.start + 1 : f.size),
      'Accept-Ranges': 'bytes',
      ...(part ? { 'Content-Range': `bytes ${part.start}-${part.end}/${f.size}` } : {}),
      'Content-Disposition': `${safeInline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      'Cache-Control': cache,
      'X-Content-Type-Options': 'nosniff',
    });
  };
  app.get('/files/:id/:name', (c) => {
    const f = files.get(c.req.param('id'));
    if (f?.page_id && store.row(f.page_id) && !access.role(who(c), f.page_id)) return c.text('Not found', 404);
    return sendFile(c, c.req.param('id'), 'private, max-age=31536000, immutable');
  });

  // ----- published pages: public, read-only, no sign-in (outside /api and /files, so the guard never sees them) -----
  app.get('/pub/site.css', (c) => c.body(PUB_CSS + FORM_CSS, 200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' }));
  app.get('/pub/:slug/files/:id/:name', (c) => {
    if (!pub.fileAllowed(c.req.param('slug'), c.req.param('id'))) return c.text('Not found', 404, { 'Cache-Control': 'no-store' });
    // Short cache, so unpublishing takes effect quickly.
    return sendFile(c, c.req.param('id'), 'public, max-age=60');
  });
  const showPublic = async (c: Context, slug: string, sub?: string) => {
    const r = await pub.render(slug, sub);
    return c.body(r.html, r.status, pubHeaders(r.indexable));
  };
  app.get('/pub/:slug', (c) => showPublic(c, c.req.param('slug')));
  app.get('/pub/:slug/:pageId', (c) => showPublic(c, c.req.param('slug'), c.req.param('pageId')));
  app.get('/pub/*', (c) => showPublic(c, ''));

  // ----- import -----
  let importing = false;
  /** Imported top-level pages land in the workspace the importer is looking at. */
  const intoWorkspace = (c: Context, onlyImported = true) => {
    const wsId = access.pickWorkspace(who(c), askedWorkspace(c));
    const r = access.memberRole(wsId, who(c));
    if (r !== 'owner' && r !== 'admin') throw new Forbidden('Only workspace owners and admins can import.');
    const roots: string[] = [];
    const onCreated = (id: string, parentId: string | null) => { if (!parentId) roots.push(id); };
    store.on('created', onCreated);
    return () => {
      store.off('created', onCreated);
      for (const id of roots) {
        const row = store.row(id);
        if (row && (row.source_ref || !onlyImported) && row.workspace_id !== wsId) store.setWorkspace(id, wsId);
      }
    };
  };
  app.post('/api/import/notion', async (c) => {
    if (importing) return c.json({ error: 'An import is already running' }, 409);
    importing = true;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const zipPath = path.join(importsDir, `notion-${stamp}.zip`);
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-import-'));
    try {
      if (!c.req.raw.body) throw new BadRequest('Send the Notion export .zip as the request body');
      await pipeline(Readable.fromWeb(c.req.raw.body as never), fs.createWriteStream(zipPath));
      if (fs.statSync(zipPath).size === 0) throw new BadRequest('The upload was empty');
      snapshots.take(); // safety copy before a large change
      let report: ImportReport;
      try {
        await extractNotionExport(zipPath, work);
      } catch (e) {
        throw new BadRequest(`That file could not be opened as a zip: ${(e as Error).message}`);
      }
      const done = intoWorkspace(c, false);
      try {
        report = await importNotionFolder(store, files, work);
      } finally {
        done();
      }
      return c.json(report);
    } finally {
      importing = false;
      fs.rmSync(work, { recursive: true, force: true });
    }
  });

  // Import straight from Notion's API. Runs in the background; the browser polls for progress.
  // The key is used for this one run and never written anywhere.
  let apiJob: ApiImportProgress | null = null;
  app.get('/api/import/notion-api', (c) => c.json(apiJob ?? { phase: 'idle' }));
  app.post('/api/import/notion-api', async (c) => {
    if (importing) return c.json({ error: 'An import is already running' }, 409);
    const body = (await c.req.json().catch(() => ({}))) as { token?: string };
    const token = (body.token ?? '').trim();
    if (!/^[\x21-\x7e]{20,300}$/.test(token)) throw new BadRequest('Paste the API token from your Notion connection’s Configuration tab.');
    importing = true;
    let done: () => void;
    try {
      done = intoWorkspace(c);
    } catch (e) {
      importing = false;
      throw e;
    }
    const job = new NotionApiImporter(store, files, token, opts.notionApi);
    apiJob = job.progress;
    snapshots.take(); // safety copy before a large change
    job
      .run()
      .finally(() => done())
      .catch((e) => {
        job.progress.phase = 'failed';
        job.progress.error = explain(e);
      })
      .finally(() => {
        importing = false;
      });
    return c.json(job.progress, 202);
  });

  // ----- export & safety status -----
  app.get('/api/export', async (c) => {
    await mirror.sync();
    const zip = new yazl.ZipFile();
    const addDir = (abs: string, rel: string) => {
      for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
        const a = path.join(abs, e.name);
        const r = `${rel}/${e.name}`;
        if (e.isDirectory()) addDir(a, r);
        // Read now: the mirror may rename a file while the download is still streaming.
        else if (!e.name.endsWith('.tmp')) {
          try {
            zip.addBuffer(fs.readFileSync(a), r);
          } catch {
            /* removed between listing and reading: the database copy below still has it */
          }
        }
      }
    };
    addDir(mirror.dir, 'Own Your Notes export/Markdown');
    // Raw database copy so the export can be restored exactly.
    const snap = path.join(os.tmpdir(), `oyn-export-${randomUUID()}.db`);
    db.prepare('VACUUM INTO ?').run(snap);
    zip.addFile(snap, 'Own Your Notes export/notes.db');
    for (const f of files.all()) if (fs.existsSync(f.path)) zip.addFile(f.path, `Own Your Notes export/files/${f.sha256}`);
    zip.addBuffer(
      Buffer.from(
        'This folder is a full copy of your notes.\n\n' +
          '- Markdown/ has every page as a .md file and every database as a .csv file. Open them in any text editor.\n' +
          '- notes.db is the complete database (pages, every saved version, trash). Put it in a data folder to restore.\n' +
          '- files/ has your attachments, named by their SHA-256 hash.\n',
      ),
      'Own Your Notes export/READ ME.txt',
    );
    // A file that can't be read mid-download ends this download; it must never crash the server.
    zip.on('error', (e: Error) => {
      console.error('[export] failed:', e.message);
      (zip.outputStream as Readable).destroy(e);
      fs.rmSync(snap, { force: true });
    });
    zip.end();
    zip.outputStream.on('end', () => fs.rmSync(snap, { force: true }));
    const day = new Date().toISOString().slice(0, 10);
    return c.body(Readable.toWeb(zip.outputStream as Readable) as ReadableStream, 200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="own-your-notes-${day}.zip"`,
    });
  });

  app.get('/api/status', (c) =>
    c.json({
      ...store.stats(),
      mirror: { dir: mirror.dir, lastRun: mirror.lastRun },
      snapshots: { dir: snapshots.dir, list: snapshots.list() },
      dataDir: path.resolve(opts.dataDir),
    }),
  );
  app.post('/api/snapshots', (c) => c.json({ name: snapshots.take() }));

  // Share sheet (installed app) when the service worker isn't running yet: the worker normally answers this
  // and keeps shared files. Here only the words come through; the app's Save screen shows them before saving.
  app.post('/share', async (c) => {
    const form = await c.req.formData().catch(() => null);
    const q = new URLSearchParams();
    for (const k of ['title', 'text', 'url']) {
      const v = form?.get(k);
      if (typeof v === 'string' && v) q.set(k, v.slice(0, 20_000));
    }
    return c.redirect(`/share?${q}`, 303);
  });

  // ----- web app -----
  if (opts.webDir && fs.existsSync(opts.webDir)) {
    const webRoot = path.resolve(opts.webDir);
    const types: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
    app.get('*', (c) => {
      const rel = decodeURIComponent(c.req.path);
      let file = path.resolve(webRoot, '.' + rel);
      if (!file.startsWith(webRoot) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(webRoot, 'index.html');
      const ext = path.extname(file);
      return c.body(fs.readFileSync(file), 200, {
        'Content-Type': types[ext] ?? 'application/octet-stream',
        'Cache-Control': rel.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      });
    });
  }

  const close = async () => {
    clearInterval(repeatTimer);
    automations.stop();
    mirror.cancel();
    await collab.flushAll();
    await collab.hocuspocus.destroy().catch(() => undefined);
    snapshots.stop();
    await mirror.stop();
    db.close();
  };
  return { app, store, files, mirror, snapshots, db, collab, tokens, access, domainFetch, runRepeats, runReminders, automations, close };
}
