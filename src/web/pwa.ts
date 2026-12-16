// Installable app: service worker, "Install app", "New version ready", phone status bar colour.
// Not used in the in-browser preview (DEMO), which runs inside another page.
import { useSyncExternalStore } from 'react';
import { DEMO } from './demo';
import { flushMeta } from './api';
import { downloadAll, offlineSetting } from './offline';
import { isStandalone } from './platform';
export { isIosSafari, isStandalone } from './platform';

type InstallPrompt = Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> };

type State = { installPrompt: InstallPrompt | null; installed: boolean; updateReady: boolean; swActive: boolean };
let state: State = { installPrompt: null, installed: false, updateReady: false, swActive: false };
const listeners = new Set<() => void>();
const set = (p: Partial<State>) => {
  state = { ...state, ...p };
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
export const usePwa = () => useSyncExternalStore(subscribe, () => state);

let registration: ServiceWorkerRegistration | null = null;

export function startPwa() {
  if (DEMO) return;
  syncThemeColor();
  set({ installed: isStandalone() });
  matchMedia?.('(display-mode: standalone)').addEventListener?.('change', () => set({ installed: isStandalone() }));
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // show our own "Install app" instead of the browser's mini bar
    set({ installPrompt: e as InstallPrompt });
  });
  window.addEventListener('appinstalled', () => set({ installPrompt: null, installed: true }));
  if (!('serviceWorker' in navigator) || !import.meta.env.PROD) return;
  void register();
}

async function register() {
  try {
    const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    registration = reg;
    const check = () => {
      if (reg.waiting && navigator.serviceWorker.controller) set({ updateReady: true });
    };
    check();
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => {
        if (w.state === 'installed') check();
      });
    });
    await navigator.serviceWorker.ready;
    set({ swActive: true });
    // Keep the files this page loaded before the worker was in charge (e.g. the editor's translation).
    const urls = performance.getEntriesByType('resource').map((r) => r.name).filter((n) => new URL(n).pathname.startsWith('/assets/'));
    navigator.serviceWorker.controller?.postMessage({ type: 'CACHE_URLS', urls });
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!navigator.serviceWorker.controller) return;
      set({ swActive: true });
      if (state.updateReady) location.reload(); // only after the person chose "Reload"
      else {
        // First time in charge: keep what this visit already showed, so it opens offline from now on.
        navigator.serviceWorker.controller.postMessage({ type: 'CACHE_URLS', urls });
        void fetch('/api/tree').catch(() => undefined);
        const open = location.pathname.match(/^\/p\/([\w-]+)$/)?.[1];
        if (open) void fetch(`/api/pages/${open}`).catch(() => undefined);
      }
    });
    // Look for a new version now and then, and when the app comes back to the front.
    window.setInterval(() => void reg.update().catch(() => undefined), 60 * 60 * 1000);
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void reg.update().catch(() => undefined));
    keepOfflineCopiesFresh();
  } catch {
    // http on a network address, or the browser refused: the app still works, just not offline.
  }
}

/** "Reload" on the New version prompt: send waiting title changes first, then switch and reload. */
export async function applyUpdate() {
  const w = registration?.waiting;
  if (!w) return location.reload();
  await Promise.race([flushMeta().catch(() => undefined), new Promise((r) => setTimeout(r, 3000))]);
  w.postMessage({ type: 'SKIP_WAITING' });
}

export async function promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  const p = state.installPrompt;
  if (!p) return 'unavailable';
  await p.prompt();
  const { outcome } = await p.userChoice;
  set({ installPrompt: null, installed: outcome === 'accepted' || state.installed });
  return outcome;
}

/** With "Keep all pages available offline" on, download changed pages when the app opens and comes back online. */
let running = false;
function keepOfflineCopiesFresh() {
  const go = async () => {
    const s = offlineSetting();
    if (!s.on || running || !navigator.onLine) return;
    if (s.last && Date.now() - s.last < 10 * 60 * 1000) return;
    running = true;
    try {
      await downloadAll(() => undefined);
    } catch {
      /* try again next time */
    }
    running = false;
  };
  window.setTimeout(() => void go(), 5000);
  window.addEventListener('online', () => void go());
}

/** The phone's status bar follows the app's theme (including a theme picked in the sidebar, not just the device's). */
function syncThemeColor() {
  const apply = () => {
    const color = document.documentElement.dataset.theme === 'dark' ? '#0f151b' : '#f7f5ef';
    const tags = document.querySelectorAll('meta[name="theme-color"]');
    tags.forEach((m, i) => (i === 0 ? (m.removeAttribute('media'), m.setAttribute('content', color)) : m.remove()));
    if (!tags.length) {
      const m = document.createElement('meta');
      m.name = 'theme-color';
      m.content = color;
      document.head.appendChild(m);
    }
  };
  apply();
  new MutationObserver(apply).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}
