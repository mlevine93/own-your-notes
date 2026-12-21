// The real server code (store.ts + routes.ts), running inside the browser on SQLite compiled to
// WebAssembly. Notes are kept in this browser's localStorage. Used only by the preview build.
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import { Hono } from 'hono';
import { migrate } from '../server/schema';
import { Store, NotFound, BadRequest } from '../server/store';
import { pageRoutes } from '../server/routes';
import { teamRoutes } from '../server/team-routes';
import { seed } from './seed';
import { demoAiRoutes } from './ai';
import { clearFiles, kvDel, kvGet, kvSet } from './idb';
import { openFilesHere } from './files-here';

type OoDb = any;

/** The small part of the better-sqlite3 API that store.ts uses. */
function adapt(db: OoDb, capi: any) {
  const bind = (st: any, p: unknown[]) => { if (p.length) st.bind(p); };
  return {
    prepare(sql: string) {
      return {
        get(...p: unknown[]) {
          const st = db.prepare(sql);
          try { bind(st, p); return st.step() ? st.get({}) : undefined; } finally { st.finalize(); }
        },
        all(...p: unknown[]) {
          const st = db.prepare(sql);
          const out: unknown[] = [];
          try { bind(st, p); while (st.step()) out.push(st.get({})); return out; } finally { st.finalize(); }
        },
        run(...p: unknown[]) {
          db.exec({ sql, bind: p.length ? p : undefined });
          return { changes: db.changes(), lastInsertRowid: Number(capi.sqlite3_last_insert_rowid(db.pointer)) };
        },
      };
    },
    exec(sql: string) { db.exec(sql); },
    pragma(s: string, o?: { simple: boolean }) {
      const rows = db.exec({ sql: `PRAGMA ${s}`, rowMode: 'array', returnValue: 'resultRows' });
      return o?.simple ? rows[0]?.[0] : rows;
    },
    transaction<T extends unknown[], R>(fn: (...a: T) => R) {
      return (...a: T): R => {
        db.exec('SAVEPOINT oyn');
        try {
          const r = fn(...a);
          db.exec('RELEASE oyn');
          return r;
        } catch (e) {
          db.exec('ROLLBACK TO oyn; RELEASE oyn');
          throw e;
        }
      };
    },
  };
}

const ready = (db: OoDb, sqlite3: any) => {
  const adb = adapt(db, sqlite3.capi);
  adb.pragma('foreign_keys = ON');
  migrate(adb);
  return new Store(adb as never);
};

let wasm: Promise<any> | null = null;
const sqlite = () => (wasm ??= (sqlite3InitModule as any)());

/**
 * Notes brought in from a Notion export. localStorage holds about 5 MB, too little for a real workspace, so
 * these live in memory with the whole database file kept in IndexedDB. `keep` resolves once it's stored there.
 */
export async function openImported(bytes: Uint8Array | null) {
  const sqlite3 = await sqlite();
  const db: OoDb = new sqlite3.oo1.DB(':memory:');
  if (bytes) {
    const p = sqlite3.wasm.allocFromTypedArray(bytes);
    const flags = sqlite3.capi.SQLITE_DESERIALIZE_FREEONCLOSE | sqlite3.capi.SQLITE_DESERIALIZE_RESIZEABLE;
    db.checkRc(sqlite3.capi.sqlite3_deserialize(db.pointer, 'main', p, bytes.length, bytes.length, flags));
  }
  const store = ready(db, sqlite3);
  const write = () => kvSet('notes.db', sqlite3.capi.sqlite3_js_db_export(db.pointer));
  let writing: Promise<void> | null = null;
  let next: Promise<void> | null = null;
  // Saves asked for while one is being written share the next one, which has all of their changes.
  const keep = (): Promise<void> => {
    if (!writing) return (writing = write().finally(() => (writing = null)));
    return (next ??= writing.catch(() => undefined).then(() => { next = null; return keep(); }));
  };
  return { db, store, keep };
}

export async function startBackend() {
  const sqlite3 = await sqlite();
  let db: OoDb;
  let store: Store;
  let kept = true;
  let keep: (() => Promise<void>) | null = null;
  const saved = await kvGet<Uint8Array>('notes.db').catch(() => undefined);
  if (saved) ({ db, store, keep } = await openImported(saved));
  else {
    try {
      db = new sqlite3.oo1.JsStorageDb('local'); // saved in localStorage as you type
    } catch {
      db = new sqlite3.oo1.DB(':memory:');
      kept = false;
    }
    store = ready(db, sqlite3);
    if (!store.tree().length) seed(store);
  }

  const app = new Hono();
  app.onError((err, c) => {
    if (err instanceof NotFound) return c.json({ error: err.message }, 404);
    if (err instanceof BadRequest) return c.json({ error: err.message }, 400);
    console.error(err);
    return c.json({ error: String((err as Error).message || err) }, 500);
  });
  app.get('/api/session', (c) => c.json({ needsPassword: false, signedIn: true }));
  app.get('/api/health', (c) => c.json({ ok: true }));
  pageRoutes(app, store, { gen: () => undefined, refresh: () => undefined, beforeEmptyTrash: () => undefined });
  teamRoutes(app, store, () => 'owner'); // people to @-mention (the preview has one: the owner)
  demoAiRoutes(app, store);

  const real = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const u = new URL(url, 'http://local');
    if (!u.pathname.startsWith('/api/')) return real(input, init);
    const req = new Request(new URL(u.pathname + u.search, 'http://local'), init);
    const answer = Promise.resolve(app.fetch(req));
    if (!keep || req.method === 'GET') return answer;
    // With imported notes, a change counts as saved once it's stored on this device, not just in memory.
    return answer.then(async (r) => {
      if (!r.ok) return r;
      try {
        await keep!();
        return r;
      } catch {
        return Response.json({ error: 'This browser is out of space, so that change is not saved. Copy it somewhere safe.' }, { status: 507 });
      }
    });
  };
  if (saved) openFilesHere();

  /** Start over with the sample notes. */
  const reset = async () => {
    if (saved) {
      await kvDel('notes.db');
      await clearFiles();
      location.reload();
      return;
    }
    try { db.exec('PRAGMA writable_schema = 1'); } catch { /* ignore */ }
    try { (db as any).clearStorage?.(); } catch { /* ignore */ }
    try { localStorage.removeItem('oyn:demo:started'); } catch { /* ignore */ }
    location.reload();
  };
  return { kept, reset, imported: !!saved };
}
