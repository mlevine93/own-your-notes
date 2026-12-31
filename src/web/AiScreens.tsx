// AI screens: settings (your own Claude key), Ask your notes, the writing dialog in the editor,
// and Fill with AI for a database column.
import { useEffect, useRef, useState } from 'react';
import { aiApi, aiStream, splitCitations, type AiSettings } from './ai';
import { navigate } from './router';
import type { Column } from './api';
import { ymd } from '../shared/dbcore';

/* ---------- settings ---------- */

export function AiSettingsPage() {
  const [s, setS] = useState<AiSettings | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => void aiApi.settings().then(setS).catch((e) => setMsg({ ok: false, text: e.message })), []);
  if (!s) return <div className="screen">{msg ? <p className="bad">{msg.text}</p> : <div className="loading">Loading…</div>}</div>;

  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setMsg(null);
    try {
      await f();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
    setBusy(false);
  };

  if (s.preview) return <PreviewAi s={s} run={run} busy={busy} msg={msg} setMsg={setMsg} />;
  const testKey = () =>
    void run(async () => {
      const r = await aiApi.test();
      const whose = r.source === 'yours' ? 'your key' : 'the server’s key';
      setMsg(r.ok ? { ok: true, text: `It works. Claude answered using ${r.model}${s.accounts ? `, with ${whose}` : ''}.` } : { ok: false, text: r.error ?? 'That didn’t work.' });
    });
  const server = s.server ?? { configured: s.configured, fromEnv: s.fromEnv, keyHint: s.keyHint, model: s.model, shared: true };

  // Hosted plan: AI is included; nothing to set up, just this month's use.
  if (s.managed)
    return (
      <div className="screen ai-settings">
        <h1>AI</h1>
        <p className="muted">AI is included with your plan. Ask questions about your notes, rewrite and summarize text, and fill database columns. There’s no key to set up.</p>
        {s.source === 'yours' && <p role="note">Your AI requests use your own key, so they don’t count toward your plan’s allowance.</p>}
        {s.source !== 'yours' && <UsageCard s={s} setS={setS} run={run} busy={busy} />}
        {s.accounts && (
          <KeyCard
            title="Use your own Claude key (optional)"
            label="Your Claude API key"
            hint={s.mine?.keyHint ?? null}
            broken={s.mine?.broken}
            busy={busy}
            note="For heavy use. Only your requests use it, and you pay Anthropic directly. Remove it to go back to the AI included with your plan."
            onSave={(k) => run(async () => (setS(await aiApi.saveMine({ apiKey: k })), setMsg({ ok: true, text: 'Your key is saved.' })))}
            onRemove={() => run(async () => setS(await aiApi.saveMine({ apiKey: null })))}
            removeLabel="Remove my key"
            onTest={s.mine ? testKey : undefined}
          />
        )}
        <Privacy />
        {msg && <p className={msg.ok ? 'good' : 'bad'} role="status">{msg.text}</p>}
      </div>
    );

  // Before accounts: one key, the server's.
  if (!s.accounts) {
    return (
      <div className="screen ai-settings">
        <h1>AI</h1>
        <p className="muted">
          Ask questions about your notes, rewrite and summarize text, and fill database columns, using your own Claude API key. You pay Anthropic directly for what you use, at their API prices. Your key stays on your server and is never shown to the browser again.
        </p>
        <KeyCard
          title="Claude API key"
          label="Claude API key"
          hint={server.keyHint}
          fromEnv={server.fromEnv}
          busy={busy}
          onSave={(k) => run(async () => (setS(await aiApi.save({ apiKey: k })), setMsg({ ok: true, text: 'Key saved.' })))}
          onRemove={() => run(async () => setS(await aiApi.save({ apiKey: null })))}
          onTest={server.configured ? testKey : undefined}
        />
        <Models s={s} value={server.model} onPick={(m) => run(async () => setS(await aiApi.save({ model: m })))} />
        <UsageCard s={s} setS={setS} run={run} busy={busy} />
        <Privacy />
        {msg && <p className={msg.ok ? 'good' : 'bad'} role="status">{msg.text}</p>}
      </div>
    );
  }

  const using =
    s.source === 'yours' ? 'Your AI requests use your own key.' : s.source === 'server' ? 'You haven’t added a key, so your AI requests use the key this server shares.' : server.configured ? 'This server doesn’t share its key. Add your own to use AI.' : 'Add your own key to use AI.';
  return (
    <div className="screen ai-settings">
      <h1>AI</h1>
      <p className="muted">
        Ask questions about your notes, rewrite and summarize text, and fill database columns. AI only reads pages you can open. Keys stay on the server, encrypted, and are never shown again after you save them.
      </p>
      <p role="note">{using}</p>
      <KeyCard
        title="Your Claude API key"
        label="Your Claude API key"
        hint={s.mine?.keyHint ?? null}
        broken={s.mine?.broken}
        busy={busy}
        note="Only your requests use it. You pay Anthropic for what you use."
        onSave={(k) => run(async () => (setS(await aiApi.saveMine({ apiKey: k })), setMsg({ ok: true, text: 'Your key is saved.' })))}
        onRemove={() => run(async () => setS(await aiApi.saveMine({ apiKey: null })))}
        removeLabel="Remove my key"
        onTest={s.configured ? testKey : undefined}
      />
      {s.mine && !s.mine.broken && <Models s={s} label="Model for your key" value={s.mine.model ?? server.model} onPick={(m) => run(async () => setS(await aiApi.saveMine({ model: m })))} />}

      {s.admin && (
        <>
          <KeyCard
            title="Server key"
            label="Server Claude API key"
            hint={server.keyHint}
            fromEnv={server.fromEnv}
            busy={busy}
            note="Yours, as the person who runs this server. You pay for every request made with it."
            onSave={(k) => run(async () => (setS(await aiApi.save({ apiKey: k })), setMsg({ ok: true, text: 'Server key saved.' })))}
            onRemove={() => run(async () => setS(await aiApi.save({ apiKey: null })))}
            removeLabel="Remove server key"
          >
            <label className="ai-share">
              <input type="checkbox" checked={server.shared} disabled={busy} onChange={(e) => {
                  const on = e.target.checked;
                  setS({ ...s, server: { ...server, shared: on } });
                  void run(async () => setS(await aiApi.save({ shared: on })));
                }} />
              Let people who haven’t added their own key use the server key
            </label>
          </KeyCard>
          <Models s={s} label="Model for the server key" value={server.model} onPick={(m) => run(async () => setS(await aiApi.save({ model: m })))} />
        </>
      )}
      {s.source !== 'yours' && <UsageCard s={s} setS={setS} run={run} busy={busy} />}
      <Privacy />
      {msg && <p className={msg.ok ? 'good' : 'bad'} role="status">{msg.text}</p>}
    </div>
  );
}

