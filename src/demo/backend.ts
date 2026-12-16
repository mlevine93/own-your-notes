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

export async function startBackend() {
  const sqlite3: any = await (sqlite3InitModule as any)();
  let db: OoDb;
  let kept = true;
  try {
    db = new sqlite3.oo1.JsStorageDb('local'); // saved in localStorage as you type
  } catch {
    db = new sqlite3.oo1.DB(':memory:');
    kept = false;
  }
  const adb = adapt(db, sqlite3.capi);
  adb.pragma('foreign_keys = ON');
  migrate(adb);
  const store = new Store(adb as never);
  if (!store.tree().length) seed(store);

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
  demoAiRoutes(app, store);
  teamRoutes(app, store, () => 'owner'); // people to @-mention (the preview has one: the owner)

  const real = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const u = new URL(url, 'http://local');
    if (u.pathname.startsWith('/api/')) return Promise.resolve(app.fetch(new Request(new URL(u.pathname + u.search, 'http://local'), init)));
    return real(input, init);
  };

  /** Start over with the sample notes. */
  const reset = () => {
    try { db.exec('PRAGMA writable_schema = 1'); } catch { /* ignore */ }
    try { (db as any).clearStorage?.(); } catch { /* ignore */ }
    try { localStorage.removeItem('oyn:demo:started'); } catch { /* ignore */ }
    location.reload();
  };
  return { kept, reset };
}
