import { useEffect, useRef, useState } from 'react';
import { api, type Connections, type Scope } from './api';
import { when } from './HistoryPanel';

// Settings > Connect apps: the MCP connector address for Claude and ChatGPT, apps that signed in
// with OAuth, and personal API tokens for scripts. The server side lives in src/server/api.

const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const access = (scopes: Scope[]) => (scopes.includes('write') ? 'Read and write' : 'Read only');

function isLocal(url: string) {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  } catch {
    return false;
  }
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Plain http on a LAN address has no clipboard API; the old way still works there.
    const t = document.createElement('textarea');
    t.value = text;
    t.setAttribute('readonly', '');
    t.style.position = 'fixed';
    t.style.opacity = '0';
    document.body.appendChild(t);
    t.select();
    const ok = document.execCommand('copy');
    t.remove();
    return ok;
  }
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      className="btn-secondary copy-btn"
      aria-label={state === 'idle' ? label : undefined}
      onClick={async () => {
        setState((await copyText(text)) ? 'done' : 'failed');
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setState('idle'), 2500);
      }}
    >
      {state === 'done' ? 'Copied' : state === 'failed' ? 'Select and copy it' : 'Copy'}
    </button>
  );
}

export function ConnectApps() {
  const [data, setData] = useState<Connections | null>(null);
  const [err, setErr] = useState('');
  const [made, setMade] = useState<{ id: string; token: string; name: string } | null>(null);
  const load = () =>
    api.tokens().then(setData).catch((e) => setErr((e as Error).message));
  useEffect(() => void load(), []);

  const run = async (fn: () => Promise<unknown>) => {
    setErr('');
    try {
      await fn();
    } catch (e) {
      setErr((e as Error).message);
    }
    await load();
  };

  if (!data) return err ? <div className="screen"><div className="error-banner" role="alert">{err}</div></div> : <div className="loading">Loading…</div>;
  const mcp = data.mcpUrl;
  const command = `claude mcp add --transport http own-your-notes ${mcp}`;

  return (
    <div className="screen connect">
      <h1>Connect apps</h1>
      <p className="lede">Claude, ChatGPT and your own scripts can search, read and write your notes. They see only the pages you can see, and can change only what you can change. Every change they make is saved as a version you can undo in History.</p>
      {err && <div className="error-banner" role="alert">{err}</div>}

      <section className="card" aria-labelledby="addr-h">
        <h2 id="addr-h">Your connector address</h2>
        <div className="copy-row">
          <input className="field mono" readOnly value={mcp} aria-label="Connector address" onFocus={(e) => e.currentTarget.select()} />
          <CopyButton text={mcp} label="Copy connector address" />
        </div>
        {!data.publicUrlSet && (
          <div className="notice-box">
            <p>Claude and ChatGPT reach your server over the internet, so it needs a public https address. Set <code>OYN_PUBLIC_URL</code> to it (see the self-hosting guide).</p>
            {isLocal(mcp) && <p>Claude and ChatGPT on the web can’t reach this address, but Claude Code and Claude Desktop on this computer can.</p>}
          </div>
        )}
      </section>

      <h2 className="connect-h">How to connect</h2>
      <div className="how">
        <section className="card" aria-labelledby="how-claude">
          <h3 id="how-claude">Claude</h3>
          <ol className="num-steps">
            <li>Open Settings, then Connectors, and choose Add custom connector.</li>
            <li>Paste your connector address.</li>
            <li>Sign in to Own Your Notes and allow access.</li>
          </ol>
        </section>
        <section className="card" aria-labelledby="how-chatgpt">
          <h3 id="how-chatgpt">ChatGPT</h3>
          <ol className="num-steps">
            <li>Open Settings, then Apps & Connectors, then Advanced settings, and turn on Developer mode.</li>
            <li>Choose Create and paste your connector address.</li>
            <li>Choose OAuth, then sign in to Own Your Notes and allow access.</li>
          </ol>
          <p className="muted small">ChatGPT asks you before each change.</p>
        </section>
        <section className="card" aria-labelledby="how-code">
          <h3 id="how-code">Claude Code</h3>
          <ol className="num-steps">
            <li>
              Run this in your terminal:
              <div className="copy-row code-row">
                <code className="cmd" aria-label="Claude Code command">{command}</code>
                <CopyButton text={command} label="Copy Claude Code command" />
              </div>
            </li>
            <li>Then run <code>/mcp</code> in Claude Code to sign in.</li>
          </ol>
        </section>
      </div>

      <h2 className="connect-h">Connected apps</h2>
      {!data.apps.length && <p className="muted">No apps connected yet.</p>}
      <ul className="list" aria-label="Connected apps">
        {data.apps.map((a) => (
          <li key={a.id} className="card row">
            <div>
              <strong>{a.name}</strong> <span className="pill">{access(a.scopes)}</span>
              <div className="muted small">Connected {day(a.created_at)} · {a.last_used_at ? `Last used ${when(a.last_used_at)}` : 'Never used'}</div>
            </div>
            <button className="btn-secondary" onClick={() => run(() => api.revokeToken(a.id))}>Sign out</button>
          </li>
        ))}
      </ul>

      <h2 className="connect-h">API tokens</h2>
      <p className="muted">For scripts and apps that take a token. Send it in an <code>Authorization: Bearer</code> header. The API reference is docs/API.md in the source code.</p>
      <TokenForm onMade={(t) => { setMade(t); void load(); }} onError={setErr} />
      {made && (
        <div className="card new-token" role="status">
          <strong>{made.name}</strong>
          <div className="copy-row">
            <code className="cmd" aria-label="New API token">{made.token}</code>
            <CopyButton text={made.token} label="Copy API token" />
          </div>
          <p className="small"><b>Copy it now. It won’t be shown again.</b></p>
          <button className="link" onClick={() => setMade(null)}>Done</button>
        </div>
      )}
      {!data.personal.length && <p className="muted">No API tokens yet.</p>}
      <ul className="list" aria-label="API tokens">
        {data.personal.map((t) => (
          <li key={t.id} className="card row">
            <div>
              <strong>{t.name}</strong> <code className="hint">…{t.hint}</code> <span className="pill">{access(t.scopes)}</span>
              <div className="muted small">
                Created {day(t.created_at)} · {t.last_used_at ? `Last used ${when(t.last_used_at)}` : 'Never used'} · {t.expires_at ? `Expires ${day(t.expires_at)}` : 'Never expires'}
              </div>
            </div>
            <button
              className="btn-secondary danger"
              onClick={() => {
                if (!window.confirm(`Revoke “${t.name}”? Anything using it stops working right away.`)) return;
                if (made?.id === t.id) setMade(null);
                void run(() => api.revokeToken(t.id));
              }}
            >
              Revoke
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function TokenForm({ onMade, onError }: { onMade: (t: { id: string; token: string; name: string }) => void; onError: (m: string) => void }) {
  const [name, setName] = useState('');
  const [scope, setScope] = useState<'read' | 'write'>('read');
  const [days, setDays] = useState('0');
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="card token-form"
      aria-label="New API token"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        onError('');
        try {
          const r = await api.createToken({ name: name.trim(), scopes: scope === 'write' ? ['read', 'write'] : ['read'], expiresInDays: Number(days) || undefined });
          setName('');
          onMade({ id: r.id, token: r.token, name: r.name });
        } catch (x) {
          onError((x as Error).message);
        }
        setBusy(false);
      }}
    >
      <label className="lbl">Name<input className="field" value={name} maxLength={80} placeholder="Backup script" onChange={(e) => setName(e.target.value)} /></label>
      <label className="lbl">Access
        <select className="field" value={scope} onChange={(e) => setScope(e.target.value as 'read' | 'write')}>
          <option value="read">Read only</option>
          <option value="write">Read and write</option>
        </select>
      </label>
      <label className="lbl">Expires
        <select className="field" value={days} onChange={(e) => setDays(e.target.value)}>
          <option value="0">Never</option>
          <option value="30">In 30 days</option>
          <option value="90">In 90 days</option>
        </select>
      </label>
      <button className="btn-primary" disabled={busy}>{busy ? 'Creating…' : 'Create token'}</button>
    </form>
  );
}
