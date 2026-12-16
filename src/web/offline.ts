// "Keep all pages available offline": downloads every page (through the service worker, which saves
// each answer) so the whole workspace can be read with no connection.
import { DATA_CACHE } from './swlogic';

type Item = { id: string; kind: string; updated_at: number };

/** Addresses to fetch for one page so it opens offline. */
export function pageUrls(t: Item): string[] {
  const u = [`/api/pages/${t.id}`, `/api/pages/${t.id}/backlinks`];
  if (t.kind === 'database') u.push(`/api/databases/${t.id}`);
  return u;
}

/** Uploaded files a page shows (images, files, cover), so they open offline too. */
export function fileUrls(page: { cover?: string | null; content?: any[] }): string[] {
  const out = new Set<string>();
  const add = (v: unknown) => typeof v === 'string' && v.startsWith('/files/') && out.add(v.split('#')[0]);
  add(page.cover);
  const walk = (blocks: any[] | undefined) => {
    for (const b of blocks ?? []) {
      add(b?.props?.url);
      walk(b?.children);
    }
  };
  walk(page.content);
  return [...out];
}

/** Pages whose saved copy is missing or older than the server's. */
export function needsDownload(tree: Item[], saved: Map<string, number>): Item[] {
  return tree.filter((t) => saved.get(t.id) !== t.updated_at);
}

const KEY = 'oyn:offline-all';
export type OfflineSetting = { on: boolean; last?: number; pages?: number };
export function offlineSetting(): OfflineSetting {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '') as OfflineSetting;
  } catch {
    return { on: false };
  }
}
export function setOfflineSetting(s: OfflineSetting) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage full: the setting just isn't remembered */
  }
}

export type Progress = { done: number; total: number; failed: number };

/** Download every page that changed since it was last saved here. Needs the service worker in charge. */
export async function downloadAll(onProgress: (p: Progress) => void, signal?: AbortSignal): Promise<Progress> {
  if (!navigator.serviceWorker?.controller) throw new Error('Offline copies need the app to be opened over https (or on this computer at localhost).');
  const res = await fetch('/api/tree');
  if (!res.ok) throw new Error(res.status === 401 ? 'Sign in first.' : 'Couldn’t reach the server.');
  if (res.headers.get('X-Oyn-Offline')) throw new Error('You’re offline. Connect to download your pages.');
  const tree: Item[] = await res.json();
  void fetch('/api/templates').catch(() => undefined);
  const cache = await caches.open(DATA_CACHE);
  const saved = new Map<string, number>();
  for (const t of tree) {
    const hit = await cache.match(`/api/pages/${t.id}`);
    if (!hit) continue;
    try {
      saved.set(t.id, (await hit.json()).updated_at);
    } catch {
      /* unreadable copy: download again */
    }
  }
  const todo = needsDownload(tree, saved);
  const p: Progress = { done: tree.length - todo.length, total: tree.length, failed: 0 };
  onProgress({ ...p });
  let next = 0;
  const worker = async () => {
    while (next < todo.length && !signal?.aborted) {
      const t = todo[next++];
      try {
        const [page] = await Promise.all(pageUrls(t).map(async (u, i) => {
          const r = await fetch(u);
          if (!r.ok || r.headers.get('X-Oyn-Offline')) throw new Error(String(r.status));
          return i === 0 ? r.json() : null;
        }));
        await Promise.all(fileUrls(page).map((u) => fetch(u).then((r) => r.blob())));
      } catch {
        p.failed++;
      }
      p.done++;
      onProgress({ ...p });
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  setOfflineSetting({ on: true, last: Date.now(), pages: tree.length });
  return p;
}
