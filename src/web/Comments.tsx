// Comments on a page: threads on selected text (shown as highlights in the editor) and on the whole
// page. Stored on the server next to the page, never inside it, so edits, restores and imports can't
// lose them. Other people's new comments show up within a few seconds (the open page asks again).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api, type PersonInfo, type Reaction, type Thread, type ThreadList } from './api';
import { getPeople, loadPeople, usePeople } from './mention';
import { when } from './HistoryPanel';
import { EmojiGrid } from './EmojiGrid';

const POLL_MS = 4000;
const TOKEN = /<@([A-Za-z0-9_-]{1,64})>/g;
const RANK = { view: 1, comment: 2, edit: 3, full: 4 } as const;
export type Anchor = { blockId: string; quote: string };

/** Asked from the inbox: open this page's comments at this thread. */
let focusAsk: { pageId: string; threadId: string } | null = null;
export function askToOpenThread(pageId: string, threadId: string) {
  focusAsk = { pageId, threadId };
}
export function takeThreadAsk(pageId: string): string | null {
  if (focusAsk?.pageId !== pageId) return null;
  const t = focusAsk.threadId;
  focusAsk = null;
  return t;
}

/** The page's threads, asked for again every few seconds while the tab is visible. */
export function useThreads(pageId: string) {
  const [data, setData] = useState<ThreadList | null>(null);
  const [error, setError] = useState('');
  const reload = useCallback(async () => {
    try {
      setData(await api.comments(pageId));
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }, [pageId]);
  useEffect(() => {
    setData(null);
    void reload();
    const t = window.setInterval(() => {
      if (document.visibilityState === 'visible') void reload();
    }, POLL_MS);
    return () => window.clearInterval(t);
  }, [reload]);
  return { data, error, reload };
}
export type Threads = ReturnType<typeof useThreads>;

const can = (role: string | undefined, need: keyof typeof RANK) => !!role && RANK[role as keyof typeof RANK] >= RANK[need];

/** Comment text, with <@id> shown as @Name. */
function Body({ text, people }: { text: string; people: Record<string, PersonInfo> }) {
  const live = usePeople();
  const parts: React.ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(TOKEN)) {
    if (m.index! > last) parts.push(text.slice(last, m.index));
    const p = live.get(m[1]) ?? people[m[1]];
    parts.push(<span key={m.index} className="person-mention" data-person={m[1]}>@{p?.name ?? 'someone'}</span>);
    last = m.index! + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <div className="c-body">{parts}</div>;
}

/** <@id> → @Name for editing, and back again when sent. */
function toEditable(text: string, people: Record<string, PersonInfo>) {
  const picked = new Map<string, string>();
  const shown = text.replace(TOKEN, (_, id) => {
    const name = getPeople().find((p) => p.id === id)?.name ?? people[id]?.name ?? 'someone';
    picked.set(name, id);
    return `@${name}`;
  });
  return { shown, picked };
}
function toStored(text: string, picked: Map<string, string>) {
  let out = text;
  // Longest names first, so "@Ann Lee" wins over "@Ann".
  for (const [name, id] of [...picked].sort((a, b) => b[0].length - a[0].length)) out = out.split(`@${name}`).join(`<@${id}>`);
  return out.trim();
}

/** A text box for a comment. Typing @ lists people to mention. */
export function Composer({
  label,
  placeholder,
  initial = '',
  initialPicked,
  submitLabel = 'Comment',
  autoFocus,
  quiet,
  onSubmit,
  onCancel,
}: {
  label: string;
  placeholder: string;
  initial?: string;
  initialPicked?: Map<string, string>;
  submitLabel?: string;
  autoFocus?: boolean;
  /** One line until used: the buttons only show once there's something to send. */
  quiet?: boolean;
  onSubmit: (body: string) => Promise<unknown>;
  onCancel?: () => void;
}) {
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [query, setQuery] = useState<string | null>(null);
  const [pick, setPick] = useState(0);
  const picked = useRef(new Map(initialPicked ?? []));
  const box = useRef<HTMLTextAreaElement>(null);
  const caret = useRef<number | null>(null);
  const people = usePeople();
  useEffect(() => void loadPeople(), []);
  const matches = useMemo(
    () => (query === null ? [] : [...people.values()].filter((p) => p.name.toLowerCase().includes(query.toLowerCase())).slice(0, 6)),
    [query, people],
  );
  const look = (el: HTMLTextAreaElement) => {
    const before = el.value.slice(0, el.selectionStart);
    const m = /(?:^|\s)@([^\s@]{0,30})$/.exec(before);
    setQuery(m ? m[1] : null);
    setPick(0);
  };
  const choose = (p: PersonInfo) => {
    const el = box.current!;
    const before = el.value.slice(0, el.selectionStart).replace(/@([^\s@]{0,30})$/, `@${p.name} `);
    const next = before + el.value.slice(el.selectionStart);
    picked.current.set(p.name, p.id);
    caret.current = before.length;
    setText(next);
    setQuery(null);
  };
  // Put the caret right after the inserted name, before the browser paints (so typing continues there).
  useLayoutEffect(() => {
    const el = box.current;
    if (caret.current === null || !el) return;
    el.focus();
    el.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [text]);
  const send = async () => {
    const body = toStored(text, picked.current);
    if (!body) return;
    setBusy(true);
    setErr('');
    try {
      await onSubmit(body);
      setText('');
      picked.current = new Map();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className={quiet ? 'c-compose quiet' : 'c-compose'}
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <textarea
        ref={box}
        className="field c-field"
        aria-label={label}
        placeholder={placeholder}
        rows={quiet && !text ? 1 : 2}
        value={text}
        autoFocus={autoFocus}
        disabled={busy}
        onChange={(e) => {
          setText(e.target.value);
          look(e.target);
        }}
        onKeyDown={(e) => {
          if (matches.length && query !== null) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setPick((i) => (i + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length);
              return;
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
              e.preventDefault();
              choose(matches[pick]);
              return;
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              setQuery(null);
              return;
            }
          }
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void send();
          } else if (e.key === 'Escape' && onCancel) onCancel();
        }}
      />
      {query !== null && matches.length > 0 && (
        <ul className="c-people" role="listbox" aria-label="Mention a person">
          {matches.map((p, i) => (
            <li key={p.id} role="option" aria-selected={i === pick}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(p)}
              >
                <span className="c-dot" style={{ background: p.color }} aria-hidden="true" />
                {p.name}
              </button>
            </li>
          ))}
        </ul>
      )}
      {(!quiet || text.trim() !== '' || busy) && <div className="c-compose-actions">
        {onCancel && (
          <button type="button" className="btn-quiet btn-small" onClick={onCancel}>Cancel</button>
        )}
        <button type="submit" className="btn-primary btn-small" disabled={busy || !text.trim()}>{submitLabel}</button>
      </div>}
      {err && <p className="bad small" role="alert">{err}</p>}
    </form>
  );
}

