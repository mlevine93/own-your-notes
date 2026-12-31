import { startTypeahead, cancelTypeahead } from './typeahead';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, pending, type SaveState, type Section, type Session, type Teamspace, type TreeItem } from './api';
import { setSessionMe } from './presence';
import { navigate, usePath } from './router';
import { DEMO } from './demo';
import { setTheme, useThemeChoice, resolvedTheme } from './theme';
import { PageView } from './PageView';
import { Inbox, useUnread } from './Inbox';
import { when } from './HistoryPanel';
import { ConnectApps } from './ConnectApps';
import { AccountLogin, InvitePage, People, ResetPage, WorkspaceSwitcher } from './Team';
import { currentWs } from './api';
import { AiSettingsPage, AskPage } from './AiScreens';
import { keepAll, keepTree, keptTree, unreachable } from './offline';
import { InstallApp, NewPageRoute, ShareScreen, StandaloneBack, UpdateBanner } from './PwaScreens';
import { usePwa } from './pwa';
import { CHANGES_CHANNEL, QuickCapture } from './Quick';
import { TableIcon } from './icons';
import { RecordingBar } from './recording';

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  // `me` (who is signed in) names this browser to others on the same page; read it again after signing in.
  const load = useCallback(
    (fallback: Session) =>
      api
        .session()
        .then((s) => {
          setSessionMe(s.me);
          // Look at a workspace this person belongs to.
          const ws = s.workspaces ?? [];
          if (ws.length && !ws.some((w) => w.id === currentWs.get())) currentWs.set(ws[0].id);
          setSession(s);
        })
        .catch(() => setSession(fallback)),
    [],
  );
  useEffect(() => void load({ needsPassword: false, signedIn: true }), [load]);
  const path = usePath();
  if (!session) return <div className="loading">Loading…</div>;
  const reload = () => void load({ ...session, signedIn: true });
  if (path.startsWith('/invite/') && !DEMO) return <InvitePage token={path.slice(8)} onJoined={reload} />;
  if (path.startsWith('/reset/') && !DEMO) return <ResetPage token={path.slice(7)} onDone={reload} />;
  if (!session.signedIn) return session.accounts ? <AccountSignIn onDone={reload} mailResets={session.mailResets} oidc={session.oidc?.name} /> : <Login onDone={reload} />;
  if (path === '/quick') return <QuickCapture />;
  // The desktop app catches these two before they load; in a browser they just lead on.
  if (path.startsWith('/quick/open/')) {
    history.replaceState(null, '', `/p/${path.slice(12)}`);
  } else if (path === '/quick/hide') {
    history.replaceState(null, '', '/quick');
    return <QuickCapture />;
  }
  return <Shell session={session} onSession={reload} />;
}

function AccountSignIn({ onDone, mailResets, oidc }: { onDone: () => void; mailResets?: boolean; oidc?: string }) {
  return (
    <div className="login">
      <div className="login-stack">
        <div className="brand"><Logo /> Own Your Notes</div>
        <AccountLogin onDone={onDone} mailResets={mailResets} oidc={oidc} />
      </div>
    </div>
  );
}

function Login({ onDone }: { onDone: () => void }) {
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  return (
    <div className="login">
      <form
        className="card"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await api.login(pw);
            onDone();
          } catch (x) {
            setErr((x as Error).message);
          }
        }}
      >
        <div className="brand"><Logo /> Own Your Notes</div>
        <label className="lbl">Password<input className="field" type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} /></label>
        {err && <div className="error-banner" role="alert">{err}</div>}
        <button className="btn-primary">Sign in</button>
      </form>
    </div>
  );
}

/** The same drawing as public/favicon.svg: change both, then run scripts/make-icons.mjs. */
export function Logo() {
  return (
    <svg className="logo" viewBox="0 0 64 64" aria-hidden="true">
      <rect x="1" y="1" width="62" height="62" rx="15" fill="#aa0000" stroke="var(--ink)" strokeWidth="2" />
      <path d="M18 11h28a6 6 0 0 1 6 6v20L36 53H18a6 6 0 0 1-6-6V17a6 6 0 0 1 6-6z" fill="#fff" />
      <path d="M52 37H40a4 4 0 0 0-4 4v12z" fill="#b3995d" />
      <path d="M21 23h22M21 33h11" fill="none" stroke="#aa0000" strokeWidth="5.5" strokeLinecap="round" />
    </svg>
  );
}

