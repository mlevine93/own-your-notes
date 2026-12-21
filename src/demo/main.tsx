// Entry for the in-browser preview: start the local backend, then the normal app.
// With ?import in the address (the Notion Checkup's "Open my notes" button) a Notion export is brought in first.
import { startBackend } from './backend';

const root = document.getElementById('root')!;

async function start() {
  let openId: string | null = null;
  if (new URLSearchParams(location.search).has('import')) {
    const { importScreen } = await import('./import/screen');
    openId = await importScreen(root);
    history.replaceState(null, '', location.pathname); // a reload opens the notes, not the import
  }
  root.innerHTML = '<p style="padding:48px;font:16px system-ui;color:#4a5361">Opening the preview…</p>';
  (window as any).__oynDemo = await startBackend();
  if (openId) (await import('../web/router')).navigate(`/p/${openId}`);
  await import('../web/main');
}

start().catch((e) => {
  root.textContent = 'The preview could not start in this browser: ' + (e as Error).message;
});