const QUICK = ['👍', '❤️', '🎉', '😄', '👀', '✅', '🙏', '🔥'];

/** Emoji reactions under a comment: click one to add or take back yours. */
function Reactions({ reactions, me, may, name, onToggle }: { reactions: Reaction[]; me: string; may: boolean; name: (id: string) => string; onToggle: (emoji: string, on: boolean) => void }) {
  const [picking, setPicking] = useState(false);
  if (!reactions.length && !may) return null;
  return (
    <div className="c-reactions">
      {reactions.map((r) => {
        const mine = r.users.includes(me);
        const who = r.users.map(name).join(', ');
        return (
          <button
            key={r.emoji}
            type="button"
            className={`c-react${mine ? ' mine' : ''}`}
            aria-pressed={mine}
            aria-label={`${r.emoji} ${r.users.length}: ${who}`}
            title={who}
            disabled={!may}
            onClick={() => onToggle(r.emoji, !mine)}
          >
            <span aria-hidden="true">{r.emoji}</span> {r.users.length}
          </button>
        );
      })}
      {may && (
        <span className="c-react-add-wrap">
          <button type="button" className="c-react c-react-add" aria-label="Add reaction" aria-expanded={picking} onClick={() => setPicking((v) => !v)}>
            <span aria-hidden="true">☺+</span>
          </button>
          {picking && (
            <EmojiGrid
              label="Choose a reaction"
              allowRemove={false}
              onClose={() => setPicking(false)}
              onPick={(e) => {
                setPicking(false);
                if (e && !reactions.find((r) => r.emoji === e)?.users.includes(me)) onToggle(e, true);
              }}
              extra={
                <div className="c-quick" aria-label="Quick reactions">
                  {QUICK.map((e) => (
                    <button key={e} type="button" className="emoji" aria-label={`React with ${e}`} onClick={() => { setPicking(false); if (!reactions.find((r) => r.emoji === e)?.users.includes(me)) onToggle(e, true); }}>
                      {e}
                    </button>
                  ))}
                </div>
              }
            />
          )}
        </span>
      )}
    </div>
  );
}

