import { useEffect, useState } from 'react';
import { DEMO } from './demo';

// The preview runs inside a page whose address it can't change, so it keeps the path in memory.
let memPath = '/';
const current = () => (DEMO ? memPath : location.pathname);

export function navigate(to: string) {
  if (current() === to) return;
  if (DEMO) memPath = to;
  else history.pushState(null, '', to);
  window.dispatchEvent(new Event('oyn:navigate'));
}

export function usePath() {
  const [path, setPath] = useState(current());
  useEffect(() => {
    const on = () => setPath(current());
    window.addEventListener('popstate', on);
    window.addEventListener('oyn:navigate', on);
    return () => {
      window.removeEventListener('popstate', on);
      window.removeEventListener('oyn:navigate', on);
    };
  }, []);
  return path;
}
