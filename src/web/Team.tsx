// Accounts, workspaces, members, invite links and page sharing.
import { useEffect, useRef, useState } from 'react';
import { api, currentWs, type Invite, type LinkSubject, type Member, type Page, type Role, type Session, type Sharing, type TeamMember, type Teamspace, type WsRole } from './api';
import { navigate } from './router';
import { forgetThisDevice } from './forget';

export const ROLE_TEXT: Record<Role, string> = { view: 'Can view', comment: 'Can comment', edit: 'Can edit', full: 'Full access' };
export const WS_ROLE_TEXT: Record<WsRole, string> = { owner: 'Owner', admin: 'Admin', member: 'Member', guest: 'Guest' };
const ROLES: Role[] = ['view', 'comment', 'edit', 'full'];
const day = (t: number) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** Copies text; plain http on a home network has no clipboard API, so fall back to the selected field. */
async function copyText(text: string, field?: HTMLInputElement | null) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    field?.select();
    document.execCommand('copy');
  }
}

function CopyLink({ url, label }: { url: string; label: string }) {
  const [done, setDone] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className="copy-row">
      <input ref={ref} className="field mono" readOnly value={url} aria-label={label} onFocus={(e) => e.currentTarget.select()} />
      <button
        type="button"
        className="btn-secondary"
        onClick={async () => {
          await copyText(url, ref.current);
          setDone(true);
          window.setTimeout(() => setDone(false), 2000);
        }}
      >
        {done ? 'Copied' : 'Copy link'}
      </button>
    </div>
  );
}

function useErr() {
  const [err, setErr] = useState('');
  const run = async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setErr('');
    try {
      return await fn();
    } catch (e) {
      setErr((e as Error).message);
      return undefined;
    }
  };
  return { err, setErr, run };
}

// ---------- signing in ----------

/** A sign-in that went through Google (or another provider) and failed comes back as ?signin_error=... */
function takeSigninError(): string {
  const q = new URLSearchParams(location.search);
  const e = q.get('signin_error');
  if (e) {
    q.delete('signin_error');
    history.replaceState(null, '', location.pathname + (q.toString() ? `?${q}` : ''));
  }
  return e ?? '';
}

/** "Continue with Google": a plain link, because the provider's page takes over the whole window. */
export function OidcButton({ name, invite }: { name: string; invite?: string }) {
  return (
    <a className="btn-secondary oidc-btn" href={`/api/oidc/start${invite ? `?invite=${encodeURIComponent(invite)}` : ''}`}>
      {invite ? `Join with ${name}` : `Continue with ${name}`}
    </a>
  );
}

export function AccountLogin({ onDone, mailResets, oidc }: { onDone: () => void; mailResets?: boolean; oidc?: string }) {
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [forgot, setForgot] = useState(false);
  const [sent, setSent] = useState(false);
  const { err, setErr, run } = useErr();
  useEffect(() => {
    const e = takeSigninError();
    if (e) setErr(e);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (forgot)
    return (
      <form
        className="card"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await run(() => api.forgot(email))) setSent(true);
        }}
      >
        <h1 className="invite-h">Forgot your password?</h1>
        {mailResets ? (
          sent ? (
            <p role="status">If {email} has an account here, a reset link is on its way. It works once, for 24 hours.</p>
          ) : (
            <>
              <label className="lbl">Email<input className="field" type="email" autoComplete="username" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} /></label>
              {err && <div className="error-banner" role="alert">{err}</div>}
              <button className="btn-primary">Email me a reset link</button>
            </>
          )
        ) : (
          <p>This server doesn’t send email. Ask the person who runs it for a reset link: they can make one in People.</p>
        )}
        <button type="button" className="link" onClick={() => { setForgot(false); setSent(false); }}>Back to sign in</button>
      </form>
    );
  return (
    <form
      className="card"
      onSubmit={async (e) => {
        e.preventDefault();
        if ((await run(() => api.login(pw, email))) !== undefined) onDone();
      }}
    >
      <label className="lbl">Email<input className="field" type="email" autoComplete="username" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} /></label>
      <label className="lbl">Password<input className="field" type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} /></label>
      {err && <div className="error-banner" role="alert">{err}</div>}
      <button className="btn-primary">Sign in</button>
      <button type="button" className="link" onClick={() => setForgot(true)}>Forgot your password?</button>
      {oidc && (
        <>
          <p className="or-line"><span>or</span></p>
          <OidcButton name={oidc} />
        </>
      )}
    </form>
  );
}

