// What the service worker does with each request. Kept apart from sw.ts so it can be unit tested,
// and shared with the page (cache names, which addresses are kept for offline reading).

export const FILES_CACHE = 'oyn-files'; // uploaded images and files (their addresses never change)
export const SHARE_CACHE = 'oyn-share'; // things shared to the app, until they are saved as a page
export const SHELL_PREFIX = 'oyn-shell-'; // the app itself, one cache per version

export type Strategy =
  | 'share' // POST /share from the phone's share sheet
  | 'file' // saved copy first (never changes)
  | 'asset' // the app's own files: saved copy first
  | 'shell' // opening any address of the app: the saved app
  | 'pass'; // not touched: goes to the network as if there were no service worker

export function routeFor(method: string, url: URL, origin: string, mode: string): Strategy {
  if (url.origin !== origin) return 'pass';
  const p = url.pathname;
  if (method === 'POST' && p === '/share') return 'share';
  if (method !== 'GET') return 'pass';
  // The API is never stored here: offline reading is the IndexedDB copy in offline.ts, which also
  // works on plain-http installs where service workers can't run.
  if (p.startsWith('/api/')) return 'pass';
  if (p === '/collab' || p.startsWith('/collab/')) return 'pass';
  if (p.startsWith('/files/')) return 'file';
  if (p.startsWith('/assets/')) return 'asset';
  if (p === '/sw.js') return 'pass';
  if (mode === 'navigate') return 'shell';
  if (/^\/(favicon\.svg|manifest\.webmanifest|icons\/[\w.-]+)$/.test(p)) return 'asset';
  return 'pass';
}

/** Only complete, successful answers are stored: never a sign-in error (401), a redirect or a partial file. */
export function storable(res: { ok: boolean; status: number; type: string; redirected?: boolean }) {
  return res.ok && res.status === 200 && res.type === 'basic' && !res.redirected;
}

/** Which of the app's built files to save when it installs. Translations other than English load on demand
 *  (and are saved then), so a phone doesn't download 20 languages it will never use. */
export function precacheList(files: string[]): string[] {
  const keep = files.filter((f) => {
    if (!f.startsWith('assets/')) return /^(favicon\.svg|manifest\.webmanifest|icons\/.+\.png)$/.test(f);
    if (f.endsWith('.map')) return false;
    const name = f.slice('assets/'.length);
    // The speech-to-text engine (15 MB) is only fetched, and then kept, by people who use it.
    if (f.endsWith('.wasm') || name.startsWith('transcribe.worker')) return false;
    if (/^[a-z]{2}(-[A-Za-z]{2,4})?-[\w-]{8}-[\w-]{8}\.js$/.test(name) && !name.startsWith('en-')) return false;
    return true;
  });
  return ['/', ...keep.map((f) => '/' + f)].sort();
}

/** Uploaded files a page shows (images, files, cover). */
export function fileUrls(page: { cover?: string | null; content?: any[] }): string[] {
  const out = new Set<string>();
  const add = (v: unknown) => typeof v === 'string' && v.startsWith('/files/') && out.add(v.split('#')[0]);
  add(page.cover);
  const walk = (blocks: any[] | undefined) => {
    for (const b of blocks ?? []) {
      // An hour of sound is about 20 MB: recordings aren't copied to every device. Their words are.
      if (b?.type !== 'recording') add(b?.props?.url);
      walk(b?.children);
    }
  };
  walk(page.content);
  return [...out];
}
