// Reads a web page's title, description and picture for a bookmark card. The server fetches the page
// (not the browser, which can't read other sites), so it guards against being pointed inward: only
// http(s) on ports 80/443, and every address a name resolves to is checked at connect time (so a name
// can't switch to a private address between the check and the request). Redirects are followed by hand
// (up to 3), each one checked the same way. At most 512 KB is read, within 6 seconds.
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import type { LookupFunction } from 'node:net';

export type LinkPreview = { url: string; title: string; description: string; image: string; site: string };

const blocked = new net.BlockList();
for (const [a, n] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3],
] as const) blocked.addSubnet(a, n, 'ipv4');
for (const [a, n] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96]] as const) blocked.addSubnet(a, n, 'ipv6');

/** True for loopback, private, link-local, carrier-grade NAT, multicast and other non-public addresses. */
export function isPrivateAddress(ip: string): boolean {
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (v4) return blocked.check(v4, 'ipv4');
  return net.isIPv6(ip) ? blocked.check(ip, 'ipv6') : net.isIPv4(ip) ? blocked.check(ip, 'ipv4') : true;
}

const MAX = 512 * 1024;
const TIMEOUT = 6000;

export class PreviewError extends Error {}

/** A DNS lookup that drops private addresses (unless allowed), used at connect time. */
function guardedLookup(allowPrivate: boolean): LookupFunction {
  return (hostname, options, cb) => {
    dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
      if (err) return cb(err, '', 4);
      const list = (addrs as unknown as dns.LookupAddress[]).filter((a) => allowPrivate || !isPrivateAddress(a.address));
      if (!list.length) return cb(Object.assign(new Error('That address is on a private network'), { code: 'EPRIVATE' }), '', 4);
      if ((options as { all?: boolean }).all) return (cb as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, list);
      cb(null, list[0].address, list[0].family);
    });
  };
}

function get(url: URL, allowPrivate: boolean): Promise<{ status: number; location?: string; type: string; body: Buffer }> {
  const lookup = guardedLookup(allowPrivate);
  return new Promise((resolve, reject) => {
    // A literal IP skips the lookup, so check it here.
    const bare = url.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(bare) && !allowPrivate && isPrivateAddress(bare)) return reject(new PreviewError('That address is on a private network'));
    const mod = url.protocol === 'https:' ? https : http;
    const req = mod.get(url, { lookup, timeout: TIMEOUT, headers: { 'User-Agent': 'OwnYourNotes-LinkPreview/1.0', Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' } }, (res) => {
      const type = String(res.headers['content-type'] ?? '');
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        res.resume();
        return resolve({ status, location: String(res.headers.location ?? ''), type, body: Buffer.alloc(0) });
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        size += c.length;
        chunks.push(c);
        if (size >= MAX) res.destroy();
      });
      const done = () => resolve({ status, type, body: Buffer.concat(chunks).subarray(0, MAX) });
      res.on('end', done);
      res.on('close', done);
      res.on('error', done);
    });
    req.on('timeout', () => req.destroy(new PreviewError('The page took too long to answer')));
    // The socket timeout is per pause; this one caps the whole request.
    const all = setTimeout(() => req.destroy(new PreviewError('The page took too long to answer')), TIMEOUT);
    req.on('close', () => clearTimeout(all));
    req.on('error', (e: NodeJS.ErrnoException) => reject(e.code === 'EPRIVATE' ? new PreviewError(e.message) : e instanceof PreviewError ? e : new PreviewError('Couldn’t reach that page')));
  });
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
export function decodeEntities(s: string) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENT[e.toLowerCase()] ?? m;
  });
}
const clean = (s: string | undefined, n: number) => decodeEntities(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** Title, description, picture and site name from a page's HTML (Open Graph first, then plain tags). */
export function parsePreview(html: string, pageUrl: string): LinkPreview {
  const head = html.slice(0, 200_000);
  const metas = new Map<string, string>();
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    const attr = (name: string) => new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
    const key = attr('property') ?? attr('name');
    const val = attr('content');
    if (!key || !val) continue;
    const k = (key[2] ?? key[3] ?? key[4] ?? '').toLowerCase();
    if (k && !metas.has(k)) metas.set(k, val[2] ?? val[3] ?? val[4] ?? '');
  }
  const titleTag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1];
  let image = metas.get('og:image') ?? metas.get('og:image:url') ?? metas.get('twitter:image') ?? '';
  try {
    const u = image ? new URL(decodeEntities(image), pageUrl) : null;
    image = u && (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : '';
  } catch {
    image = '';
  }
  const site = clean(metas.get('og:site_name'), 80) || new URL(pageUrl).hostname.replace(/^www\./, '');
  return {
    url: pageUrl,
    title: clean(metas.get('og:title') ?? metas.get('twitter:title') ?? titleTag, 200),
    description: clean(metas.get('og:description') ?? metas.get('description') ?? metas.get('twitter:description'), 300),
    image,
    site,
  };
}

