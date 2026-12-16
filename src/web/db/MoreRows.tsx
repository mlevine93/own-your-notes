// Big databases show their rows a page at a time, like Notion's "Load more": drawing 10,000 rows
// at once took over 30 seconds and could crash the tab. Counts, totals and charts still use
// every row; only what is drawn is limited. Rows you add here always show.
import { useEffect, useState } from 'react';
import type { Row } from './shared';
import './views/views.css';

export const PAGE_ROWS = 100;

/** How many rows to draw, reset when the view changes. */
export function useRowLimit(resetKey: string): [number, () => void] {
  const [n, setN] = useState(PAGE_ROWS);
  useEffect(() => setN(PAGE_ROWS), [resetKey]);
  return [n, () => setN((x) => x + PAGE_ROWS)];
}

/** The first n rows, plus any row added in this screen even if it sorts further down. */
export function firstRows(rows: Row[], n: number, fresh?: Set<string>): Row[] {
  if (rows.length <= n) return rows;
  return rows.filter((r, i) => i < n || fresh?.has(r.id));
}

export function MoreRows({ shown, total, onMore, label }: { shown: number; total: number; onMore: () => void; label?: string }) {
  if (shown >= total) return null;
  const next = Math.min(PAGE_ROWS, total - shown);
  return (
    <button type="button" className="btn-quiet more-rows" onClick={onMore} aria-label={label ? `Load ${next} more in ${label}` : `Load ${next} more`}>
      Load {next} more <span className="muted small">· {shown.toLocaleString()} of {total.toLocaleString()}</span>
    </button>
  );
}