/** /reset/<token>: pick a new password from a reset link. */
export function ResetPage({ token, onDone }: { token: string; onDone: () => void }) {
  const [info, setInfo] = useState<{ usable: boolean; email?: string; name?: string } | null>(null);
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const { err, setErr, run } = useErr();
  useEffect(() => void api.resetInfo(token).then(setInfo).catch(() => setInfo({ usable: false })), [token]);
  if (!info) return <div className="loading">Loading…</div>;
  return (
    <div className="login">
      <form
        className="card"
        onSubmit={async (e) => {
          e.preventDefault();
          if (pw !== pw2) return setErr('The two passwords don’t match');
          if ((await run(() => api.resetPassword(token, pw))) !== undefined) {
            navigate('/');
            onDone();
          }
        }}
      >
        <h1 className="invite-h">Pick a new password</h1>
        {!info.usable ? (
          <p className="error-banner" role="alert">This reset link has expired or was already used. Ask for a new one.</p>
        ) : (
          <>
            <p className="muted">For {info.name} ({info.email}). Every device signs in again afterwards.</p>
            <label className="lbl">New password (8 or more characters)<input className="field" type="password" autoComplete="new-password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} /></label>
            <label className="lbl">New password again<input className="field" type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></label>
            {err && <div className="error-banner" role="alert">{err}</div>}
            <button className="btn-primary">Save new password</button>
          </>
        )}
      </form>
    </div>
  );
}

/** /invite/<token>: see who invited you, make your account (or use the one you're signed in with), and join. */
export function InvitePage({ token, onJoined }: { token: string; onJoined: () => void }) {
  const [info, setInfo] = useState<Awaited<ReturnType<typeof api.inviteInfo>> | null>(null);
  const [missing, setMissing] = useState('');
  const [mode, setMode] = useState<'new' | 'signin'>('new');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const { err, run } = useErr();
  useEffect(() => {
    api.inviteInfo(token).then((i) => {
      setInfo(i);
      if (i.email) setEmail(i.email);
    }).catch((e) => setMissing((e as Error).message));
  }, [token]);
  const joined = (r: { workspaceId: string; pageId: string | null }) => {
    currentWs.set(r.workspaceId);
    navigate(r.pageId ? `/p/${r.pageId}` : '/');
    onJoined();
  };
  if (missing) return <div className="login"><div className="card"><h1 className="invite-h">Invite link</h1><p>{missing}</p></div></div>;
  if (!info) return <div className="loading">Loading…</div>;
  const what = info.page ? <>the page <strong>{info.page || 'Untitled'}</strong> ({ROLE_TEXT[info.pageRole ?? 'view'].toLowerCase()})</> : <>the workspace <strong>{info.workspace}</strong> as {WS_ROLE_TEXT[info.role].toLowerCase()}</>;
  return (
    <div className="login">
      <div className="card invite-card">
        <h1 className="invite-h">{info.inviter ? `${info.inviter} invited you` : 'You’re invited'}</h1>
        <p>Join {what} in Own Your Notes.</p>
        {!info.usable ? (
          <p className="error-banner" role="alert">This invite link has expired or was already used. Ask for a new one.</p>
        ) : info.signedIn && info.me ? (
          <>
            <p className="muted">You’re signed in as {info.me.name}{info.me.email ? ` (${info.me.email})` : ''}.</p>
            {err && <div className="error-banner" role="alert">{err}</div>}
            <button className="btn-primary" onClick={async () => { const r = await run(() => api.acceptInvite(token)); if (r) joined(r); }}>Join</button>
          </>
        ) : mode === 'new' ? (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const r = await run(() => api.acceptInvite(token, { name, email, password: pw }));
              if (r) joined(r);
            }}
          >
            <label className="lbl">Your name<input className="field" autoComplete="name" autoFocus value={name} onChange={(e) => setName(e.target.value)} /></label>
            <label className="lbl">Email<input className="field" type="email" autoComplete="username" value={email} readOnly={!!info.email} onChange={(e) => setEmail(e.target.value)} /></label>
            {info.email && <p className="muted">This invite is for {info.email}, so only that email can join with it.</p>}
            <label className="lbl">Password (8 or more characters)<input className="field" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></label>
            {err && <div className="error-banner" role="alert">{err}</div>}
            <button className="btn-primary">Create account and join</button>
            {info.oidc && (
              <>
                <p className="or-line"><span>or</span></p>
                <OidcButton name={info.oidc} invite={token} />
              </>
            )}
            <p className="small">Already have an account here? <button type="button" className="link" onClick={() => setMode('signin')}>Sign in to join</button></p>
          </form>
        ) : (
          <>
            <AccountLogin onDone={async () => { const r = await run(() => api.acceptInvite(token)); if (r) joined(r); }} />
            {err && <div className="error-banner" role="alert">{err}</div>}
            <p className="small"><button type="button" className="link" onClick={() => setMode('new')}>Make a new account instead</button></p>
          </>
        )}
      </div>
    </div>
  );
}

// ---------- workspace switcher ----------

