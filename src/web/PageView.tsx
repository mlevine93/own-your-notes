import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNotionKeys, plusShouldOpen } from './shortcuts';
import { notionKeys, titleDown } from './notionKeys';
import { useCreateBlockNote, SuggestionMenuController, getDefaultReactSlashMenuItems, FormattingToolbarController, FormattingToolbar, getFormattingToolbarItems, useComponentsContext } from '@blocknote/react';
import { BlockNoteView } from '@blocknote/mantine';
import { usePasteLink } from './pastelink';
import { filterSuggestionItems, insertOrUpdateBlockForSlashMenu } from '@blocknote/core';
import { CollaborationExtension } from '@blocknote/core/yjs';
import * as Y from 'yjs';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { IndexeddbPersistence } from 'y-indexeddb';
import { api, ApiError, pending, clientId, MetaSaver, flushMeta, type Page, type Role, type PublishStatus, type SaveState, type TreeItem } from './api';

const FRAGMENT = 'document-store';
import { DatabaseView } from './db/DatabaseView';
import { RowProps } from './db/RowProps';
import { HistoryPanel, when } from './HistoryPanel';
import { navigate } from './router';
import { takeTypeahead } from './typeahead';
import { DEMO } from './demo';
import { setTitles, loadPeople, getPeople } from './mention';
import { schema, setDbBlockTree, databasesIn } from './dbblock';
import { CommentsPanel, PageDiscussion, selectionAnchor, takeThreadAsk, useCommentHighlights, useThreads, type Anchor } from './Comments';
import type { Thread } from './api';
import type { PageStyle } from '../shared/dbcore';
import { EmojiGrid } from './EmojiGrid';
import { useTheme } from './theme';
import { keepPage, keptPage, unreachable } from './offline';
import { currentPresenceUser, getSessionMe, type PresenceUser } from './presence';
import { parseWhen, whenText, ymdOf, type When } from '../shared/when';
import { dateProps } from './datemention';
import { WhosHere } from './WhosHere';
import { ROLE_TEXT, ShareButton } from './Team';
import { LiveContext } from './follow';
import { setSyncedView } from './synced';
import { useEditorAi, AiButton } from './EditorAi';
import { useLostRecordings } from './recording';
import { BookmarkIcon, CalloutIcon, FrameIcon, LockIcon, MicIcon, TableIcon } from './icons';

type Props = { id: string; tree: TreeItem[]; onTreeChange: () => void; onSaveState: (s: SaveState, info?: string) => void };

