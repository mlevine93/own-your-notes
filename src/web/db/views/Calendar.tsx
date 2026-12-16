import { useState } from 'react';
import type { Column, View } from '../../../shared/dbcore';
import { open, type Row, type ViewProps } from '../shared';

/* ---------- calendar ---------- */

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function CalendarView({ view, schema, rows, saveRow, addRow, onSettings, comp }: ViewProps) {
  const col = schema.find((c) => c.id === view.dateCol && c.type === 'date');
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [over, setOver] = useState<string | null>(null);
  // Phones can't drag: tapping an entry opens this instead, to move it or open its page.
  const [moving, setMoving] = useState<{ row: Row; day: string } | null>(null);
  if (!col) {
    return (
      <div className="empty-view">
        <p>A calendar places rows on the day in a Date field.</p>
        <button className="btn-secondary" onClick={onSettings}>Choose a date field</button>
      </div>
    );
  }
  const start = new Date(month.getFullYear(), month.getMonth(), 1 - month.getDay());
  const days = Array.from({ length: 42 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  const today = ymd(new Date());
  const byDay = new Map<string, Row[]>();
  let undated = 0;
  for (const r of rows) {
    const v = r.props[col.id];
    const m = typeof v === 'string' ? /^(\d{4}-\d{2}-\d{2})/.exec(v) : null;
    if (!m) { undated++; continue; }
    byDay.set(m[1], [...(byDay.get(m[1]) ?? []), r]);
  }
  const setDay = (rowId: string, day: string) => {
    const cur = rows.find((r) => r.id === rowId)?.props[col.id];
    const time = typeof cur === 'string' && cur.includes('T') ? cur.slice(10) : '';
    saveRow(rowId, { props: { [col.id]: day + time } });
  };
  const label = month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

  return (
    <div className="cal" aria-label={`Calendar by ${col.name}`}>
      <div className="cal-head">
        <strong>{label}</strong>
        <div className="row-btns">
          <button className="btn-quiet" aria-label="Previous month" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>←</button>
          <button className="btn-quiet" onClick={() => { const d = new Date(); setMonth(new Date(d.getFullYear(), d.getMonth(), 1)); }}>Today</button>
          <button className="btn-quiet" aria-label="Next month" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>→</button>
        </div>
        {undated > 0 && <span className="muted small">{undated} row{undated === 1 ? '' : 's'} without a date (see Table view)</span>}
      </div>
      <div className="cal-grid">
        {DOW.map((d) => <div key={d} className="cal-dow">{d}</div>)}
        {days.map((d) => {
          const key = ymd(d);
          const items = byDay.get(key) ?? [];
          const cls = ['cal-day', d.getMonth() !== month.getMonth() ? 'out' : '', key === today ? 'today' : '', over === key ? 'over' : ''].filter(Boolean).join(' ');
          return (
            <div
              key={key}
              className={cls}
              data-day={key}
              onDragOver={(e) => { e.preventDefault(); setOver(key); }}
              onDragLeave={() => setOver((o) => (o === key ? null : o))}
              onDrop={(e) => {
                e.preventDefault();
                setOver(null);
                const rowId = e.dataTransfer.getData('text/x-oyn-row');
                if (rowId) setDay(rowId, key);
              }}
            >
              <div className="cal-num">
                <span>{d.getDate()}</span>
                <button className="add-day" aria-label={`New row on ${key}`} onClick={() => void addRow({ [col.id]: key })}>+</button>
              </div>
              {items.map((r) => (
                <a
                  key={r.id}
                  className="cal-item"
                  href={`/p/${r.id}`}
                  draggable
                  onDragStart={(e) => { e.dataTransfer.setData('text/x-oyn-row', r.id); e.dataTransfer.effectAllowed = 'move'; }}
                  onClick={(e) => {
                    if (window.matchMedia('(hover: none)').matches) {
                      // The page's own link handler would open the row, so stop the click here.
                      e.preventDefault();
                      e.stopPropagation();
                      setMoving({ row: r, day: key });
                    } else open(e, r.id);
                  }}
                >
                  {r.title || 'Untitled'}
                </a>
              ))}
            </div>
          );
        })}
      </div>
      {moving && (
        <div className="modal-back" onClick={() => setMoving(null)}>
          <form
            className="modal"
            role="dialog"
            aria-label={`Move ${moving.row.title || 'Untitled'}`}
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              if (/^\d{4}-\d{2}-\d{2}$/.test(moving.day)) setDay(moving.row.id, moving.day);
              setMoving(null);
            }}
          >
            <h3>{moving.row.title || 'Untitled'}</h3>
            <label className="lbl">{col.name}
              <input className="field" type="date" required value={moving.day} onChange={(e) => setMoving({ ...moving, day: e.target.value })} />
            </label>
            <div className="row-btns">
              <a className="btn-secondary" href={`/p/${moving.row.id}`} onClick={(e) => { setMoving(null); open(e, moving.row.id); }}>Open page</a>
              <button type="button" className="btn-quiet" onClick={() => setMoving(null)}>Cancel</button>
              <button type="submit" className="btn-primary">Move</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