export function WorkspaceSwitcher({ session }: { session: Session }) {
  const list = session.workspaces ?? [];
  if (!session.accounts || list.length < 2) return null;
  const cur = currentWs.get() ?? list[0]?.id;
  return (
    <label className="ws-switch">
      <span className="sr-only">Workspace</span>
      <select
        className="field"
        aria-label="Workspace"
        value={cur}
        onChange={(e) => {
          currentWs.set(e.target.value);
          location.href = '/';
        }}
      >
        {list.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
      </select>
    </label>
  );
}

// ---------- People and settings screen ----------

export function People({ session, onSession }: { session: Session; onSession: () => void }) {
  if (!session.accounts) return <TurnOnAccounts onDone={onSession} />;
  return <TeamSettings session={session} onSession={onSession} />;
}

function TurnOnAccounts({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const { err, setErr, run } = useErr();
  return (
    <div className="screen">
      <h1>People</h1>
      <p className="lede">Right now this is a one-person setup. Turn on accounts to invite your team: everyone gets their own sign-in, and you choose who can see each page.</p>
      <form
        className="card setup-card"
        onSubmit={async (e) => {
          e.preventDefault();
          if (pw !== pw2) return setErr('The two passwords don’t match');
          if ((await run(() => api.setup({ name, email, password: pw }))) !== undefined) onDone();
        }}
      >
        <h2>Turn on accounts</h2>
        <ul className="muted small plain">
          <li>You become the owner. All your current pages stay private to you until you share them.</li>
          <li>From now on everyone signs in with an email and password, also on this computer.</li>
          <li>You copy invite links and send them yourself, unless this server is set up to send email (then invites with an email address are emailed).</li>
        </ul>
        <label className="lbl">Your name<input className="field" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label className="lbl">Your email<input className="field" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label className="lbl">Password (8 or more characters)<input className="field" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></label>
        <label className="lbl">Password again<input className="field" type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></label>
        {err && <div className="error-banner" role="alert">{err}</div>}
        <button className="btn-primary">Turn on accounts</button>
      </form>
    </div>
  );
}

function TeamSettings({ session, onSession }: { session: Session; onSession: () => void }) {
  const workspaces = session.workspaces ?? [];
  const wsId = workspaces.some((w) => w.id === currentWs.get()) ? currentWs.get()! : workspaces[0]?.id;
  const ws = workspaces.find((w) => w.id === wsId);
  const admin = ws?.role === 'owner' || ws?.role === 'admin';
  const [members, setMembers] = useState<Member[] | null>(null);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [link, setLink] = useState<string | null>(null);
  const [inviteRole, setInviteRole] = useState<'member' | 'admin'>('member');
  const [inviteEmail, setInviteEmail] = useState('');
  const [sent, setSent] = useState('');
  const [wsName, setWsName] = useState(ws?.name ?? '');
  const [newWs, setNewWs] = useState('');
  const [reset, setReset] = useState<{ name: string; url: string } | null>(null);
  const { err, run } = useErr();
  const load = async () => {
    if (!wsId || ws?.role === 'guest') return setMembers([]);
    setMembers(await api.members(wsId));
    if (admin) setInvites(await api.invites(wsId));
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void load().catch(() => setMembers([])), [wsId]);
  if (!ws || !members) return <div className="loading">Loading…</div>;
  const me = session.me!;
  return (
    <div className="screen team">
      <h1>People</h1>
      {err && <div className="error-banner" role="alert">{err}</div>}

      <section className="card" aria-labelledby="ws-h">
        <h2 id="ws-h">Workspace</h2>
        {admin ? (
          <form className="row-form" onSubmit={async (e) => { e.preventDefault(); if ((await run(() => api.renameWorkspace(ws.id, wsName))) !== undefined) onSession(); }}>
            <input className="field" aria-label="Workspace name" value={wsName} onChange={(e) => setWsName(e.target.value)} />
            <button className="btn-secondary" disabled={wsName.trim() === ws.name}>Rename</button>
          </form>
        ) : (
          <p><strong>{ws.name}</strong> · you’re {WS_ROLE_TEXT[ws.role].toLowerCase()}</p>
        )}
        {ws.role !== 'guest' && (
          <form
            className="row-form"
            onSubmit={async (e) => {
              e.preventDefault();
              const w = await run(() => api.createWorkspace(newWs));
              if (w) {
                currentWs.set(w.id);
                location.href = '/people';
              }
            }}
          >
            <input className="field" aria-label="New workspace name" placeholder="New workspace name" value={newWs} onChange={(e) => setNewWs(e.target.value)} />
            <button className="btn-secondary" disabled={!newWs.trim()}>Create workspace</button>
          </form>
        )}
      </section>

      {ws.role !== 'guest' && (
        <section className="card" aria-labelledby="members-h">
          <h2 id="members-h">Members</h2>
          <ul className="people" aria-label="Members">
            {members.map((m) => (
              <li key={m.id}>
                <Avatar name={m.name} color={m.color} />
                <div className="who">
                  <strong>{m.name}{m.id === me.id ? ' (you)' : ''}</strong>
                  {m.email && <span className="muted small">{m.email}</span>}
                </div>
                {admin && m.id !== me.id ? (
                  <>
                    <select
                      className="field"
                      aria-label={`Role for ${m.name}`}
                      value={m.role}
                      onChange={async (e) => { await run(() => api.setMemberRole(ws.id, m.id, e.target.value as WsRole)); await load(); }}
                    >
                      {(['owner', 'admin', 'member', 'guest'] as WsRole[]).map((r) => <option key={r} value={r} disabled={r === 'owner' && ws.role !== 'owner'}>{WS_ROLE_TEXT[r]}</option>)}
                    </select>
                    {session.isAdmin && (
                      <button
                        className="btn-quiet"
                        onClick={async () => {
                          const r = await run(() => api.resetLink(m.id));
                          if (r) setReset({ name: m.name, url: location.origin + r.path });
                        }}
                      >
                        Reset link
                      </button>
                    )}
                    <button
                      className="btn-quiet"
                      onClick={async () => {
                        if (!confirm(`Remove ${m.name} from ${ws.name}? Their pages stay; pages shared only with them stop being shared.`)) return;
                        await run(() => api.removeMember(ws.id, m.id));
                        await load();
                      }}
                    >
                      Remove
                    </button>
                  </>
                ) : (
                  <span className="pill">{WS_ROLE_TEXT[m.role]}</span>
                )}
              </li>
            ))}
          </ul>
          {reset && (
            <div className="new-link" role="status">
              <p className="small">Password reset link for {reset.name}. Send it to them; it works once, for 24 hours. Their current password keeps working until they use it.</p>
              <CopyLink url={reset.url} label="Reset link" />
            </div>
          )}
          {admin && (
            <>
              <h3>Invite people</h3>
              <p className="muted small">{session.mailResets ? 'Add their email and the invite is emailed to them, or leave it empty and send the link yourself.' : 'Make a link and send it yourself (text, email, chat).'} Each link works once, for 7 days. Members see every page shared with the workspace; guests only see pages shared with them, so invite guests from a page’s Share menu.</p>
              <form
                className="row-form"
                onSubmit={async (e) => {
                  e.preventDefault();
                  const r = await run(() => api.createInvite(ws.id, { role: inviteRole, email: inviteEmail || undefined }));
                  if (r) {
                    setLink(location.origin + r.path);
                    setSent(r.emailed ? `Emailed to ${inviteEmail.trim()}. You can also send this link yourself.` : r.emailError ?? '');
                    setInviteEmail('');
                    await load();
                  }
                }}
              >
                <input className="field" type="email" aria-label="Their email (optional: only that email can use the link)" placeholder="Their email (optional)" value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} />
                <select className="field" aria-label="Invite as" value={inviteRole} onChange={(e) => setInviteRole(e.target.value as 'member' | 'admin')}>
                  <option value="member">Member</option>
                  <option value="admin">Admin</option>
                </select>
                <button className="btn-primary">Create invite link</button>
              </form>
              {link && <div className="new-link" role="status"><p className="small">{sent || 'Send this link. It works once, for 7 days.'}</p><CopyLink url={link} label="Invite link" /></div>}
              {invites.length > 0 && (
                <>
                  <h3>Open invites</h3>
                  <ul className="people" aria-label="Open invites">
                    {invites.map((i) => (
                      <li key={i.id}>
                        <div className="who">
                          <strong>{i.email || 'Invite link'}</strong>
                          <span className="muted small">{i.page_id ? `Guest on ${i.page_title || 'Untitled'}` : WS_ROLE_TEXT[i.role]} · until {day(i.expires_at)}</span>
                        </div>
                        <button className="btn-quiet" onClick={async () => { await run(() => api.revokeInvite(ws.id, i.id)); await load(); }}>Cancel invite</button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          )}
          {ws.role !== 'owner' && (
            <button
              className="btn-quiet"
              onClick={async () => {
                if (!confirm(`Leave ${ws.name}? You’ll lose access to its pages.`)) return;
                if ((await run(() => api.removeMember(ws.id, me.id))) !== undefined) {
                  currentWs.set(null);
                  location.href = '/';
                }
              }}
            >
              Leave this workspace
            </button>
          )}
        </section>
      )}

      {ws.role !== 'guest' && <Teamspaces wsId={ws.id} members={members} me={me.id} />}

      <AccountCard me={me} onSaved={onSession} mailNotices={session.mailNotices} />
    </div>
  );
}

/** Teamspaces: groups inside a workspace, each with its own sidebar section and members. Open ones anyone can join. */
function Teamspaces({ wsId, members, me }: { wsId: string; members: Member[]; me: string }) {
  const [teams, setTeams] = useState<Teamspace[] | null>(null);
  const [name, setName] = useState('');
  const [closed, setClosed] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const { err, run } = useErr();
  const load = async () => {
    setTeams(await api.teamspaces());
    window.dispatchEvent(new Event('oyn:teams'));
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void load().catch(() => setTeams([])), [wsId]);
  if (!teams) return null;
  return (
    <section className="card" aria-labelledby="teams-h">
      <h2 id="teams-h">Teamspaces</h2>
      <p className="muted small">A teamspace is a group inside the workspace with its own section in the sidebar. Pages made there are shared with its members. Anyone can join an open teamspace; a closed one only takes people its owners add.</p>
      {err && <div className="error-banner" role="alert">{err}</div>}
      {teams.length > 0 && (
        <ul className="people" aria-label="Teamspaces">
          {teams.map((t) => (
            <li key={t.id} className="team-li">
              <div className="team-line">
                <span className="avatar team-av" aria-hidden="true">{t.icon || t.name.slice(0, 1).toUpperCase()}</span>
                <div className="who">
                  <strong>{t.name}</strong>
                  <span className="muted small">{t.closed ? 'Closed' : 'Open'} · {t.members} {t.members === 1 ? 'member' : 'members'}{t.myRole ? ` · you’re ${t.myRole === 'owner' ? 'an owner' : 'a member'}` : ''}</span>
                </div>
                {!t.myRole && (!t.closed || t.canManage) && (
                  <button className="btn-secondary btn-small" onClick={async () => { if ((await run(() => api.joinTeam(t.id))) !== undefined) await load(); }}>Join</button>
                )}
                {t.canManage && (
                  <button className="btn-quiet" aria-expanded={openId === t.id} onClick={() => setOpenId(openId === t.id ? null : t.id)}>Manage</button>
                )}
                {t.myRole && (
                  <button className="btn-quiet" onClick={async () => { if ((await run(() => api.setTeamMember(t.id, me, null))) !== undefined) await load(); }}>Leave</button>
                )}
              </div>
              {openId === t.id && <TeamManage team={t} members={members} onChange={load} run={run} />}
            </li>
          ))}
        </ul>
      )}
      <form
        className="row-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if ((await run(() => api.createTeamspace(name, closed))) !== undefined) {
            setName('');
            setClosed(false);
            await load();
          }
        }}
      >
        <input className="field" aria-label="New teamspace name" placeholder="New teamspace name" value={name} onChange={(e) => setName(e.target.value)} />
        <label className="inline-lbl"><input type="checkbox" checked={closed} onChange={(e) => setClosed(e.target.checked)} /> Closed</label>
        <button className="btn-secondary" disabled={!name.trim()}>Create teamspace</button>
      </form>
    </section>
  );
}

function TeamManage({ team, members, onChange, run }: { team: Teamspace; members: Member[]; onChange: () => Promise<void>; run: ReturnType<typeof useErr>['run'] }) {
  const [people, setPeople] = useState<TeamMember[]>([]);
  const [name, setName] = useState(team.name);
  const [add, setAdd] = useState('');
  useEffect(() => void api.teamMembers(team.id).then(setPeople).catch(() => undefined), [team.id]);
  const inTeam = new Set(people.map((p) => p.id));
  const addable = members.filter((m) => m.role !== 'guest' && !inTeam.has(m.id));
  const setRole = async (user: string, role: 'owner' | 'member' | null) => {
    const r = await run(() => api.setTeamMember(team.id, user, role));
    if (r) {
      setPeople(r);
      await onChange();
    }
  };
  return (
    <div className="team-manage">
      <form className="row-form" onSubmit={async (e) => { e.preventDefault(); if ((await run(() => api.updateTeamspace(team.id, { name }))) !== undefined) await onChange(); }}>
        <input className="field" aria-label={`Name of ${team.name}`} value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn-secondary" disabled={!name.trim() || name.trim() === team.name}>Rename</button>
      </form>
      <label className="inline-lbl">
        <input type="checkbox" checked={team.closed} onChange={async (e) => { const on = e.target.checked; if ((await run(() => api.updateTeamspace(team.id, { closed: on }))) !== undefined) await onChange(); }} />
        <span>Closed: only owners can add people</span>
      </label>
      <ul className="people" aria-label={`Members of ${team.name}`}>
        {people.map((p) => (
          <li key={p.id}>
            <Avatar name={p.name} color={p.color} />
            <div className="who"><strong>{p.name}</strong>{p.email && <span className="muted small">{p.email}</span>}</div>
            <select className="field" aria-label={`${p.name} in ${team.name}`} value={p.role} onChange={(e) => void setRole(p.id, e.target.value as 'owner' | 'member')}>
              <option value="owner">Owner</option>
              <option value="member">Member</option>
            </select>
            <button className="btn-quiet" aria-label={`Remove ${p.name} from ${team.name}`} onClick={() => void setRole(p.id, null)}>Remove</button>
          </li>
        ))}
      </ul>
      {addable.length > 0 && (
        <form className="row-form" onSubmit={async (e) => { e.preventDefault(); if (add) { await setRole(add, 'member'); setAdd(''); } }}>
          <select className="field" aria-label={`Add to ${team.name}`} value={add} onChange={(e) => setAdd(e.target.value)}>
            <option value="">Add someone…</option>
            {addable.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
          <button className="btn-secondary" disabled={!add}>Add</button>
        </form>
      )}
    </div>
  );
}

function AccountCard({ me, onSaved, mailNotices }: { me: NonNullable<Session['me']>; onSaved: () => void; mailNotices?: boolean }) {
  const [name, setName] = useState(me.name);
  const [mail, setMail] = useState(me.emailNotify !== false);
  const [cur, setCur] = useState('');
  const [pw, setPw] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const { err, run } = useErr();
  return (
    <section className="card" aria-labelledby="acct-h">
      <h2 id="acct-h">Your account</h2>
      <p className="muted small">{me.email}</p>
      <form className="row-form" onSubmit={async (e) => { e.preventDefault(); if (await run(() => api.account({ name }))) { setMsg('Name saved'); onSaved(); } }}>
        <input className="field" aria-label="Your name" value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn-secondary" disabled={name.trim() === me.name}>Save name</button>
      </form>
      <form
        className="row-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await run(() => api.account(me.hasPassword === false ? { password: pw } : { password: pw, currentPassword: cur }))) {
            setMsg(me.hasPassword === false ? 'Password set. You can now also sign in with your email and password.' : 'Password changed. Other devices are signed out.');
            onSaved();
            setCur('');
            setPw('');
          }
        }}
      >
        {me.hasPassword !== false && <input className="field" type="password" autoComplete="current-password" aria-label="Current password" placeholder="Current password" value={cur} onChange={(e) => setCur(e.target.value)} />}
        <input className="field" type="password" autoComplete="new-password" aria-label="New password" placeholder="New password" value={pw} onChange={(e) => setPw(e.target.value)} />
        <button className="btn-secondary" disabled={(me.hasPassword !== false && !cur) || !pw}>{me.hasPassword === false ? 'Set a password' : 'Change password'}</button>
      </form>
      {mailNotices && me.email && (
        <label className="inline-lbl">
          <input
            type="checkbox"
            checked={mail}
            onChange={async (e) => {
              const on = e.target.checked;
              setMail(on);
              if (await run(() => api.account({ emailNotify: on }))) setMsg(on ? 'You’ll get an email for each new inbox item.' : 'No more emails about inbox items.');
              else setMail(!on);
            }}
          />
          <span>Email me about mentions, replies and other inbox items</span>
        </label>
      )}
      {msg && <p className="small" role="status">{msg}</p>}
      {err && <div className="error-banner" role="alert">{err}</div>}
      <button
        className="btn-secondary"
        disabled={busy}
        onClick={async () => {
          // Notes kept on this device for offline use are sent to the server, then removed.
          setBusy(true);
          const r = await forgetThisDevice().catch(() => ({ removed: 0, kept: 1 }));
          if (r.kept > 0 && !confirm(`${r.kept} page${r.kept === 1 ? ' has' : 's have'} edits on this device that couldn’t reach the server, so ${r.kept === 1 ? 'it stays' : 'they stay'} here until you sign in again and open ${r.kept === 1 ? 'it' : 'them'}. Sign out anyway?`)) {
            setBusy(false);
            return;
          }
          await api.logout();
          location.href = '/';
        }}
      >
        {busy ? 'Signing out…' : 'Sign out'}
      </button>
    </section>
  );
}

export function Avatar({ name, color }: { name: string; color: string }) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';
  return <span className="avatar" style={{ background: color }} aria-hidden="true">{initials}</span>;
}

