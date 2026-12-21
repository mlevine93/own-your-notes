// Pictures and files from an imported Notion export, in the /try/ preview only. Pages there use the same
// /files/<id>/<name> addresses as the real app; this answers them from IndexedDB (src/demo/idb.ts).
// Every other request goes to the network untouched.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

const read = (id) =>
  new Promise((ok, bad) => {
    const r = indexedDB.open('oyn-try', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('kv'); r.result.createObjectStore('files'); };
    r.onerror = () => bad(r.error);
    r.onsuccess = () => {
      const db = r.result;
      const q = db.transaction('files').objectStore('files').get(id);
      q.onsuccess = () => { ok(q.result); db.close(); };
      q.onerror = () => { bad(q.error); db.close(); };
    };
  });

self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  const m = u.origin === self.location.origin && u.pathname.match(/^\/files\/([^/]+)\//);
  if (!m) return;
  e.respondWith(
    read(m[1]).then((f) => {
      if (!f) return new Response('Not found', { status: 404 });
      // An SVG or HTML file from someone's export must not run scripts on this site.
      const headers = { 'Content-Type': f.blob.type || 'application/octet-stream', 'Content-Security-Policy': 'sandbox', 'X-Content-Type-Options': 'nosniff', 'Accept-Ranges': 'bytes' };
      const range = /^bytes=(\d+)-(\d*)$/.exec(e.request.headers.get('range') || '');
      if (!range) return new Response(f.blob, { headers });
      // Safari only plays video that answers range requests.
      const from = Number(range[1]);
      const to = Math.min(range[2] ? Number(range[2]) : f.blob.size - 1, f.blob.size - 1);
      if (from > to) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${f.blob.size}` } });
      return new Response(f.blob.slice(from, to + 1, f.blob.type), { status: 206, headers: { ...headers, 'Content-Range': `bytes ${from}-${to}/${f.blob.size}` } });
    }),
  );
});