function Avatar({ p }: { p?: PersonInfo }) {
  const name = p?.name ?? 'Someone';
  const ini = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => [...w][0]!.toUpperCase()).join('') || '?';
  return <span className="c-avatar" style={{ background: p?.color ?? '#5f6b73' }} aria-hidden="true">{ini}</span>;
}

/** One thread: its quote, comments, reply box, and resolve / edit / delete. */
export function ThreadView({
  pageId,
  thread,
  list,
  active,
  onChanged,
  onPick,
  found,
}: {
  pageId: string;
  thread: Thread;
  list: ThreadList;
  active?: boolean;
  onChanged: () => void;
  onPick?: (t: Thread) => void;
  found?: Set<string> | null;
}) {
  const removed = isRemoved(thread, found ?? null);
  const [editing, setEditing] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const ref = useRef<HTMLElement>(null);
  const live = usePeople();
  const person = (id: string) => live.get(id) ?? list.people[id];
  const mayComment = can(list.role, 'comment');
  const mayResolve = thread.createdBy === list.me || can(list.role, 'edit');
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [active]);
  const run = async (fn: () => Promise<unknown>) => {
    setErr('');
    try {
      await fn();
      onChanged();
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <article
      ref={ref}
      className={`c-thread${active ? ' active' : ''}${thread.resolvedAt ? ' resolved' : ''}`}
      aria-label={thread.quote ? `Comments on “${thread.quote}”` : 'Comments on this page'}
      data-thread={thread.id}
    >
      {thread.blockId && (
        <button type="button" className="c-quote" onClick={() => onPick?.(thread)} title={removed ? undefined : 'Show in the page'}>
          {removed && <span className="c-removed">On removed text</span>}
          <span className="c-quote-text">{thread.quote || '…'}</span>
        </button>
      )}
      {thread.resolvedAt && (
        <p className="c-meta small">Resolved by {person(thread.resolvedBy ?? '')?.name ?? 'someone'} · {when(thread.resolvedAt)}</p>
      )}
      {thread.comments.map((c) => (
        <div key={c.id} className="c-comment" data-comment={c.id}>
          <div className="c-head">
            <Avatar p={person(c.authorId)} />
            <strong className="c-author">{person(c.authorId)?.name ?? 'Someone'}</strong>
            <span className="c-meta small">{when(c.createdAt)}{c.editedAt ? ' · edited' : ''}</span>
          </div>
          {editing === c.id ? (
            (() => {
              const e = toEditable(c.body, list.people);
              return (
                <Composer
                  label="Edit comment"
                  placeholder="Edit your comment"
                  initial={e.shown}
                  initialPicked={e.picked}
                  submitLabel="Save"
                  autoFocus
                  onCancel={() => setEditing(null)}
                  onSubmit={async (body) => {
                    await api.editComment(pageId, thread.id, c.id, body);
                    setEditing(null);
                    onChanged();
                  }}
                />
              );
            })()
          ) : (
            <Body text={c.body} people={list.people} />
          )}
          {editing !== c.id && (
            <Reactions
              reactions={c.reactions ?? []}
              me={list.me}
              may={mayComment}
              name={(id) => person(id)?.name ?? 'Someone'}
              onToggle={(emoji, on) => void run(() => api.react(pageId, thread.id, c.id, emoji, on))}
            />
          )}
          {c.authorId === list.me && mayComment && editing !== c.id && (
            <div className="c-own">
              <button type="button" className="link small" onClick={() => setEditing(c.id)}>Edit</button>
              <button
                type="button"
                className="link small danger"
                onClick={() => {
                  if (confirm('Delete this comment?')) void run(() => api.deleteComment(pageId, thread.id, c.id));
                }}
              >
                Delete
              </button>
            </div>
          )}
        </div>
      ))}
      {mayResolve && (
        <button type="button" className="btn-secondary btn-small c-resolve" onClick={() => void run(() => api.resolveThread(pageId, thread.id, !thread.resolvedAt))}>
          {thread.resolvedAt ? 'Reopen' : 'Resolve'}
        </button>
      )}
      {mayComment && !thread.resolvedAt && (
        <Composer label="Reply" placeholder="Reply…" submitLabel="Reply" onSubmit={(body) => api.reply(pageId, thread.id, body).then(onChanged)} />
      )}
      {err && <p className="bad small" role="alert">{err}</p>}
    </article>
  );
}

