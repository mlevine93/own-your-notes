// The service worker: opens the app with no network, keeps pages readable offline, and receives things
// shared from the phone's share sheet. Built into dist/web/sw.js by sw-plugin.ts, which puts the build's
// version and file list in __OYN_BUILD__. Not used by the in-browser preview.
import { DATA_CACHE, FILES_CACHE, SHARE_CACHE, SHELL_PREFIX, routeFor, storable } from './swlogic';

declare const __OYN_BUILD__: { version: string; precache: string[] };

// Minimal types for the service worker scope (the project compiles against the DOM library).
type ExtendableEvent = Event & { waitUntil(p: Promise<unknown>): void };
type FetchEvent = ExtendableEvent & { request: Request; respondWith(r: Response | Promise<Response>): void };
type MessageEv = ExtendableEvent & { data: any; source: { postMessage(m: unknown): void } | null };
const sw = self as unknown as {
  location: Location;
  skipWaiting(): Promise<void>;
  clients: { claim(): Promise<void> };
  addEventListener(type: 'install' | 'activate', fn: (e: ExtendableEvent) => void): void;
  addEventListener(type: 'fetch', fn: (e: FetchEvent) => void): void;
  addEventListener(type: 'message', fn: (e: MessageEv) => void): void;
};

const SHELL = SHELL_PREFIX + __OYN_BUILD__.version;

sw.addEventListener('install', (e) => {
  // Saves go straight to the network without waking this worker first (Chrome's static routing), so a
  // tick of a checkbox right before closing the tab isn't held up. Browsers without it use the fetch handler.
  try {
    const routes = ['POST', 'PUT', 'PATCH', 'DELETE'].map((requestMethod) => ({ condition: { urlPattern: '/api/*', requestMethod }, source: 'network' }));
    void (e as unknown as { addRoutes?: (r: unknown) => Promise<void> }).addRoutes?.(routes)?.catch(() => undefined);
  } catch {
    /* not supported */
  }
  // Waits until the page says so (the "New version ready" prompt), except on the very first install.
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(__OYN_BUILD__.precache)));
});

sw.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k.startsWith(SHELL_PREFIX) && k !== SHELL) await caches.delete(k);
      await sw.clients.claim();
    })(),
  );
});

sw.addEventListener('message', (e) => {
  const m = e.data;
  if (m?.type === 'SKIP_WAITING') void sw.skipWaiting();
  // Files the page loaded before this worker was in charge (e.g. the editor's translation): keep them too.
  if (m?.type === 'CACHE_URLS' && Array.isArray(m.urls)) {
    e.waitUntil(
      caches.open(SHELL).then(async (c) => {
        for (const u of m.urls as string[]) {
          const url = new URL(u, sw.location.origin);
          if (url.origin !== sw.location.origin || !url.pathname.startsWith('/assets/')) continue;
          if (await c.match(url.pathname)) continue;
          const res = await fetch(url.pathname).catch(() => null);
          if (res && storable(res)) await c.put(url.pathname, res);
        }
      }),
    );
  }
  if (m?.type === 'VERSION') e.source?.postMessage({ type: 'VERSION', version: __OYN_BUILD__.version });
});

sw.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  const how = routeFor(req.method, url, sw.location.origin, req.mode);
  if (how === 'pass') return;
  if (how === 'share') return e.respondWith(receiveShare(req));
  if (how === 'api') return e.respondWith(networkFirst(req, DATA_CACHE));
  if (how === 'file') return e.respondWith(cacheFirst(req, FILES_CACHE));
  if (how === 'asset') return e.respondWith(cacheFirst(req, SHELL));
  if (how === 'shell') return e.respondWith(openApp(req));
});

const offline = (what: string) =>
  new Response(JSON.stringify({ error: `You’re offline, and ${what} isn’t saved on this device yet.` }), {
    status: 503,
    headers: { 'Content-Type': 'application/json', 'X-Oyn-Offline': '1' },
  });

/** Fresh from the server whenever it answers; the saved copy only when it can't be reached. There is no
 *  "too slow, use the copy" shortcut: a slow server must never make the app show (and then edit) old values. */
async function networkFirst(req: Request, cacheName: string): Promise<Response> {
  const cache = await caches.open(cacheName);
  const key = new URL(req.url).pathname;
  try {
    const res = await fetch(req);
    if (storable(res)) await cache.put(key, res.clone());
    // A proxy in front of a stopped server answers 502/503/504: treat that as unreachable too.
    if (res.status >= 502 && res.status <= 504) return (await cache.match(key)) ?? res;
    return res;
  } catch {
    return (await cache.match(key)) ?? offline('this page');
  }
}

async function cacheFirst(req: Request, cacheName: string): Promise<Response> {
  const cache = await caches.open(cacheName);
  const key = new URL(req.url).pathname;
  const hit = await cache.match(key);
  if (hit) return hit;
  try {
    const res = await fetch(req);
    if (storable(res)) await cache.put(key, res.clone());
    return res;
  } catch {
    return new Response('Offline, and this file isn’t saved on this device yet.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
}

/** Every address of the app opens the same saved page; the app reads the address itself. */
async function openApp(req: Request): Promise<Response> {
  const hit = await (await caches.open(SHELL)).match('/');
  if (hit) return hit;
  return fetch(req);
}

/** Android's share sheet posts here. The shared text and files are kept on the device until the app
 *  saves them as a page, so nothing is lost if the server can't be reached right now. */
async function receiveShare(req: Request): Promise<Response> {
  try {
    const form = await req.formData();
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const files = form.getAll('files').filter((f): f is File => f instanceof File && f.size > 0);
    const str = (k: string) => (typeof form.get(k) === 'string' ? (form.get(k) as string) : '');
    const meta = { title: str('title'), text: str('text'), url: str('url'), files: files.map((f) => ({ name: f.name || 'file', type: f.type, size: f.size })), at: Date.now() };
    const cache = await caches.open(SHARE_CACHE);
    await cache.put(`/__share/${id}/meta`, new Response(JSON.stringify(meta), { headers: { 'Content-Type': 'application/json' } }));
    for (const [i, f] of files.entries()) await cache.put(`/__share/${id}/file/${i}`, new Response(f, { headers: { 'Content-Type': f.type || 'application/octet-stream' } }));
    return Response.redirect(new URL(`/share?id=${id}`, sw.location.origin).href, 303);
  } catch {
    return Response.redirect(new URL('/share?failed=1', sw.location.origin).href, 303);
  }
}