export function PageView({ id, tree, onTreeChange, onSaveState }: Props) {
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A page that exists in your workspace but isn't shared with you: you can ask for access.
  const [ask, setAsk] = useState<{ pending: { role: Role } | null } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [typed, setTyped] = useState(false); // hides the template chooser once you start writing
  const [provider, setProvider] = useState<HocuspocusProvider | null>(null);
  const [showComments, setShowComments] = useState(false);
  const [draft, setDraft] = useState<Anchor | null>(null);
  const [activeThread, setActiveThread] = useState<string | null>(null);
  const docRef = useRef<HTMLDivElement>(null);
  const threads = useThreads(id);
  // Saving that doesn't finish: if the page went to the trash elsewhere, say so instead of "Saving…" forever.
  const stuck = useRef(0);
  const [trashed, setTrashed] = useState(false);
  useEffect(() => {
    if (DEMO) return;
    setTrashed(false);
    const t = window.setInterval(() => {
      if (!stuck.current || Date.now() - stuck.current < 4000 || !navigator.onLine) return;
      api.pageCopy(id).then((p) => setTrashed(!!p.deleted_at), () => undefined);
    }, 2000);
    const pushed = (e: Event) => {
      const d = (e as CustomEvent<{ id: string; trashed: boolean }>).detail;
      if (d.id === id) setTrashed(d.trashed);
    };
    window.addEventListener('oyn-trash', pushed);
    return () => {
      clearInterval(t);
      window.removeEventListener('oyn-trash', pushed);
    };
  }, [id]);
  useEffect(() => setTitles(tree), [tree]);
  useEffect(() => void loadPeople(), []);
  // Opened from the inbox: show that thread.
  useEffect(() => {
    const t = takeThreadAsk(id);
    if (t) {
      setActiveThread(t);
      setShowComments(true);
    }
  }, [id]);
  const pickThread = useCallback((t: Thread) => {
    setActiveThread(t.id);
    setShowComments(true);
  }, []);
  const startComment = useCallback(() => {
    const a = selectionAnchor(docRef.current);
    if (!a) return;
    setDraft(a);
    setActiveThread(null);
    setShowComments(true);
  }, []);
  /** A comment on one property of a database row (shown next to it, and in the Comments panel). */
  const startPropComment = useCallback((colId: string, colName: string) => {
    setDraft({ blockId: `prop:${colId}`, quote: colName });
    setActiveThread(null);
    setShowComments(true);
  }, []);
  const found = useCommentHighlights(docRef, threads.data, activeThread, pickThread);
  useEffect(() => {
    setTitles(tree);
    latestTree = tree;
  }, [tree]);
  useEffect(() => {
    openPageId = id;
  }, [id]);
  useEffect(() => setDbBlockTree(tree, onTreeChange), [tree, onTreeChange]);

  useEffect(() => {
    let alive = true;
    setPage(null);
    setError(null);
    setAsk(null);
    setNotice(null);
    api
      .page(id)
      .then((p) => {
        if (!alive) return;
        if (!DEMO) void keepPage(p);
        // An edit left over from a crash or lost connection wins if nothing changed since.
        const left = pending.get(id);
        if (left && left.baseRev === p.head_rev) {
          if (left.content) p.content = left.content;
          if (left.title !== undefined) p.title = left.title;
          setNotice('Recovered an edit from this browser that had not reached the server yet. Saving it now.');
        } else if (left) {
          setNotice('An older unsaved edit from this browser was found. It has been added to this page’s History.');
        }
        // A title, icon or cover change still waiting to reach the server (e.g. the tab reloaded right after typing).
        try {
          const meta = JSON.parse(localStorage.getItem('oyn:meta:' + id) || 'null');
          if (meta) for (const k of ['title', 'icon', 'cover'] as const) if (meta[k] !== undefined) (p as any)[k] = meta[k];
        } catch {
          /* unreadable: the server's copy stands */
        }
        setPage(p);
      })
      .catch(async (e) => {
        if (!alive) return;
        // No connection: open the copy kept on this device.
        const k = !DEMO && unreachable(e) ? await keptPage(id) : undefined;
        if (!alive) return;
        if (k) {
          setPage(k.value);
          setNotice(`Can’t reach the server. This is the copy saved on this device on ${when(k.at)}.`);
          return;
        }
        if (!DEMO && e instanceof ApiError && e.status === 404) {
          const info = await api.accessInfo(id).catch(() => null);
          if (!alive) return;
          if (info?.workspaceId && !info.role) return setAsk({ pending: info.pending });
        }
        setError(unreachable(e) ? 'Can’t reach the server, and this page hasn’t been saved on this device yet.' : e.message);
      });
    return () => {
      alive = false;
    };
  }, [id, reloadKey]);
  const setStyle = async (style: PageStyle) => {
    try {
      const r = await api.setStyle(id, style);
      setPage((p) => (p && p.id === id ? { ...p, style: r.style } : p));
    } catch (e) {
      setNotice((e as Error).message);
    }
  };
  const setLock = async (on: boolean) => {
    try {
      await api.lock(id, on);
      setPage((p) => (p && p.id === id ? { ...p, locked: on ? 1 : 0 } : p));
    } catch (e) {
      setNotice((e as Error).message);
    }
  };

  if (ask) return <RequestAccess id={id} pending={ask.pending} onGranted={() => { setReloadKey((k) => k + 1); onTreeChange(); }} />;
  if (error) return <div className="empty"><h2>Can’t open this page</h2><p>{error}</p></div>;
  if (!page) return <div className="loading">Loading…</div>;
  const crumbs = breadcrumbs(tree, page.id);
  const openCount = threads.data?.threads.filter((t) => !t.resolvedAt).length ?? 0;
  const toggleComments = () => {
    setShowComments((v) => !v);
    setDraft(null);
  };
  return (
    <div className={`page-wrap${showComments ? ' with-comments' : ''}`} onInput={(e) => !typed && (e.target as HTMLElement).closest?.('.bn-editor') && setTyped(true)}>
      <div className="page-bar">
        <nav className="crumbs" aria-label="Breadcrumb">
          {!!page.template && !page.parent_id && <a href="/templates" onClick={(e) => { e.preventDefault(); navigate('/templates'); }}>Templates</a>}
          {!!page.template && page.parent_id && (
            <span>
              <a href={`/p/${page.parent_id}`} onClick={(e) => { e.preventDefault(); navigate(`/p/${page.parent_id}`); }}>{tree.find((t) => t.id === page.parent_id)?.title || 'Untitled'}</a>
              <span className="sep">/</span>Templates
            </span>
          )}
          {!page.template && crumbs.map((c, i) => (
            <span key={c.id}>
              {i > 0 && <span className="sep">/</span>}
              <a href={`/p/${c.id}`} onClick={(e) => { e.preventDefault(); navigate(`/p/${c.id}`); }}>{c.title || 'Untitled'}</a>
            </span>
          ))}
        </nav>
        <div className="bar-actions">
          {provider && <WhosHere key={page.id} provider={provider} />}
          {!page.template && <FavButton id={page.id} tree={tree} onTreeChange={onTreeChange} />}
          {!page.template && !DEMO && getSessionMe() && <ShareButton page={page} />}
          {!page.template && (!page.role || page.role === 'full') && <PublishButton page={page} />}
          {/* On phones this lives in the More menu, to keep the bar on one line. */}
          <button className="btn-quiet bar-wide" aria-pressed={showComments} onClick={toggleComments}>
            Comments{openCount > 0 && <span className="c-count" aria-label={`${openCount} open`}>{openCount}</span>}
          </button>
          <button className="btn-quiet bar-wide" onClick={() => setShowHistory((v) => !v)}>History</button>
          <PageMenu page={page} tree={tree} onTreeChange={onTreeChange} onComments={toggleComments} commentCount={openCount} onHistory={() => setShowHistory((v) => !v)} onLock={setLock} onStyle={setStyle} />
        </div>
      </div>
      {!!page.locked && page.kind === 'page' && (
        <div className="notice lock-note" role="status">
          <LockIcon /> This page is locked, so it can’t be changed by accident.{' '}
          {mayEdit(page) && <button className="link" onClick={() => void setLock(false)}>Unlock</button>}
        </div>
      )}
      {notice && <div className="notice" role="status">{notice} <button className="link" onClick={() => setNotice(null)}>Dismiss</button></div>}
      {trashed && (
        <div className="notice" role="status">
          This page was moved to the trash, maybe on another device. What you type here is kept on this device and saved when the page is restored.{' '}
          <button
            className="link"
            onClick={async () => {
              await api.restore(page.id);
              setTrashed(false);
              onTreeChange();
              setReloadKey((k) => k + 1);
            }}
          >
            Restore page
          </button>
        </div>
      )}
      {!!page.template && page.parent_id && (
        <div className="notice tpl-note" role="note">
          This is a template for the {tree.find((t) => t.id === page.parent_id)?.title || 'Untitled'} database. New rows made from it start with these values and words.{' '}
          <button
            className="link"
            onClick={async () => {
              await flushMeta();
              await api.pageFresh(page.id);
              const p = await api.create({ parentId: page.parent_id, title: '', templateId: page.id });
              onTreeChange();
              navigate(`/p/${p.id}`);
            }}
          >
            Make a row from it
          </button>
        </div>
      )}
      {!!page.template && !page.parent_id && (
        <div className="notice tpl-note" role="note">
          This is a template. New pages made from it start as a copy of what you write here.{' '}
          <button
            className="link"
            onClick={async () => {
              await flushMeta();
              const p = await api.duplicate(page.id);
              onTreeChange();
              navigate(`/p/${p.id}`);
            }}
          >
            Make a page from it
          </button>
        </div>
      )}
      {page.kind === 'page' && !page.template && !page.content.length && !typed && (
        <TemplateChooser
          pageId={page.id}
          onApplied={() => {
            setReloadKey((k) => k + 1);
            onTreeChange();
          }}
        />
      )}
      <div ref={docRef} className="doc-holder">
      <Editor
        key={`${page.id}:${reloadKey}`}
        onComment={startComment}
        page={page}
        tree={tree}
        onTreeChange={onTreeChange}
        onSaveState={(s, info) => {
          onSaveState(s, info);
          if (s === 'conflict') setNotice(info ?? null);
          stuck.current = s === 'saving' || s === 'offline' || s === 'local' ? stuck.current || Date.now() : 0;
        }}
        onReload={() => setReloadKey((k) => k + 1)}
        onLive={setProvider}
        rowComments={{
          threads: threads.data?.threads,
          onComment: !DEMO && threads.data && ['comment', 'edit', 'full'].includes(threads.data.role) ? startPropComment : undefined,
          onOpenThread: pickThread,
        }}
      />
      </div>
      {!page.template && <PageDiscussion pageId={page.id} threads={threads} active={activeThread} />}
      {showComments && (
        <CommentsPanel
          pageId={page.id}
          threads={threads}
          found={found}
          draft={draft}
          active={activeThread}
          onPick={(t) => {
            setActiveThread(t.id);
            if (t.blockId?.startsWith('prop:')) docRef.current?.querySelector(`.row-prop[data-col-id="${CSS.escape(t.blockId.slice(5))}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
            else if (t.blockId) docRef.current?.querySelector(`.bn-block[data-id="${CSS.escape(t.blockId)}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
          }}
          onDraftDone={(tid) => {
            setDraft(null);
            if (tid) setActiveThread(tid);
          }}
          onClose={() => {
            setShowComments(false);
            setDraft(null);
            setActiveThread(null);
          }}
        />
      )}
      {showHistory && (
        <HistoryPanel
          pageId={page.id}
          onClose={() => setShowHistory(false)}
          onRestored={() => {
            setShowHistory(false);
            setReloadKey((k) => k + 1);
            onTreeChange();
          }}
        />
      )}
    </div>
  );
}

function breadcrumbs(tree: TreeItem[], id: string) {
  const byId = new Map(tree.map((t) => [t.id, t]));
  const out: TreeItem[] = [];
  let cur = byId.get(id);
  while (cur && out.length < 20) {
    out.unshift(cur);
    cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
  }
  return out;
}

/** On an empty page: start it from one of your templates. */
function TemplateChooser({ pageId, onApplied }: { pageId: string; onApplied: () => void }) {
  const [list, setList] = useState<{ id: string; title: string; icon: string | null }[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    api.templates().then((t) => alive && setList(t)).catch(() => undefined);
    return () => { alive = false; };
  }, [pageId]);
  if (!list.length) return null;
  return (
    <div className="tpl-choose" role="group" aria-label="Start from a template">
      <span className="muted small">Start from a template:</span>
      {list.map((t) => (
        <button
          key={t.id}
          type="button"
          className="btn-secondary btn-small"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await flushMeta();
              await api.applyTemplate(pageId, t.id);
              onApplied();
            } catch (e) {
              alert((e as Error).message);
              setBusy(false);
            }
          }}
        >
          {t.icon ? `${t.icon} ` : ''}{t.title || 'Untitled'}
        </button>
      ))}
    </div>
  );
}

function FavButton({ id, tree, onTreeChange }: { id: string; tree: TreeItem[]; onTreeChange: () => void }) {
  const on = tree.find((t) => t.id === id)?.favorite != null;
  return (
    <button
      className={`btn-quiet fav ${on ? 'on' : ''}`}
      aria-pressed={on}
      aria-label="Favorite"
      title={on ? 'Remove from favorites' : 'Add to favorites'}
      onClick={async () => {
        await api.favorite(id, !on);
        onTreeChange();
      }}
    >
      <span aria-hidden="true">{on ? '★' : '☆'}</span><span className="bar-label"> Favorite</span>
    </button>
  );
}