/** The side panel: a new comment on selected text, then every open (or resolved) thread. */
export function CommentsPanel({
  pageId,
  threads,
  draft,
  active,
  onDraftDone,
  onPick,
  onClose,
  found,
}: {
  pageId: string;
  threads: Threads;
  found: Set<string> | null;
  draft: Anchor | null;
  active: string | null;
  onDraftDone: (threadId: string | null) => void;
  onPick: (t: Thread) => void;
  onClose: () => void;
}) {
  const [show, setShow] = useState<'open' | 'resolved'>('open');
  const list = threads.data;
  const shownFor = useRef<string | null>(null);
  useEffect(() => {
    // Asked to show a resolved thread (from the inbox): switch to the resolved list, once per ask.
    const t = list?.threads.find((x) => x.id === active);
    if (t && shownFor.current !== t.id) {
      shownFor.current = t.id;
      setShow(t.resolvedAt ? 'resolved' : 'open');
    }
  }, [active, list]);
  const shown = (list?.threads ?? []).filter((t) => (show === 'open' ? !t.resolvedAt : !!t.resolvedAt));
  return (
    <aside className="comments-panel" aria-label="Comments">
      <div className="c-panel-head">
        <h3>Comments</h3>
        <div className="c-tabs" role="tablist" aria-label="Which comments">
          <button type="button" role="tab" aria-selected={show === 'open'} onClick={() => setShow('open')}>Open</button>
          <button type="button" role="tab" aria-selected={show === 'resolved'} onClick={() => setShow('resolved')}>Resolved</button>
        </div>
        <button type="button" className="btn-quiet" onClick={onClose}>Close</button>
      </div>
      {threads.error && <p className="bad small" role="alert">{threads.error}</p>}
      {draft && list && can(list.role, 'comment') && (
        <div className="c-thread c-draft">
          <div className="c-quote"><span className="c-quote-text">{draft.quote}</span></div>
          <Composer
            label="New comment"
            placeholder="Add a comment…"
            autoFocus
            onCancel={() => onDraftDone(null)}
            onSubmit={async (body) => {
              const r = await api.addThread(pageId, { body, blockId: draft.blockId, quote: draft.quote });
              await threads.reload();
              onDraftDone(r.threadId);
            }}
          />
        </div>
      )}
      {list && can(list.role, 'comment') && !draft && show === 'open' && (
        <Composer
          label="Comment on this page"
          placeholder="Comment on this page…"
          onSubmit={(body) => api.addThread(pageId, { body }).then(threads.reload)}
        />
      )}
      {list && !can(list.role, 'comment') && <p className="muted small">You can read comments here. Ask for comment access to add your own.</p>}
      {!list && !threads.error && <p className="muted small">Loading…</p>}
      {list && !shown.length && <p className="muted small c-none">{show === 'open' ? 'No open comments. Select some text and choose Comment, or comment on the whole page above.' : 'No resolved comments.'}</p>}
      {list && shown.map((t) => <ThreadView key={t.id} pageId={pageId} thread={t} list={list} active={t.id === active} onChanged={() => void threads.reload()} onPick={onPick} found={found} />)}
    </aside>
  );
}

/** Comments on the whole page, at its foot (Notion's page discussion). */
export function PageDiscussion({ pageId, threads, active }: { pageId: string; threads: Threads; active: string | null }) {
  const list = threads.data;
  if (!list) return null;
  const pageLevel = list.threads.filter((t) => !t.blockId && !t.resolvedAt);
  if (!pageLevel.length && !can(list.role, 'comment')) return null;
  return (
    <section className={pageLevel.length ? 'discussion' : 'discussion quiet'} aria-label="Discussion">
      {pageLevel.length > 0 && <h3>Discussion</h3>}
      {pageLevel.map((t) => <ThreadView key={t.id} pageId={pageId} thread={t} list={list} active={t.id === active} onChanged={() => void threads.reload()} />)}
      {can(list.role, 'comment') && (
        <Composer quiet label="Add a comment to this page" placeholder="Add a comment…" onSubmit={(body) => api.addThread(pageId, { body }).then(threads.reload)} />
      )}
    </section>
  );
}

// ---------- highlights in the editor ----------

