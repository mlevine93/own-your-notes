import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useFollow } from './follow';
import type { HocuspocusProvider } from '@hocuspocus/provider';
import { initials, othersHere, type PresenceUser } from './presence';

// Four avatars, or three on a narrow phone so the page buttons still fit beside them.
const narrow = typeof matchMedia === 'function' ? matchMedia('(max-width: 480px)') : null;
const useShown = () => useSyncExternalStore(
  (l) => (narrow?.addEventListener('change', l), () => narrow?.removeEventListener('change', l)),
  () => (narrow?.matches ? 3 : 4),
);

/** Round initials for everyone else on this page right now, read live from the shared document. */
export function WhosHere({ provider }: { provider: HocuspocusProvider }) {
  const [people, setPeople] = useState<PresenceUser[]>([]);
  const SHOWN = useShown();
  useEffect(() => {
    const aw = provider.awareness;
    if (!aw) return;
    const read = () => {
      const self = aw.getLocalState()?.user as PresenceUser | undefined;
      const next = othersHere(aw.getStates() as never, aw.clientID, self?.id ?? '');
      setPeople((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    };
    read();
    aw.on('change', read);
    return () => aw.off('change', read);
  }, [provider]);
  // Click someone to follow them: the page keeps their cursor (or the cell they're in) in view.
  const [following, setFollowing] = useState<PresenceUser | null>(null);
  const stop = useCallback(() => setFollowing(null), []);
  useFollow(provider, following, stop);
  if (!people.length) return null;
  const shown = people.slice(0, SHOWN);
  const rest = people.slice(SHOWN);
  const label = `Here now: ${people.map((p) => p.name).join(', ')}`;
  return (
    <ul className="here" aria-label={label}>
      {shown.map((p) => (
        <li key={p.id} className={`here-avatar${following?.id === p.id ? ' following' : ''}`} style={{ background: p.color }} title={p.name} data-person={p.id}>
          <button
            type="button"
            className="here-btn"
            aria-pressed={following?.id === p.id}
            aria-label={following?.id === p.id ? `Stop following ${p.name}` : `Follow ${p.name}`}
            onClick={() => setFollowing(following?.id === p.id ? null : p)}
          >
            <span aria-hidden="true">{initials(p.name)}</span>
          </button>
        </li>
      ))}
      {rest.length > 0 && (
        <li className="here-avatar here-more" title={rest.map((p) => p.name).join(', ')} aria-label={`${rest.length} more: ${rest.map((p) => p.name).join(', ')}`}>
          <span aria-hidden="true">+{rest.length}</span>
        </li>
      )}
      {following && (
        <li className="follow-pill" role="status">
          <span>Following <strong>{following.name}</strong></span>
          <button type="button" className="link" onClick={stop}>Stop</button>
        </li>
      )}
    </ul>
  );
}