function KeyCard({ title, label, hint, fromEnv, broken, busy, note, onSave, onRemove, removeLabel = 'Remove key', onTest, children }: {
  title: string; label: string; hint: string | null; fromEnv?: boolean; broken?: boolean; busy: boolean; note?: string;
  onSave: (key: string) => Promise<void>; onRemove: () => Promise<void>; removeLabel?: string; onTest?: () => void; children?: React.ReactNode;
}) {
  const [key, setKey] = useState('');
  return (
    <section className="card">
      <h2>{title}</h2>
      {hint ? (
        <p>
          Key saved: <code>{hint}</code>
          {fromEnv && <span className="muted"> (from OYN_ANTHROPIC_API_KEY on the server)</span>}
        </p>
      ) : (
        <p className="muted">
          No key yet. Get one at <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noreferrer">console.anthropic.com</a> (Settings, API keys), then paste it here.
        </p>
      )}
      {broken && <p className="bad">This key can’t be read on this server any more (the server’s key file changed). Paste it again.</p>}
      {note && <p className="small muted">{note}</p>}
      <form className="api-row" onSubmit={(e) => (e.preventDefault(), void onSave(key).then(() => setKey('')))}>
        <input className="field" type="password" autoComplete="off" aria-label={label} placeholder="sk-ant-…" value={key} onChange={(e) => setKey(e.target.value)} />
        <button className="btn-primary" disabled={busy || !key.trim()}>Save key</button>
      </form>
      {children}
      <div className="row-btns">
        {onTest && <button type="button" className="btn-secondary" disabled={busy} onClick={onTest}>Test the key</button>}
        {hint && !fromEnv && <button type="button" className="btn-quiet danger" disabled={busy} onClick={() => void onRemove()}>{removeLabel}</button>}
      </div>
    </section>
  );
}