type HL = { new (...r: Range[]): unknown };
const highlights = () => (globalThis as { CSS?: { highlights?: Map<string, unknown> } }).CSS?.highlights;

/** The DOM range of `quote` inside a block's own text (not its children), if it's still there. */
export function findQuote(root: ParentNode, blockId: string, quote: string): Range | null {
  const block = root.querySelector(`.bn-block[data-id="${CSS.escape(blockId)}"] > .bn-block-content`);
  if (!block) return null;
  const want = (quote.split('\n')[0] ?? '').trim();
  if (!want) return null;
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
  const all = nodes.map((n) => n.data).join('');
  const at = all.indexOf(want);
  if (at < 0) return null;
  const end = at + want.length;
  const r = document.createRange();
  let pos = 0;
  let started = false;
  for (const n of nodes) {
    const next = pos + n.data.length;
    if (!started && at < next) {
      r.setStart(n, at - pos);
      started = true;
    }
    if (started && end <= next) {
      r.setEnd(n, end - pos);
      return r;
    }
    pos = next;
  }
  return null;
}

/**
 * Highlights the text each open thread is about (CSS Custom Highlight API, so the page itself
 * is never changed), and opens a thread when you click its highlighted text.
 */
export function useCommentHighlights(container: React.RefObject<HTMLElement | null>, list: ThreadList | null, active: string | null, onPick: (t: Thread) => void) {
  const ranges = useRef<{ t: Thread; r: Range }[]>([]);
  // Threads whose text is in the editor right now (null until the editor is showing).
  const [found, setFound] = useState<Set<string> | null>(null);
  useEffect(() => {
    const reg = highlights();
    const H = (globalThis as { Highlight?: HL }).Highlight;
    const paint = () => {
      const root = container.current;
      if (!root || !list) return;
      const all = list.threads
        .filter((t) => t.blockId)
        .map((t) => ({ t, r: findQuote(root, t.blockId!, t.quote ?? '') }))
        .filter((x): x is { t: Thread; r: Range } => !!x.r);
      const ids = new Set(all.map((x) => x.t.id));
      const ready = !!root.querySelector('.bn-editor');
      setFound((cur) => (!ready ? null : cur && cur.size === ids.size && [...ids].every((i) => cur.has(i)) ? cur : ids));
      ranges.current = all.filter((x) => !x.t.resolvedAt);
      if (!reg || !H) return;
      reg.set('oyn-comment', new H(...ranges.current.filter((x) => x.t.id !== active).map((x) => x.r)));
      reg.set('oyn-comment-active', new H(...ranges.current.filter((x) => x.t.id === active).map((x) => x.r)));
    };
    paint();
    // Text moves as people type: paint again after changes.
    const root = container.current;
    let raf = 0;
    const mo = new MutationObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(paint);
    });
    if (root) mo.observe(root, { subtree: true, childList: true, characterData: true });
    const click = (e: MouseEvent) => {
      if (window.getSelection()?.toString()) return;
      const hit = ranges.current.find((x) => [...x.r.getClientRects()].some((b) => e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top && e.clientY <= b.bottom));
      if (hit) onPick(hit.t);
    };
    root?.addEventListener('click', click);
    return () => {
      mo.disconnect();
      cancelAnimationFrame(raf);
      root?.removeEventListener('click', click);
      reg?.delete('oyn-comment');
      reg?.delete('oyn-comment-active');
    };
  }, [container, list, active, onPick]);
  return found;
}

/** "On removed text": from the editor when it's showing (always current), else from the last saved version. */
/** Threads on a database row's property have blockId `prop:<column id>`. */
export const PROP = 'prop:';
export const isRemoved = (t: Thread, found: Set<string> | null) => !!t.blockId && (t.blockId.startsWith(PROP) ? t.removed : found ? !found.has(t.id) : t.removed);

/** What's selected in the editor, as an anchor for a new comment. */
export function selectionAnchor(root: HTMLElement | null): Anchor | null {
  const sel = window.getSelection();
  if (!root || !sel || sel.isCollapsed || !sel.rangeCount) return null;
  const quote = sel.toString().trim();
  if (!quote) return null;
  const start = sel.getRangeAt(0).startContainer;
  const el = (start.nodeType === 1 ? (start as Element) : start.parentElement)?.closest('.bn-block[data-id]');
  if (!el || !root.contains(el)) return null;
  return { blockId: el.getAttribute('data-id')!, quote: quote.slice(0, 1000) };
}