/** Fetch a link and read its card. `allowPrivate` is for tests against a local server only. */
export async function linkPreview(raw: string, opts: { allowPrivate?: boolean } = {}): Promise<LinkPreview> {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new PreviewError('That isn’t a web address');
  }
  for (let hop = 0; hop < 4; hop++) {
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new PreviewError('Only http and https links can be previewed');
    if (url.username || url.password) throw new PreviewError('Links with a user name or password can’t be previewed');
    if (url.port && !(opts.allowPrivate || url.port === '80' || url.port === '443')) throw new PreviewError('Only links on the usual web ports can be previewed');
    const r = await get(url, !!opts.allowPrivate);
    if (r.location !== undefined) {
      if (!r.location) throw new PreviewError('The page redirected nowhere');
      url = new URL(r.location, url);
      continue;
    }
    if (r.status >= 400) throw new PreviewError(`The page answered ${r.status}`);
    const base = { url: url.href, title: '', description: '', image: '', site: url.hostname.replace(/^www\./, '') };
    if (!/html/i.test(r.type)) return base;
    const charset = /charset=([\w-]+)/i.exec(r.type)?.[1] ?? 'utf-8';
    let html: string;
    try {
      html = new TextDecoder(charset).decode(r.body);
    } catch {
      html = r.body.toString('utf8');
    }
    return parsePreview(html, url.href);
  }
  throw new PreviewError('Too many redirects');
}

/**
 * POST JSON to a web address (automation webhooks, Slack). Same guard as previews: no private or local
 * addresses unless the server allows them, no redirects followed, 10 seconds at most. Resolves with
 * the status; rejects with a PreviewError saying what went wrong.
 */
export function postJson(raw: string, body: unknown, opts: { allowPrivate?: boolean } = {}): Promise<number> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return Promise.reject(new PreviewError('That isn’t a web address'));
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return Promise.reject(new PreviewError('Only http and https addresses'));
  const allowPrivate = !!opts.allowPrivate;
  const bare = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(bare) && !allowPrivate && isPrivateAddress(bare)) return Promise.reject(new PreviewError('That address is on a private network'));
  const data = Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const mod = url.protocol === 'https:' ? https : http;
    const req = mod.request(
      url,
      { method: 'POST', lookup: guardedLookup(allowPrivate), timeout: 10_000, headers: { 'Content-Type': 'application/json', 'Content-Length': data.length, 'User-Agent': 'OwnYourNotes-Automation/1.0' } },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    const all = setTimeout(() => req.destroy(new PreviewError('No answer within 10 seconds')), 10_000);
    req.on('close', () => clearTimeout(all));
    req.on('timeout', () => req.destroy(new PreviewError('No answer within 10 seconds')));
    req.on('error', (e: NodeJS.ErrnoException) => reject(e.code === 'EPRIVATE' ? new PreviewError(e.message) : e instanceof PreviewError ? e : new PreviewError(`Couldn’t reach ${url.host}`)));
    req.end(data);
  });
}
