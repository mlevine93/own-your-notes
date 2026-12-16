import { useLayoutEffect, useRef, useState } from 'react';
import { parseDay, splitRange, ymd, type Column, type View } from '../../../shared/dbcore';
import { useRowLimit, firstRows, MoreRows } from '../MoreRows';
import { open, type Row, type ViewProps } from '../shared';
import './views.css';

/* ---------- timeline ---------- */

export type Scale = NonNullable<View['scale']>;
export const SCALES: { v: Scale; label: string }[] = [
  { v: 'day', label: 'Day' },
  { v: 'week', label: 'Week' },
  { v: 'month', label: 'Month' },
];
/** Pixels per day at each zoom. */
export const DAY_PX: Record<Scale, number> = { day: 40, week: 16, month: 4 };
const PAD_DAYS: Record<Scale, number> = { day: 7, week: 21, month: 62 };
const MS_DAY = 86400000;

const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
/** Whole days from a to b (local calendar days, safe across DST). */
export const daysBetween = (a: Date, b: Date) => Math.round((midnight(b).getTime() - midnight(a).getTime()) / MS_DAY);
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/** Move one stored date ("2026-03-04" or "2026-03-04T09:30") by n days, keeping its time. */
export function shiftDate(s: string, n: number): string {
  const d = parseDay(s);
  if (!d) return s;
  const t = s.includes('T') ? s.slice(s.indexOf('T')) : '';
  return ymd(addDays(d, n)) + t;
}

export type Span = { start: string; end: string };

/** Start and end of a row on the timeline, or null when it has no start date. */
export function rowSpan(props: Record<string, any>, dateCol: string, endCol?: string): Span | null {
  const r = splitRange(props[dateCol]);
  if (!r) return null;
  let end = r.end ?? r.start;
  if (endCol) {
    const e = splitRange(props[endCol]);
    if (e) end = e.end ?? e.start;
  }
  // An end before the start is shown as a one-day bar.
  if (daysBetween(parseDay(r.start)!, parseDay(end)!) < 0) end = r.start;
  return { start: r.start, end };
}

/**
 * The props to save after a bar is moved by `move` days and its end by `grow` more days.
 * Without an end column the date field holds "start/end"; with one, the end goes there.
 */
export function spanPatch(props: Record<string, any>, dateCol: string, endCol: string | undefined, move: number, grow: number): Record<string, string> | null {
  const span = rowSpan(props, dateCol, endCol);
  if (!span) return null;
  const start = shiftDate(span.start, move);
  let end = shiftDate(span.end, move + grow);
  if (parseDay(end)! < parseDay(start)!) end = start;
  const cur = splitRange(props[dateCol])!;
  if (endCol) {
    const out: Record<string, string> = {};
    // a range in the start field moves with the bar
    out[dateCol] = cur.end ? `${start}/${shiftDate(cur.end, move)}` : start;
    const hadEnd = !!splitRange(props[endCol]);
    if (hadEnd || grow !== 0) out[endCol] = end;
    return out;
  }
  return { [dateCol]: end === start ? start : `${start}/${end}` };
}

type Drag = { id: string; mode: 'move' | 'end'; x0: number; dx: number; pointer: number; moved: boolean };

