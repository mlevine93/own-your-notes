// The installable-app parts of the interface: Install app, New version ready, Keep all pages offline,
// Share to Notes, the Back button when there's no browser bar, and the "New page" home screen shortcut.
import { useEffect, useRef, useState } from 'react';
import { api, clientId, type TreeItem } from './api';
import { navigate, usePath } from './router';
import { applyUpdate, isIosSafari, promptInstall, usePwa } from './pwa';
import { downloadAll, offlineSetting, setOfflineSetting, type Progress } from './offline';
import { findInbox, sharedBlocks, sharedTitle, type Shared, type SharedFile } from './share';
import { SHARE_CACHE } from './swlogic';

/** Sidebar control. Chrome/Edge/Android: the browser's own install dialog. iPhone/iPad Safari: the steps. */
export function InstallApp() {
  const { installPrompt, installed } = usePwa();
  const [steps, setSteps] = useState(false);
  const ios = isIosSafari(navigator.userAgent, navigator.maxTouchPoints);
  if (installed || (!installPrompt && !ios)) return null;
  return (
    <div className="install">
      <button
        type="button"
        className="btn-secondary install-btn"
        onClick={() => (installPrompt ? void promptInstall() : setSteps((v) => !v))}
        aria-expanded={installPrompt ? undefined : steps}
      >
        Install app
      </button>
      {steps && (
        <div className="install-steps" role="region" aria-label="How to install on iPhone or iPad">
          <ol>
            <li>Tap <b>Share</b> <ShareIcon /> in Safari. On iOS 26, tap <b>⋯</b> first, then <b>Share</b>.</li>
            <li>Scroll down and tap <b>Add to Home Screen</b> (under <b>More</b> if you don’t see it).</li>
            <li>Leave <b>Open as Web App</b> on if it’s shown, and tap <b>Add</b>. Notes then opens full screen from your home screen and works offline.</li>
          </ol>
        </div>
      )}
    </div>
  );
}

function ShareIcon() {
  return (
    <svg className="share-icon" viewBox="0 0 20 24" width="14" height="17" aria-label="(the square with an arrow pointing up)" role="img">
      <path d="M10 1v14M5 6l5-5 5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M6 10H3v13h14V10h-3" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
    </svg>
  );
}

/** Shown when a new version of the app has been downloaded. Reloads only when asked. */
export function UpdateBanner() {
  const { updateReady } = usePwa();
  const [busy, setBusy] = useState(false);
  if (!updateReady) return null;
  return (
    <div className="update-banner" role="status">
      <span>A new version of Notes is ready.</span>
      <button
        type="button"
        className="btn-primary btn-small"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void applyUpdate();
        }}
      >
        {busy ? 'Reloading…' : 'Reload'}
      </button>
    </div>
  );
}

/** With no browser bar (opened from the home screen) there's no Back button, so the app shows one. */
export function StandaloneBack() {
  const { installed } = usePwa();
  const path = usePath();
  if (!installed || path === '/') return null;
  return (
    <button type="button" className="btn-quiet back-btn" aria-label="Back" onClick={() => (history.length > 1 ? history.back() : navigate('/'))}>
      ‹ Back
    </button>
  );
}

