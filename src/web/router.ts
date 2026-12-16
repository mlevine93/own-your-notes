import { useEffect, useState } from 'react';

export function navigate(to: string) {
  if (location.pathname === to) return;
  history.pushState(null, '', to);
  window.dispatchEvent(new Event('oyn:navigate'));
}

export function usePath() {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const on = () => setPath(location.pathname);
    window.addEventListener('popstate', on);
    window.addEventListener('oyn:navigate', on);
    return () => {
      window.removeEventListener('popstate', on);
      window.removeEventListener('oyn:navigate', on);
    };
  }, []);
  return path;
}
