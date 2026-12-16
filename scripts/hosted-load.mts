// Load test for hosted mode. Starts the built server (dist/server.js) in hosted mode as its own
// process, signs up many customers, then has some of them type live (two devices each, so we can
// time how fast a keystroke reaches the other device) while also loading the sidebar and searching.
// Afterwards it checks every typed character was saved. Prints a JSON report.
//
//   npm run build && npx tsx scripts/hosted-load.mts [customers=300] [active=100] [seconds=60]
//
// Numbers depend on the machine. Run it on the server size you plan to buy before trusting them.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';

const [customers = 300, active = 100, seconds = 60] = process.argv.slice(2).map(Number);
const PORT = 4300 + Math.floor(Math.random() * 500);
const DOMAIN = 'load.test';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-load-'));
const agent = new http.Agent({ keepAlive: true, maxSockets: 256 });

const server = spawn(process.execPath, ['dist/server.js'], {
  env: { ...process.env, OYN_HOSTED_DOMAIN: DOMAIN, OYN_HOSTED_SCHEME: 'http', OYN_HOSTED_FREE: '1', OYN_HOSTED_SIGNUPS_PER_HOUR: '100000', OYN_HOSTED_DIR: dir, PORT: String(PORT), OYN_HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise<void>((resolve, reject) => {
  server.stdout!.on('data', (d) => String(d).includes('is running') && resolve());
  server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
});

function req(sub: string, method: string, p: string, body?: unknown, cookie?: string): Promise<{ status: number; json: any; cookie?: string; ms: number }> {
  const t0 = performance.now();
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request(
      { host: '127.0.0.1', port: PORT, method, path: p, agent, headers: { host: `${sub ? sub + '.' : ''}${DOMAIN}`, ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}), ...(cookie ? { cookie } : {}) } },
      (res) => {
        let s = '';
        res.on('data', (c) => (s += c));
        res.on('end', () => {
          let json: any = null;
          try {
            json = JSON.parse(s);
          } catch {}
          const sc = res.headers['set-cookie']?.map((c) => c.split(';')[0]).find((c) => c.startsWith('oyn_s='));
          resolve({ status: res.statusCode ?? 0, json, cookie: sc, ms: performance.now() - t0 });
        });
      },
    );
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

// /proc numbers for the server process: resident memory and CPU time.
const pageKb = 4;
const hz = 100;
function proc() {
  const stat = fs.readFileSync(`/proc/${server.pid}/stat`, 'utf8').split(') ')[1].split(' ');
  const cpu = (Number(stat[11]) + Number(stat[12])) / hz; // utime + stime, seconds
  const rssMb = (Number(stat[21]) * pageKb) / 1024;
  return { cpu, rssMb };
}
const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] * 10) / 10 : null;
};

// Any failure stops the server too, so nothing is left running.
const fail = (e: unknown) => {
  console.error(e);
  server.kill('SIGTERM');
  process.exit(1);
};
process.on('unhandledRejection', fail);
process.on('uncaughtException', fail);

const report: any = { customers, active, seconds, cpus: os.cpus().length, cpuModel: os.cpus()[0]?.model, node: process.version };
report.idle = proc();

// 1. Sign up and sign in everyone; give each customer a few pages.
const t0 = performance.now();
const people: { slug: string; cookie: string; page: string }[] = [];
const para = (t: string) => [{ type: 'paragraph', content: [{ type: 'text', text: t, styles: {} }], children: [] }];
for (let i = 0; i < customers; i += 20) {
  await Promise.all(
    Array.from({ length: Math.min(20, customers - i) }, async (_, k) => {
      const slug = `cust-${i + k}`;
      const s = await req('', 'POST', '/api/hosted/signup', { slug, name: `Person ${i + k}`, email: `${slug}@example.com`, password: 'load test password' });
      if (s.status !== 200) throw new Error(`signup ${slug}: ${s.status} ${JSON.stringify(s.json)}`);
      const l = await req(slug, 'POST', '/api/login', { email: `${slug}@example.com`, password: 'load test password' });
      const cookie = l.cookie!;
      let page = '';
      for (let n = 0; n < 10; n++) {
        const p = await req(slug, 'POST', '/api/pages', { title: `Page ${n}`, content: para(`Notes for page ${n} of ${slug}. `.repeat(20)) }, cookie);
        if (n === 0) page = p.json.id;
      }
      people.push({ slug, cookie, page });
    }),
  );
}
people.sort((a, b) => Number(a.slug.slice(5)) - Number(b.slug.slice(5)));
report.setupSeconds = Math.round((performance.now() - t0) / 100) / 10;
report.afterSignup = proc();

// 2. Live typing: two devices per active customer.
const withHeaders = (host: string, cookie: string) =>
  class extends WebSocket {
    constructor(url: string, protocols?: string | string[]) {
      super(url, protocols, { headers: { host, cookie } });
    }
  };