/** Backups page card: download every page so the whole workspace reads with no connection. */
export function OfflineAllCard() {
  const { swActive } = usePwa();
  const [setting, setSetting] = useState(offlineSetting);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [usage, setUsage] = useState<string>('');
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  const measure = () =>
    navigator.storage?.estimate?.().then((e) => e.usage !== undefined && setUsage(`${(e.usage / 1024 / 1024).toFixed(1)} MB used on this device`)).catch(() => undefined);
  useEffect(() => void measure(), []);

  const run = async () => {
    setErr('');
    setBusy(true);
    abort.current = new AbortController();
    try {
      await navigator.storage?.persist?.().catch(() => false); // ask the browser not to clear it when space runs low
      const p = await downloadAll(setProgress, abort.current.signal);
      setSetting(offlineSetting());
      if (p.failed) setErr(`${p.failed} ${p.failed === 1 ? 'page' : 'pages'} couldn’t be downloaded. They’ll be tried again next time.`);
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
    void measure();
  };

  return (
    <section className="card offline-card" aria-label="Offline">
      <h2>Read everything offline</h2>
      <p className="muted">
        Pages you open are kept on this device. To have every page here, for a flight or a bad signal, turn this on. Changed pages are downloaded again when the app opens.
      </p>
      <label className="switch">
        <input
          type="checkbox"
          checked={setting.on}
          disabled={busy || !swActive}
          onChange={(e) => {
            if (e.target.checked) {
              const on = { ...offlineSetting(), on: true };
              setOfflineSetting(on); // remembered now, so an interrupted download carries on next time
              setSetting(on);
              void run();
            }
            else {
              abort.current?.abort();
              setOfflineSetting({ on: false });
              setSetting({ on: false });
              setProgress(null);
            }
          }}
        />
        <span>Keep all pages available offline</span>
      </label>
      {!swActive && <p className="small muted">Needs the app opened over https (or at localhost on this computer).</p>}
      {progress && (
        <div className="offline-progress" aria-live="polite">
          <progress max={progress.total || 1} value={progress.done} />
          <span className="small">{busy ? `Downloading… ${progress.done} of ${progress.total} pages` : `${progress.done - progress.failed} of ${progress.total} pages available offline`}</span>
        </div>
      )}
      {!progress && setting.on && setting.last && (
        <p className="small">{setting.pages} pages available offline. Last checked {new Date(setting.last).toLocaleString()}.</p>
      )}
      {setting.on && !busy && (
        <button type="button" className="btn-secondary btn-small" onClick={() => void run()}>Check for changes now</button>
      )}
      {usage && <p className="small muted">{usage}</p>}
      {err && <p className="bad small" role="alert">{err}</p>}
    </section>
  );
}

/** /new (the "New page" home screen shortcut): makes a page and opens it. */
export function NewPageRoute({ onCreated }: { onCreated: () => void }) {
  const [err, setErr] = useState('');
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    api
      .create({ title: '' })
      .then((p) => {
        onCreated();
        history.replaceState(null, '', `/p/${p.id}`); // so Back doesn't make another page
        window.dispatchEvent(new Event('oyn:navigate'));
      })
      .catch((e) => setErr((e as Error).message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (err) return <div className="empty"><h2>Couldn’t make a new page</h2><p>{err}</p></div>;
  return <div className="loading">Making a new page…</div>;
}

type Incoming = Shared & { files: File[] };

async function readShare(): Promise<Incoming | { error: string }> {
  const q = new URLSearchParams(location.search);
  if (q.get('failed')) return { error: 'Notes couldn’t read what was shared. Try sharing it again.' };
  const id = q.get('id');
  if (!id) return { title: q.get('title') ?? '', text: q.get('text') ?? '', url: q.get('url') ?? '', files: [] };
  const cache = await caches.open(SHARE_CACHE);
  const meta = await cache.match(`/__share/${id}/meta`);
  if (!meta) return { error: 'This share was already saved, or it was cleared from this device.' };
  const m = await meta.json();
  const files: File[] = [];
  for (const [i, f] of (m.files as { name: string; type: string }[]).entries()) {
    const r = await cache.match(`/__share/${id}/file/${i}`);
    if (r) files.push(new File([await r.blob()], f.name, { type: f.type }));
  }
  return { title: m.title ?? '', text: m.text ?? '', url: m.url ?? '', files };
}

async function forgetShare() {
  const id = new URLSearchParams(location.search).get('id');
  if (!id) return;
  const cache = await caches.open(SHARE_CACHE);
  for (const k of await cache.keys()) if (new URL(k.url).pathname.startsWith(`/__share/${id}/`)) await cache.delete(k);
}

const WHERE_KEY = 'oyn:share-where';

/** /share: what another app shared, saved as a new page where the person picks. */
export function ShareScreen({ tree, onSaved }: { tree: TreeItem[]; onSaved: () => void }) {
  const [incoming, setIncoming] = useState<Incoming | null>(null);
  const [err, setErr] = useState('');
  const [where, setWhere] = useState<'inbox' | 'top'>(() => (localStorage.getItem(WHERE_KEY) === 'top' ? 'top' : 'inbox'));
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    readShare()
      .then((r) => {
        if ('error' in r) setErr(r.error);
        else {
          setIncoming(r);
          setTitle(sharedTitle(r));
        }
      })
      .catch(() => setErr('Notes couldn’t read what was shared. Try sharing it again.'));
  }, []);
  const inbox = findInbox(tree);

  const save = async () => {
    if (!incoming) return;
    setBusy(true);
    setErr('');
    try {
      localStorage.setItem(WHERE_KEY, where);
      let parentId: string | null = null;
      if (where === 'inbox') parentId = inbox?.id ?? (await api.create({ title: 'Inbox' })).id;
      // The words go in first, so they're saved even if a file upload fails.
      const body = { parentId, title: title.trim() || sharedTitle(incoming), content: sharedBlocks(incoming) };
      const page = await api.create(body);
      if (incoming.files.length) {
        const up: SharedFile[] = [];
        for (const f of incoming.files) up.push({ ...(await api.upload(f, page.id)), name: f.name, type: f.type });
        await api.save(page.id, { baseRev: page.head_rev, content: sharedBlocks(incoming, up), clientId });
      }
      await forgetShare();
      onSaved();
      history.replaceState(null, '', `/p/${page.id}`);
      window.dispatchEvent(new Event('oyn:navigate'));
    } catch (e) {
      setErr(`Not saved yet: ${(e as Error).message}. What you shared is kept on this device; try again when you’re connected.`);
      setBusy(false);
    }
  };

  return (
    <div className="screen share-screen">
      <h1>Save to Notes</h1>
      {!incoming && !err && <p className="muted">Loading…</p>}
      {incoming && (
        <form className="card share-card" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <label className="lbl">Title<input className="field" value={title} onChange={(e) => setTitle(e.target.value)} /></label>
          {(incoming.text || incoming.url) && (
            <div className="share-preview">
              {incoming.text && <p>{incoming.text}</p>}
              {incoming.url && !incoming.text.includes(incoming.url) && <p className="share-url">{incoming.url}</p>}
            </div>
          )}
          {incoming.files.length > 0 && (
            <ul className="share-files">
              {incoming.files.map((f, i) => <li key={i}>{f.name} <span className="muted small">({Math.max(1, Math.round(f.size / 1024))} KB)</span></li>)}
            </ul>
          )}
          <fieldset className="share-where">
            <legend>Save it</legend>
            <label><input type="radio" name="where" checked={where === 'inbox'} onChange={() => setWhere('inbox')} /> In “Inbox”{!inbox && <span className="muted small"> (made for you)</span>}</label>
            <label><input type="radio" name="where" checked={where === 'top'} onChange={() => setWhere('top')} /> As a new top-level page</label>
          </fieldset>
          <div className="row-btns">
            <button className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save page'}</button>
            <button type="button" className="btn-secondary" disabled={busy} onClick={async () => { await forgetShare(); navigate('/'); }}>Discard</button>
          </div>
        </form>
      )}
      {err && <div className="error-banner" role="alert">{err}</div>}
    </div>
  );
}