function Models({ s, value, label = 'Model', onPick }: { s: AiSettings; value: string; label?: string; onPick: (m: string) => Promise<void> }) {
  const [picked, setPicked] = useState(value);
  useEffect(() => setPicked(value), [value]);
  return (
    <section className="card">
      <h2>{label}</h2>
      <div className="model-list" role="radiogroup" aria-label={label}>
        {s.models.map((m) => (
          <label key={m.id} className="model-opt">
            <input type="radio" name={label} checked={picked === m.id} onChange={() => (setPicked(m.id), void onPick(m.id))} />
            <span>
              <b>{m.name}</b>
              <span className="small muted">{m.note}</span>
            </span>
          </label>
        ))}
      </div>
    </section>
  );
}

function Privacy() {
  return (
    <p className="small muted">
      What gets sent to Anthropic: the question or text you pick, and the notes AI needs to answer (Claude searches for them). Nothing is sent until you ask. Changes AI makes to your pages are saved as versions you can undo in History.
    </p>
  );
}

/** AI settings in the in-browser preview: no key, Claude runs on the viewer's own claude.ai account. */
function PreviewAi({ s, run, busy, msg, setMsg }: { s: AiSettings; run: (f: () => Promise<void>) => Promise<void>; busy: boolean; msg: { ok: boolean; text: string } | null; setMsg: (m: { ok: boolean; text: string }) => void }) {
  return (
    <div className="screen ai-settings">
      <h1>AI</h1>
      <section className="card">
        <h2>AI in this preview</h2>
        <p>
          This preview can’t connect to Claude with an API key, so here AI uses your own Claude account instead. claude.ai asks you once before the first request. The real app uses your Claude API key, kept on your server.
        </p>
        {s.configured ? (
          <div className="row-btns">
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const r = await aiApi.test();
                  setMsg(r.ok ? { ok: true, text: 'It works. Claude answered.' } : { ok: false, text: r.error ?? 'That didn’t work.' });
                })
              }
            >
              Test Claude
            </button>
          </div>
        ) : (
          <p className="bad">Claude isn’t available here. Open this preview on claude.ai to use AI.</p>
        )}
      </section>
      <p className="small muted">Nothing is sent until you ask. Changes AI makes to your pages are saved as versions you can undo in History.</p>
      {msg && <p className={msg.ok ? 'good' : 'bad'} role="status">{msg.text}</p>}
    </div>
  );
}

/** No key yet: paste it right here instead of leaving the page for settings. */
function NeedsKey({ onSaved }: { onSaved: () => void }) {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const save = async () => {
    if (!key.trim() || busy) return;
    setBusy(true);
    setErr('');
    try {
      const s = await aiApi.settings();
      const next = s.accounts ? await aiApi.saveMine({ apiKey: key.trim() }) : await aiApi.save({ apiKey: key.trim() });
      if (!next.configured) throw new Error('That key was saved, but AI still isn’t available here. Check AI settings.');
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
  };
  return (
    <div className="needs-key">
      <p>
        AI needs your Claude API key. Get one at{' '}
        <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noreferrer">console.anthropic.com</a>, then paste it here. You pay Anthropic directly; it’s usually cents.
      </p>
      <div className="api-row">
        <input
          className="field"
          type="password"
          autoComplete="off"
          aria-label="Claude API key"
          placeholder="sk-ant-…"
          value={key}
          autoFocus
          onChange={(e) => setKey(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void save();
            }
          }}
        />
        <button type="button" className="btn-primary" disabled={busy || !key.trim()} onClick={() => void save()}>
          {busy ? 'Saving…' : 'Save key'}
        </button>
      </div>
      {err && <p className="bad small" role="alert">{err}</p>}
      <p className="small muted">
        Kept on your server, never shown again. More options in <a href="/ai" onClick={(e) => (e.preventDefault(), navigate('/ai'))}>AI settings</a>.
      </p>
    </div>
  );
}

