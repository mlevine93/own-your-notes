// /files/ links have no server in the preview: open the copy kept in this browser instead.
// (Pictures inside pages go through public/files-sw.js.)
import { fileBlob } from './idb';

export function openFilesHere() {
  const id = (href: string) => {
    const u = new URL(href, location.href);
    return u.origin === location.origin ? u.pathname.match(/^\/files\/([^/]+)\//)?.[1] : undefined;
  };
  const show = async (fileId: string) => {
    const f = await fileBlob(fileId).catch(() => undefined);
    if (!f) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f.blob);
    a.download = f.name;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  };
  document.addEventListener('click', (e) => {
    const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
    const f = a && id(a.href);
    if (!f) return;
    e.preventDefault();
    e.stopPropagation();
    void show(f);
  }, true);
  const open = window.open.bind(window);
  window.open = (url?: string | URL, ...rest: any[]) => {
    const f = url ? id(String(url)) : undefined;
    if (!f) return open(url, ...rest);
    void show(f);
    return null;
  };
}