/** Publish to the web: a public, read-only copy of the page at /pub/<slug>, served by this server. */
function PublishButton({ page }: { page: Page }) {
  const [open, setOpen] = useState(false);
  const [st, setSt] = useState<PublishStatus | null>(null);
  const [subpages, setSubpages] = useState(true);
  const [indexable, setIndexable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const linkRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let alive = true;
    setSt(null);
    api.publishStatus(page.id).then((s) => alive && setSt(s)).catch(() => {});
    return () => { alive = false; };
  }, [page.id]);
  useEffect(() => {
    if (st?.published) {
      setSubpages(st.subpages);
      setIndexable(st.indexable);
    }
  }, [st]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  const run = async (fn: () => Promise<PublishStatus>) => {
    setBusy(true);
    setErr('');
    try {
      setSt(await fn());
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const on = !!st?.published;
  const full = st?.published ? `${location.origin}${st.url}` : '';
  const change = (o: { subpages?: boolean; indexable?: boolean }) => {
    if (o.subpages !== undefined) setSubpages(o.subpages);
    if (o.indexable !== undefined) setIndexable(o.indexable);
    if (on) void run(() => api.publish(page.id, o));
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(full);
    } catch {
      // Plain http on a home network has no clipboard API: copy from the selected text instead.
      linkRef.current?.select();
      document.execCommand('copy');
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };
  return (
    <div className="menu-wrap" ref={box}>
      <button
        className={`btn-quiet pub-btn ${on ? 'on' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {on && <span className="pub-dot" aria-hidden="true" />}
        {on ? 'Published' : 'Publish'}
      </button>
      {open && (
        <div className="menu pub-panel" role="dialog" aria-label="Publish to the web">
          <p className="pub-lede">
            {on ? 'Anyone with the link can read this page. They can’t edit it.' : 'Make a read-only copy of this page that anyone with the link can open, without signing in.'}
          </p>
          <label className="inline-lbl">
            <input type="checkbox" checked={subpages} disabled={busy} onChange={(e) => change({ subpages: e.target.checked })} />
            {page.kind === 'database' ? 'Include row pages' : 'Include pages inside'}
          </label>
          <label className="inline-lbl">
            <input type="checkbox" checked={indexable} disabled={busy} onChange={(e) => change({ indexable: e.target.checked })} />
            Let search engines list it
          </label>
          {st?.published ? (
            DEMO ? (
              <p className="small muted">The preview can’t serve public pages. On your own server this page is at {st.url}</p>
            ) : (
              <>
                <input ref={linkRef} className="field slim" readOnly value={full} aria-label="Public link" onFocus={(e) => e.target.select()} />
                <div className="pub-actions">
                  <button type="button" className="btn-secondary btn-small" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy link'}</button>
                  <a className="btn-secondary btn-small" href={st.url} target="_blank" rel="noopener">Open</a>
                  <button type="button" className="btn-secondary btn-small danger" disabled={busy} onClick={() => void run(() => api.unpublish(page.id))}>Unpublish</button>
                </div>
                {/* Without accounts the one owner runs the server; with accounts only the server admin connects domains. */}
                {(!getSessionMe() || getSessionMe()?.isAdmin) && <DomainSection st={st} busy={busy} run={(fn) => run(() => fn(page.id))} />}
              </>
            )
          ) : (
            <button type="button" className="btn-primary btn-small" disabled={busy || !st} onClick={() => void run(() => api.publish(page.id, { subpages, indexable }))}>
              Publish to the web
            </button>
          )}
          {DEMO && st?.published && (
            <button type="button" className="btn-secondary btn-small danger" disabled={busy} onClick={() => void run(() => api.unpublish(page.id))}>Unpublish</button>
          )}
          {err && <p className="bad small">{err}</p>}
        </div>
      )}
    </div>
  );
}

/** Its own domain: notes.example.com shows this published page. */
function DomainSection({ st, busy, run }: { st: Extract<PublishStatus, { published: true }>; busy: boolean; run: (fn: (id: string) => Promise<PublishStatus>) => Promise<void> }) {
  const [domain, setDomain] = useState('');
  const d = st.domain;
  const here = location.hostname;
  const ip = /^[\d.]+$|:/.test(here);
  if (!d) {
    return (
      <form
        className="pub-domain"
        onSubmit={(e) => {
          e.preventDefault();
          if (domain.trim()) void run((id) => api.setDomain(id, domain)).then(() => setDomain(''));
        }}
      >
        <label className="lbl small">
          Your own domain (optional)
          <input className="field slim" placeholder="notes.example.com" value={domain} onChange={(e) => setDomain(e.target.value)} autoCapitalize="off" spellCheck={false} />
        </label>
        <button type="submit" className="btn-secondary btn-small" disabled={busy || !domain.trim()}>Connect domain</button>
      </form>
    );
  }
  const url = `https://${d.name}`;
  return (
    <div className="pub-domain" aria-label="Own domain">
      {d.verified ? (
        <p className="small">
          <strong>{d.name}</strong> shows this page once its DNS points here.
        </p>
      ) : (
        <p className="small">
          <strong>{d.name}</strong> is waiting for its DNS check. At your domain company, add this TXT record to show the domain is yours:
        </p>
      )}
      {!d.verified && (
        <dl className="pub-dns">
          <dt>TXT name</dt>
          <dd><code>{d.txtName}</code></dd>
          <dt>TXT value</dt>
          <dd><code>{d.txtValue}</code></dd>
        </dl>
      )}
      <p className="muted small">
        {ip ? <>Point it here: an A record for {d.name} to <code>{here}</code>.</> : <>Point it here: a CNAME record for {d.name} to <code>{here}</code> (for a bare domain like example.com, use your DNS company’s ALIAS or flattening option).</>}
      </p>
      {st.check && <p className="bad small" role="status">{st.check}</p>}
      <div className="pub-actions">
        {!d.verified && <button type="button" className="btn-secondary btn-small" disabled={busy} onClick={() => void run((id) => api.checkDomain(id))}>Check DNS</button>}
        {d.verified && <a className="btn-secondary btn-small" href={url} target="_blank" rel="noopener">Open {d.name}</a>}
        <button type="button" className="btn-secondary btn-small danger" disabled={busy} onClick={() => void run((id) => api.removeDomain(id))}>Disconnect domain</button>
      </div>
    </div>
  );
}

function PageMenu({ page, tree, onTreeChange, onComments, commentCount, onHistory, onLock, onStyle }: { page: Page; tree: TreeItem[]; onTreeChange: () => void; onComments: () => void; commentCount: number; onHistory: () => void; onLock: (on: boolean) => Promise<void>; onStyle: (s: PageStyle) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  // Following: edits by others reach your inbox. Only with accounts (one person has no one to hear from).
  const accounts = !DEMO && !!getSessionMe();
  const [following, setFollowing] = useState<boolean | null>(null);
  useEffect(() => {
    if (open && accounts) api.following(page.id).then((r) => setFollowing(r.following)).catch(() => undefined);
  }, [open, accounts, page.id]);
  // Siblings as the sidebar shows them, for Move up / Move down (handy on phones, where dragging is awkward).
  const me = tree.find((t) => t.id === page.id);
  const sibs = me && !me.is_row ? tree.filter((t) => !t.is_row && (t.parent_id ?? null) === (me.parent_id ?? null)) : [];
  const i = sibs.findIndex((t) => t.id === page.id);
  const place = async (before: string | null) => {
    setOpen(false);
    try {
      await api.place(page.id, me?.parent_id ?? null, before);
    } catch (e) {
      alert((e as Error).message);
    }
    onTreeChange();
  };
  return (
    <div className="menu-wrap">
      <button className="btn-quiet" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>More</button>
      {open && (
        <div className="menu" role="menu" onMouseLeave={() => setOpen(false)}>
          <button
            role="menuitem"
            className="menu-narrow"
            onClick={() => {
              setOpen(false);
              onComments();
            }}
          >
            Comments{commentCount > 0 ? ` (${commentCount})` : ''}
          </button>
          <button
            role="menuitem"
            className="menu-narrow"
            onClick={() => {
              setOpen(false);
              onHistory();
            }}
          >
            History
          </button>
          {accounts && following !== null && (
            <button
              role="menuitemcheckbox"
              aria-checked={following}
              title="When others edit a page you follow, it shows up in your inbox"
              onClick={async () => {
                const r = await api.follow(page.id, !following).catch(() => null);
                if (r) setFollowing(r.following);
              }}
            >
              {following ? '✓ Following' : 'Follow'}
            </button>
          )}
          {page.kind === 'page' && mayEdit(page) && (
            <div className="menu-style" role="group" aria-label="Style">
              <span className="menu-label">Style</span>
              <div className="menu-fonts">
                {([['', 'Default', 'Aa'], ['serif', 'Serif', 'Aa'], ['mono', 'Mono', 'Aa']] as const).map(([f, name, sample]) => (
                  <button
                    key={name}
                    role="menuitemradio"
                    aria-checked={(page.style?.font ?? '') === f}
                    aria-label={`${name} font`}
                    className={`menu-font font-${f || 'default'}`}
                    onClick={() => void onStyle({ ...page.style, font: f || undefined })}
                  >
                    <span aria-hidden="true">{sample}</span>
                    <small aria-hidden="true">{name}</small>
                  </button>
                ))}
              </div>
              <button role="menuitemcheckbox" aria-checked={!!page.style?.small} onClick={() => void onStyle({ ...page.style, small: page.style?.small ? undefined : true })}>
                {page.style?.small ? '✓ Small text' : 'Small text'}
              </button>
              <button role="menuitemcheckbox" aria-checked={!!page.style?.wide} onClick={() => void onStyle({ ...page.style, wide: page.style?.wide ? undefined : true })}>
                {page.style?.wide ? '✓ Full width' : 'Full width'}
              </button>
            </div>
          )}
          {page.kind === 'page' && !page.template && mayEdit(page) && (
            <button
              role="menuitemcheckbox"
              aria-checked={!!page.locked}
              title="Stops accidental edits; anyone who can edit can turn it off"
              onClick={() => {
                setOpen(false);
                void onLock(!page.locked);
              }}
            >
              {page.locked ? '✓ Lock page' : 'Lock page'}
            </button>
          )}
          {!DEMO && <a role="menuitem" href={`/api/pages/${page.id}/markdown`} download={`${page.title || 'Untitled'}.md`}>Download as Markdown</a>}
          {!DEMO && page.kind === 'database' && <a role="menuitem" href={`/api/databases/${page.id}/csv`}>Download as CSV</a>}
          <button
            role="menuitem"
            onClick={async () => {
              const t = await api.create({ parentId: page.id, title: '' });
              onTreeChange();
              navigate(`/p/${t.id}`);
            }}
          >
            Add a page inside
          </button>
          {!page.template && (
            <button
              role="menuitem"
              onClick={async () => {
                setOpen(false);
                await flushMeta();
                const p = await api.duplicate(page.id);
                onTreeChange();
                navigate(`/p/${p.id}`);
              }}
            >
              Duplicate
            </button>
          )}
          {page.kind === 'page' && !page.template && (
            <button
              role="menuitem"
              onClick={async () => {
                setOpen(false);
                await flushMeta();
                const p = await api.duplicate(page.id, { asTemplate: true });
                navigate(`/p/${p.id}`);
              }}
            >
              Save as template
            </button>
          )}
          {i >= 0 && (
            <>
              <button role="menuitem" disabled={i === 0} onClick={() => void place(sibs[i - 1].id)}>Move up</button>
              <button role="menuitem" disabled={i === sibs.length - 1} onClick={() => void place(sibs[i + 2]?.id ?? null)}>Move down</button>
            </>
          )}
          <button
            role="menuitem"
            className="danger"
            onClick={async () => {
              await api.trash(page.id);
              onTreeChange();
              navigate(page.parent_id ? `/p/${page.parent_id}` : '/');
            }}
          >
            Move to trash
          </button>
        </div>
      )}
    </div>
  );
}

type Live = { doc: Y.Doc; provider: HocuspocusProvider; idb: IndexeddbPersistence; user: PresenceUser };

/** Opens the shared live document for a page, with an offline copy in this browser. */
function useLiveDoc(page: Page, onSaveState: (s: SaveState, info?: string) => void) {
  const [live, setLive] = useState<Live | null>(null);
  const [ready, setReady] = useState(false);
  const [offlineEmpty, setOfflineEmpty] = useState(false);
  useEffect(() => {
    // Coming back to a page: what it says now stays its own version in History (best effort, offline is fine).
    if (canEdit(page)) api.checkpoint(page.id).catch(() => undefined);
    const doc = new Y.Doc();
    const idb = new IndexeddbPersistence(`oyn:${page.id}:${page.gen}`, doc);
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const provider = new HocuspocusProvider({
      url: `${proto}//${location.host}/collab?client=${encodeURIComponent(clientId)}`,
      name: page.id,
      document: doc,
    });
    // Who this browser is, for the "here now" avatars and the cursor label others see.
    const user = currentPresenceUser(getSessionMe(), clientId);
    provider.setAwarenessField('user', user);
    // Someone changed who can open or edit this page: load it again with the new access.
    provider.on('stateless', ({ payload }: { payload: string }) => {
      if (payload === 'access-changed') window.location.reload();
      // Moved to the trash (or back) elsewhere: the page header says so.
      if (payload === 'trashed' || payload === 'restored') window.dispatchEvent(new CustomEvent('oyn-trash', { detail: { id: page.id, trashed: payload === 'trashed' } }));
    });
    let done = false;
    const go = () => {
      if (!done) {
        done = true;
        setReady(true);
      }
    };
    provider.on('synced', go);
    // Offline: open the copy kept in this browser, if it has the page.
    const t = window.setTimeout(() => {
      void idb.whenSynced.then(() => {
        if (doc.getXmlFragment(FRAGMENT).length > 0 || page.content.length === 0) go();
        else setOfflineEmpty(true);
      });
    }, 2500);
    let ws = 'connecting';
    let everConnected = false;
    const status = (e?: { status?: string }) => {
      if (e?.status) ws = e.status;
      if (ws === 'connected') everConnected = true;
      const down = ws === 'disconnected' || (ws === 'connecting' && everConnected);
      if (localErr) onSaveState('error', 'This browser could not keep a copy of your last edit. Stay on this page until it reconnects.');
      else if (!down && ws !== 'connected') onSaveState('saving');
      else if (provider.unsyncedChanges > 0 && down) {
        if (localPending > 0) onSaveState('saving', 'Saving a copy on this device…');
        else onSaveState('local', 'Saved on this device. It will sync when the server is reachable.');
      } else if (provider.unsyncedChanges > 0) onSaveState('saving');
      else if (down) onSaveState('offline', 'Not connected. Edits are saved on this device and will sync when the server is reachable.');
      else onSaveState('saved');
    };
    // Only say "saved on this device" once the browser has actually written it. IndexedDB runs write
    // transactions on the same store in order, so when this empty one completes, y-indexeddb's write
    // for the same edit (queued just before it) is on disk.
    let localPending = 0;
    let localErr = false;
    const onUpdate = (_u: Uint8Array, origin: unknown) => {
      if (origin === idb) return;
      localPending++;
      void idb.whenSynced.then(() => {
        const settle = (ok: boolean) => {
          localPending--;
          if (!ok) localErr = true;
          status();
        };
        try {
          const tx = (idb.db as IDBDatabase).transaction(['updates'], 'readwrite');
          tx.oncomplete = () => settle(true);
          tx.onerror = tx.onabort = () => settle(false);
        } catch {
          settle(false);
        }
      });
    };
    doc.on('update', onUpdate);
    // Closing the tab in the few milliseconds before the browser has written an edit: ask first.
    const guard = (e: BeforeUnloadEvent) => {
      if (localPending > 0 && provider.unsyncedChanges > 0) e.preventDefault();
    };
    window.addEventListener('beforeunload', guard);
    provider.on('unsyncedChanges', status);
    provider.on('status', status);
    // The browser knows before the socket does: drop and resume the connection with it.
    const off = () => provider.disconnect();
    const on = () => void provider.connect();
    window.addEventListener('offline', off);
    window.addEventListener('online', on);
    setLive({ doc, provider, idb, user });
    return () => {
      window.removeEventListener('offline', off);
      window.removeEventListener('online', on);
      clearTimeout(t);
      doc.off('update', onUpdate);
      window.removeEventListener('beforeunload', guard);
      provider.destroy();
      void idb.destroy();
      doc.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page.id, page.gen]);
  return { live, ready, offlineEmpty };
}

function Editor({ page, tree, onTreeChange, onSaveState, onLive, onComment, rowComments }: {
  page: Page; tree: TreeItem[]; onTreeChange: () => void; onSaveState: (s: SaveState, info?: string) => void; onReload: () => void;
  onLive: (p: HocuspocusProvider | null) => void; onComment: () => void;
  rowComments?: { threads?: Thread[]; onComment?: (colId: string, colName: string) => void; onOpenThread: (t: Thread) => void };
}) {
  // The preview has no server to sync through; DEMO is fixed at build time, so the hook order never changes.
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const { live, ready, offlineEmpty } = DEMO ? { live: null, ready: false, offlineEmpty: false } : useLiveDoc(page, onSaveState);
  const provider = live?.provider ?? null;
  useEffect(() => {
    onLive(provider);
    return () => onLive(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider]);
  const [title, setTitle] = useState(page.title);
  const [icon, setIcon] = useState(page.icon);
  const [cover, setCover] = useState(page.cover ?? null);
  const [picker, setPicker] = useState<null | 'icon' | 'cover'>(null);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const meta = useMemo(
    () => new MetaSaver(page.id, onTreeChange, () => onSaveState('offline', 'Title not saved yet. Kept in this browser and retrying.')),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [page.id],
  );

  useEffect(() => {
    // An edit saved by the older save system before live editing existed: send it so it lands in History.
    const left = pending.get(page.id);
    if (left?.content) {
      api
        .save(page.id, { baseRev: left.baseRev, title: left.title, content: left.content, clientId: 'recovered' })
        .catch(() => undefined)
        .finally(() => pending.clear(page.id, left.at));
    }
    // Letters typed while this new page was being made start its title (and, after an Enter, its body).
    const early = takeTypeahead();
    if (!page.title && !page.content.length) {
      const el = titleRef.current;
      const nl = early.indexOf('\n');
      const head = nl < 0 ? early : early.slice(0, nl);
      const rest = nl < 0 ? '' : early.slice(nl + 1);
      if (early && el && canEdit(page)) {
        // Put the letters in the box right now (not on the next render), so the very next key lands after them.
        el.value = head;
        setTitle(head);
        meta.change({ title: head });
      }
      el?.focus();
      if (early && el) el.setSelectionRange(el.value.length, el.value.length);
      if (nl >= 0 && el && canEdit(page)) toBody(el, rest);
    }
    const hide = () => document.visibilityState === 'hidden' && void meta.flush(true);
    document.addEventListener('visibilitychange', hide);
    return () => {
      void meta.flush(true);
      document.removeEventListener('visibilitychange', hide);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page.id]);

  useEffect(() => {
    const el = titleRef.current;
    if (el) {
      el.style.height = 'auto';
      el.style.height = el.scrollHeight + 'px';
    }
  }, [title]);

  return (
    <div
      className={[
        'doc',
        page.kind === 'database' || page.style?.wide ? 'wide' : '',
        page.style?.small ? 'small-text' : '',
        page.style?.font ? `font-${page.style.font}` : '',
      ].filter(Boolean).join(' ')}
      onClick={(e) => {
        const a = (e.target as HTMLElement).closest('a');
        const href = a?.getAttribute('href');
        if (href && href.startsWith('/p/') && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
          e.preventDefault();
          navigate(href);
        }
      }}
    >
      {cover && (
        <div className="cover" style={coverStyle(cover)} role="group" aria-label="Page cover">
          <div className="cover-actions">
            <button type="button" className="btn-secondary btn-small" onClick={() => setPicker('cover')}>Change cover</button>
            <button
              type="button"
              className="btn-secondary btn-small"
              onClick={() => {
                setCover(null);
                meta.change({ cover: null });
              }}
            >
              Remove cover
            </button>
          </div>
        </div>
      )}
      <div className={`page-head ${cover ? 'has-cover' : ''}`}>
        {icon && (
          <button type="button" className="page-icon" aria-label="Change page icon" onClick={() => setPicker('icon')}>
            {icon}
          </button>
        )}
        <div className="head-actions">
          {!icon && <button type="button" className="btn-quiet" onClick={() => setPicker('icon')}>Add icon</button>}
          {!cover && <button type="button" className="btn-quiet" onClick={() => setPicker('cover')}>Add cover</button>}
          <button type="button" className="btn-quiet" onClick={() => navigate(`/ask/${page.id}`)}>Ask AI about this page</button>
        </div>
        {picker === 'icon' && (
          <EmojiGrid
            onClose={() => setPicker(null)}
            onPick={(e) => {
              setIcon(e || null);
              meta.change({ icon: e || null });
              setPicker(null);
            }}
          />
        )}
        {picker === 'cover' && (
          <CoverPicker
            pageId={page.id}
            onClose={() => setPicker(null)}
            onPick={(c) => {
              setCover(c);
              meta.change({ cover: c });
              setPicker(null);
            }}
          />
        )}
      </div>
      <textarea
        ref={titleRef}
        className="title-input"
        rows={1}
        value={title}
        placeholder="Untitled"
        readOnly={!canEdit(page)}
        aria-label="Page title"
        onChange={(e) => {
          const t = e.target.value.replace(/\n/g, ' ');
          setTitle(t);
          meta.change({ title: t });
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            if (titleRef.current) toBody(titleRef.current);
          }
          titleDown(e);
        }}
      />
      {page.kind === 'database' && (
        <LiveContext.Provider value={provider}>
          <DatabaseView id={page.id} tree={tree} onTreeChange={onTreeChange} />
        </LiveContext.Provider>
      )}
      {page.parent_id && tree.find((t) => t.id === page.parent_id)?.kind === 'database' && (
        <RowProps
          key={page.id}
          rowId={page.id}
          dbId={page.parent_id}
          isTemplate={!!page.template}
          tree={tree}
          onTreeChange={onTreeChange}
          threads={rowComments?.threads}
          onComment={rowComments?.onComment}
          onOpenThread={rowComments?.onOpenThread}
        />
      )}
      {DEMO ? (
        <LocalEditor key={page.id} page={page} tree={tree} onTreeChange={onTreeChange} onSaveState={onSaveState} onComment={onComment} />
      ) : live && ready ? (
        <LiveEditor key={page.id + page.gen} page={page} tree={tree} live={live} onTreeChange={onTreeChange} onComment={onComment} />
      ) : offlineEmpty ? (
        <>
          <div className="notice">Read only for now: this page hasn’t been opened on this device before, so it can be read but not changed until the connection is back.</div>
          <ReadOnlyEditor key={page.id} page={page} />
        </>
      ) : (
        <div className="loading">Opening…</div>
      )}
      {page.kind === 'page' && <Inside tree={tree} id={page.id} />}
      <LinkedFrom id={page.id} />
    </div>
  );
}

const COVER_COLORS: [string, string, string][] = [
  ['teal', '#006778', 'Teal'],
  ['coral', '#ff7849', 'Coral'],
  ['gold', '#d7a22a', 'Gold'],
  ['sand', '#e8e1d0', 'Sand'],
  ['green', '#cfe8d6', 'Green'],
  ['blue', '#d6e2f7', 'Blue'],
  ['ink', '#101820', 'Ink'],
];
export function coverStyle(c: string): React.CSSProperties {
  if (c.startsWith('color:')) return { background: COVER_COLORS.find(([k]) => k === c.slice(6))?.[1] ?? '#e8e1d0' };
  return { backgroundImage: `url("${c.replace(/"/g, '%22')}")`, backgroundSize: 'cover', backgroundPosition: 'center' };
}

/** Flat colors from the palette, an uploaded picture, or a link to one. */
function CoverPicker({ pageId, onPick, onClose }: { pageId: string; onPick: (c: string) => void; onClose: () => void }) {
  const [link, setLink] = useState('');
  const [err, setErr] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const away = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && onClose();
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [onClose]);
  return (
    <div className="emoji-pop cover-pop" ref={box} role="dialog" aria-label="Choose a cover">
      <div className="swatches">
        {COVER_COLORS.map(([k, hex, name]) => (
          <button key={k} type="button" className="swatch" style={{ background: hex }} aria-label={`${name} cover`} onClick={() => onPick(`color:${k}`)} />
        ))}
      </div>
      {!DEMO && (
        <label className="btn-secondary upload-cover">
          Upload a picture
          <input
            type="file"
            accept="image/*"
            hidden
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              try {
                onPick((await api.upload(f, pageId)).url);
              } catch (x) {
                setErr((x as Error).message);
              }
            }}
          />
        </label>
      )}
      <form
        className="emoji-own"
        onSubmit={(e) => {
          e.preventDefault();
          if (/^https:\/\/\S+$/.test(link.trim())) onPick(link.trim());
          else setErr('Paste a link that starts with https://');
        }}
      >
        <input className="field" aria-label="Picture link" placeholder="Or paste a picture link" value={link} onChange={(e) => setLink(e.target.value)} />
        <button className="btn-secondary" type="submit" disabled={!link.trim()}>Use</button>
      </form>
      {err && <p className="bad small">{err}</p>}
    </div>
  );
}

function LiveEditor({ page, tree, live, onTreeChange, onComment }: { page: Page; tree: TreeItem[]; live: Live; onTreeChange: () => void; onComment: () => void }) {
  const theme = useTheme();
  const paste = usePasteLink();
  const editor = useCreateBlockNote({
    schema,
    pasteHandler: paste.pasteHandler as never,
    uploadFile: async (file: File) => (await api.upload(file, page.id)).url,
    extensions: [
      CollaborationExtension({
        fragment: live.doc.getXmlFragment(FRAGMENT),
        provider: live.provider as never,
        user: live.user,
      }),
    ],
  });

  useNotionKeys(editor);
  useLostRecordings(editor, page.id, canEdit(page));
  const ai = useEditorAi(editor, page.id);
  const slashItems = makeSlashItems(editor, page, tree, onTreeChange, ai.slashItem);

  return (
    <>
      <BlockNoteView onKeyDownCapture={canEdit(page) ? notionKeys(editor) : undefined} editor={editor} theme={theme} slashMenu={false} formattingToolbar={false} editable={canEdit(page)}>
        <SuggestionMenuController triggerCharacter="/" getItems={slashItems as never} />
        <SuggestionMenuController triggerCharacter="@" getItems={mentionItems(editor, page, tree) as never} />
        {/* Notion's [[ links a page too. */}
        <SuggestionMenuController triggerCharacter="[[" getItems={mentionItems(editor, page, tree) as never} />
        <SuggestionMenuController triggerCharacter="+" shouldOpen={plusShouldOpen} getItems={mentionItems(editor, page, tree) as never} />
        <Toolbar page={page} onComment={onComment} onAskAi={ai.askSelection} />
      </BlockNoteView>
      {ai.dialog}
      {paste.menu}
    </>
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function makeSlashItems(editor: any, page: Page, tree: TreeItem[], onTreeChange: () => void, aiItem?: object | null) {
  return async (query: string) => {
    const custom = [
      {
        title: 'Callout',
        subtext: 'A highlighted note with an icon',
        aliases: ['callout', 'note', 'tip', 'highlight'],
        group: 'Basic blocks',
        icon: <CalloutIcon />,
        onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: 'callout' } as never),
      },
      // The preview keeps notes in the browser's small storage, which a recording would fill.
      ...(DEMO
        ? []
        : [
            {
              title: 'Recording',
              subtext: 'Record a talk or a call, get the words and a summary',
              aliases: ['record', 'recording', 'transcribe', 'transcript', 'transcription', 'meeting', 'meeting notes', 'voice', 'dictate', 'mic', 'call'],
              group: 'Embeds',
              icon: <MicIcon />,
              onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: 'recording' } as never),
            },
          ]),
      {
        title: 'Embed',
        subtext: 'YouTube, Figma, Loom, Google Docs, Miro, any page',
        aliases: ['embed', 'iframe', 'youtube', 'video', 'vimeo', 'loom', 'figma', 'google drive', 'google docs', 'sheets', 'slides', 'maps', 'google maps', 'miro', 'typeform', 'spotify', 'codepen', 'airtable'],
        group: 'Embeds',
        icon: <FrameIcon />,
        onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: 'embed' } as never),
      },
      {
        title: 'Web bookmark',
        subtext: 'A card with a link’s title and picture',
        aliases: ['bookmark', 'link preview', 'card', 'web', 'url'],
        group: 'Embeds',
        icon: <BookmarkIcon />,
        onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: 'bookmark' } as never),
      },
      ...[2, 3, 4].map((n) => ({
        title: `${n} columns`,
        subtext: `Put blocks side by side in ${n} columns`,
        aliases: ['columns', `${n} columns`, 'column', 'layout', 'side by side'],
        group: 'Layout',
        icon: <span aria-hidden="true">{'▥'}</span>,
        onItemClick: () => {
          const at = editor.getTextCursorPosition().block;
          const empty = at.type === 'paragraph' && !(at.content as unknown[])?.length;
          const row = {
            type: 'columns',
            children: Array.from({ length: n }, () => ({ type: 'column', props: { width: 1 }, children: [{ type: 'paragraph' }] })),
          };
          const [inserted] = empty ? editor.replaceBlocks([at], [row]).insertedBlocks : editor.insertBlocks([row], at, 'after');
          const first = inserted?.children?.[0]?.children?.[0];
          if (first) editor.setTextCursorPosition(first, 'start');
        },
      })),
      ...(page.kind === 'synced'
        ? []
        : [
            {
              title: 'Synced block',
              subtext: 'Content you can show on several pages; edit it anywhere and every copy changes',
              aliases: ['synced', 'sync', 'synced block', 'reuse', 'transclusion'],
              group: 'Synced blocks',
              icon: <span aria-hidden="true">⟳</span>,
              onItemClick: async () => {
                const src = await api.create({ kind: 'synced', title: 'Synced block' });
                insertOrUpdateBlockForSlashMenu(editor, { type: 'synced', props: { sourceId: src.id } } as never);
              },
            },
            ...(query.length === 0 ? (syncedChoices(), []) : /^sync/i.test(query) ? await syncedFresh() : syncedChoices())
              .filter((x) => x.preview && x.preview.toLowerCase().includes(query.toLowerCase().replace(/^sync(ed)?\s*/, '')))
              .slice(0, 5)
              .map((x) => ({
                title: `Synced: ${x.preview.slice(0, 40)}`,
                subtext: x.usedIn.length ? `On ${x.usedIn.map((u) => u.title || 'Untitled').slice(0, 3).join(', ')}` : 'Not on any page right now',
                aliases: ['synced', 'sync', x.preview],
                group: 'Synced blocks',
                synced: true, // already matched against the query above
                onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: 'synced', props: { sourceId: x.id } } as never),
              })),
          ]),
      {
        title: 'Table of contents',
        subtext: 'A list of this page’s headings that jumps to each one',
        aliases: ['toc', 'table of contents', 'contents', 'outline'],
        group: 'Advanced',
        icon: <span aria-hidden="true">☰</span>,
        onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: 'toc' } as never),
      },
      {
        title: 'Equation',
        subtext: 'Math on its own line, written in LaTeX',
        aliases: ['math', 'equation', 'latex', 'formula', 'tex'],
        group: 'Math',
        icon: <span aria-hidden="true">∑</span>,
        onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: 'equation' } as never),
      },
      {
        title: 'Inline equation',
        subtext: 'Math inside a line of text',
        aliases: ['inline math', 'inline equation', 'latex', 'tex'],
        group: 'Math',
        icon: <span aria-hidden="true">x²</span>,
        onItemClick: () => editor.insertInlineContent([{ type: 'math', props: { latex: '' } }, ' ']),
      },
      {
        title: 'Page inside',
        subtext: 'Create a new page inside this one and link to it',
        aliases: ['page', 'subpage', 'new page'],
        group: 'Pages',
        onItemClick: async () => {
          const child = await api.create({ parentId: page.id, title: 'Untitled' });
          editor.insertInlineContent([{ type: 'mention', props: { pageId: child.id, title: 'Untitled' } }, ' ']);
          onTreeChange();
          navigate(`/p/${child.id}`);
        },
      },
      {
        title: 'Database - inline',
        subtext: 'A new database shown right here in the page',
        aliases: ['database', 'inline database', 'table', 'db', 'tracker'],
        group: 'Database',
        icon: <TableIcon />,
        onItemClick: async () => {
          try {
            const db = await api.create({ parentId: page.id, kind: 'database', title: 'Untitled database' });
            insertOrUpdateBlockForSlashMenu(editor, { type: 'database', props: { dbId: db.id } } as never);
            onTreeChange();
          } catch (e) {
            alert(`Could not create the database: ${(e as Error).message}`);
          }
        },
      },
      ...databasesIn(tree)
        .filter((t) => t.id !== page.id)
        .map((t) => ({
          title: `Linked view of ${t.title || 'Untitled'}`,
          subtext: 'Show an existing database in this page',
          aliases: ['linked view of database', 'linked database', 'linked', t.title || 'Untitled'],
          group: 'Linked view of database',
          icon: <span aria-hidden="true">⧉</span>,
          onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: 'database', props: { dbId: t.id } } as never),
        }))
        .filter((c) => query.length > 0 && filterSuggestionItems([c as never], query).length)
        .slice(0, 6),
      ...tree
        .filter((t) => t.id !== page.id && !t.is_row)
        .filter((t) => query.length > 0 && (t.title || 'Untitled').toLowerCase().includes(query.toLowerCase()))
        .slice(0, 6)
        .map((t) => ({
          title: `Link to ${t.title || 'Untitled'}`,
          subtext: 'Link to an existing page',
          aliases: [t.title],
          group: 'Link to page',
          onItemClick: () => insertMention(editor, t),
        })),
    ];
    // Callout sits with the other basic blocks, as in Notion.
    const defaults: any[] = [...getDefaultReactSlashMenuItems(editor)];
    const at = defaults.map((d) => d.group).lastIndexOf('Basic blocks') + 1;
    defaults.splice(at || defaults.length, 0, custom.shift());
    // Embed and Web bookmark lead the Media group, so "/embed" picks Embed before File (whose aliases include "embed").
    const embeds = custom.filter((c) => c.group === 'Embeds').map((c) => ({ ...c, group: 'Media' }));
    for (const e of embeds) custom.splice(custom.findIndex((c) => c.title === e.title), 1);
    const media = defaults.findIndex((d) => d.group === 'Media');
    defaults.splice(media < 0 ? defaults.length : media, 0, ...embeds);
    if (aiItem) defaults.unshift(aiItem);
    return [...filterSuggestionItems(defaults, query), ...custom.filter((c) => c.group === 'Link to page' || (c as { synced?: boolean }).synced || filterSuggestionItems([c as never], query).length)];
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function insertMention(editor: any, t: TreeItem) {
  editor.insertInlineContent([{ type: 'mention', props: { pageId: t.id, title: t.title || 'Untitled' } }, ' ']);
}

