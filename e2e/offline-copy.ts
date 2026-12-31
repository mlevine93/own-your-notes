import type { Page } from '@playwright/test';

/**
 * Read this browser's offline copy (src/web/offline.ts): one record of a store, or how many it holds.
 * Answers undefined until the app has made the database. Opening it before then would create an empty
 * one in the app's place, with no stores in it, and the app could never keep anything on that device.
 */
export function offlineCopy<T = any>(page: Page, store: 'pages' | 'meta', key: string): Promise<T | undefined> {
  return page.evaluate(read, { store, key }) as Promise<T | undefined>;
}
export async function offlineCount(page: Page, store: 'pages' | 'meta'): Promise<number> {
  return ((await page.evaluate(read, { store, key: null })) as number | undefined) ?? 0;
}

async function read({ store, key }: { store: string; key: string | null }) {
  if (!(await indexedDB.databases()).some((d) => d.name === 'oyn-offline')) return undefined;
  return new Promise<unknown>((ok, bad) => {
    const r = indexedDB.open('oyn-offline');
    r.onerror = () => bad(r.error);
    r.onsuccess = () => {
      const s = r.result.transaction(store).objectStore(store);
      const q = key === null ? s.count() : s.get(key);
      q.onsuccess = () => ok(q.result);
      q.onerror = () => bad(q.error);
      r.result.close(); // closes once the read is done
    };
  });
}
