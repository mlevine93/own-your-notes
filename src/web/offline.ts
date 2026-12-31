// A copy of every page in this browser (IndexedDB), so notes can be read with no connection.
// Pages are copied in the background after the sidebar loads, newest change first, a few at a time.
// Editing offline still goes through the live document's own copy (y-indexeddb in PageView);
// this copy is only for reading pages that were never opened on this device.
// Databases are kept too (schema, views and every row's values), so they open with no connection.
import { api, type Page, type TreeItem } from './api';
import { fileUrls } from './swlogic';
import { inGroups } from './ingroups';

const DB = 'oyn-offline';
const PAGES = 'pages';
const META = 'meta';

let dbp: Promise<IDBDatabase> | null = null;
function open(): Promise<IDBDatabase> {
  return (dbp ??= new Promise((ok, bad) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore(PAGES);
      r.result.createObjectStore(META);
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => bad(r.error);
  }));
}

async function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((ok, bad) => {
    const t = db.transaction(store, mode);
    const r = fn(t.objectStore(store));
    t.oncomplete = () => ok(r.result);
    t.onerror = () => bad(t.error);
    t.onabort = () => bad(t.error);
  });
}

export type Kept<T> = { at: number; value: T };

export async function keepPage(p: Page) {
  try {
    await tx(PAGES, 'readwrite', (s) => s.put({ at: Date.now(), value: p } satisfies Kept<Page>, p.id));
  } catch {
    /* private mode or full: reading offline just won't have this page */
  }
}
export async function keptPage(id: string): Promise<Kept<Page> | undefined> {
  try {
    return await tx(PAGES, 'readonly', (s) => s.get(id));
  } catch {
    return undefined;
  }
}
export async function keepTree(tree: TreeItem[]) {
  try {
    await tx(META, 'readwrite', (s) => s.put({ at: Date.now(), value: tree } satisfies Kept<TreeItem[]>, 'tree'));
  } catch {
    /* ignore */
  }
}
export async function keptTree(): Promise<Kept<TreeItem[]> | undefined> {
  try {
    return await tx(META, 'readonly', (s) => s.get('tree'));
  } catch {
    return undefined;
  }
}

export type DbCopy = Awaited<ReturnType<typeof api.database>>;
/** What a database copy was made from: the newest change to it or its rows, and how many rows. */
export function dbSig(tree: TreeItem[], id: string) {
  let newest = 0;
  let n = 0;
  for (const t of tree) {
    if (t.id === id) newest = Math.max(newest, t.updated_at);
    else if (t.parent_id === id && t.is_row) {
      newest = Math.max(newest, t.updated_at);
      n++;
    }
  }
  return `${newest}:${n}`;
}
export async function keepDatabase(id: string, d: DbCopy, sig?: string) {
  try {
    await tx(META, 'readwrite', (s) => s.put({ at: Date.now(), value: d, sig }, 'db:' + id));
  } catch {
    /* ignore */
  }
}
export async function keptDatabase(id: string): Promise<(Kept<DbCopy> & { sig?: string }) | undefined> {
  try {
    return await tx(META, 'readonly', (s) => s.get('db:' + id));
  } catch {
    return undefined;
  }
}

/** True when the request never reached the server (as opposed to the server saying no). */
export const unreachable = (e: unknown) => e instanceof TypeError || (e as { status?: number })?.status === 502 || (e as { status?: number })?.status === 503 || (e as { status?: number })?.status === 504;

/**
 * Pictures and files on the copied pages: fetching them lets the service worker keep them. It isn't in
 * charge yet on someone's first visit, when most pages are copied, so what is done is remembered apart
 * from the pages and the rest is fetched on a later visit.
 */
async function keepPictures(tree: TreeItem[]) {
  if (!navigator.serviceWorker?.controller) return;
  try {
    const done: Record<string, number> = (await tx(META, 'readonly', (s) => s.get('pictures'))) ?? {};
    const next: Record<string, number> = {};
    let changed = false;
    let online = true;
    for (const t of tree) {
      if (done[t.id] === t.updated_at || !online) {
        if (done[t.id]) next[t.id] = done[t.id];
        continue;
      }
      const k = await keptPage(t.id);
      if (!k || k.value.updated_at < t.updated_at) continue;
      for (const u of fileUrls(k.value)) {
        if (await caches.match(u)) continue;
        const r = await fetch(u).catch(() => null);
        await r?.blob();
        // 503 is the service worker saying there is no connection. A file that is gone (404) isn't asked for again.
        if (!r || r.status >= 500) online = false;
      }
      if (!online) continue;
      next[t.id] = t.updated_at;
      changed = true;
    }
    if (changed) await tx(META, 'readwrite', (s) => s.put(next, 'pictures'));
  } catch {
    /* no room or private mode: pictures just won't show offline */
  }
}

let running = false;
let again: TreeItem[] | null = null;
/** Copy every page that changed since it was last copied. Safe to call often. */
export async function keepAll(tree: TreeItem[], onProgress?: (done: number, total: number) => void) {
  if (running) {
    again = tree;
    return;
  }
  running = true;
  try {
    const stale: { t: TreeItem; gen?: string }[] = [];
    for (const t of tree) {
      const k = await keptPage(t.id);
      if (!k || k.value.updated_at < t.updated_at) stale.push({ t, gen: k?.value.gen });
    }
    // Newest first: recently edited pages are the ones most likely to be needed offline.
    stale.sort((a, b) => b.t.updated_at - a.t.updated_at);
    let done = 0;
    // Four at a time: one at a time took about a minute per 1,000 pages, nearly all of it pauses. It stays
    // under the six connections a browser opens to one server, so opening a page never waits behind it.
    await inGroups(stale, 4, 50, async ({ t, gen }) => {
      try {
        // Keep the name of this device's live copy if the page was opened here before.
        const p = await api.pageCopy(t.id);
        await keepPage(gen ? { ...p, gen } : p);
      } catch (e) {
        if (unreachable(e)) return false; // offline now: try again next time
      }
      onProgress?.(++done, stale.length);
      return true;
    });
    await keepPictures(tree);
    // Databases: their rows and values, copied again when any row changed or was added or removed.
    for (const t of tree) {
      if (t.kind !== 'database') continue;
      const sig = dbSig(tree, t.id);
      if ((await keptDatabase(t.id))?.sig === sig) continue;
      try {
        await keepDatabase(t.id, await api.database(t.id), sig);
      } catch (e) {
        if (unreachable(e)) break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
  } finally {
    running = false;
    if (again) {
      const next = again;
      again = null;
      void keepAll(next, onProgress);
    }
  }
}

/** Close this tab's handle on the reading copy, so it can be deleted (sign-out). */
export async function closeOfflineCopy() {
  if (dbp) (await dbp.catch(() => null))?.close();
  dbp = null;
}