function useConfigured() {
  const [ok, setOk] = useState<boolean | null>(null);
  useEffect(() => void aiApi.settings().then((s) => setOk(s.configured)).catch(() => setOk(false)), []);
  return [ok, () => setOk(true)] as const;
}

/* ---------- ask your notes ---------- */

type Turn = { q: string; a: string; sources: { n: number; id: string; title: string }[]; status?: string; error?: string; done: boolean };

/** Only the notes the answer cites: Claude opens others that turn out not to matter. */
const cited = (t: Turn) => {
  const used = new Set(splitCitations(t.a));
  return t.sources.filter((s) => used.has(s.n));
};

export function AskPage({ pageId, pageTitle }: { pageId?: string; pageTitle?: string }) {
  const [configured, keySaved] = useConfigured();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [q, setQ] = useState('');
  const abort = useRef<AbortController | null>(null);
  const busy = turns.length > 0 && !turns[turns.length - 1].done;
  useEffect(() => () => abort.current?.abort(), []);

  const ask = async (question: string) => {
    const history = turns.filter((t) => t.done && !t.error).map((t) => ({ q: t.q, a: t.a }));
    const idx = turns.length;
    setTurns((ts) => [...ts, { q: question, a: '', sources: [], status: 'Reading your notes…', done: false }]);
    const upd = (f: (t: Turn) => Turn) => setTurns((ts) => ts.map((t, i) => (i === idx ? f(t) : t)));
    abort.current = new AbortController();
    try {
      await aiStream('/api/ai/ask', { question, pageId, history, today: ymd(new Date()) }, (l) => {
        if (l.type === 'text') upd((t) => ({ ...t, a: l.replace ? l.text : t.a + l.text, status: undefined }));
        else if (l.type === 'status') upd((t) => ({ ...t, status: l.text }));
        else if (l.type === 'sources') upd((t) => ({ ...t, sources: l.sources }));
      }, abort.current.signal);
      upd((t) => ({ ...t, done: true, status: undefined }));
    } catch (e) {
      upd((t) => ({ ...t, done: true, status: undefined, error: (e as Error).name === 'AbortError' ? 'Stopped.' : (e as Error).message }));
    }
  };

  return (
    <div className="screen ask">
      <h1>Ask your notes</h1>
      {pageId && <p className="muted">About “{pageTitle || 'Untitled'}”, and anything else in your notes.</p>}
      {configured === false && <NeedsKey onSaved={keySaved} />}
      <div className="ask-turns" aria-live="polite">
        {turns.map((t, i) => (
          <div key={i} className="ask-turn">
            <p className="ask-q">{t.q}</p>
            <div className="ask-a">
              {t.a && <Answer text={t.a} sources={t.sources} />}
              {t.status && <p className="muted small ask-status">{t.status}</p>}
              {t.error && <p className="bad" role="alert">{t.error}</p>}
              {t.done && !t.error && cited(t).length > 0 && (
                <div className="ask-sources">
                  <span className="small muted">Sources</span>
                  {cited(t).map((s) => (
                    <a key={s.id} className="chip" href={`/p/${s.id}`} onClick={(e) => (e.preventDefault(), navigate(`/p/${s.id}`))}>
                      {s.n}. {s.title || 'Untitled'}
                    </a>
                  ))}
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
      <form
        className="ask-box"
        onSubmit={(e) => {
          e.preventDefault();
          const v = q.trim();
          if (!v || busy) return;
          setQ('');
          void ask(v);
        }}
      >
        <textarea
          className="field"
          rows={2}
          aria-label="Question"
          placeholder={turns.length ? 'Ask a follow-up' : 'What did we decide about…?'}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              (e.currentTarget.form as HTMLFormElement).requestSubmit();
            }
          }}
        />
        {busy ? (
          <button type="button" className="btn-secondary" onClick={() => abort.current?.abort()}>Stop</button>
        ) : (
          <button className="btn-primary" disabled={!q.trim() || configured === false}>Ask</button>
        )}
      </form>
    </div>
  );
}

function Answer({ text, sources }: { text: string; sources: { n: number; id: string; title: string }[] }) {
  return (
    <div className="ask-text">
      {splitCitations(text).map((p, i) => {
        if (typeof p === 'string') return <span key={i}>{p}</span>;
        const s = sources.find((x) => x.n === p);
        return s ? (
          <a key={i} className="cite" href={`/p/${s.id}`} title={s.title} onClick={(e) => (e.preventDefault(), navigate(`/p/${s.id}`))}>{p}</a>
        ) : (
          <span key={i}>[{p}]</span>
        );
      })}
    </div>
  );
}

/* ---------- writing dialog (editor) ---------- */

const SELECTION_ACTIONS = [
  ['improve', 'Improve writing'],
  ['fix', 'Fix spelling and grammar'],
  ['shorter', 'Make shorter'],
  ['longer', 'Make longer'],
  ['simpler', 'Simpler language'],
  ['summarize', 'Summarize'],
  ['actions', 'Find action items'],
  ['translate', 'Translate'],
] as const;
const PAGE_ACTIONS = [
  ['summarize', 'Summarize this page'],
  ['actions', 'Find action items'],
  ['continue', 'Continue writing'],
] as const;

export type WriteTarget = { text: string; hasSelection: boolean; pageId: string };

export function AiWriteDialog({ target, onReplace, onInsert, onClose }: { target: WriteTarget; onReplace: (md: string) => unknown; onInsert: (md: string) => unknown; onClose: () => void }) {
  const [configured, keySaved] = useConfigured();
  const [instruction, setInstruction] = useState('');
  const [lang, setLang] = useState('Spanish');
  const [out, setOut] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<{ action: string; instruction?: string; lang?: string } | null>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const go = async (action: string, extra: { instruction?: string; lang?: string } = {}) => {
    setLast({ action, ...extra });
    setOut('');
    setErr('');
    setBusy(true);
    abort.current = new AbortController();
    try {
      await aiStream('/api/ai/write', { action, text: target.text, pageId: target.pageId, ...extra }, (l) => l.type === 'text' && setOut((o) => (l.replace ? l.text : o + l.text)), abort.current.signal);
    } catch (e) {
      setErr((e as Error).name === 'AbortError' ? 'Stopped.' : (e as Error).message);
    }
    setBusy(false);
  };
  const actions = target.hasSelection ? SELECTION_ACTIONS : PAGE_ACTIONS;

  return (
    <div className="modal-back" onClick={() => !busy && onClose()}>
      <div className="modal ai-modal" role="dialog" aria-label="Ask AI" onClick={(e) => e.stopPropagation()}>
        <h3>Ask AI</h3>
        {configured === false ? (
          <NeedsKey onSaved={keySaved} />
        ) : !out && !busy ? (
          <>
            <form
              className="api-row"
              onSubmit={(e) => {
                e.preventDefault();
                if (instruction.trim()) void go('custom', { instruction: instruction.trim() });
              }}
            >
              <input className="field" autoFocus aria-label="Tell AI what to write" placeholder={target.hasSelection ? 'Tell AI what to do with the selected text' : 'Tell AI what to write'} value={instruction} onChange={(e) => setInstruction(e.target.value)} />
              <button className="btn-primary" disabled={!instruction.trim()}>Go</button>
            </form>
            <div className="ai-actions">
              {actions.map(([a, label]) =>
                a === 'translate' ? (
                  <span key={a} className="ai-translate">
                    <button type="button" className="btn-secondary" disabled={!target.text.trim()} onClick={() => void go('translate', { lang })}>Translate to</button>
                    <select className="field slim" aria-label="Language" value={lang} onChange={(e) => setLang(e.target.value)}>
                      {['English', 'Spanish', 'French', 'German', 'Italian', 'Portuguese', 'Dutch', 'Japanese', 'Chinese', 'Korean', 'Hindi', 'Arabic', 'Hebrew'].map((l) => <option key={l}>{l}</option>)}
                    </select>
                  </span>
                ) : (
                  <button key={a} type="button" className="btn-secondary" disabled={!target.text.trim()} onClick={() => void go(a)}>{label}</button>
                ),
              )}
            </div>
            {!target.text.trim() && <p className="small muted">This page is empty, so only “Tell AI what to write” works here.</p>}
          </>
        ) : (
          <>
            <div className="ai-out" aria-live="polite">{out || <span className="muted">Writing…</span>}</div>
            {err && <p className="bad" role="alert">{err}</p>}
            <div className="row-btns">
              {busy ? (
                <button type="button" className="btn-secondary" onClick={() => abort.current?.abort()}>Stop</button>
              ) : (
                <>
                  {target.hasSelection && <button type="button" className="btn-primary" disabled={!out.trim()} onClick={() => onReplace(out)}>Replace selection</button>}
                  <button type="button" className={target.hasSelection ? 'btn-secondary' : 'btn-primary'} disabled={!out.trim()} onClick={() => onInsert(out)}>Insert below</button>
                  <button type="button" className="btn-secondary" onClick={() => last && void go(last.action, last)}>Try again</button>
                  <button type="button" className="btn-quiet" onClick={onClose}>Discard</button>
                </>
              )}
            </div>
          </>
        )}
        {!busy && !out && <div className="row-btns"><button type="button" className="btn-quiet" onClick={onClose}>Close</button></div>}
      </div>
    </div>
  );
}

/* ---------- fill a database column ---------- */

export const FILLABLE = ['text', 'url', 'email', 'phone', 'number', 'checkbox', 'date', 'select', 'status', 'multi_select'];

export function FillDialog({ dbId, col, onClose, onDone }: { dbId: string; col: Column; onClose: () => void; onDone: () => void }) {
  const [configured, keySaved] = useConfigured();
  const [instruction, setInstruction] = useState('');
  const [onlyEmpty, setOnlyEmpty] = useState(true);
  const [p, setP] = useState<{ done: number; failed: number; total: number } | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const run = async () => {
    setErr('');
    setErrors([]);
    setBusy(true);
    abort.current = new AbortController();
    try {
      await aiStream('/api/ai/fill', { databaseId: dbId, columnId: col.id, instruction, onlyEmpty }, (l) => {
        if (l.type === 'start') setP({ done: 0, failed: 0, total: l.total });
        else if (l.type === 'progress') setP({ done: l.done, failed: l.failed, total: l.total });
        else if (l.type === 'row' && l.error) setErrors((x) => [...x, `${l.title || 'Untitled'}: ${l.error}`]);
        else if (l.type === 'row') onDone();
      }, abort.current.signal);
    } catch (e) {
      setErr((e as Error).name === 'AbortError' ? 'Stopped. Rows already filled keep their values.' : (e as Error).message);
    }
    setBusy(false);
    onDone();
  };

  return (
    <div className="modal-back" onClick={() => !busy && onClose()}>
      <form
        className="modal"
        role="dialog"
        aria-label="Fill with AI"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (instruction.trim() && !busy) void run();
        }}
      >
        <h3>Fill “{col.name}” with AI</h3>
        {configured === false ? (
          <NeedsKey onSaved={keySaved} />
        ) : (
          <>
            <label className="lbl">
              What should go in this column?
              <textarea className="field" rows={3} autoFocus placeholder="For example: a one-line summary of the page" value={instruction} onChange={(e) => setInstruction(e.target.value)} />
            </label>
            <label className="inline-lbl"><input type="checkbox" checked={onlyEmpty} onChange={(e) => setOnlyEmpty(e.target.checked)} /> Only rows where it’s empty</label>
            <p className="small muted">AI reads each row’s page and values. Every change is a version you can undo in the row’s History.</p>
          </>
        )}
        {p && (
          <div className="fill-progress" aria-live="polite">
            <progress max={p.total || 1} value={p.done} />
            <span className="small">{p.total === 0 ? 'No rows to fill.' : `${p.done - p.failed} of ${p.total} rows filled${p.failed ? `, ${p.failed} failed` : ''}`}</span>
          </div>
        )}
        {errors.slice(0, 5).map((x, i) => <p key={i} className="bad small">{x}</p>)}
        {err && <p className="bad" role="alert">{err}</p>}
        <div className="row-btns">
          {busy ? (
            <button type="button" className="btn-secondary" onClick={() => abort.current?.abort()}>Stop</button>
          ) : (
            <>
              {configured !== false && <button className="btn-primary" disabled={!instruction.trim()}>{p ? 'Run again' : 'Fill'}</button>}
              <button type="button" className="btn-quiet" onClick={onClose}>{p ? 'Done' : 'Cancel'}</button>
            </>
          )}
        </div>
      </form>
    </div>
  );
}

