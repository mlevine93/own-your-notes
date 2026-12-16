// Inbox: someone @-mentioned you, or replied in a thread you're part of. Nothing is emailed.
import { useCallback, useEffect, useState } from 'react';
import { api, type InboxItem } from './api';
import { navigate } from './router';
import { when } from './HistoryPanel';
import { askToOpenThread } from './Comments';

const POLL_MS = 30_000;
let listeners = new Set<(n: number) => void>();
let unread = 0;
const tell = (n: number) => {
  unread = n;
  listeners.forEach((l) => l(n));
};

/** Unread count for the sidebar, read again every 30 seconds and whenever the inbox changes. */
export function useUnread() {
  const [n, setN] = useState(unread);
  useEffect(() => {
    listeners.add(setN);
    const load = () => api.inbox().then((r) => tell(r.unread)).catch(() => undefined);
    void load();
    const t = window.setInterval(() => document.visibilityState === 'visible' && void load(), POLL_MS);
    return () => {
      listeners.delete(setN);
      window.clearInterval(t);
    };
  }, []);
  return n;
}

const WHAT: Record<InboxItem['kind'], string> = {
  mention: 'mentioned you in',
  comment_mention: 'mentioned you in a comment on',
  reply: 'replied to a comment on',
};

export function Inbox() {
  const [items, setItems] = useState<InboxItem[] | null>(null);
  const [err, setErr] = useState('');
  const load = useCallback(async () => {
    try {
      const r = await api.inbox();
      setItems(r.items);
      tell(r.unread);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, []);
  useEffect(() => void load(), [load]);
  const open = async (i: InboxItem) => {
    if (!i.readAt) await api.inboxRead({ ids: [i.id] }).catch(() => undefined);
    tell(Math.max(0, unread - (i.readAt ? 0 : 1)));
    if (i.threadId) askToOpenThread(i.pageId, i.threadId);
    navigate(`/p/${i.pageId}`);
  };
  const anyUnread = items?.some((i) => !i.readAt);
  return (
    <div className="screen inbox">
      <div className="inbox-head">
        <h1>Inbox</h1>
        {anyUnread && (
          <button
            type="button"
            className="btn-secondary btn-small"
            onClick={async () => {
              await api.inboxRead({ all: true });
              await load();
            }}
          >
            Mark all as read
          </button>
        )}
      </div>
      <p className="muted">When someone @-mentions you in a page or a comment, or replies in a thread you’re part of, it shows up here.</p>
      {err && <p className="bad" role="alert">{err}</p>}
      {items && !items.length && <p className="muted inbox-empty">Nothing here yet.</p>}
      <ul className="inbox-list">
        {items?.map((i) => (
          <li key={i.id}>
            <button type="button" className={`inbox-item${i.readAt ? '' : ' unread'}`} onClick={() => void open(i)}>
              {!i.readAt && <span className="inbox-dot" aria-label="Unread" />}
              <span className="inbox-line">
                <strong>{i.actor?.name ?? 'Someone'}</strong> {WHAT[i.kind]}{' '}
                <strong>{i.pageIcon ? `${i.pageIcon} ` : ''}{i.pageTitle}</strong>
              </span>
              {i.snippet && <span className="inbox-snippet">{i.snippet}</span>}
              <span className="inbox-when small muted">{when(i.createdAt)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