export function TimelineView({ view, schema, rows, saveRow, addRow, patchView, onSettings, fresh }: ViewProps) {
  const [limit, more] = useRowLimit(view.id);
  const drawn = firstRows(rows, limit, fresh);
  const col = schema.find((c) => c.id === view.dateCol && c.type === 'date');
  const endCol = schema.find((c) => c.id === view.endCol && c.type === 'date' && c.id !== view.dateCol);
  const scale: Scale = view.scale ?? 'week';
  const dayW = DAY_PX[scale];
  const box = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLDivElement>(null);
  const [drag, setDragState] = useState<Drag | null>(null);
  // A quick tap sends pointerdown and pointerup before React re-renders, so handlers read the ref.
  const dragRef = useRef<Drag | null>(null);
  const justDragged = useRef(false);
  const setDrag = (d: Drag | null) => {
    dragRef.current = d;
    setDragState(d);
  };
  const [edit, setEdit] = useState<Row | null>(null);
  const today = midnight(new Date());

  const spans = col ? drawn.map((r) => ({ r, s: rowSpan(r.props, col.id, endCol?.id) })) : [];
  const dated = spans.filter((x) => x.s) as { r: Row; s: Span }[];
  const undated = spans.filter((x) => !x.s).map((x) => x.r);

  // The visible range: every bar and today, with some room on both sides.
  let lo = today, hi = today;
  for (const { s } of dated) {
    const a = parseDay(s.start)!, b = parseDay(s.end)!;
    if (a < lo) lo = midnight(a);
    if (b > hi) hi = midnight(b);
  }
  let from = addDays(lo, -PAD_DAYS[scale]);
  if (scale === 'week') from = addDays(from, -((from.getDay() + 6) % 7));
  if (scale === 'month') from = new Date(from.getFullYear(), from.getMonth(), 1);
  const days = Math.max(daysBetween(from, addDays(hi, PAD_DAYS[scale])), Math.ceil(1200 / dayW));
  const width = days * dayW;
  const xOf = (s: string) => daysBetween(from, parseDay(s)!) * dayW;

  const scrollToToday = (smooth: boolean) => {
    const el = box.current;
    if (!el) return;
    const nameW = nameRef.current?.offsetWidth ?? 0;
    // the sticky name column covers the left of the box, so center today in what is left of it
    const left = daysBetween(from, today) * dayW + dayW / 2 - (el.clientWidth - nameW) / 2;
    el.scrollTo({ left: Math.max(0, left), behavior: smooth ? 'smooth' : 'auto' });
  };
  // Start at today, and again whenever the zoom changes.
  useLayoutEffect(() => {
    scrollToToday(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scale, !!col]);

  if (!col) {
    return (
      <div className="empty-view">
        <p>A timeline draws each row as a bar from its start date to its end date.</p>
        <button className="btn-secondary" onClick={onSettings}>Choose a date field</button>
      </div>
    );
  }

  const ticks: { x: number; label: string; sub?: string; w: number; wkend?: boolean }[] = [];
  for (let i = 0; i < days; i++) {
    const d = addDays(from, i);
    if (scale === 'day') {
      ticks.push({ x: i * dayW, w: dayW, label: String(d.getDate()), sub: d.getDate() === 1 || i === 0 ? d.toLocaleDateString(undefined, { month: 'short' }) : undefined, wkend: d.getDay() === 0 || d.getDay() === 6 });
    } else if (scale === 'week' && d.getDay() === 1) {
      ticks.push({ x: i * dayW, w: 7 * dayW, label: d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) });
    } else if (scale === 'month' && d.getDate() === 1) {
      const n = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      ticks.push({ x: i * dayW, w: n * dayW, label: d.toLocaleDateString(undefined, { month: 'short' }), sub: d.getMonth() === 0 || i === 0 ? String(d.getFullYear()) : undefined });
    }
  }

  const deltaDays = (dx: number) => Math.round(dx / dayW);
  const finish = (d: Drag) => {
    const row = rows.find((r) => r.id === d.id);
    if (!row) return;
    if (!d.moved) return; // a click or tap: onClick opens the dates dialog
    justDragged.current = true;
    const n = deltaDays(d.dx);
    if (!n) return;
    const patch = d.mode === 'move' ? spanPatch(row.props, col.id, endCol?.id, n, 0) : spanPatch(row.props, col.id, endCol?.id, 0, n);
    if (patch) saveRow(row.id, { props: patch });
  };
  const down = (e: React.PointerEvent, id: string, mode: Drag['mode']) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    justDragged.current = false;
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    setDrag({ id, mode, x0: e.clientX, dx: 0, pointer: e.pointerId, moved: false });
  };
  const move = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag || e.pointerId !== drag.pointer) return;
    const dx = e.clientX - drag.x0;
    setDrag({ ...drag, dx, moved: drag.moved || Math.abs(dx) > 4 });
  };
  const up = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag || e.pointerId !== drag.pointer) return;
    e.stopPropagation();
    const d = { ...drag, dx: e.clientX - drag.x0 };
    setDrag(null);
    finish(d);
  };

  return (
    <div className="tl" aria-label={`Timeline by ${col.name}`}>
      <div className="vw-head">
        <div className="seg" role="group" aria-label="Zoom">
          {SCALES.map((s) => (
            <button key={s.v} aria-pressed={scale === s.v} onClick={() => patchView({ scale: s.v })}>{s.label}</button>
          ))}
        </div>
        <button className="btn-quiet" onClick={() => scrollToToday(true)}>Today</button>
        <button className="btn-quiet" onClick={() => void addRow({ [col.id]: ymd(today) })}>+ New</button>
      </div>
      <div className="tl-scroll" ref={box}>
        <div className="tl-inner" style={{ width: 'max-content' }}>
          <div className="tl-row tl-axis">
            <div className="tl-name" ref={nameRef}>{col.name}{endCol ? ` → ${endCol.name}` : ''}</div>
            <div className="tl-track" style={{ width }} data-day-width={dayW} data-from={ymd(from)}>
              {ticks.map((t) => (
                <div key={t.x} className={t.wkend ? 'tl-tick wkend' : 'tl-tick'} style={{ left: t.x, width: t.w }}>
                  {t.sub ? <b>{t.sub}</b> : <b>&nbsp;</b>}
                  {t.label}
                </div>
              ))}
              <div className="tl-today" style={{ left: daysBetween(from, today) * dayW + dayW / 2 - 1 }} title="Today" />
            </div>
          </div>
          {dated.map(({ r, s }) => {
            const dragging = drag?.id === r.id && drag.moved;
            const n = dragging ? deltaDays(drag!.dx) : 0;
            const left = xOf(s.start) + (dragging && drag!.mode === 'move' ? n * dayW : 0);
            const len = daysBetween(parseDay(s.start)!, parseDay(s.end)!) + 1 + (dragging && drag!.mode === 'end' ? n : 0);
            const name = r.title || 'Untitled';
            const range = s.end === s.start ? s.start : `${s.start} to ${s.end}`;
            return (
              <div key={r.id} className="tl-row">
                <div className="tl-name"><a href={`/p/${r.id}`} onClick={(e) => open(e, r.id)}>{r.icon ? `${r.icon} ` : ''}{name}</a></div>
                <div className="tl-track" style={{ width }}>
                  <div className="tl-today" style={{ left: daysBetween(from, today) * dayW + dayW / 2 - 1 }} />
                  <div
                    className={dragging ? 'tl-bar dragging' : 'tl-bar'}
                    data-row={r.id}
                    role="button"
                    tabIndex={0}
                    aria-label={`${name}, ${range}. Change dates`}
                    title={`${name}: ${range}`}
                    style={{ left, width: Math.max(1, len) * dayW }}
                    onPointerDown={(e) => down(e, r.id, 'move')}
                    onPointerMove={move}
                    onPointerUp={up}
                    onPointerCancel={() => setDrag(null)}
                    onClick={() => {
                      if (justDragged.current) justDragged.current = false;
                      else setEdit(r);
                    }}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setEdit(r); } }}
                  >
                    {name}
                    <span
                      className="tl-handle"
                      aria-hidden="true"
                      data-handle="end"
                      onPointerDown={(e) => down(e, r.id, 'end')}
                      onPointerMove={move}
                      onPointerUp={up}
                      onPointerCancel={() => setDrag(null)}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <MoreRows shown={drawn.length} total={rows.length} onMore={more} />
      {undated.length > 0 && (
        <div className="tl-nodate" aria-label="No date">
          <h4>No date <span className="muted small">{undated.length}</span></h4>
          <ul>
            {undated.map((r) => (
              <li key={r.id}>
                <a href={`/p/${r.id}`} onClick={(e) => open(e, r.id)}>{r.title || 'Untitled'}</a>
                <button className="btn-quiet" aria-label={`Set ${r.title || 'Untitled'} to today`} onClick={() => saveRow(r.id, { props: { [col.id]: ymd(today) } })}>Set to today</button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {edit && <DatesDialog row={edit} col={col} endCol={endCol} onClose={() => setEdit(null)} onSave={(p) => { saveRow(edit.id, { props: p }); setEdit(null); }} />}
    </div>
  );
}

/** The phone-friendly way to change a bar: tap it, pick the dates. */
function DatesDialog({ row, col, endCol, onClose, onSave }: { row: Row; col: Column; endCol?: Column; onClose: () => void; onSave: (p: Record<string, string | null>) => void }) {
  const span = rowSpan(row.props, col.id, endCol?.id);
  const [start, setStart] = useState(span?.start.slice(0, 10) ?? '');
  const [end, setEnd] = useState(span?.end.slice(0, 10) ?? '');
  const [err, setErr] = useState('');
  const name = row.title || 'Untitled';
  // Keep a stored time when the day itself did not change.
  const keep = (orig: string | undefined, day: string) => (orig && orig.slice(0, 10) === day ? orig : day);
  return (
    <div className="modal-back" onClick={onClose}>
      <form
        className="modal"
        role="dialog"
        aria-label={`Dates for ${name}`}
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (!start) return setErr('Pick a start date.');
          if (end && end < start) return setErr('The end date is before the start date.');
          const s = keep(span?.start, start);
          const en = end ? keep(span?.end, end) : '';
          if (endCol) onSave({ [col.id]: s, [endCol.id]: en && en !== s ? en : null });
          else onSave({ [col.id]: en && en.slice(0, 10) !== s.slice(0, 10) ? `${s}/${en}` : s });
        }}
      >
        <h3>{name}</h3>
        <div className="tl-dates">
          <label className="lbl">Start<input className="field" type="date" value={start} onChange={(e) => setStart(e.target.value)} /></label>
          <label className="lbl">End<input className="field" type="date" value={end} min={start || undefined} onChange={(e) => setEnd(e.target.value)} /></label>
        </div>
        {err && <p className="bad" role="alert">{err}</p>}
        <div className="row-btns">
          <button type="submit" className="btn-primary">Save</button>
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <a href={`/p/${row.id}`} onClick={(e) => open(e, row.id)}>Open page</a>
        </div>
      </form>
    </div>
  );
}