const resetDay = (iso: string) => new Date(iso + 'T00:00:00Z').toLocaleDateString(undefined, { month: 'long', day: 'numeric', timeZone: 'UTC' });

/** This month's AI use, and (self-hosted, no limit from the host) a monthly limit per person. */
function UsageCard({ s, setS, run, busy }: { s: AiSettings; setS: (s: AiSettings) => void; run: (f: () => Promise<void>) => Promise<void>; busy: boolean }) {
  const u = s.usage;
  const [limit, setLimit] = useState(u?.limitUsd != null ? String(u.limitUsd) : '');
  if (!u) return null;
  const canSet = !s.managed && !s.limitFromHost && s.admin !== false;
  return (
    <section className="card">
      <h2>This month</h2>
      {s.accounts && !s.managed && <p className="small muted">AI on the server’s key. Requests on a person’s own key aren’t counted here.</p>}
      {u.limitUsd != null ? (
        <>
          <div className="ai-meter" role="meter" aria-label="AI used this month" aria-valuemin={0} aria-valuemax={100} aria-valuenow={u.percent ?? 0}>
            <span style={{ width: `${u.percent ?? 0}%` }} />
          </div>
          <p>
            {s.managed ? `${u.percent ?? 0}% of this month’s AI used.` : `$${u.spentUsd.toFixed(2)} of $${u.limitUsd.toFixed(2)} used (${u.percent ?? 0}%).`} Resets on {resetDay(u.resetsOn)}.
          </p>
        </>
      ) : (
        <p>{u.calls ? `$${u.spentUsd.toFixed(2)} of Claude use so far (${u.calls} ${u.calls === 1 ? 'request' : 'requests'}), at Anthropic’s list prices.` : 'No AI use yet this month.'}</p>
      )}
      {!!u.creditUsd && <p>Extra AI credit left: ${u.creditUsd.toFixed(2)}. It’s used after the monthly allowance and doesn’t expire.</p>}
      {s.topup && (
        <p className="small muted">
          {u.limitUsd != null && u.spentUsd >= u.limitUsd && !u.creditUsd ? 'Need more this month? ' : 'Running low? '}
          <button
            className="btn-secondary"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                window.location.href = (await aiApi.topup()).url;
              })
            }
          >
            Add AI credit ({s.topup.price})
          </button>{' '}
          Adds ${s.topup.addsUsd.toFixed(2)} of AI use. Or add your own Claude key below.
        </p>
      )}
      {canSet && (
        <form
          className="api-row"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => setS(await aiApi.save({ monthlyLimitUsd: limit.trim() === '' ? null : Number(limit) })));
          }}
        >
          <label className="small muted" htmlFor="ai-limit">Monthly limit per person, in US dollars (empty = no limit)</label>
          <input id="ai-limit" className="field" type="number" min="0" step="0.5" inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} />
          <button className="btn-secondary" disabled={busy}>Save limit</button>
        </form>
      )}
    </section>
  );
}
