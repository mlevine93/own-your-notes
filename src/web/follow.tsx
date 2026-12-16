// Live presence beyond the text cursor: which database cell each person is in, and "follow" mode
// (the page keeps scrolling to where someone else is working). All of it rides on the page's live
// connection (Yjs awareness), so nothing is stored and it ends when they leave.
import { createContext, useContext, useEffect, useState } from 'react';
import type { HocuspocusProvider } from '@hocuspocus/provider';
import type { PresenceUser } from './presence';

/** The open page's live connection, for database views inside it (null in the preview or offline). */
export const LiveContext = createContext<HocuspocusProvider | null>(null);

export type CellSpot = { row: string; col: string };
type State = { user?: PresenceUser; cell?: CellSpot | null } | undefined;

/** Tell others which cell this person is in (null when they leave it). */
export function reportCell(provider: HocuspocusProvider | null, cell: CellSpot | null) {
  const aw = provider?.awareness;
  if (!aw) return;
  const cur = (aw.getLocalState() as State)?.cell ?? null;
  if (cur?.row === cell?.row && cur?.col === cell?.col) return;
  aw.setLocalStateField('cell', cell);
}

/** Where everyone else is in this database: `row:col` → the people there. */
export function useOthersCells(): Map<string, PresenceUser[]> {
  const provider = useContext(LiveContext);
  const [map, setMap] = useState<Map<string, PresenceUser[]>>(new Map());
  useEffect(() => {
    const aw = provider?.awareness;
    if (!aw) return;
    const read = () => {
      const me = (aw.getLocalState() as State)?.user?.id;
      const m = new Map<string, PresenceUser[]>();
      for (const [cid, st] of aw.getStates() as Map<number, State>) {
        if (cid === aw.clientID || !st?.cell || !st.user || st.user.id === me) continue;
        const k = `${st.cell.row}:${st.cell.col}`;
        if (!m.has(k)) m.set(k, []);
        if (!m.get(k)!.some((u) => u.id === st.user!.id)) m.get(k)!.push(st.user);
      }
      setMap((prev) => (JSON.stringify([...prev]) === JSON.stringify([...m]) ? prev : m));
    };
    read();
    aw.on('change', read);
    return () => aw.off('change', read);
  }, [provider]);
  return map;
}

/** Report the focused table cell: put on the element around a database view. */
export function useCellReporter() {
  const provider = useContext(LiveContext);
  useEffect(() => () => reportCell(provider, null), [provider]);
  const spot = (t: EventTarget | null): CellSpot | null => {
    const el = (t as HTMLElement | null)?.closest?.('[data-cell]') as HTMLElement | null;
    const v = el?.dataset.cell;
    if (!v) return null;
    const i = v.indexOf(':');
    return { row: v.slice(0, i), col: v.slice(i + 1) };
  };
  return {
    onFocus: (e: React.FocusEvent) => reportCell(provider, spot(e.target)),
    onBlur: (e: React.FocusEvent) => {
      if (!spot(e.relatedTarget)) reportCell(provider, null);
    },
  };
}

const inView = (el: Element) => {
  const r = el.getBoundingClientRect();
  return r.top >= 60 && r.bottom <= window.innerHeight - 20;
};

/**
 * Follow someone: whenever they move (typing, or moving to another cell), bring that spot into view.
 * Stops when they leave the page, or when this person scrolls or types themselves.
 */
export function useFollow(provider: HocuspocusProvider, target: PresenceUser | null, stop: () => void) {
  useEffect(() => {
    const aw = provider.awareness;
    if (!target || !aw) return;
    const jump = () => {
      let st: State;
      for (const [cid, s] of aw.getStates() as Map<number, State>) if (cid !== aw.clientID && s?.user?.id === target.id) st = s;
      if (!st) return stop(); // they left
      let el: Element | null = null;
      if (st.cell) el = document.querySelector(`[data-cell="${CSS.escape(`${st.cell.row}:${st.cell.col}`)}"]`);
      if (!el) el = [...document.querySelectorAll('.bn-collaboration-cursor__label')].find((l) => l.textContent === target.name) ?? null;
      if (el && !inView(el)) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    };
    // Wait a frame so the editor has drawn their latest cursor.
    const onChange = () => requestAnimationFrame(jump);
    jump();
    aw.on('change', onChange);
    const quit = () => stop();
    window.addEventListener('wheel', quit, { passive: true });
    window.addEventListener('touchmove', quit, { passive: true });
    window.addEventListener('keydown', quit);
    return () => {
      aw.off('change', onChange);
      window.removeEventListener('wheel', quit);
      window.removeEventListener('touchmove', quit);
      window.removeEventListener('keydown', quit);
    };
  }, [provider, target, stop]);
}
