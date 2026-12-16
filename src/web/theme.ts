import { useSyncExternalStore } from 'react';

export type ThemeChoice = 'auto' | 'light' | 'dark';
const KEY = 'oyn:theme';
const media = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
const listeners = new Set<() => void>();

export function themeChoice(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : 'auto';
  } catch {
    return 'auto';
  }
}
export function resolvedTheme(): 'light' | 'dark' {
  const c = themeChoice();
  return c === 'auto' ? (media?.matches ? 'dark' : 'light') : c;
}
function apply() {
  document.documentElement.dataset.theme = resolvedTheme();
  listeners.forEach((l) => l());
}
export function setTheme(c: ThemeChoice) {
  try {
    if (c === 'auto') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, c);
  } catch {
    /* private mode: still switch for this visit */
  }
  apply();
}
/** Call once at start-up, before the first render, so the page never flashes the wrong theme. */
export function initTheme() {
  apply();
  media?.addEventListener('change', apply);
}
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
export const useTheme = () => useSyncExternalStore(subscribe, resolvedTheme);
export const useThemeChoice = () => useSyncExternalStore(subscribe, themeChoice);
