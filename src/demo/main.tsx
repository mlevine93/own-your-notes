// Entry for the in-browser preview: start the local backend, then the normal app.
import { startBackend } from './backend';

const root = document.getElementById('root')!;
root.innerHTML = '<p style="padding:48px;font:16px system-ui;color:#4a5361">Opening the preview…</p>';
startBackend()
  .then(async (b) => {
    (window as any).__oynDemo = b;
    await import('../web/main');
  })
  .catch((e) => {
    root.textContent = 'The preview could not start in this browser: ' + (e as Error).message;
  });
