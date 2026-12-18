// /quick: the small "Quick note" window. Type, save, and it lands as a new page in "Inbox".
// Also lists favorites and recently edited pages, so one click opens them.
//
// The desktop app shows this page in its own small window (Ctrl+Alt+N or the tray icon). There it
// opens pages and hides itself by going to /quick/open/<id> and /quick/hide, which the app catches
// (see desktop/src-tauri/src/quick.rs). In a browser those addresses just open the page here.
import { useEffect, useRef, useState } from 'react';
import { api, type TreeItem } from './api';
import { navigate } from './router';
import { findInbox, sharedBlocks, sharedTitle } from './share';
import { Logo } from './App';

/** What's typed is kept on this device until it's saved, so closing the window or a lost connection never loses it. */
export const QUICK_DRAFT_KEY = 'oyn:quick-draft';
const IN_APP_KEY = 'oyn:quick-in-app';

/** Other windows of this app (the main window) refresh their page list when this says so. */
export const CHANGES_CHANNEL = 'oyn:changes';

/** True when the desktop app opened this window (it adds ?app=desktop). Kept for reloads. */
function inDesktopApp() {
  if (new URLSearchParams(location.search).get('app') === 'desktop') sessionStorage.setItem(IN_APP_KEY, '1');
  return sessionStorage.getItem(IN_APP_KEY) === '1';
}

/** The new page for a quick note: the first line is the title, the rest is the body. */
export function quickPage(text: string) {
  const s = { title: '', text, url: '' };
  return { title: sharedTitle(s), content: sharedBlocks(s) };
}

/** Favorites first (in their order), then the most recently edited pages that aren't favorites. */
export function quickLists(tree: TreeItem[], recentCount = 6) {
  const pages = tree.filter((t) => !t.is_row);
  const favorites = pages.filter((t) => t.favorite != null).sort((a, b) => a.favorite! - b.favorite!);
  const inbox = findInbox(tree);
  const recent = pages
    .filter((t) => t.favorite == null && t.id !== inbox?.id)
    .sort((a, b) => b.updated_at - a.updated_at)
    .slice(0, recentCount);
  return { favorites, recent };
}

export function QuickCapture() {
  const desktop = useRef(inDesktopApp()).current;
  const [text, setText] = useState(() => localStorage.getItem(QUICK_DRAFT_KEY) ?? '');
  const [tree, setTree] = useState<TreeItem[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [saved, setSaved] = useState<{ id: string; title: string } | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  const load = () => api.tree().then(setTree).catch(() => setTree((t) => t ?? []));
  useEffect(() => {
    void load();
    document.title = 'Quick note · Own Your Notes';
    // The desktop app says when it shows this window again: start typing at once, with fresh lists.
    const shown = () => {
      box.current?.focus();
      void load();
    };
    window.addEventListener('oyn:quick-shown', shown);
    window.addEventListener('focus', shown);
    return () => {
      window.removeEventListener('oyn:quick-shown', shown);
      window.removeEventListener('focus', shown);
    };
  }, []);

  const change = (v: string) => {
    setText(v);
    setSaved(null);
    if (v) localStorage.setItem(QUICK_DRAFT_KEY, v);
    else localStorage.removeItem(QUICK_DRAFT_KEY);
  };

  const open = (id: string) => {
    if (desktop) location.assign(`/quick/open/${id}`);
    else navigate(`/p/${id}`);
  };

  const save = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setErr('');
    try {
      const t = tree ?? (await api.tree());
      const parentId = findInbox(t)?.id ?? (await api.create({ title: 'Inbox' })).id;
      const page = await api.create({ parentId, ...quickPage(text) });
      // Only now is it safe to forget the draft.
      localStorage.removeItem(QUICK_DRAFT_KEY);
      setText('');
      setSaved({ id: page.id, title: page.title || 'Untitled' });
      try {
        const ch = new BroadcastChannel(CHANGES_CHANNEL);
        ch.postMessage('tree');
        ch.close();
      } catch {
        /* older browsers: the main window refreshes on its own later */
      }
      void load();
    } catch (e) {
      setErr(`Not saved yet: ${(e as Error).message}. Your note is kept on this device; try again in a moment.`);
    } finally {
      setBusy(false);
      box.current?.focus();
    }
  };

  const lists = tree ? quickLists(tree) : null;
  return (
    <div
      className="quick"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && desktop) location.assign('/quick/hide');
      }}
    >
      <header className="quick-head">
        <Logo />
        <strong>Quick note</strong>
        {!desktop && (
          <a href="/" className="quick-home" onClick={(e) => { e.preventDefault(); navigate('/'); }}>All notes</a>
        )}
      </header>
      <form
        className="quick-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <textarea
          ref={box}
          className="field quick-text"
          aria-label="Quick note"
          placeholder="Type a note. The first line becomes its title."
          autoFocus
          value={text}
          onChange={(e) => change(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void save();
            }
          }}
        />
        <div className="quick-actions">
          <button className="btn-primary" disabled={busy || !text.trim()}>{busy ? 'Saving…' : 'Save to Inbox'}</button>
          <span className="muted small"><kbd>Ctrl</kbd> + <kbd>Enter</kbd></span>
        </div>
        {saved && (
          <p className="quick-saved" role="status">
            Saved to Inbox as “{saved.title}”.{' '}
            <a href={`/p/${saved.id}`} onClick={(e) => { e.preventDefault(); open(saved.id); }}>Open it</a>
          </p>
        )}
        {err && <div className="error-banner" role="alert">{err}</div>}
      </form>
      {lists && (lists.favorites.length > 0 || lists.recent.length > 0) && (
        <nav className="quick-lists" aria-label="Pages">
          {lists.favorites.length > 0 && <QuickList title="Favorites" items={lists.favorites} open={open} />}
          {lists.recent.length > 0 && <QuickList title="Recent" items={lists.recent} open={open} />}
        </nav>
      )}
    </div>
  );
}

function QuickList({ title, items, open }: { title: string; items: TreeItem[]; open: (id: string) => void }) {
  return (
    <section>
      <h2>{title}</h2>
      <ul>
        {items.map((t) => (
          <li key={t.id}>
            <a href={`/p/${t.id}`} onClick={(e) => { e.preventDefault(); open(t.id); }}>
              <span className="quick-icon" aria-hidden="true">{t.icon || '·'}</span>
              {t.title || 'Untitled'}
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