// ---------- Share a page ----------

export function ShareButton({ page }: { page: Page }) {
  // Opening a request for access from the inbox lands on /p/<id>#share.
  const [open, setOpen] = useState(() => location.hash === '#share');
  useEffect(() => {
    if (location.hash === '#share') history.replaceState(history.state, '', location.pathname + location.search);
  }, []);
  const box = useRef<HTMLDivElement>(null);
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
  return (
    <div className="menu-wrap" ref={box}>
      <button className="btn-quiet" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((v) => !v)}>Share</button>
      {open && <SharePanel page={page} />}
    </div>
  );
}

function SharePanel({ page }: { page: Page }) {
  const [s, setS] = useState<Sharing | null>(null);
  const [members, setMembers] = useState<{ id: string; name: string; email: string | null; color: string }[]>([]);
  const [addId, setAddId] = useState('');
  const [addRole, setAddRole] = useState<Role>('edit');
  const [email, setEmail] = useState('');
  const [emailRole, setEmailRole] = useState<Role>('view');
  const [link, setLink] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [teams, setTeams] = useState<Teamspace[]>([]);
  const [addTeam, setAddTeam] = useState('');
  const [teamRole, setTeamRole] = useState<Role>('edit');
  const { err, run } = useErr();
  useEffect(() => {
    api.sharing(page.id).then((r) => {
      setS(r);
      if (r.accounts && r.canShareWide) api.teamspaces().then(setTeams).catch(() => undefined);
    }).catch(() => undefined);
    api.people().then(setMembers).catch(() => undefined);
  }, [page.id]);
  if (!s) return <div className="menu share-panel" role="dialog" aria-label="Share"><div className="loading small">Loading…</div></div>;
  const full = s.myRole === 'full';
  const listed = new Set([...s.people.map((p) => p.user.id), ...s.inherited.map((p) => p.user.id)]);
  const addable = members.filter((m) => !listed.has(m.id));
  const teamListed = new Set(s.teams.map((t) => t.team.id));
  const teamAddable = teams.filter((t) => !teamListed.has(t.id));
  const set = async (subject: string, role: Role | null) => {
    const r = await run(() => api.share(page.id, subject, role));
    if (r) setS(r);
  };
  const decide = async (requestId: string, role: Role | null) => {
    const r = await run(() => api.decideRequest(page.id, requestId, role));
    if (r) setS(r);
  };
  const linkKind: LinkSubject | '' = s.link?.subject ?? '';
  const linkRole: Role = s.link?.role ?? 'view';
  return (
    <div className="menu share-panel" role="dialog" aria-label="Share">
      <h2 className="share-h">Share “{page.title || 'Untitled'}”</h2>
      {!full && <p className="muted small">You can see who has access. Only people with full access can change it.</p>}
      {full && s.requests.length > 0 && (
        <section className="share-requests" aria-label="Asked for access">
          <h3 className="share-sub">Asked for access</h3>
          <ul className="people">
            {s.requests.map((q) => (
              <li key={q.id}>
                <Avatar name={q.user.name} color={q.user.color} />
                <div className="who">
                  <strong>{q.user.name}</strong>
                  <span className="muted small">Wants: {ROLE_TEXT[q.role].toLowerCase()}{q.message ? ` · “${q.message}”` : ''}</span>
                </div>
                <button className="btn-secondary btn-small" aria-label={`Approve ${q.user.name}`} onClick={() => void decide(q.id, q.role)}>Approve</button>
                <button className="btn-quiet" aria-label={`Decline ${q.user.name}`} onClick={() => void decide(q.id, null)}>Decline</button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {s.hasParent && (
        <label className="inline-lbl restrict">
          <input
            type="checkbox"
            disabled={!full}
            checked={s.restricted}
            onChange={async (e) => {
              const on = e.target.checked;
              setS({ ...s, restricted: on }); // show the change now; the server's answer replaces it
              const r = await run(() => api.setRestricted(page.id, on));
              setS(r ?? { ...s, restricted: !on });
            }}
          />
          <span>Only the people listed here can open it <span className="muted small">(access from the pages above stops here)</span></span>
        </label>
      )}
      <div className="share-row">
        <div className="who">
          <strong>Everyone in {s.workspace.name}</strong>
          {s.everyoneInherited && <span className="muted small">{ROLE_TEXT[s.everyoneInherited.role]} from “{s.everyoneInherited.from.title || 'Untitled'}”</span>}
        </div>
        <select className="field" aria-label="Access for everyone in the workspace" disabled={!full} value={s.everyone ?? ''} onChange={(e) => void set('workspace', (e.target.value || null) as Role | null)}>
          <option value="">{s.everyoneInherited ? 'Same as above' : 'No access'}</option>
          {ROLES.map((r) => <option key={r} value={r}>{ROLE_TEXT[r]}</option>)}
        </select>
      </div>
      <ul className="people" aria-label="People with access">
        {s.people.map((p) => (
          <li key={p.user.id}>
            <Avatar name={p.user.name} color={p.user.color} />
            <div className="who"><strong>{p.user.name}</strong>{p.user.email && <span className="muted small">{p.user.email}</span>}</div>
            <select className="field" aria-label={`Access for ${p.user.name}`} disabled={!full} value={p.role} onChange={(e) => void set(`user:${p.user.id}`, e.target.value as Role)}>
              {ROLES.map((r) => <option key={r} value={r}>{ROLE_TEXT[r]}</option>)}
            </select>
            {full && <button className="btn-quiet" aria-label={`Remove ${p.user.name}`} onClick={() => void set(`user:${p.user.id}`, null)}>Remove</button>}
          </li>
        ))}
        {s.inherited.map((p) => (
          <li key={`i-${p.user.id}-${p.from.id}`}>
            <Avatar name={p.user.name} color={p.user.color} />
            <div className="who"><strong>{p.user.name}</strong><span className="muted small">{ROLE_TEXT[p.role]} from “{p.from.title || 'Untitled'}”</span></div>
          </li>
        ))}
        {s.teams.map((t) => (
          <li key={`t-${t.team.id}`}>
            <span className="avatar team-av" aria-hidden="true">{t.team.icon || t.team.name.slice(0, 1).toUpperCase()}</span>
            <div className="who"><strong>{t.team.name}</strong><span className="muted small">Teamspace</span></div>
            <select className="field" aria-label={`Access for ${t.team.name}`} disabled={!full || !s.canShareWide} value={t.role} onChange={(e) => void set(`team:${t.team.id}`, e.target.value as Role)}>
              {ROLES.map((r) => <option key={r} value={r}>{ROLE_TEXT[r]}</option>)}
            </select>
            {full && s.canShareWide && <button className="btn-quiet" aria-label={`Remove ${t.team.name}`} onClick={() => void set(`team:${t.team.id}`, null)}>Remove</button>}
          </li>
        ))}
        {s.teamsInherited.map((t) => (
          <li key={`ti-${t.team.id}-${t.from.id}`}>
            <span className="avatar team-av" aria-hidden="true">{t.team.icon || t.team.name.slice(0, 1).toUpperCase()}</span>
            <div className="who"><strong>{t.team.name}</strong><span className="muted small">{ROLE_TEXT[t.role]} from “{t.from.title || 'Untitled'}”</span></div>
          </li>
        ))}
      </ul>
      {full && s.canShareWide && teamAddable.length > 0 && (
        <form className="row-form" onSubmit={async (e) => { e.preventDefault(); if (addTeam) { await set(`team:${addTeam}`, teamRole); setAddTeam(''); } }}>
          <select className="field" aria-label="Add a teamspace" value={addTeam} onChange={(e) => setAddTeam(e.target.value)}>
            <option value="">Share with a teamspace…</option>
            {teamAddable.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <select className="field" aria-label="Teamspace access" value={teamRole} onChange={(e) => setTeamRole(e.target.value as Role)}>
            {ROLES.map((r) => <option key={r} value={r}>{ROLE_TEXT[r]}</option>)}
          </select>
          <button className="btn-secondary" disabled={!addTeam}>Add</button>
        </form>
      )}
      {full && addable.length > 0 && (
        <form className="row-form" onSubmit={async (e) => { e.preventDefault(); if (addId) { await set(`user:${addId}`, addRole); setAddId(''); } }}>
          <select className="field" aria-label="Add a person" value={addId} onChange={(e) => setAddId(e.target.value)}>
            <option value="">Add someone from the workspace…</option>
            {addable.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
          <select className="field" aria-label="Their access" value={addRole} onChange={(e) => setAddRole(e.target.value as Role)}>
            {ROLES.map((r) => <option key={r} value={r}>{ROLE_TEXT[r]}</option>)}
          </select>
          <button className="btn-secondary" disabled={!addId}>Add</button>
        </form>
      )}
      {full && s.accounts && (
        <form
          className="row-form"
          onSubmit={async (e) => {
            e.preventDefault();
            setLink(null);
            setNote('');
            const r = await run(() => api.shareByEmail(page.id, email, emailRole));
            if (!r) return;
            if (r.shared) {
              setNote(`${r.user.name} can open it now.`);
              setS(await api.sharing(page.id));
            } else {
              setLink(location.origin + r.invite.path);
              if (r.emailed) setNote(`Emailed an invite to ${email.trim()}. You can also send them this link.`);
              else if (r.emailError) setNote(r.emailError);
            }
            setEmail('');
          }}
        >
          <input className="field" type="email" aria-label="Invite by email" placeholder="Invite by email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <select className="field" aria-label="Invite with access" value={emailRole} onChange={(e) => setEmailRole(e.target.value as Role)}>
            {ROLES.map((r) => <option key={r} value={r}>{ROLE_TEXT[r]}</option>)}
          </select>
          <button className="btn-secondary" disabled={!email.trim()}>Invite</button>
        </form>
      )}
      {s.accounts && (
        <section className="share-link" aria-label="Link access">
          <h3 className="share-sub">Link access</h3>
          {s.linkInherited && !s.link && <p className="muted small">Anyone {s.linkInherited.subject === 'wslink' ? `in ${s.workspace.name}` : 'with an account here'} with the link: {ROLE_TEXT[s.linkInherited.role].toLowerCase()}, from “{s.linkInherited.from.title || 'Untitled'}”.</p>}
          <div className="row-form">
            <select
              className="field"
              aria-label="Who can open it with the link"
              disabled={!full || !s.canShareWide}
              value={linkKind}
              onChange={async (e) => {
                const v = e.target.value as LinkSubject | '';
                if (v) await set(v, linkRole);
                else if (s.link) await set(s.link.subject, null);
              }}
            >
              <option value="">Only people with access</option>
              <option value="wslink">Anyone in {s.workspace.name} with the link</option>
              <option value="anylink">Anyone with an account on this server, with the link</option>
            </select>
            {s.link && (
              <select className="field" aria-label="Link gives" disabled={!full || !s.canShareWide} value={linkRole} onChange={(e) => void set(s.link!.subject, e.target.value as Role)}>
                {(['view', 'comment', 'edit'] as Role[]).map((r) => <option key={r} value={r}>{ROLE_TEXT[r]}</option>)}
              </select>
            )}
          </div>
          <CopyLink url={`${location.origin}/p/${page.id}`} label="Page link" />
          {!s.link && !s.linkInherited && <p className="muted small">People who open this link without access can ask for it.</p>}
        </section>
      )}
      {note && <p className="small" role="status">{note}</p>}
      {link && <div className="new-link" role="status"><p className="small">They don’t have an account yet. Send them this link (works once, for 7 days); they’ll join as a guest who sees only this page and the pages inside it.</p><CopyLink url={link} label="Guest invite link" /></div>}
      {full && !s.accounts && <p className="muted small">To share with other people, <a href="/people" onClick={(e) => { e.preventDefault(); navigate('/people'); }}>turn on accounts</a> first.</p>}
      {err && <div className="error-banner" role="alert">{err}</div>}
    </div>
  );
}