function connect(p: (typeof people)[number], client: string) {
  const doc = new Y.Doc();
  const websocketProvider = new HocuspocusProviderWebsocket({ url: `ws://127.0.0.1:${PORT}/collab?client=${client}`, WebSocketPolyfill: withHeaders(`${p.slug}.${DOMAIN}`, p.cookie) });
  const provider = new HocuspocusProvider({ websocketProvider, name: p.page, document: doc });
  provider.attach(); // a provider given its own socket doesn't connect until attached
  const synced = new Promise<void>((r, j) => {
    provider.on('synced', () => r());
    setTimeout(() => j(new Error(`sync timeout ${p.slug}`)), 20_000);
  });
  return { doc, provider, synced, websocketProvider };
}
function firstText(doc: Y.Doc): Y.XmlText | null {
  const walk = (n: any): Y.XmlText | null => {
    if (n instanceof Y.XmlText) return n;
    for (const c of n.toArray?.() ?? []) {
      const f = walk(c);
      if (f) return f;
    }
    return null;
  };
  return walk(doc.getXmlFragment('document-store'));
}

const typing = people.slice(0, active);
const devices = typing.map((p) => ({ p, a: connect(p, `a-${p.slug}`), b: connect(p, `b-${p.slug}`), typed: '' }));
await Promise.all(devices.flatMap((d) => [d.a.synced, d.b.synced]));
report.afterConnect = proc();

const delivery: number[] = [];
const rest: number[] = [];
let errors = 0;
const sentAt = new Map<string, number>();
for (const d of devices) {
  firstText(d.b.doc)!.observe(() => {
    const text = firstText(d.b.doc)!.toString();
    const m = /\[(\d+)\]$/.exec(text);
    if (m && sentAt.has(`${d.p.slug}:${m[1]}`)) {
      delivery.push(performance.now() - sentAt.get(`${d.p.slug}:${m[1]}`)!);
      sentAt.delete(`${d.p.slug}:${m[1]}`);
    }
  });
}
const cpu0 = proc();
const started = performance.now();
let peakRss = cpu0.rssMb;
const sampler = setInterval(() => (peakRss = Math.max(peakRss, proc().rssMb)), 1000);
const end = started + seconds * 1000;
let seq = 0;
await Promise.all(
  devices.map(async (d, i) => {
    await new Promise((r) => setTimeout(r, (i * 37) % 1000));
    let tick = 0;
    while (performance.now() < end) {
      // A burst of typing: a word every ~300 ms, each tagged so the other device can time it.
      const n = ++seq;
      const t = firstText(d.a.doc)!;
      const word = ` w${n}[${n}]`;
      sentAt.set(`${d.p.slug}:${n}`, performance.now());
      t.insert(t.length, word);
      d.typed += word;
      tick++;
      if (tick % 15 === 0) {
        const r = await req(d.p.slug, 'GET', '/api/tree', undefined, d.p.cookie).catch(() => null);
        if (!r || r.status !== 200) errors++;
        else rest.push(r.ms);
      }
      if (tick % 30 === 0) {
        const r = await req(d.p.slug, 'GET', `/api/search?q=page`, undefined, d.p.cookie).catch(() => null);
        if (!r || r.status !== 200) errors++;
        else rest.push(r.ms);
      }
      await new Promise((r) => setTimeout(r, 300));
    }
  }),
);
clearInterval(sampler);
const cpu1 = proc();
const wall = (performance.now() - started) / 1000;
report.typing = {
  words: seq,
  wordsPerSecond: Math.round(seq / wall),
  deliveryMs: { p50: pct(delivery, 50), p95: pct(delivery, 95), p99: pct(delivery, 99), measured: delivery.length },
  restMs: { p50: pct(rest, 50), p95: pct(rest, 95), p99: pct(rest, 99), requests: rest.length },
  errors,
  serverCpuPercentOfOneCore: Math.round(((cpu1.cpu - cpu0.cpu) / wall) * 100),
  peakRssMb: Math.round(peakRss),
};

// 3. Disconnect, wait for saves, and check every word made it into the saved page.
for (const d of devices) {
  d.a.provider.destroy();
  d.b.provider.destroy();
  d.a.websocketProvider.destroy();
  d.b.websocketProvider.destroy();
}
await new Promise((r) => setTimeout(r, 12_000));
let missing = 0;
for (const d of devices) {
  const r = await req(d.p.slug, 'GET', `/api/pages/${d.p.page}`, undefined, d.p.cookie);
  const saved = JSON.stringify(r.json?.content ?? '');
  for (const w of d.typed.trim().split(' ')) if (!saved.includes(w)) missing++;
}
report.saved = { customersChecked: devices.length, missingWords: missing };
report.end = proc();

server.kill('SIGTERM');
await new Promise((r) => server.on('exit', r));
fs.rmSync(dir, { recursive: true, force: true });
console.log(JSON.stringify(report, null, 2));
process.exit(missing || errors ? 1 : 0);
