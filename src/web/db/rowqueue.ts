// Database cell edits wait in this browser's storage until the server confirms them, so an edit
// made with no connection is kept (even if the tab closes) and sent when the connection is back.
// Only the fields that were changed are sent; the server merges them into the row (last write wins,
// and every write is a version in the row's History).
import { api } from '../api';

export type RowEdit = { db: string; title?: string; props?: Record<string, unknown> };
const KEY = 'oyn:rowq:';

function read(rowId: string): RowEdit | null {
  try {
    return JSON.parse(localStorage.getItem(KEY + rowId) || 'null');
  } catch {
    return null;
  }
}

/** Add an edit to what is waiting for this row. */
export function queueRowEdit(db: string, rowId: string, patch: { title?: string; props?: Record<string, unknown> }) {
  const cur = read(rowId) ?? { db };
  const next: RowEdit = {
    db,
    ...(cur.title !== undefined ? { title: cur.title } : {}),
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(cur.props || patch.props ? { props: { ...cur.props, ...patch.props } } : {}),
  };
  try {
    localStorage.setItem(KEY + rowId, JSON.stringify(next));
  } catch {
    /* storage full: the edit is still sent now, it just isn't kept if that fails */
  }
  return next;
}

/** Edits still waiting for rows of one database, by row id. */
export function waitingRows(db: string): Map<string, RowEdit> {
  const out = new Map<string, RowEdit>();
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)!;
    if (!k.startsWith(KEY)) continue;
    const e = read(k.slice(KEY.length));
    if (e?.db === db) out.set(k.slice(KEY.length), e);
  }
  return out;
}

/** Drop what is waiting for a row (the server refused it for good, e.g. the row is gone). */
export function dropRowEdit(rowId: string) {
  localStorage.removeItem(KEY + rowId);
}

/**
 * Send what is waiting for a row. Resolves with the new head revision, or null if nothing was
 * waiting. Throws what the request threw; the edit stays waiting.
 */
export async function sendRowEdit(rowId: string): Promise<number | null> {
  const e = read(rowId);
  if (!e) return null;
  const sent = JSON.stringify(e);
  const res = await api.patch(rowId, { ...(e.title !== undefined ? { title: e.title } : {}), ...(e.props ? { props: e.props } : {}) });
  // Only clear it if nothing new was added while this was on its way.
  if (localStorage.getItem(KEY + rowId) === sent) localStorage.removeItem(KEY + rowId);
  return res.rev;
}