/** Typing @ lists pages to link to. The link always shows the page's current title. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mentionItems(editor: any, page: Page, tree: TreeItem[]) {
  return async (query: string) => {
    const q = query.toLowerCase();
    await loadPeople();
    const people = getPeople()
      .filter((p) => p.name.toLowerCase().includes(q))
      .sort((a, b) => Number(!a.name.toLowerCase().startsWith(q)) - Number(!b.name.toLowerCase().startsWith(q)))
      .slice(0, 5)
      .map((p) => ({
        title: p.name,
        subtext: 'Person',
        group: 'People',
        icon: <span className="c-dot" style={{ background: p.color }} aria-hidden="true" />,
        onItemClick: () => editor.insertInlineContent([{ type: 'person', props: { userId: p.id, name: p.name } }, ' ']),
      }));
    const pages = tree
      .filter((t) => t.id !== page.id && (t.title || 'Untitled').toLowerCase().includes(q))
      .sort((a, b) => Number(a.is_row) - Number(b.is_row) || Number(!(a.title || '').toLowerCase().startsWith(q)) - Number(!(b.title || '').toLowerCase().startsWith(q)))
      .slice(0, 8)
      .map((t) => ({
        title: t.title || 'Untitled',
        subtext: t.is_row ? 'Database row' : t.kind === 'database' ? 'Database' : 'Page',
        group: 'Link to page',
        onItemClick: () => insertMention(editor, t),
      }));
    // Dates come after people and pages, so "@Ana" + Enter still picks Ana.
    return [...people, ...pages, ...dateItems(editor, query)];
  };
}

/** "@today", "@next fri 3pm" offer a date; "@remind tomorrow 9am" (or "@remind") offers a reminder. */
const DATE_WORDS = ['today', 'tomorrow', 'yesterday', 'next week', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
function dateItems(editor: any, query: string) {
  const q = query.trim().toLowerCase().replace(/\s+/g, ' ');
  const insert = (w: When, remind: boolean) => editor.insertInlineContent([{ type: 'datemention', props: dateProps(w, remind) }, ' ']);
  const remindItem = (w: When) => ({ title: `Remind me ${whenText(w)}${w.time ? '' : ' at 9:00 AM'}`, subtext: 'Reminder', group: 'Date', onItemClick: () => insert(w, true) });
  const dateItem = (w: When) => ({ title: whenText(w), subtext: 'Date', group: 'Date', onItemClick: () => insert(w, false) });
  const tomorrow = { date: ymdOf(new Date(Date.now() + 86400_000)) };
  // "@remind", "@remind me fri 3pm"
  const r = /^remind(?: (?:me ?)?(.*))?$/.exec(q);
  if (r) {
    const rest = r[1]?.trim();
    const w = rest ? parseWhen(rest) : tomorrow;
    if (w) return [remindItem(w)];
    // Still typing the day: offer the days it could be.
    const words = rest ? DATE_WORDS.filter((d) => d.startsWith(rest)).map((d) => parseWhen(d)).filter((x): x is When => !!x) : [];
    return words.slice(0, 3).map(remindItem);
  }
  if (!q) return [dateItem({ date: ymdOf(new Date()) }), remindItem(tomorrow)];
  if ('remind'.startsWith(q)) return [remindItem(tomorrow)];
  const w = parseWhen(q);
  if (w) return [dateItem(w), remindItem(w)];
  // Part of a word, e.g. "tom" or "next fr": the days it could be.
  return DATE_WORDS.filter((d) => d.startsWith(q)).map((d) => parseWhen(d)).filter((x): x is When => !!x).slice(0, 3).map(dateItem);
}

/** Preview only: a plain editor that saves each change as a version through the same API. */
// Synced blocks offered in the / menu. Read from a cache so the menu never waits on the network
// (a slow menu makes "/callout" + Enter pick a stale item); refreshed in the background.
let syncedCache: Awaited<ReturnType<typeof api.synced>> = [];
let syncedAt = 0;
function syncedChoices() {
  if (Date.now() - syncedAt > 3000) {
    syncedAt = Date.now();
    api.synced().then((l) => (syncedCache = l)).catch(() => undefined);
  }
  return syncedCache;
}
// Typing "sync…" means the person is looking for a synced block: worth waiting for the current list.
async function syncedFresh() {
  syncedAt = Date.now();
  syncedCache = await api.synced().catch(() => syncedCache);
  return syncedCache;
}

// The sidebar tree, for editors nested inside a page (synced blocks).
let latestTree: TreeItem[] = [];
// The page open now: a synced block shown here counts it even before the page is saved.
let openPageId = '';
const noSave = () => undefined;

/** A synced block's content, edited in place. Every copy of the block shows the same content. */
function SyncedView({ sourceId, onUnsync }: { sourceId: string; onUnsync: (content: unknown[]) => void }) {
  const [page, setPage] = useState<Page | null>(null);
  const [err, setErr] = useState('');
  const [uses, setUses] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    api
      .page(sourceId)
      .then((p) => alive && setPage(p))
      .catch(async (e) => {
        const k = unreachable(e) ? await keptPage(sourceId) : undefined;
        if (!alive) return;
        if (k) setPage(k.value);
        else setErr(unreachable(e) ? 'Can’t reach the server to show this synced block.' : 'This synced block’s content is gone.');
      });
    api.synced().then((l) => alive && setUses(new Set([...(l.find((x) => x.id === sourceId)?.usedIn ?? []).map((u) => u.id), openPageId].filter(Boolean)).size)).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [sourceId]);
  return (
    <div
      className="synced"
      data-synced=""
      contentEditable={false}
      // Keys and clicks inside belong to the synced content's own editor, not the page around it.
      onKeyDown={(e) => e.stopPropagation()}
      onKeyUp={(e) => e.stopPropagation()}
      onBeforeInput={(e) => e.stopPropagation()}
      onPaste={(e) => e.stopPropagation()}
      onDrop={(e) => e.stopPropagation()}
    >
      <div className="synced-bar">
        <span className="synced-label">Synced{uses && uses > 1 ? ` · on ${uses} pages` : ''}</span>
        {page && (
          <button
            type="button"
            className="btn-quiet btn-small"
            title="Keep a copy of this content here and stop syncing it"
            onClick={async () => {
              const fresh = await api.pageFresh(sourceId).catch(() => page);
              onUnsync(fresh.content);
            }}
          >
            Unsync
          </button>
        )}
      </div>
      {err ? <p className="muted small">{err}</p> : !page ? <div className="loading small">Opening…</div> : <SyncedEditor page={page} />}
    </div>
  );
}

