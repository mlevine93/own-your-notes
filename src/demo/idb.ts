// The preview's IndexedDB: a Notion export handed over by the Notion Checkup, the notes made from it, and its
// pictures and files. site/checkup (src/checkup/page.ts) writes the hand-over; public/files-sw.js reads files.
const NAME = 'oyn-try';

let conn: Promise<IDBDatabase> | null = null;
function open(): Promise<IDBDatabase> {
  return (conn ??= new Promise<IDBDatabase>((ok, bad) => {
    const r = indexedDB.open(NAME, 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('kv');
      r.result.createObjectStore('files');
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => bad(r.error);
  }).catch((e) => { conn = null; throw e; }));
}

async function run<T>(store: 'kv' | 'files', mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest | void): Promise<T> {
  const db = await open();
  return new Promise<T>((ok, bad) => {
    const tx = db.transaction(store, mode);
    const r = fn(tx.objectStore(store));
    tx.oncomplete = () => ok((r ? r.result : undefined) as T);
    tx.onabort = tx.onerror = () => bad(tx.error ?? new Error('This browser is out of space.'));
  });
}

/** 'handoff': File[] from the Checkup. 'notes.db': the imported notes as one SQLite file. */
type Key = 'handoff' | 'notes.db';
export const kvGet = <T>(k: Key) => run<T | undefined>('kv', 'readonly', (s) => s.get(k));
export const kvSet = (k: Key, v: unknown) => run<void>('kv', 'readwrite', (s) => { s.put(v, k); });
export const kvDel = (k: Key) => run<void>('kv', 'readwrite', (s) => { s.delete(k); });

export type KeptFile = { name: string; blob: Blob };
export const keepFile = (id: string, f: KeptFile) => run<void>('files', 'readwrite', (s) => { s.put(f, id); });
export const fileBlob = (id: string) => run<KeptFile | undefined>('files', 'readonly', (s) => s.get(id));
export const clearFiles = () => run<void>('files', 'readwrite', (s) => { s.clear(); });