function Shell({ session, onSession }: { session: Session; onSession: () => void }) {
  const path = usePath();
  const [tree, setTree] = useState<TreeItem[]>([]);
  const [save, setSave] = useState<{ s: SaveState; info?: string }>({ s: 'saved' });
  const [navOpen, setNavOpen] = useState(false);
  const pwa = usePwa();
  const [searchOpen, setSearchOpen] = useState(false);
  const [offline, setOffline] = useState<number | null>(null); // when the copy shown was taken, while the server can't be reached
  // Teamspaces of this workspace (once accounts are on); the People screen says when they change.
  const [teams, setTeams] = useState<Teamspace[]>([]);
  const accounts = !!session.accounts && !DEMO;
  const refresh = useCallback(
    () =>
      api
        .tree()
        .then((t) => {
          setTree(t);
          setOffline(null);
          if (!DEMO) {
            void keepTree(t);
            // Copy pages for offline reading once the app is idle.
            const idle = (window as { requestIdleCallback?: (f: () => void) => void }).requestIdleCallback ?? ((f: () => void) => setTimeout(f, 1500));
            idle(() => void keepAll(t));
          }
        })
        .catch(async (e) => {
          if (DEMO || !unreachable(e)) return;
          const k = await keptTree();
          if (k) {
            setTree(k.value);
            setOffline(k.at);
          }
        }),
    [],
  );
  useEffect(() => {
    if (!accounts) return setTeams([]);
    const load = () => void api.teamspaces().then(setTeams).catch(() => undefined);
    load();
    // Joining or leaving a teamspace moves pages between sidebar sections.
    const changed = () => {
      load();
      void refresh();
    };
    window.addEventListener('oyn:teams', changed);
    return () => window.removeEventListener('oyn:teams', changed);
  }, [accounts, session, refresh]);
  // Back online: refresh the sidebar (and with it the offline copies).
  useEffect(() => {
    const on = () => void refresh();
    window.addEventListener('online', on);
    // A quick note saved in another window (the desktop Quick note window) adds a page to Inbox.
    let ch: BroadcastChannel | null = null;
    try {
      ch = new BroadcastChannel(CHANGES_CHANNEL);
      ch.onmessage = on;
    } catch {
      /* no BroadcastChannel: the sidebar catches up on the next refresh */
    }
    return () => {
      window.removeEventListener('online', on);
      ch?.close();
    };
  }, [refresh]);

  useEffect(() => {
    void refresh();
    // Send edits left in this browser for pages that are not open right now.
    const open = path.startsWith('/p/') ? path.slice(3) : null;
    for (const p of pending.all()) {
      if (p.pageId === open) continue;
      api
        .save(p.pageId, { baseRev: p.baseRev, title: p.title, content: p.content, props: p.props, clientId: 'recovered' })
        .then(() => pending.clear(p.pageId, p.at))
        .catch((e) => {
          if (e?.status === 409 || e?.status === 404) pending.clear(p.pageId, p.at);
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      // Search: Cmd/Ctrl+K, and Cmd/Ctrl+P like Notion (instead of printing).
      // In the editor with text selected, Cmd/Ctrl+K makes a link (the editor handles it and marks the key used).
      if ((key === 'k' || key === 'p') && !e.shiftKey && !e.defaultPrevented) {
        e.preventDefault();
        setSearchOpen(true);
      } else if (key === 'l' && e.shiftKey) {
        // Dark or light, like Notion's Cmd/Ctrl+Shift+L.
        e.preventDefault();
        setTheme(resolvedTheme() === 'dark' ? 'light' : 'dark');
      } else if ((e.key === '[' || e.key === ']') && !e.shiftKey) {
        // Back and forward, like Notion's Cmd/Ctrl+[ and ].
        e.preventDefault();
        if (e.key === '[') history.back();
        else history.forward();
      }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);

  useEffect(() => setNavOpen(false), [path]);

  // While a new page is being made, the old page is taken off screen so typing can't land in it.
  const [creating, setCreating] = useState(false);
  const newPage = async (parentId: string | null = null, kind: 'page' | 'database' = 'page', section?: 'workspace' | 'private' | `team:${string}`) => {
    setCreating(true);
    startTypeahead();
    try {
      const p = await api.create({ parentId, kind, title: '', section, starter: kind === 'database' || undefined });
      navigate(`/p/${p.id}`);
      void refresh();
    } catch (e) {
      cancelTypeahead();
      throw e;
    } finally {
      setCreating(false);
    }
  };

  let main: React.ReactNode;
  if (creating) main = <div className="loading">Making a new page…</div>;
  else if (path.startsWith('/p/')) {
    const id = path.slice(3);
    main = <PageView key={id} id={id} tree={tree} onTreeChange={refresh} onSaveState={(s, info) => setSave({ s, info })} />;
  } else if (path === '/inbox') main = <Inbox />;
  else if (path === '/trash') main = <Trash onChange={refresh} />;
  else if (path === '/templates') main = <Templates onChange={refresh} />;
  else if (path === '/share' && !DEMO) main = <ShareScreen tree={tree} onSaved={refresh} />;
  else if (path === '/new' && !DEMO) main = <NewPageRoute onCreated={refresh} />;
  else if (path === '/import' && !DEMO) main = <Import onDone={refresh} />;
  else if (path === '/safety' && !DEMO) main = <Safety />;
  else if (path === '/connect' && !DEMO) main = <ConnectApps />;
  else if (path === '/people' && !DEMO) main = <People session={session} onSession={onSession} />;
  else if (path === '/ai') main = <AiSettingsPage />;
  else if (path === '/ask') main = <AskPage />;
  else if (path.startsWith('/ask/')) {
    const pid = path.slice(5);
    main = <AskPage key={pid} pageId={pid} pageTitle={tree.find((t) => t.id === pid)?.title} />;
  } else
    main = (
      <Home
        tree={tree}
        onNew={() => newPage()}
        onNewDb={() => newPage(null, 'database')}
        canImport={!DEMO && !!session.isAdmin}
      />
    );

  const floatBar = path.startsWith('/p/') && offline === null && !pwa.installed;
  return (
    <div className={`shell ${navOpen ? 'nav-open' : ''}`}>
      <aside className="sidebar" aria-label="Pages">
        <div className="side-head">
          <a className="brand" href="/" onClick={(e) => { e.preventDefault(); navigate('/'); }}><Logo /> Own Your Notes</a>
        </div>
        <WorkspaceSwitcher session={session} />
        <button className="search-btn" onClick={() => setSearchOpen(true)}>
          Search <kbd>{navigator.platform.includes('Mac') ? '⌘K' : 'Ctrl K'}</kbd>
        </button>
        <nav className="side-links" aria-label="Shortcuts">
          <InboxLink />
          <button className={`side-link${path === '/ask' || path.startsWith('/ask/') ? ' here' : ''}`} onClick={() => navigate('/ask')}>Ask your notes</button>
        </nav>
        <div className="side-new">
          <button className="btn-primary" onClick={() => newPage()}>New page</button>
          <button className="side-link side-new-db" onClick={() => newPage(null, 'database')}>New database</button>
        </div>
        <Tree
          tree={tree}
          current={path.startsWith('/p/') ? path.slice(3) : null}
          onNewChild={(id) => newPage(id)}
          onMoved={refresh}
          sections={!!session.accounts}
          canAddShared={(session.workspaces ?? []).find((w) => w.id === currentWs.get())?.role !== 'guest'}
          onNewIn={(sec) => newPage(null, 'page', sec)}
          teams={teams}
        />
        <nav className="side-foot">
          {!DEMO && session.isAdmin && <SideLink to="/import">Import from Notion</SideLink>}
          <SideLink to="/templates">Templates</SideLink>
          <SideLink to="/trash">Trash</SideLink>
          <SettingsGroup>
            {!DEMO && <SideLink to="/people">People</SideLink>}
            {!DEMO && session.isAdmin && <SideLink to="/safety">Backups and export</SideLink>}
            {!DEMO && <SideLink to="/connect">Connect apps</SideLink>}
            {(DEMO || !session.accounts || session.isAdmin) && <SideLink to="/ai">AI settings</SideLink>}
            <ThemePick />
          </SettingsGroup>
          {!DEMO && <InstallApp />}
        </nav>
      </aside>
      <div className="scrim" onClick={() => setNavOpen(false)} />
      <main className={floatBar ? 'main main-float' : 'main'}>
        {/* On a wide screen the home's top bar would be an empty strip; phones keep it for the Pages button.
            On a page it floats: the save badge sits in the corner instead of taking a whole row above the writing. */}
        {/* Above the top bar: on a page the save badge floats in the bar's corner and would cover the demo links. */}
        {DEMO && <DemoBar />}
        <header className={`topbar${!path.startsWith('/p/') && save.s === 'saved' && offline === null ? ' topbar-bare' : ''}${floatBar ? ' topbar-float' : ''}`}>
          {!DEMO && <StandaloneBack />}
          <button className="btn-quiet nav-toggle" onClick={() => setNavOpen(true)} aria-label="Open pages"><Logo /> Pages</button>
          {offline !== null && <span className="offline-pill" role="status">Offline: showing the copy on this device</span>}
          {/* Off a page, "Saved" says nothing; anything still saving or not saved still shows. */}
          {(path.startsWith('/p/') || save.s !== 'saved') && <SaveBadge s={save.s} info={save.info} />}
        </header>
        {!DEMO && <UpdateBanner />}
        {!DEMO && <RecordingBar />}
        {main}
      </main>
      {searchOpen && <Search onClose={() => setSearchOpen(false)} />}
    </div>
  );
}

function InboxLink() {
  const path = usePath();
  const n = useUnread();
  return (
    <a href="/inbox" className={`inbox-link${path === '/inbox' ? ' here' : ''}`} onClick={(e) => { e.preventDefault(); navigate('/inbox'); }}>
      Inbox{n > 0 && <span className="inbox-count" aria-label={`${n} unread`}>{n}</span>}
    </a>
  );
}

const SETTINGS_PATHS = ['/people', '/safety', '/connect', '/ai'];

/** Things set once (people, backups, apps, AI key, theme) live behind one Settings row, so the
 *  sidebar is about pages. It opens by itself on those screens and remembers if you left it open. */
function SettingsGroup({ children }: { children: React.ReactNode }) {
  const path = usePath();
  const [open, setOpen] = useState(() => localStorage.getItem('oyn:settingsOpen') === '1');
  const shown = open || SETTINGS_PATHS.includes(path);
  const toggle = () => {
    const next = !shown;
    setOpen(next);
    try {
      localStorage.setItem('oyn:settingsOpen', next ? '1' : '0');
    } catch {}
    // Closing it while on one of its screens would hide where you are: go home instead.
    if (!next && SETTINGS_PATHS.includes(path)) navigate('/');
  };
  return (
    <>
      <button type="button" className={`side-settings${shown ? ' open' : ''}`} aria-expanded={shown} aria-controls="side-settings" onClick={toggle}>
        Settings <span aria-hidden="true">{shown ? '▾' : '▸'}</span>
      </button>
      {shown && <div id="side-settings" className="side-settings-list">{children}</div>}
    </>
  );
}

function SideLink({ to, children }: { to: string; children: React.ReactNode }) {
  const path = usePath();
  return (
    <a href={to} className={path === to ? 'here' : ''} onClick={(e) => { e.preventDefault(); navigate(to); }}>{children}</a>
  );
}

function SaveBadge({ s, info }: { s: SaveState; info?: string }) {
  const text = { saved: 'Saved', saving: 'Saving…', local: 'Saved on this device', offline: 'Not saved yet', conflict: 'Changed elsewhere', error: 'Problem saving' }[s];
  return <span className={`save save-${s}`} title={info} role="status" aria-live="polite">{text}</span>;
}

function Tree({
  tree,
  current,
  onNewChild,
  onMoved,
  sections = false,
  canAddShared = true,
  onNewIn,
  teams = [],
}: {
  tree: TreeItem[];
  current: string | null;
  onNewChild: (id: string) => void;
  onMoved: () => void;
  /** Once accounts are on: top-level pages are grouped into Workspace, Shared and Private. */
  sections?: boolean;
  canAddShared?: boolean;
  onNewIn?: (section: 'workspace' | 'private' | `team:${string}`) => void;
  /** Teamspaces: the ones you're in get their own section. */
  teams?: Teamspace[];
}) {
  const kids = useMemo(() => {
    const m = new Map<string | null, TreeItem[]>();
    for (const t of tree) {
      if (t.is_row) continue;
      const k = t.parent_id ?? null;
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(t);
    }
    return m;
  }, [tree]);
  const [open, setOpen] = useState<Set<string>>(() => new Set(JSON.parse(localStorage.getItem('oyn:open') || '[]')));
  const [drag, setDrag] = useState<string | null>(null);
  useEffect(() => {
    // Keep the path to the current page open.
    if (!current) return;
    const byId = new Map(tree.map((t) => [t.id, t]));
    let p: string | null | undefined = current;
    const next = new Set(open);
    let changed = false;
    while (p) {
      if (!next.has(p)) {
        next.add(p);
        changed = true;
      }
      p = byId.get(p)?.parent_id ?? null;
    }
    if (changed) setOpen(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, tree]);
  useEffect(() => localStorage.setItem('oyn:open', JSON.stringify([...open])), [open]);

  // Where a drag would land: above a page, below it, or inside it (top, bottom or middle of the row).
  const [hover, setHover] = useState<{ id: string; zone: Zone } | null>(null);
  const byId = useMemo(() => new Map(tree.map((t) => [t.id, t])), [tree]);

  const finish = () => {
    setDrag(null);
    setHover(null);
  };
  const drop = async (target: string | null, zone: Zone = 'inside') => {
    const from = drag;
    finish();
    if (!from || from === target) return;
    try {
      if (!target) await api.place(from, null, null);
      else if (zone === 'inside') await api.move(from, target);
      else {
        const t = byId.get(target)!;
        const parent = t.parent_id ?? null;
        const sibs = (kids.get(parent) ?? []).filter((x) => x.id !== from);
        const i = sibs.findIndex((x) => x.id === target);
        const before = zone === 'before' ? target : sibs[i + 1]?.id ?? null;
        await api.place(from, parent, before);
      }
    } catch (e) {
      alert((e as Error).message);
    }
    onMoved();
  };

  const favs = tree.filter((t) => t.favorite != null).sort((a, b) => a.favorite! - b.favorite!);

  const render = (parent: string | null, depth: number, only?: TreeItem[], label = 'All pages'): React.ReactNode => (
    <ul className="tree" role={depth === 0 ? 'tree' : 'group'} aria-label={depth === 0 ? label : undefined}>
      {(only ?? kids.get(parent) ?? []).map((t) => {
        const has = (kids.get(t.id) ?? []).length > 0;
        const isOpen = open.has(t.id);
        const zone = drag && drag !== t.id && hover?.id === t.id ? hover.zone : null;
        return (
          <li key={t.id} role="treeitem" aria-expanded={has ? isOpen : undefined}>
            <div
              className={`node ${current === t.id ? 'current' : ''} ${zone ? `drop-${zone}` : ''}`}
              style={{ paddingLeft: 6 + depth * 14 }}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', t.title || 'Untitled');
                setDrag(t.id);
              }}
              onDragEnd={finish}
              onDragOver={(e) => {
                e.preventDefault();
                const r = e.currentTarget.getBoundingClientRect();
                const y = (e.clientY - r.top) / r.height;
                const z: Zone = y < 0.28 ? 'before' : y > 0.72 ? 'after' : 'inside';
                if (hover?.id !== t.id || hover.zone !== z) setHover({ id: t.id, zone: z });
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                void drop(t.id, hover?.id === t.id ? hover.zone : 'inside');
              }}
            >
              <button
                className="twisty"
                aria-label={isOpen ? 'Collapse' : 'Expand'}
                style={{ visibility: has ? 'visible' : 'hidden' }}
                onClick={() => {
                  const n = new Set(open);
                  if (isOpen) n.delete(t.id);
                  else n.add(t.id);
                  setOpen(n);
                }}
              >
                {isOpen ? '▾' : '▸'}
              </button>
              <a href={`/p/${t.id}`} onClick={(e) => { e.preventDefault(); navigate(`/p/${t.id}`); }}>
                {t.icon ? <span className="node-icon" aria-hidden="true">{t.icon}</span> : t.kind === 'database' && <TableIcon />}
                <span className="node-title">{t.title || 'Untitled'}</span>
              </a>
              <button className="add-child" aria-label="Add a page inside" title="Add a page inside" onClick={() => onNewChild(t.id)}>+</button>
            </div>
            {has && isOpen && render(t.id, depth + 1)}
          </li>
        );
      })}
    </ul>
  );
  return (
    <div className="tree-wrap" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { if (e.target === e.currentTarget) void drop(null); }}>
      {favs.length > 0 && (
        <section className="favs" aria-label="Favorites">
          <h2 className="side-label">Favorites</h2>
          <ul className="tree">
            {favs.map((t) => (
              <li key={t.id}>
                <div className={`node ${current === t.id ? 'current' : ''}`} style={{ paddingLeft: 6 }}>
                  <span className="twisty" aria-hidden="true" />
                  <a href={`/p/${t.id}`} onClick={(e) => { e.preventDefault(); navigate(`/p/${t.id}`); }}>
                    {t.icon ? <span className="node-icon" aria-hidden="true">{t.icon}</span> : t.kind === 'database' && <TableIcon />}
                    <span className="node-title">{t.title || 'Untitled'}</span>
                  </a>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {!sections && favs.length > 0 && <h2 className="side-label">Pages</h2>}
      {!sections && render(null, 0)}
      {sections &&
        sectionList(kids.get(null) ?? [], teams).map(({ sec, name, team }) => {
          const roots = (kids.get(null) ?? []).filter((t) => (t.section ?? 'private') === sec);
          const mine = !!team?.myRole;
          const canAdd = sec === 'private' || (sec === 'workspace' && canAddShared) || mine;
          if (!roots.length && sec === 'shared') return null;
          if (!roots.length && sec === 'workspace' && !canAddShared) return null;
          const empty = sec === 'workspace' ? 'Pages here are shared with everyone in the workspace.' : team ? 'Pages here are shared with this teamspace’s members.' : 'Only you can see pages here.';
          return (
            <section key={sec} className="tree-sec" aria-label={name}>
              <div className="side-label-row">
                <h2 className="side-label">{team?.icon ? `${team.icon} ` : ''}{name}{team?.closed && <span className="sr-only"> (closed)</span>}</h2>
                {canAdd && onNewIn && (
                  <button className="add-child" aria-label={`New page in ${name}`} title={`New page in ${name}`} onClick={() => onNewIn(sec as 'workspace' | 'private' | `team:${string}`)}>+</button>
                )}
              </div>
              {roots.length ? render(null, 0, roots, name) : <p className="side-empty">{empty}</p>}
            </section>
          );
        })}
      {drag && <div className="drop-top" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void drop(null); }}>Drop here to move to the end of the top level</div>}
    </div>
  );
}

type Zone = 'before' | 'after' | 'inside';

/** Sidebar sections in order: Workspace, each teamspace you're in (or that has pages you can see), Shared, Private. */
function sectionList(roots: TreeItem[], teams: Teamspace[]): { sec: Section; name: string; team?: Teamspace }[] {
  const byId = new Map(teams.map((t) => [t.id, t]));
  const teamSecs = new Set<string>();
  for (const t of teams) if (t.myRole) teamSecs.add(`team:${t.id}`);
  for (const r of roots) if (r.section?.startsWith('team:')) teamSecs.add(r.section);
  const list: { sec: Section; name: string; team?: Teamspace }[] = [{ sec: 'workspace', name: 'Workspace' }];
  for (const sec of teamSecs) {
    const team = byId.get(sec.slice(5));
    list.push({ sec: sec as Section, name: team?.name ?? 'Teamspace', team });
  }
  list.push({ sec: 'shared', name: 'Shared with you' }, { sec: 'private', name: 'Private' });
  return list;
}

function Templates({ onChange }: { onChange: () => void }) {
  const [list, setList] = useState<{ id: string; title: string; icon: string | null; updated_at: number }[] | null>(null);
  const load = () => api.templates().then(setList).catch(() => setList([]));
  useEffect(() => { void load(); }, []);
  return (
    <div className="screen">
      <h1>Templates</h1>
      <p className="lede">A template is a page you copy to start new ones, like meeting notes or a weekly review. On a new empty page, pick one to fill it in.</p>
      {list === null ? (
        <p className="muted">Loading…</p>
      ) : !list.length ? (
        <div className="card">
          <p><strong>No templates yet.</strong></p>
          <p className="muted">Open any page, choose More, then Save as template. Or start one here.</p>
        </div>
      ) : (
        <ul className="tpl-list">
          {list.map((t) => (
            <li key={t.id} className="card tpl-row">
              <a href={`/p/${t.id}`} onClick={(e) => { e.preventDefault(); navigate(`/p/${t.id}`); }}>
                {t.icon && <span aria-hidden="true">{t.icon} </span>}
                <strong>{t.title || 'Untitled'}</strong>
              </a>
              <span className="tpl-actions">
                <button
                  className="btn-primary btn-small"
                  onClick={async () => {
                    const p = await api.duplicate(t.id);
                    onChange();
                    navigate(`/p/${p.id}`);
                  }}
                >
                  Use
                </button>
                <button
                  className="btn-secondary btn-small"
                  aria-label={`Move template ${t.title || 'Untitled'} to trash`}
                  onClick={async () => {
                    await api.trash(t.id);
                    void load();
                  }}
                >
                  Move to trash
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <p>
        <button
          className="btn-secondary"
          onClick={async () => {
            const tpl = await api.create({ title: '', template: true });
            navigate(`/p/${tpl.id}`);
          }}
        >
          New template
        </button>
      </p>
    </div>
  );
}

function Search({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState('');
  const [res, setRes] = useState<{ id: string; title: string; kind: string; snippet: string }[]>([]);
  const [i, setI] = useState(0);
  const timer = useRef<number>(0);
  useEffect(() => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => api.search(q).then((r) => { setRes(r); setI(0); }), 120);
  }, [q]);
  const go = (id: string) => {
    onClose();
    navigate(`/p/${id}`);
  };
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal search" role="dialog" aria-label="Search" onClick={(e) => e.stopPropagation()}>
        <input
          className="field big"
          autoFocus
          placeholder="Search every page"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose();
            if (e.key === 'ArrowDown') { e.preventDefault(); setI((x) => Math.min(x + 1, res.length - 1)); }
            if (e.key === 'ArrowUp') { e.preventDefault(); setI((x) => Math.max(x - 1, 0)); }
            if (e.key === 'Enter' && res[i]) go(res[i].id);
          }}
        />
        <ul className="results">
          {res.map((r, k) => (
            <li key={r.id}>
              <button className={k === i ? 'picked' : ''} onClick={() => go(r.id)} onMouseEnter={() => setI(k)}>
                <strong>{r.title || 'Untitled'}</strong>
                <span className="snip">{highlight(r.snippet)}</span>
              </button>
            </li>
          ))}
          {q && !res.length && <li className="muted pad">No pages match.</li>}
        </ul>
      </div>
    </div>
  );
}

function highlight(s: string) {
  return s.split(/(\[\[.*?\]\])/g).map((part, k) => (part.startsWith('[[') ? <mark key={k}>{part.slice(2, -2)}</mark> : part));
}

const WELCOME_KEY = 'oyn-welcome-hidden';
/** Where the demo sends people to get the app: the site's pricing page (free, hosted and the launch deal).
    Relative under the site's /try/, so it stays on whichever address the visitor used; absolute elsewhere (the claude.ai preview). */
const GET_URL = `${location.pathname.startsWith('/try/') ? '/' : 'https://own-your-notes.vercel.app/'}pricing.html`;

/** "Just now", "12 min ago", "Today, 4:10 PM", "Yesterday, 9:02 AM", then a date. */
export function ago(ms: number, now = Date.now()) {
  const min = Math.floor((now - ms) / 60_000);
  if (min < 1) return 'Just now';
  if (min < 60) return `${min} min ago`;
  const d = new Date(ms);
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(new Date(now)) - day(d)) / 86_400_000);
  if (days === 0) return `Today, ${time}`;
  if (days === 1) return `Yesterday, ${time}`;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d.getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric' });
}

function Home({ tree, onNew, onNewDb, canImport }: { tree: TreeItem[]; onNew: () => void; onNewDb: () => void; canImport: boolean }) {
  const [hidden, setHidden] = useState(() => localStorage.getItem(WELCOME_KEY) === '1');
  const recent = [...tree].filter((t) => !t.is_row).sort((a, b) => b.updated_at - a.updated_at).slice(0, 8);
  const open = (id: string) => navigate(`/p/${id}`);
  // The preview ships with a guide page and a sample database; open those instead of making new ones.
  const guide = DEMO ? tree.find((t) => !t.is_row && t.title === 'Start here') : undefined;
  const sampleDb = DEMO ? tree.find((t) => !t.is_row && t.kind === 'database') : undefined;
  const showWelcome = !tree.length || !hidden;
  return (
    <div className="home">
      {showWelcome && (
        <section className="welcome" aria-labelledby="welcome-h">
          <h1 id="welcome-h">
            {DEMO && (window as any).__oynDemo?.imported ? 'Your Notion notes, opened here' : DEMO ? 'Have a look around' : canImport ? 'Write a page, or bring your Notion over' : 'Write your first page'}
          </h1>
          <p className="lede">
            {DEMO && (window as any).__oynDemo?.imported
              ? 'These are your Notion notes, open in a working copy of Own Your Notes. They are kept only in this browser.'
              : DEMO
              ? 'This is the real app with a few sample notes in it. Click anything, change anything.'
              : 'Pages and databases like Notion, kept on your own computer or server. Every page is also saved as a plain Markdown file you can open without this app.'}
          </p>
          {guide && (
            <div className="row-btns">
              <button className="btn-primary" onClick={() => open(guide.id)}>Take the tour</button>
            </div>
          )}
          <ul className="start-list">
            <li>
              <div><h3>Write a page</h3><p className="muted">Type / on an empty line for headings, to-dos, toggles, tables and more.</p></div>
              <button className={guide ? 'btn-secondary' : 'btn-primary'} onClick={onNew}>Write a page</button>
            </li>
            <li>
              <div><h3>{DEMO ? 'Try a list' : 'Try a database'}</h3><p className="muted">One list of items you can see as a table, a board or a calendar.</p></div>
              {sampleDb ? (
                <button className="btn-secondary" onClick={() => open(sampleDb.id)}>Open {sampleDb.title || 'the sample database'}</button>
              ) : (
                <button className="btn-secondary" onClick={onNewDb}>Make a database</button>
              )}
            </li>
            {canImport && (
              <li>
                <div><h3>Bring your Notion over</h3><p className="muted">Pages, databases and files from Notion's export, or straight from your Notion account.</p></div>
                <button className="btn-secondary" onClick={() => navigate('/import')}>Import from Notion</button>
              </li>
            )}
            {DEMO && (
              <li>
                <div><h3>Want to keep it?</h3><p className="muted">Run it free on your own computer, or join the waitlist and we'll run it for you when that opens.</p></div>
                <a className="btn-secondary" href={GET_URL} target="_blank" rel="noopener">Get Own Your Notes</a>
              </li>
            )}
          </ul>
          {tree.length > 0 && (
            <button className="link hide-welcome" onClick={() => { localStorage.setItem(WELCOME_KEY, '1'); setHidden(true); }}>
              Hide this welcome
            </button>
          )}
          {!DEMO && !tree.length && <p className="trust">Every page is kept three ways: every saved version, a plain Markdown copy you can export any time, and a daily snapshot.</p>}
        </section>
      )}
      {recent.length > 0 && (
        <section aria-labelledby="recent-h">
          <h2 id="recent-h">Recently edited</h2>
          <ul className="cards">
            {recent.map((t) => (
              <li key={t.id}>
                <a href={`/p/${t.id}`} onClick={(e) => { e.preventDefault(); open(t.id); }}>
                  <strong>{t.icon && <span className="recent-icon" aria-hidden="true">{t.icon}</span>}{t.title || 'Untitled'}</strong>
                  <span className="muted small">{t.kind === 'database' ? 'Database' : 'Page'} · {ago(t.updated_at)}</span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function Trash({ onChange }: { onChange: () => void }) {
  const [list, setList] = useState<any[]>([]);
  const [confirm, setConfirm] = useState('');
  const load = () => api.trashList().then(setList);
  useEffect(() => void load(), []);
  return (
    <div className="screen">
      <h1>Trash</h1>
      <p className="lede">Pages stay here until you empty the trash. Nothing is removed automatically.</p>
      {!list.length && <p className="muted">The trash is empty.</p>}
      <ul className="list">
        {list.map((t) => (
          <li key={t.id} className="card row">
            <span><strong>{t.title || 'Untitled'}</strong> <span className="muted small">moved to trash {when(t.deleted_at)}</span></span>
            <button className="btn-secondary" onClick={async () => { await api.restore(t.id); await load(); onChange(); }}>Restore</button>
          </li>
        ))}
      </ul>
      {list.length > 0 && (
        <div className="danger-zone card">
          <h3>Delete forever</h3>
          <p className="muted">This is the only way to permanently delete pages. A backup copy is made first. Type DELETE to confirm.</p>
          <div className="row-btns">
            <input className="field" value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-label="Type DELETE to confirm" />
            <button className="btn-secondary danger" disabled={confirm !== 'DELETE'} onClick={async () => { await api.emptyTrash(); setConfirm(''); await load(); }}>Empty trash</button>
          </div>
        </div>
      )}
    </div>
  );
}

function Import({ onDone }: { onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<any>(null);
  const [err, setErr] = useState('');
  return (
    <div className="screen">
      <h1>Import from Notion</h1>
      <NotionApiImport onDone={onDone} />
      <h2 className="import-alt">Or upload Notion’s export</h2>
      <ol className="num-steps import-steps">
        <li><div><strong>Export from Notion</strong><p className="muted">In Notion open Settings, then General, then Export all workspace content. Choose HTML or Markdown & CSV and include everything. If you see “Create folders for subpages”, leave it on so your page structure comes across.</p></div></li>
        <li><div><strong>Download the .zip</strong><p className="muted">Notion emails you a link. Large workspaces can take a while. Don’t unzip it.</p></div></li>
        <li><div><strong>Upload it here</strong><p className="muted">Your pages, sub-pages, databases, images, files and links between pages come across. The original .zip is kept too, so nothing from Notion is ever lost.</p></div></li>
      </ol>
      <div className="card upload">
        <label className={`drop ${file ? 'chosen' : ''}`}>
          <input type="file" accept=".zip,application/zip" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          {file ? `${file.name} (${(file.size / 1024 / 1024).toFixed(1)} MB)` : 'Choose your Notion export .zip'}
        </label>
        <button
          className="btn-primary"
          disabled={!file || busy}
          onClick={async () => {
            setBusy(true);
            setErr('');
            setReport(null);
            try {
              const r = await api.importNotion(file!);
              setReport(r);
              onDone();
            } catch (e) {
              setErr((e as Error).message);
            }
            setBusy(false);
          }}
        >
          {busy ? 'Importing…' : 'Import'}
        </button>
      </div>
      {err && <div className="error-banner" role="alert">{err}</div>}
      {report && <ImportReportCard report={{ ...report, phase: 'done' }} title="Import finished" />}
    </div>
  );
}

function ImportReportCard({ report, title }: { report: any; title: string }) {
  // The report shows up under the steps, often below the edge of the screen.
  const card = useRef<HTMLDivElement>(null);
  const finished = report.phase === 'done';
  useEffect(() => {
    if (finished) card.current?.scrollIntoView({ block: 'nearest' });
  }, [finished]);
  const openId = report.openId ?? report.rootId;
  return (
    <div className="card report" ref={card}>
      <h3>{title}</h3>
      <ul>
        <li>{report.pages === 1 ? '1 page' : `${report.pages} pages`}</li>
        <li>{report.databases === 1 ? '1 database' : `${report.databases} databases`} with {report.rows === 1 ? '1 row' : `${report.rows} rows`}</li>
        {report.inlineDatabases > 0 && <li>{report.inlineDatabases} shown inside their page, as in Notion</li>}
        <li>{report.attachments} images and files</li>
        {report.comments > 0 && <li>{report.comments === 1 ? '1 comment' : `${report.comments} comments`}, under each page's Discussion</li>}
      </ul>
      {report.warnings?.length > 0 && (
        <details>
          <summary>{report.warnings.length === 1 ? '1 thing to check' : `${report.warnings.length} things to check`}</summary>
          <ul className="small">{report.warnings.slice(0, 200).map((w: string, k: number) => <li key={k}>{w}</li>)}</ul>
        </details>
      )}
      {finished && openId && <button className="btn-primary" onClick={() => navigate(`/p/${openId}`)}>Open imported pages</button>}
    </div>
  );
}

/** Straight from Notion: paste a connection's API token, watch progress. */
function NotionApiImport({ onDone }: { onDone: () => void }) {
  const [token, setToken] = useState('');
  const [job, setJob] = useState<any>(null);
  const [err, setErr] = useState('');
  const running = !!job && (job.phase === 'connecting' || job.phase === 'reading' || job.phase === 'saving');
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    api.importNotionApiStatus().then((j) => j.phase !== 'idle' && setJob(j)).catch(() => {});
  }, []);
  useEffect(() => {
    if (!running) return;
    const t = window.setInterval(async () => {
      try {
        const j = await api.importNotionApiStatus();
        setJob(j);
        if (j.phase === 'done') done.current();
      } catch {
        /* keep polling */
      }
    }, 1000);
    return () => window.clearInterval(t);
  }, [running]);
  const phaseText: Record<string, string> = {
    connecting: 'Connecting to Notion…',
    reading: 'Reading your pages from Notion…',
    saving: 'Saving…',
    done: 'Import finished',
    failed: 'Import stopped',
  };
  return (
    <section className="card api-import" aria-label="Import straight from Notion">
      <h2>Straight from your Notion account</h2>
      <p className="muted">No export, no zip. Takes about a minute for every 150 pages, because Notion limits how fast apps can read.</p>
      <ol className="small steps-plain">
        <li>Open Notion’s <a href="https://app.notion.com/developers/connections" target="_blank" rel="noreferrer">developer portal</a>, choose <b>New connection</b>, name it “Own Your Notes”, pick <b>API token</b> and create it.</li>
        <li>On its <b>Content access</b> tab, choose <b>Edit access</b> and tick your top-level pages (everything inside them comes too).</li>
        <li>Copy the <b>API token</b> from its <b>Configuration</b> tab and paste it below. It’s used for this import only and never saved.</li>
      </ol>
      <div className="api-row">
        <input
          type="password"
          aria-label="Notion API token"
          placeholder="Paste the API token"
          value={token}
          autoComplete="off"
          onChange={(e) => setToken(e.target.value)}
        />
        <button
          className="btn-primary"
          disabled={!token.trim() || running}
          onClick={async () => {
            setErr('');
            try {
              setJob(await api.importNotionApi(token.trim()));
              setToken('');
            } catch (e) {
              setErr((e as Error).message);
            }
          }}
        >
          {running ? 'Importing…' : 'Import from Notion'}
        </button>
      </div>
      {err && <div className="error-banner" role="alert">{err}</div>}
      {job && (
        <div aria-live="polite">
          {job.phase === 'failed' ? (
            <div className="error-banner" role="alert">{job.error}</div>
          ) : (
            <ImportReportCard report={job} title={phaseText[job.phase] ?? ''} />
          )}
        </div>
      )}
    </section>
  );
}

function ThemePick() {
  const choice = useThemeChoice();
  return (
    <div className="theme-pick" role="group" aria-label="Theme">
      {(['light', 'dark', 'auto'] as const).map((c) => (
        <button key={c} type="button" aria-pressed={choice === c} onClick={() => setTheme(c)}>
          {c === 'light' ? 'Light' : c === 'dark' ? 'Dark' : 'Auto'}
        </button>
      ))}
    </div>
  );
}

function Safety() {
  const [s, setS] = useState<any>(null);
  const load = () => api.status().then(setS);
  useEffect(() => void load(), []);
  if (!s) return <div className="loading">Loading…</div>;
  return (
    <div className="screen">
      <h1>Backups and export</h1>
      <p className="lede">Your notes are kept three ways. Any one of them is enough to get everything back.</p>
      <p className="kpis">
        <span><b>{s.pages}</b> {s.pages === 1 ? 'page' : 'pages'}</span>
        <span><b>{s.revisions}</b> saved {s.revisions === 1 ? 'version' : 'versions'}</span>
        <span><b>{s.files}</b> {s.files === 1 ? 'file' : 'files'}</span>
        <span><b>{s.trashed}</b> in trash</span>
      </p>
      <ul className="rule-list">
        <li>
          <strong>The database</strong>
          <p className="muted">Every page and every saved version, in <code>{s.dataDir}/notes.db</code>. Written safely so a crash or power cut can’t leave a half-saved page.</p>
        </li>
        <li>
          <strong>Plain Markdown copy</strong>
          <p className="muted">Every page as a .md file and every database as a .csv file in <code>{s.mirror.dir}</code>, updated a second or two after each change. You can read these with any text editor, without this app.</p>
          <p className="small">{s.mirror.lastRun ? (s.mirror.lastRun.error ? <span className="bad">Last update failed: {s.mirror.lastRun.error}</span> : <>Last updated {when(s.mirror.lastRun.at)}</>) : 'Not run yet'}</p>
        </li>
        <li>
          <strong>Daily snapshots</strong>
          <p className="muted">A full copy of the database once a day in <code>{s.snapshots.dir}</code>. One a day is kept for the last 14 days, plus the 10 newest (copies made by hand or before an import never push out the daily ones).</p>
          <p className="small">{s.snapshots.list.length ? `${s.snapshots.list.length} ${s.snapshots.list.length === 1 ? 'snapshot' : 'snapshots'}, newest ${s.snapshots.list.at(-1).name}` : 'No snapshots yet'}</p>
          <button className="btn-secondary" onClick={async () => { await api.snapshot(); await load(); }}>Take a snapshot now</button>
        </li>
      </ul>
      <div className="card closing">
        <h2>Take everything with you</h2>
        <p className="muted">One .zip with every page as Markdown, databases as CSV, all files, and the full database.</p>
        <a className="btn-primary" href="/api/export">Download everything</a>
      </div>
    </div>
  );
}

function DemoBar() {
  const [sure, setSure] = useState(false);
  return (
    <div className="demo-bar" role="note" aria-label="About this demo">
      <p><strong>Demo.</strong> It runs only in this browser, and your changes are saved only on this device.</p>
      <div className="demo-bar-actions">
        {sure ? (
          <>
            <button className="link" onClick={() => (window as any).__oynDemo?.reset()}>Yes, erase my changes</button>
            <button className="link" onClick={() => setSure(false)}>Keep them</button>
          </>
        ) : (
          <button className="link" onClick={() => setSure(true)}>Start over</button>
        )}
        <a href={GET_URL} target="_blank" rel="noopener">Get Own Your Notes</a>
      </div>
    </div>
  );
}