function SyncedEditor({ page }: { page: Page }) {
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const { live, ready, offlineEmpty } = DEMO ? { live: null, ready: false, offlineEmpty: false } : useLiveDoc(page, noSave);
  if (DEMO) return <LocalEditor key={page.id} page={page} tree={latestTree} onTreeChange={noSave} onSaveState={noSave} onComment={noSave} />;
  if (live && ready) return <LiveEditor key={page.id + page.gen} page={page} tree={latestTree} live={live} onTreeChange={noSave} onComment={noSave} />;
  if (offlineEmpty) return <ReadOnlyEditor key={page.id} page={page} />;
  return <div className="loading small">Opening…</div>;
}
setSyncedView(SyncedView);

/** Shows a page's saved content without editing (offline, never opened on this device). */
function ReadOnlyEditor({ page }: { page: Page }) {
  const theme = useTheme();
  const editor = useCreateBlockNote({ schema, initialContent: page.content.length ? (page.content as never) : undefined });
  return <BlockNoteView editor={editor} theme={theme} editable={false} slashMenu={false} />;
}

function LocalEditor({ page, tree, onTreeChange, onSaveState, onComment }: { page: Page; tree: TreeItem[]; onTreeChange: () => void; onSaveState: (s: SaveState, info?: string) => void; onComment: () => void }) {
  const theme = useTheme();
  const paste = usePasteLink();
  const editor = useCreateBlockNote({
    schema,
    pasteHandler: paste.pasteHandler as never,
    initialContent: page.content.length ? (page.content as never) : undefined,
    uploadFile: (file: File) =>
      new Promise<string>((ok, bad) => {
        const r = new FileReader();
        r.onload = () => ok(String(r.result));
        r.onerror = () => bad(r.error);
        r.readAsDataURL(file);
      }),
  });
  const rev = useRef(page.head_rev);
  const base = useRef(JSON.stringify(page.content)); // the body as stored at rev.current
  const timer = useRef<number | undefined>(undefined);
  const save = async () => {
    window.clearTimeout(timer.current);
    try {
      // Title, icon and cover saves also move the page to a new version. If only those changed since our
      // last save, the body we started from is still the latest: build on that version, not a stale one
      // (otherwise every body save on a renamed page was kept aside as a conflict and never applied).
      const now = await api.pageCopy(page.id);
      if (now.head_rev !== rev.current && JSON.stringify(now.content) === base.current) rev.current = now.head_rev;
      const content = editor.document as never;
      const r = await api.save(page.id, { baseRev: rev.current, content, clientId });
      rev.current = r.rev;
      base.current = JSON.stringify(content);
      onSaveState('local', 'Saved in this browser. The preview keeps notes on this device only.');
    } catch (e) {
      onSaveState('error', (e as Error).message || 'This page changed in another tab. Nothing is lost: both versions are in History.');
    }
  };
  useEffect(() => () => { if (timer.current) void save(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useNotionKeys(editor);
  const ai = useEditorAi(editor, page.id);
  const slashItems = makeSlashItems(editor, page, tree, onTreeChange, ai.slashItem);
  return (
    <>
    <BlockNoteView
      editor={editor}
      theme={theme}
      slashMenu={false}
      formattingToolbar={false}
      editable={canEdit(page)}
      onChange={() => {
        onSaveState('saving');
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => void save(), 600);
      }}
    >
      <SuggestionMenuController triggerCharacter="/" getItems={slashItems as never} />
      <SuggestionMenuController triggerCharacter="@" getItems={mentionItems(editor, page, tree) as never} />
      {/* Notion's [[ links a page too. */}
      <SuggestionMenuController triggerCharacter="[[" getItems={mentionItems(editor, page, tree) as never} />
        <SuggestionMenuController triggerCharacter="+" shouldOpen={plusShouldOpen} getItems={mentionItems(editor, page, tree) as never} />
      <Toolbar page={page} onComment={onComment} onAskAi={ai.askSelection} />
    </BlockNoteView>
    {ai.dialog}
    {paste.menu}
    </>
  );
}

const RANK = { view: 1, comment: 2, edit: 3, full: 4 } as const;
/** Copies saved before accounts have no role: they were always yours to edit. */
/**
 * After Enter in the title: the page body may still be opening (it appears once the live copy has loaded). What's
 * typed until then is kept and put in the body, so a quick typist's first line doesn't end up in the title.
 * `text` was typed before the page was ready. If the body never opens, or the cursor goes elsewhere, it all goes
 * onto the end of the title, so nothing is lost.
 */
let waitingForBody = false;
function toBody(title: HTMLTextAreaElement, text = '') {
  if (waitingForBody) return;
  const until = Date.now() + 5000;
  let kept = text;
  const keep = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    if (e.key === 'Backspace' && kept) kept = kept.slice(0, -1);
    else if (e.key === 'Enter') kept += '\n';
    else if (e.key.length === 1) kept += e.key;
    else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const done = () => {
    waitingForBody = false;
    title.removeEventListener('keydown', keep, true);
  };
  const move = () => {
    const body = document.querySelector('.doc .bn-editor') as HTMLElement | null;
    if (body) {
      done();
      body.focus();
      void typeLines(body, kept);
    } else if (Date.now() < until && title.isConnected && document.activeElement === title) requestAnimationFrame(move);
    else {
      done();
      const rest = kept.replace(/\n/g, ' ').trim();
      if (!rest || !title.isConnected) return;
      title.focus();
      document.execCommand('insertText', false, ' ' + rest);
    }
  };
  waitingForBody = true;
  title.addEventListener('keydown', keep, true);
  move();
}

/** Type kept text into the editor, with Enter between lines. It all happens before the next real key arrives. */
async function typeLines(body: HTMLElement, text: string) {
  for (const [i, line] of text.split('\n').entries()) {
    if (i) body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
    if (line) document.execCommand('insertText', false, line);
    await null; // lets the editor read the change (its MutationObserver runs first) before the next Enter
  }
}

/** Your access lets you change the page (whether or not Lock page is on). */
const mayEdit = (page: Page) => !page.role || RANK[page.role] >= RANK.edit;
/** The page can be typed in now: you may edit it and it isn't locked. */
const canEdit = (page: Page) => mayEdit(page) && !page.locked;
const canComment = (page: Page) => !page.role || RANK[page.role] >= RANK.comment;

/** BlockNote's formatting toolbar, plus Comment on the selected text (also for people who can only comment). */
function Toolbar({ page, onComment, onAskAi }: { page: Page; onComment: () => void; onAskAi?: () => void }) {
  // The toolbar component must keep the same identity across renders: a new one each render
  // remounts it, which closed the link box (Cmd/Ctrl+K) about a second after it opened.
  const latest = useRef({ page, onComment, onAskAi });
  latest.current = { page, onComment, onAskAi };
  const Bar = useMemo(
    () =>
      function OynFormattingToolbar() {
        const { page: p, onAskAi: askAi } = latest.current;
        return (
          <FormattingToolbar>
            {askAi && canEdit(p) && <AiButton onClick={() => latest.current.onAskAi?.()} />}
            {getFormattingToolbarItems()}
            {canComment(p) && !p.template && <CommentButton onComment={() => latest.current.onComment()} />}
          </FormattingToolbar>
        );
      },
    [],
  );
  return <FormattingToolbarController formattingToolbar={Bar} />;
}

function CommentButton({ onComment }: { onComment: () => void }) {
  const C = useComponentsContext()!;
  return (
    <C.FormattingToolbar.Button className="bn-button oyn-comment-btn" label="Comment" mainTooltip="Comment on the selected text" onClick={onComment}>
      Comment
    </C.FormattingToolbar.Button>
  );
}

/** Pages that link here (Notion's backlinks). Read when the page opens. */
function LinkedFrom({ id }: { id: string }) {
  const [links, setLinks] = useState<{ id: string; title: string }[]>([]);
  useEffect(() => {
    let alive = true;
    setLinks([]);
    api.backlinks(id).then((l) => alive && setLinks(l)).catch(() => {});
    return () => { alive = false; };
  }, [id]);
  if (!links.length) return null;
  return (
    <section className="backlinks" aria-label="Linked from">
      <h3>Linked from</h3>
      <ul>
        {links.map((k) => (
          <li key={k.id}>
            <a href={`/p/${k.id}`} onClick={(e) => { e.preventDefault(); navigate(`/p/${k.id}`); }}>{k.title || 'Untitled'}</a>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Inside({ tree, id }: { tree: TreeItem[]; id: string }) {
  const kids = tree.filter((t) => t.parent_id === id);
  if (!kids.length) return null;
  return (
    <section className="inside" aria-label="Pages inside">
      <h3>Pages inside</h3>
      <ul>
        {kids.map((k) => (
          <li key={k.id}>
            <a href={`/p/${k.id}`} onClick={(e) => { e.preventDefault(); navigate(`/p/${k.id}`); }}>
              {k.icon ? <span aria-hidden="true">{k.icon}</span> : k.kind === 'database' && <TableIcon />} {k.title || 'Untitled'}
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Opening a page in your workspace that isn't shared with you. The people with full access get the request in their inbox. */
function RequestAccess({ id, pending, onGranted }: { id: string; pending: { role: Role } | null; onGranted: () => void }) {
  const [role, setRole] = useState<Role>('view');
  const [message, setMessage] = useState('');
  const [sent, setSent] = useState<Role | null>(pending?.role ?? null);
  const [err, setErr] = useState('');
  // Once asked, look every few seconds: when someone approves, the page opens by itself.
  const granted = useRef(onGranted);
  granted.current = onGranted;
  useEffect(() => {
    if (!sent) return;
    const t = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      api.accessInfo(id).then((i) => i.role && granted.current()).catch(() => undefined);
    }, 4000);
    return () => window.clearInterval(t);
  }, [id, sent]);
  return (
    <div className="empty request-access">
      <h2>You don’t have access to this page</h2>
      {sent ? (
        <p role="status">Request sent ({ROLE_TEXT[sent].toLowerCase()}). You’ll see it in your inbox when someone gives you access.</p>
      ) : (
        <form
          className="stack"
          onSubmit={async (e) => {
            e.preventDefault();
            setErr('');
            try {
              await api.requestAccess(id, role, message);
              setSent(role);
            } catch (x) {
              setErr((x as Error).message);
            }
          }}
        >
          <p>Ask the people who manage it. They’ll see your request in their inbox and in the page’s Share menu.</p>
          <label>
            Access you need
            <select className="field" value={role} onChange={(e) => setRole(e.target.value as Role)}>
              {(['view', 'comment', 'edit'] as Role[]).map((r) => <option key={r} value={r}>{ROLE_TEXT[r]}</option>)}
            </select>
          </label>
          <label>
            Note (optional)
            <input className="field" value={message} maxLength={500} onChange={(e) => setMessage(e.target.value)} placeholder="Why you need it" />
          </label>
          <button className="btn-primary">Request access</button>
          {err && <p className="bad" role="alert">{err}</p>}
        </form>
      )}
    </div>
  );
}
