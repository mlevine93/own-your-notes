import { flushSync } from 'react-dom';
import { usePeople, useMe } from './people';
// Database cells (one editor per property type) and the column editor.
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Computer, cellText, kindOf, ROLLUP_FNS, STATUS_DEFAULT, STATUS_GROUP_LABEL, splitRange, dateText, optionRenames, isUserRef, USER_PREFIX,
  isReadOnly as readOnlyCol, buttonPatch, BUTTON_TARGETS, BUTTON_ME, BUTTON_NOW, isPlace, placeLink, verificationText, verificationState, isVerification,
  type Column, type ButtonAction, type PropValue, type DbInfo, type FileRef, type NumberFormat, type RollupFn, type StatusGroup,
} from '../../shared/dbcore';
import { parseFormula, FUNCTION_NAMES } from '../../shared/formula';
import { api, type TreeItem } from '../api';
import { open } from './shared';
import { navigate } from '../router';
import { FILLABLE } from '../AiScreens';
import './cells.css';

export const TYPES: { v: Column['type']; label: string }[] = [
  { v: 'text', label: 'Text' },
  { v: 'number', label: 'Number' },
  { v: 'checkbox', label: 'Checkbox' },
  { v: 'date', label: 'Date' },
  { v: 'select', label: 'Select' },
  { v: 'multi_select', label: 'Multi-select' },
  { v: 'status', label: 'Status' },
  { v: 'person', label: 'Person' },
  { v: 'files', label: 'Files & media' },
  { v: 'url', label: 'Link' },
  { v: 'email', label: 'Email' },
  { v: 'phone', label: 'Phone' },
  { v: 'relation', label: 'Relation (link rows of a database)' },
  { v: 'rollup', label: 'Rollup' },
  { v: 'formula', label: 'Formula' },
  { v: 'created_time', label: 'Created time' },
  { v: 'edited_time', label: 'Last edited time' },
  { v: 'created_by', label: 'Created by' },
  { v: 'edited_by', label: 'Last edited by' },
  { v: 'unique_id', label: 'ID (numbered automatically)' },
  { v: 'button', label: 'Button' },
  { v: 'verification', label: 'Verification' },
  { v: 'place', label: 'Place (address)' },
];

export const NUMBER_FORMATS: { v: NumberFormat; label: string }[] = [
  { v: 'number', label: 'Plain number' },
  { v: 'comma', label: 'Number with commas' },
  { v: 'percent', label: 'Percent' },
  { v: 'dollar', label: 'Dollar' },
  { v: 'euro', label: 'Euro' },
  { v: 'pound', label: 'Pound' },
  { v: 'yen', label: 'Yen' },
];

export const isReadOnly = readOnlyCol;

/** Options and groups of a status column (columns saved before groups existed use the defaults). */
export function statusSetup(col: Column): { options: string[]; groups: Record<string, StatusGroup> } {
  const options = col.options?.length ? col.options : STATUS_DEFAULT.options;
  return { options, groups: { ...STATUS_DEFAULT.groups, ...(col.groups ?? {}) } };
}
const groupOf = (col: Column, v: string): StatusGroup => statusSetup(col).groups[v] ?? 'todo';

/* ---------- cells ---------- */

export function CellInput({ value, onCommit, placeholder, type = 'text', list, label, autoFocus, onDone }: {
  value: string; onCommit: (v: string) => void; placeholder?: string; type?: string; list?: string; label?: string; autoFocus?: boolean; onDone?: () => void;
}) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <input
      className="cell"
      type={type}
      list={list}
      value={v}
      placeholder={placeholder}
      aria-label={label}
      autoFocus={autoFocus}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => {
        if (v !== value) onCommit(v);
        onDone?.();
      }}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  );
}

export type CellProps = {
  col: Column;
  value: any;
  onCommit: (v: any) => void;
  tree: TreeItem[];
  onAddOption: (colId: string, opt: string) => void;
  /** every value of this column in the database (person suggestions) */
  allValues?: unknown[];
  /** the row, so uploaded files are filed under it */
  rowId?: string;
  /** turns linked row ids in rollups into titles */
  comp?: Computer;
  /** button: set these values on the row */
  onSetProps?: (props: Record<string, PropValue>) => void;
  /** button: rows were added; show them */
  onRefresh?: () => void;
};

export function Cell(p: CellProps) {
  const { col, value, onCommit, tree, onAddOption } = p;
  switch (col.type) {
    case 'checkbox':
      return <input type="checkbox" className="check" checked={!!value} onChange={(e) => onCommit(e.target.checked)} aria-label={col.name} />;
    case 'number':
      return <NumberCell col={col} value={value} onCommit={onCommit} />;
    case 'date':
      return <DateCell col={col} value={value} onCommit={onCommit} />;
    case 'select':
      return <SelectCell col={col} value={value} onCommit={onCommit} />;
    case 'multi_select':
      return <MultiCell col={col} value={value} onCommit={onCommit} onAddOption={onAddOption} />;
    case 'status':
      return <StatusCell col={col} value={value} onCommit={onCommit} />;
    case 'person':
      return <PersonCell col={col} value={value} onCommit={onCommit} allValues={p.allValues} />;
    case 'files':
      return <FilesCell col={col} value={value} onCommit={onCommit} rowId={p.rowId} />;
    case 'relation':
      return <RelationCell col={col} value={value} onCommit={onCommit} tree={tree} />;
    case 'url':
      return (
        <div className="title-cell">
          <CellInput type="url" value={value ?? ''} onCommit={(v) => onCommit(v || null)} label={col.name} />
          {value && /^https?:\/\//.test(value) && <a className="open" href={value} target="_blank" rel="noreferrer noopener">Visit</a>}
        </div>
      );
    case 'email':
      return (
        <div className="title-cell">
          <CellInput type="email" value={value ?? ''} onCommit={(v) => onCommit(v.trim() || null)} label={col.name} />
          {typeof value === 'string' && value.includes('@') && <a className="open" href={`mailto:${value}`}>Email</a>}
        </div>
      );
    case 'phone':
      return (
        <div className="title-cell">
          <CellInput type="tel" value={value ?? ''} onCommit={(v) => onCommit(v.trim() || null)} label={col.name} />
          {typeof value === 'string' && /\d/.test(value) && <a className="open" href={`tel:${value.replace(/[^\d+]/g, '')}`}>Call</a>}
        </div>
      );
    case 'formula':
    case 'rollup':
    case 'created_time':
    case 'edited_time':
    case 'created_by':
    case 'edited_by':
    case 'unique_id':
      return <ReadOnlyCell col={col} value={value} comp={p.comp} />;
    case 'verification':
      return <VerificationCell col={col} value={value} onCommit={onCommit} />;
    case 'place':
      return (
        <div className="title-cell">
          <CellInput value={isPlace(value) ? value.address : typeof value === 'string' ? value : ''} label={col.name} onCommit={(v) => {
            const address = v.trim();
            if (!address) return onCommit(null);
            // Same address: keep where it is on the map.
            onCommit(isPlace(value) && value.address === address ? value : { address });
          }} />
          {isPlace(value) && value.address && <a className="open" href={placeLink(value)} target="_blank" rel="noreferrer noopener">Map</a>}
        </div>
      );
    case 'button':
      return <ButtonCell col={col} rowId={p.rowId} comp={p.comp} onSetProps={p.onSetProps} onRefresh={p.onRefresh} />;
    default:
      return <CellInput value={Array.isArray(value) ? value.join(', ') : value ?? ''} onCommit={(v) => onCommit(v || null)} />;
  }
}

/** Formula, rollup and time values: computed, so shown but not edited. */
export function ReadOnlyCell({ col, value, comp }: { col: Column; value: unknown; comp?: Computer }) {
  const people = usePeople();
  const shown = col.type === 'created_by' || col.type === 'edited_by' ? (comp ? comp.display(col, value) : asList(value).map((x) => (isUserRef(x) ? people.find((p) => USER_PREFIX + p.id === x)?.name ?? 'Removed person' : x))) : value;
  const v = Array.isArray(shown) && comp ? shown.map((x) => (typeof x === 'string' && comp.row(x) ? comp.row(x)!.title || 'Untitled' : x)) : shown;
  const text = cellText(col, v);
  return (
    <span className="cell ro" title={col.type === 'unique_id' ? `${col.name} is numbered automatically` : `${col.name} is filled in automatically`} data-col={col.name}>
      {text || <span className="muted">Empty</span>}
    </span>
  );
}

const pad2 = (n: number) => String(n).padStart(2, '0');
const dayOf = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const VERIFY_FOR: { label: string; days: number | null }[] = [
  { label: 'No end date', days: null },
  { label: '1 week', days: 7 },
  { label: '1 month', days: 30 },
  { label: '3 months', days: 90 },
  { label: '1 year', days: 365 },
];

/** Verification: who checked this row is right, and until when (Notion's wiki "Verified"). */
function VerificationCell({ col, value, onCommit }: { col: Column; value: any; onCommit: (v: any) => void }) {
  const [open, setOpen] = useState(false);
  const [days, setDays] = useState<number | null>(null);
  const me = useMe();
  const people = usePeople();
  const nameOf = (x: string) => (isUserRef(x) ? people.find((p) => USER_PREFIX + p.id === x)?.name ?? 'Removed person' : x);
  const state = verificationState(value, new Date());
  const text = isVerification(value) ? verificationText(value, nameOf, new Date()) : '';
  const verify = () => {
    const now = new Date();
    const until = days === null ? null : dayOf(new Date(now.getTime() + days * 86400_000));
    onCommit({ by: me ? USER_PREFIX + me : null, at: `${dayOf(now)}T${pad2(now.getHours())}:${pad2(now.getMinutes())}`, until });
    setOpen(false);
  };
  return (
    <>
      <button type="button" className={`rel-cell verify ${state === 'Verified' ? 'is-verified' : state === 'Expired' ? 'is-expired' : ''}`} onClick={() => setOpen(true)} aria-label={`${col.name}: ${text || 'not verified'}`}>
        {state ? <span className={`pill ${state === 'Verified' ? 'status-done' : 'status-todo'}`}>{state === 'Verified' ? '✓ ' : ''}{text}</span> : <span className="muted">Verify</span>}
      </button>
      {open && (
        <div className="modal-back" onClick={() => setOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={col.name}>
            <h3>{col.name}</h3>
            {text && <p className="small">{text}</p>}
            <label className="lbl">{state ? 'Verify again for' : 'Verify for'}
              <select className="field" aria-label="Verify for" value={days === null ? '' : String(days)} onChange={(e) => setDays(e.target.value ? Number(e.target.value) : null)}>
                {VERIFY_FOR.map((o) => <option key={o.label} value={o.days === null ? '' : String(o.days)}>{o.label}</option>)}
              </select>
            </label>
            <div className="row-btns">
              <button type="button" className="btn-primary" onClick={verify}>{state ? 'Verify again' : 'Verify'}</button>
              {state && <button type="button" className="btn-quiet danger" onClick={() => { onCommit(null); setOpen(false); }}>Remove verification</button>}
              <button type="button" className="btn-secondary" onClick={() => setOpen(false)}>Cancel</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/** A button: one click sets the values it was set up with (each click is a version in the row's History). */
function ButtonCell({ col, rowId, comp, onSetProps, onRefresh }: { col: Column; rowId?: string; comp?: Computer; onSetProps?: (props: Record<string, PropValue>) => void; onRefresh?: () => void }) {
  const me = useMe();
  const db = rowId ? comp?.dbOf(rowId) : undefined;
  const schema = db?.schema ?? [];
  const actions = col.button?.actions ?? [];
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const ready = !!onSetProps && !!rowId && actions.length > 0;
  const run = async () => {
    if (!rowId || !db) return;
    setAsking(false);
    setBusy(true);
    setProblem('');
    try {
      const patch = buttonPatch(col, schema, me);
      if (Object.keys(patch).length) onSetProps?.(patch);
      let added = false;
      let goTo: string | null = null;
      for (const [i, a] of actions.entries()) {
        if (!a.kind || a.kind === 'set') continue;
        if (a.kind === 'add_row') {
          await api.create({ parentId: a.db || db.id, title: a.title });
          added = true;
        } else if (a.kind === 'notify') await api.buttonNotify(rowId, col.id, i);
        else if (a.kind === 'open') goTo = a.url || `/p/${rowId}`;
      }
      if (added) onRefresh?.();
      if (goTo?.startsWith('/')) navigate(goTo);
      else if (goTo) window.open(goTo, '_blank', 'noopener,noreferrer');
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button
        type="button"
        className="btn-secondary db-button"
        disabled={!ready || busy}
        title={problem || (ready ? undefined : 'This button has nothing to do. Edit the column to choose what it does.')}
        onClick={() => (col.button?.confirm ? setAsking(true) : void run())}
      >
        {col.button?.label || col.name}
      </button>
      {problem && <span className="bad small" role="alert">{problem}</span>}
      {asking && (
        <div className="modal-back" onClick={() => setAsking(false)}>
          <div className="modal" role="alertdialog" aria-label={col.button?.label || col.name} onClick={(e) => e.stopPropagation()}>
            <p>{col.button?.confirm}</p>
            <div className="row-btns">
              <button type="button" className="btn-primary" autoFocus onClick={() => void run()}>Continue</button>
              <button type="button" className="btn-secondary" onClick={() => setAsking(false)}>Cancel</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/** A chosen option shows as a tag (as on board cards) until clicked; then it's a box with the options as suggestions. */
function SelectCell({ col, value, onCommit }: { col: Column; value: any; onCommit: (v: any) => void }) {
  const [editing, setEditing] = useState(false);
  const listId = `opts-${col.id}`;
  const text = typeof value === 'string' ? value : value == null ? '' : String(value);
  if (!text || editing) {
    return (
      <>
        <CellInput list={listId} value={text} onCommit={(v) => onCommit(v || null)} label={col.name} autoFocus={editing} onDone={() => setEditing(false)} />
        <datalist id={listId}>{(col.options ?? []).map((o) => <option key={o} value={o} />)}</datalist>
      </>
    );
  }
  return (
    <button type="button" className="cell sel-show" onClick={() => setEditing(true)} onFocus={() => setEditing(true)} aria-label={`${col.name}: ${text}`}>
      <span className="pill">{text}</span>
    </button>
  );
}

/** Numbers show their format (e.g. $1,500.00) until clicked; plain numbers are always an input. */
function NumberCell({ col, value, onCommit }: { col: Column; value: any; onCommit: (v: any) => void }) {
  const [editing, setEditing] = useState(false);
  const commit = (v: string) => onCommit(v === '' ? null : Number(v));
  const raw = value === null || value === undefined ? '' : String(value);
  if (!col.format || col.format === 'number' || editing) {
    return <CellInput type="number" value={raw} onCommit={commit} label={col.name} autoFocus={editing} onDone={() => setEditing(false)} />;
  }
  const n = typeof value === 'number' ? value : raw === '' ? NaN : Number(raw);
  return (
    <button type="button" className="cell num-show" onClick={() => setEditing(true)} onFocus={() => setEditing(true)} aria-label={`${col.name}: ${Number.isFinite(n) ? cellText(col, n) : 'empty'}`}>
      {Number.isFinite(n) ? cellText(col, n) : ''}
    </button>
  );
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A day, a day and time, or a range ("start/end"), picked in a small dialog. */
function DateCell({ col, value, onCommit }: { col: Column; value: any; onCommit: (v: any) => void }) {
  const s = typeof value === 'string' ? value : '';
  const range = splitRange(s);
  const [openPick, setOpenPick] = useState(false);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [hasEnd, setHasEnd] = useState(false);
  const [time, setTime] = useState(false);
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const show = (e: React.MouseEvent<HTMLButtonElement>) => {
    // Wide screens: open right under the cell, like Notion. Phones: centered, where thumbs reach.
    const r = e.currentTarget.getBoundingClientRect();
    const wide = window.innerWidth > 820;
    setAt(wide ? { top: Math.max(8, Math.min(r.bottom + 6, window.innerHeight - 380)), left: Math.max(8, Math.min(r.left, window.innerWidth - 340)) } : null);
    setStart(range?.start ?? '');
    setEnd(range?.end ?? '');
    setHasEnd(!!range?.end);
    setTime(!!range?.start.includes('T'));
    setOpenPick(true);
  };
  const withTime = (d: string, on: boolean) => (!d ? d : on ? (DAY.test(d) ? `${d}T00:00` : d) : d.slice(0, 10));
  const finish = () => {
    setOpenPick(false);
    const a = withTime(start, time);
    const b = withTime(end || start, time);
    // Text that is not a date (old imports) is only replaced when a date is picked, or by Clear.
    if (!a && s && !range) return;
    const next = !a ? null : hasEnd && b ? `${a}/${b}` : a;
    if ((next ?? '') !== s) onCommit(next);
  };
  /** One tap: today or tomorrow, then close. Keeps the time if this date has one. */
  const pickDay = (plus: number) => {
    const d = new Date();
    d.setDate(d.getDate() + plus);
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    setOpenPick(false);
    const next = time ? `${day}T${(range?.start.slice(11, 16) || '00:00')}` : day;
    if (next !== s) onCommit(next);
  };
  const text = range ? dateText(s) : s;
  return (
    <>
      <button type="button" className="rel-cell" onClick={show} aria-label={`${col.name}: ${text || 'empty'}`}>
        {text || <span className="muted">Empty</span>}
      </button>
      {openPick && (
        <div className={at ? 'modal-back pop-back' : 'modal-back'} onClick={finish} onKeyDown={(e) => e.key === 'Escape' && finish()}>
          <div className={at ? 'modal date-pick pop' : 'modal date-pick'} style={at ?? undefined} onClick={(e) => e.stopPropagation()} role="dialog" aria-label={col.name}>
            <h3>{col.name}</h3>
            {!hasEnd && (
              <div className="date-quick">
                <button type="button" className="btn-secondary btn-small" onClick={() => pickDay(0)}>Today</button>
                <button type="button" className="btn-secondary btn-small" onClick={() => pickDay(1)}>Tomorrow</button>
              </div>
            )}
            <label className="lbl">{hasEnd ? 'Start' : 'Date'}
              <input className="field" type={time ? 'datetime-local' : 'date'} value={withTime(start, time)} onChange={(e) => setStart(e.target.value)} />
            </label>
            {hasEnd && (
              <label className="lbl">End
                <input className="field" type={time ? 'datetime-local' : 'date'} value={withTime(end, time)} onChange={(e) => setEnd(e.target.value)} />
              </label>
            )}
            <label className="inline-lbl"><input type="checkbox" checked={hasEnd} onChange={(e) => { setHasEnd(e.target.checked); if (e.target.checked && !end) setEnd(start); }} /> End date</label>
            <label className="inline-lbl"><input type="checkbox" checked={time} onChange={(e) => setTime(e.target.checked)} /> Include time</label>
            <div className="row-btns">
              <button type="button" className="btn-primary" onClick={finish}>Done</button>
              <button type="button" className="btn-quiet" onClick={() => { setOpenPick(false); if (s) onCommit(null); }}>Clear</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/** Old imports stored multi-select as "a, b" text; read both shapes. */
export function asList(v: any): string[] {
  if (Array.isArray(v)) return v.map((x) => (x && typeof x === 'object' && 'name' in x ? String(x.name) : String(x)));
  if (typeof v === 'string' && v.trim()) return v.split(',').map((s) => s.trim()).filter(Boolean);
  return [];
}

function MultiCell({ col, value, onCommit, onAddOption }: { col: Column; value: any; onCommit: (v: any) => void; onAddOption: (colId: string, opt: string) => void }) {
  const [openPick, setOpenPick] = useState(false);
  const [q, setQ] = useState('');
  const cur = asList(value);
  const opts = [...new Set([...(col.options ?? []), ...cur])];
  const toggle = (o: string) => {
    const next = cur.includes(o) ? cur.filter((x) => x !== o) : [...cur, o];
    onCommit(next.length ? next : null);
  };
  return (
    <>
      <button className="rel-cell" onClick={() => setOpenPick(true)} aria-label={`${col.name}: ${cur.join(', ') || 'empty'}`}>
        {cur.length ? cur.map((o) => <span key={o} className="pill">{o}</span>) : <span className="muted">Empty</span>}
      </button>
      {openPick && (
        <div className="modal-back" onClick={() => setOpenPick(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={col.name}>
            <h3>{col.name}</h3>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const o = q.trim();
                if (!o) return;
                if (!opts.includes(o)) onAddOption(col.id, o);
                if (!cur.includes(o)) onCommit([...cur, o]);
                setQ('');
              }}
            >
              <input className="field slim" autoFocus placeholder="Find or add an option" value={q} onChange={(e) => setQ(e.target.value)} />
            </form>
            <div className="pick-list">
              {opts.filter((o) => o.toLowerCase().includes(q.toLowerCase())).map((o) => (
                <label key={o} className="inline-lbl"><input type="checkbox" checked={cur.includes(o)} onChange={() => toggle(o)} /> {o}</label>
              ))}
            </div>
            <div className="row-btns"><button className="btn-primary" onClick={() => setOpenPick(false)}>Done</button></div>
          </div>
        </div>
      )}
    </>
  );
}

/** Status: one option, shown as a pill coloured by its group (To-do, In progress, Complete). */
function StatusCell({ col, value, onCommit }: { col: Column; value: any; onCommit: (v: any) => void }) {
  const [openPick, setOpenPick] = useState(false);
  const cur = typeof value === 'string' ? value : '';
  const { options } = statusSetup(col);
  const pick = (o: string | null) => {
    setOpenPick(false);
    if ((o ?? '') !== cur) onCommit(o);
  };
  return (
    <>
      <button type="button" className="rel-cell" onClick={() => setOpenPick(true)} aria-label={`${col.name}: ${cur || 'empty'}`}>
        {cur ? <span className={`pill status-${groupOf(col, cur)}`}>{cur}</span> : <span className="muted">Empty</span>}
      </button>
      {openPick && (
        <div className="modal-back" onClick={() => setOpenPick(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={col.name}>
            <h3>{col.name}</h3>
            {(['todo', 'doing', 'done'] as StatusGroup[]).map((g) => {
              const inGroup = options.filter((o) => groupOf(col, o) === g);
              if (!inGroup.length) return null;
              return (
                <div key={g} className="status-group" role="group" aria-label={STATUS_GROUP_LABEL[g]}>
                  <div className="muted small">{STATUS_GROUP_LABEL[g]}</div>
                  {inGroup.map((o) => (
                    <button key={o} type="button" className={`status-opt${o === cur ? ' on' : ''}`} aria-pressed={o === cur} onClick={() => pick(o)}>
                      <span className={`pill status-${g}`}>{o}</span>
                    </button>
                  ))}
                </div>
              );
            })}
            <div className="row-btns">
              <button type="button" className="btn-secondary" onClick={() => setOpenPick(false)}>Close</button>
              {cur && <button type="button" className="btn-quiet" onClick={() => pick(null)}>Clear</button>}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/** People: a list of names, with suggestions from names already used in this column. */
function PersonCell({ col, value, onCommit, allValues = [] }: { col: Column; value: any; onCommit: (v: any) => void; allValues?: unknown[] }) {
  const [openPick, setOpenPick] = useState(false);
  const [q, setQ] = useState('');
  const people = usePeople();
  const cur = asList(value);
  const nameOf = (x: string) => (isUserRef(x) ? people.find((p) => USER_PREFIX + p.id === x)?.name ?? (people.length ? 'Removed person' : '…') : x);
  // Only needed while the picker is open; a big table has thousands of these cells.
  // The workspace's people first, then names typed in before (not accounts).
  const choices: { v: string; label: string; color?: string }[] = openPick
    ? [
        ...people.map((p) => ({ v: USER_PREFIX + p.id, label: p.name, color: p.color })),
        ...[...new Set([...allValues.flatMap((v) => asList(v)), ...cur])].filter((x) => !isUserRef(x)).sort((a, b) => a.localeCompare(b)).map((x) => ({ v: x, label: x })),
      ]
    : [];
  const toggle = (o: string) => {
    const next = cur.includes(o) ? cur.filter((x) => x !== o) : [...cur, o];
    onCommit(next.length ? next : null);
  };
  const names = cur.map(nameOf);
  return (
    <>
      <button type="button" className="rel-cell" onClick={() => setOpenPick(true)} aria-label={`${col.name}: ${names.join(', ') || 'empty'}`}>
        {cur.length ? cur.map((o, i) => {
          const p = isUserRef(o) ? people.find((x) => USER_PREFIX + x.id === o) : undefined;
          return (
            <span key={o} className="person-pill">
              <span className="avatar" aria-hidden="true" style={p?.color ? { background: p.color } : undefined}>{names[i].trim().charAt(0).toUpperCase()}</span>
              {names[i]}
            </span>
          );
        }) : <span className="muted">Empty</span>}
      </button>
      {openPick && (
        <div className="modal-back" onClick={() => setOpenPick(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={col.name}>
            <h3>{col.name}</h3>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const typed = q.trim();
                if (!typed) return;
                // A name that matches someone in the workspace links to their account.
                const match = people.filter((p) => p.name.toLowerCase() === typed.toLowerCase());
                const o = match.length === 1 ? USER_PREFIX + match[0].id : typed;
                if (!cur.includes(o)) onCommit([...cur, o]);
                setQ('');
              }}
            >
              <input className="field slim" autoFocus placeholder="Find or add a person" aria-label="Find or add a person" value={q} onChange={(e) => setQ(e.target.value)} />
            </form>
            <div className="pick-list">
              {choices.filter((o) => o.label.toLowerCase().includes(q.toLowerCase())).map((o) => (
                <label key={o.v} className="inline-lbl">
                  <input type="checkbox" checked={cur.includes(o.v)} onChange={() => toggle(o.v)} />{' '}
                  {isUserRef(o.v) && <span className="avatar small" aria-hidden="true" style={o.color ? { background: o.color } : undefined}>{o.label.charAt(0).toUpperCase()}</span>}
                  {o.label}
                  {!isUserRef(o.v) && <span className="muted small"> (name only)</span>}
                </label>
              ))}
              {!choices.length && <p className="muted small">Type a name and press Enter.</p>}
            </div>
            <div className="row-btns"><button type="button" className="btn-primary" onClick={() => setOpenPick(false)}>Done</button></div>
          </div>
        </div>
      )}
    </>
  );
}

function asFiles(v: unknown): FileRef[] {
  if (!Array.isArray(v)) return [];
  return v
    .map((f) => (typeof f === 'string' ? { name: f.split('/').pop() || f, url: f } : f && typeof f === 'object' && 'url' in f ? { name: String((f as FileRef).name || (f as FileRef).url), url: String((f as FileRef).url) } : null))
    .filter((f): f is FileRef => !!f);
}
const safeHref = (u: string) => (/^(https?:\/\/|\/files\/)/.test(u) ? u : undefined);

/** Files & media: uploaded files or https links, shown by name. */
function FilesCell({ col, value, onCommit, rowId }: { col: Column; value: any; onCommit: (v: any) => void; rowId?: string }) {
  const [openPick, setOpenPick] = useState(false);
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const cur = asFiles(value);
  // Several uploads can finish while the dialog is open; always add to the newest list.
  const latest = useRef(cur);
  latest.current = cur;
  const set = (next: FileRef[]) => {
    latest.current = next;
    onCommit(next.length ? next : null);
  };
  const upload = async (list: FileList | null) => {
    if (!list?.length) return;
    setBusy(true);
    setErr(null);
    try {
      const added: FileRef[] = [];
      for (const f of Array.from(list)) {
        const r = await api.upload(f, rowId);
        added.push({ name: f.name, url: r.url });
      }
      set([...latest.current, ...added]);
    } catch (e) {
      setErr(`Upload failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="rel-cell files-cell">
        {cur.map((f, i) => (
          <a key={i} className="file-link" href={safeHref(f.url)} target="_blank" rel="noreferrer noopener">{f.name}</a>
        ))}
        <button type="button" className="btn-quiet" onClick={() => setOpenPick(true)} aria-label={`Edit ${col.name}`}>{cur.length ? 'Edit' : '+ Add'}</button>
      </div>
      {openPick && (
        <div className="modal-back" onClick={() => setOpenPick(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={col.name}>
            <h3>{col.name}</h3>
            <ul className="file-list">
              {cur.map((f, i) => (
                <li key={i}>
                  <a href={safeHref(f.url)} target="_blank" rel="noreferrer noopener">{f.name}</a>
                  <button type="button" className="btn-quiet danger" aria-label={`Remove ${f.name}`} onClick={() => set(cur.filter((_, j) => j !== i))}>Remove</button>
                </li>
              ))}
              {!cur.length && <li className="muted small">No files yet.</li>}
            </ul>
            <label className="btn-secondary file-upload">
              {busy ? 'Uploading…' : 'Upload a file'}
              <input type="file" multiple aria-label="Upload a file" disabled={busy} onChange={(e) => { void upload(e.target.files); e.target.value = ''; }} />
            </label>
            <form
              className="file-linkform"
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                const u = link.trim();
                if (!/^https?:\/\/\S+$/.test(u)) {
                  setErr('Paste a link that starts with https:// or http://');
                  return;
                }
                setErr(null);
                const name = decodeURIComponent(u.replace(/[?#].*$/, '').replace(/\/+$/, '').split('/').pop() || u);
                set([...cur, { name: name.includes('.') || name.length < 60 ? name : u, url: u }]);
                setLink('');
              }}
            >
              <input className="field slim" type="url" placeholder="Or paste a link" aria-label="Paste a link" value={link} onChange={(e) => setLink(e.target.value)} />
              <button type="submit" className="btn-secondary">Add link</button>
            </form>
            {err && <p className="bad small" role="alert">{err}</p>}
            <div className="row-btns"><button type="button" className="btn-primary" onClick={() => setOpenPick(false)}>Done</button></div>
          </div>
        </div>
      )}
    </>
  );
}

function RelationCell({ col, value, onCommit, tree }: { col: Column; value: any; onCommit: (v: any) => void; tree: TreeItem[] }) {
  const [openPick, setOpenPick] = useState(false);
  const [q, setQ] = useState('');
  const cur: string[] = Array.isArray(value) ? value : [];
  const target = tree.find((t) => t.id === col.relation);
  const choices = tree.filter((t) => t.parent_id === col.relation);
  const title = (rid: string) => tree.find((t) => t.id === rid)?.title || 'Untitled';
  const toggle = (rid: string) => {
    const next = cur.includes(rid) ? cur.filter((x) => x !== rid) : [...cur, rid];
    onCommit(next.length ? next : null);
  };
  return (
    <>
      <div className="rel-cell">
        {cur.filter((rid) => tree.some((t) => t.id === rid)).map((rid) => (
          <a key={rid} className="link-pill" href={`/p/${rid}`} onClick={(e) => open(e, rid)}>{title(rid)}</a>
        ))}
        <button className="btn-quiet" onClick={() => setOpenPick(true)} aria-label={`Edit ${col.name}`}>{cur.length ? 'Edit' : '+ Link'}</button>
      </div>
      {openPick && (
        <div className="modal-back" onClick={() => setOpenPick(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={col.name}>
            <h3>Link to {target?.title || 'a database'}</h3>
            {!target ? (
              <p className="muted">This column’s database is gone. Pick another one in the column settings.</p>
            ) : (
              <>
                <input className="field slim" autoFocus placeholder="Find a row" value={q} onChange={(e) => setQ(e.target.value)} />
                <div className="pick-list">
                  {choices.filter((t) => (t.title || 'Untitled').toLowerCase().includes(q.toLowerCase())).map((t) => (
                    <label key={t.id} className="inline-lbl"><input type="checkbox" checked={cur.includes(t.id)} onChange={() => toggle(t.id)} /> {t.title || 'Untitled'}</label>
                  ))}
                  {!choices.length && <p className="muted">That database has no rows yet.</p>}
                </div>
              </>
            )}
            <div className="row-btns"><button className="btn-primary" onClick={() => setOpenPick(false)}>Done</button></div>
          </div>
        </div>
      )}
    </>
  );
}

/* ---------- column editor ---------- */

/** Formula problems found before saving: syntax errors, and prop("…") names this database lacks. */
export function formulaProblem(src: string, schema: Column[], selfId: string): string | null {
  try {
    parseFormula(src);
  } catch (e) {
    return (e as Error).message;
  }
  for (const m of src.matchAll(/prop\(\s*"((?:[^"\\]|\\.)*)"\s*\)/g)) {
    const name = m[1].replace(/\\"/g, '"');
    const c = schema.find((x) => x.name === name) ?? schema.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!c) return `No property named "${name}"`;
    if (c.id === selfId) return `A formula cannot use itself ("${name}")`;
  }
  return null;
}

/** A sensible first value for a button action on this property. */
function defaultActionValue(c: Column): PropValue {
  switch (c.type) {
    case 'checkbox':
      return true;
    case 'date':
      return BUTTON_NOW;
    case 'person':
      return BUTTON_ME;
    case 'select':
    case 'status':
      return statusOrOptions(c)[0] ?? null;
    case 'multi_select':
      return c.options?.[0] ? [c.options[0]] : [];
    default:
      return '';
  }
}
const statusOrOptions = (c: Column) => (c.type === 'status' ? statusSetup(c).options : c.options ?? []);

/** The value a button action sets, picked the way that property's values are picked. */
function ActionValue({ col, value, onChange }: { col: Column; value: PropValue; onChange: (v: PropValue) => void }) {
  const label = `Value for ${col.name}`;
  switch (col.type) {
    case 'checkbox':
      return (
        <select className="field slim" aria-label={label} value={value === true ? 'true' : 'false'} onChange={(e) => onChange(e.target.value === 'true')}>
          <option value="true">Checked</option>
          <option value="false">Unchecked</option>
        </select>
      );
    case 'date':
      return (
        <select className="field slim" aria-label={label} value={value === BUTTON_NOW ? BUTTON_NOW : ''} onChange={(e) => onChange(e.target.value || null)}>
          <option value={BUTTON_NOW}>Time of the click</option>
          <option value="">Empty</option>
        </select>
      );
    case 'person':
      return (
        <select className="field slim" aria-label={label} value={value === BUTTON_ME ? BUTTON_ME : ''} onChange={(e) => onChange(e.target.value === BUTTON_ME ? BUTTON_ME : [])}>
          <option value={BUTTON_ME}>The person who clicks</option>
          <option value="">Nobody</option>
        </select>
      );
    case 'select':
    case 'status':
    case 'multi_select': {
      const opts = statusOrOptions(col);
      const cur = Array.isArray(value) ? String(value[0] ?? '') : typeof value === 'string' ? value : '';
      return (
        <select className="field slim" aria-label={label} value={cur} onChange={(e) => onChange(col.type === 'multi_select' ? (e.target.value ? [e.target.value] : []) : e.target.value || null)}>
          {opts.map((o) => <option key={o} value={o}>{o}</option>)}
          <option value="">Empty</option>
        </select>
      );
    }
    default:
      return <input className="field slim" aria-label={label} type={col.type === 'number' ? 'number' : 'text'} value={value === null || value === undefined ? '' : String(value)} onChange={(e) => onChange(e.target.value)} />;
  }
}

export function ColumnEditor({ col, tree, dbId, isNew, onSave, onRemove, onClose, onFill, db, related = [] }: {
  col: Column; tree: TreeItem[]; dbId: string; isNew: boolean; onSave: (c: Column) => void; onRemove: (c: Column) => void; onClose: () => void;
  /** opens "Fill with AI" for this column (not offered in the preview build) */
  onFill?: (c: Column) => void;
  /** this database as it is now (schema and rows): rollup choices, formula properties and preview */
  db?: DbInfo;
  /** databases this one links to (from /api/databases/:id `related`): rollup targets */
  related?: DbInfo[];
}) {
  const schema = db?.schema ?? [];
  const [name, setName] = useState(col.name);
  const [type, setType] = useState(col.type);
  const [opts, setOpts] = useState((col.options ?? []).join('\n'));
  const dbs = tree.filter((t) => t.kind === 'database');
  const [rel, setRel] = useState(col.relation ?? dbs.find((d) => d.id !== dbId)?.id ?? dbId);
  const [twoWay, setTwoWay] = useState(!!col.backCol || !!col.twoWay);
  // A column that becomes a number now shows 18,500,000 rather than 18500000. Numbers that were
  // already plain stay plain (years and zip codes look wrong with commas); the picker changes either.
  const wasNumeric = !isNew && (col.type === 'number' || col.type === 'formula' || col.type === 'rollup');
  const [format, setFormat] = useState<NumberFormat>(col.format ?? (wasNumeric ? 'number' : 'comma'));
  const st = statusSetup(col.type === 'status' ? col : { ...col, options: undefined, groups: undefined });
  const [statusText, setStatusText] = useState<Record<StatusGroup, string>>(() => ({
    todo: st.options.filter((o) => st.groups[o] === 'todo' || !st.groups[o]).join('\n'),
    doing: st.options.filter((o) => st.groups[o] === 'doing').join('\n'),
    done: st.options.filter((o) => st.groups[o] === 'done').join('\n'),
  }));
  const [formula, setFormula] = useState(col.formula ?? '');
  const [prefix, setPrefix] = useState(col.prefix ?? '');
  const [remind, setRemind] = useState(col.remind ? String(col.remind.before) : '');
  const [btnLabel, setBtnLabel] = useState(col.button?.label ?? '');
  const targets = schema.filter((c) => c.id !== col.id && BUTTON_TARGETS.includes(c.type));
  const personCols = schema.filter((c) => c.type === 'person');
  const newAction = (kind: NonNullable<ButtonAction['kind']>): ButtonAction | null =>
    kind === 'set' ? (targets[0] ? { col: targets[0].id, value: defaultActionValue(targets[0]) } : null)
      : kind === 'add_row' ? { kind, db: '', title: '' }
      : kind === 'notify' ? (personCols[0] ? { kind, col: personCols[0].id, message: '' } : null)
      : { kind: 'open', url: '' };
  const [actions, setActions] = useState<ButtonAction[]>(() => col.button?.actions?.length ? col.button.actions : [newAction('set') ?? newAction('add_row')!]);
  const goodActions = actions.filter((a) =>
    !a.kind || a.kind === 'set' ? targets.some((t) => t.id === a.col)
      : a.kind === 'add_row' ? a.db === '' || dbs.some((d) => d.id === a.db)
      : a.kind === 'notify' ? personCols.some((c) => c.id === a.col)
      : a.kind === 'open' ? a.url === '' || /^https?:\/\/\S+$/.test(a.url)
      : false);
  const [confirmQ, setConfirmQ] = useState(col.button?.confirm ?? '');
  const [askFirst, setAskFirst] = useState(!!col.button?.confirm);
  const prefixBad = type === 'unique_id' && !/^[A-Za-z0-9_]{0,12}$/.test(prefix.trim());
  const formulaRef = useRef<HTMLTextAreaElement>(null);

  // Rollup: relation in this database -> property of the linked database -> function.
  const relCols = schema.filter((c) => c.type === 'relation' && c.id !== col.id);
  const [rRel, setRRel] = useState(col.rollup?.rel ?? relCols[0]?.id ?? '');
  const relCol = relCols.find((c) => c.id === rRel);
  const targetDb: DbInfo | undefined = relCol ? (relCol.relation === dbId ? db : related.find((d) => d.id === relCol.relation)) : undefined;
  const targetCols = targetDb?.schema ?? [];
  const [rTarget, setRTarget] = useState(col.rollup?.target ?? '');
  const tCol = targetCols.find((c) => c.id === rTarget) ?? targetCols.find((c) => c.type === 'title');
  const tKind = useMemo(() => {
    if (!tCol || !targetDb) return null;
    const others = related.filter((d) => d.id !== targetDb.id && d.id !== db?.id);
    return kindOf(tCol, new Computer([targetDb, ...(db && db.id !== targetDb.id ? [db] : []), ...others]), targetDb);
  }, [tCol, targetDb, db, related]);
  const fns = ROLLUP_FNS.filter((f) => !f.kinds || (tKind && f.kinds.includes(tKind)));
  const [rFn, setRFn] = useState<RollupFn>(col.rollup?.fn ?? 'count');
  const fn = fns.some((f) => f.v === rFn) ? rFn : 'count';

  const fProblem = type === 'formula' ? formulaProblem(formula, schema, col.id) : null;
  const draft: Column = { ...col, name: name.trim() || col.name || 'Formula', type: 'formula', formula, format };
  const preview = useMemo(() => {
    if (type !== 'formula' || fProblem || !db) return null;
    const first = db.rows[0];
    if (!first) return { none: true as const };
    const s2 = schema.some((c) => c.id === col.id) ? schema.map((c) => (c.id === col.id ? draft : c)) : [...schema, draft];
    const comp = new Computer([{ ...db, schema: s2 }, ...related.filter((d) => d.id !== db.id)]);
    const v = comp.value(first.id, draft);
    return { title: first.title || 'Untitled', text: cellText(draft, v) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, formula, format, fProblem, db, related]);

  const insert = (text: string) => {
    const el = formulaRef.current;
    const a = el ? el.selectionStart : formula.length;
    const b = el ? el.selectionEnd : formula.length;
    const next = formula.slice(0, a) + text + formula.slice(b);
    // Render now, so the caret lands after the inserted text before the next key press.
    flushSync(() => setFormula(next));
    if (!el) return;
    el.focus();
    el.setSelectionRange(a + text.length, a + text.length);
  };

  const rollupMissing = type === 'rollup' && (!relCol || !tCol);
  const blocked = !!fProblem || rollupMissing || prefixBad || (type === 'button' && !goodActions.length);

  return (
    <div className="modal-back" onClick={onClose}>
      <form
        className="modal col-editor"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim() || blocked) return;
          const c: Column = { ...col, name: name.trim(), type };
          if (type === 'select' || type === 'multi_select') c.options = opts.split('\n').map((s) => s.trim()).filter(Boolean);
          const renames: Record<string, string> = {};
          if ((type === 'select' || type === 'multi_select') && col.type === type) Object.assign(renames, optionRenames(col.options ?? [], c.options ?? []));
          if (type === 'status') {
            const groups: Record<string, StatusGroup> = {};
            const options: string[] = [];
            for (const g of ['todo', 'doing', 'done'] as StatusGroup[]) {
              for (const o of statusText[g].split('\n').map((s) => s.trim()).filter(Boolean)) {
                if (options.includes(o)) continue;
                options.push(o);
                groups[o] = g;
              }
            }
            c.options = options.length ? options : [...STATUS_DEFAULT.options];
            c.groups = options.length ? groups : { ...STATUS_DEFAULT.groups };
            if (col.type === 'status') {
              const before = statusSetup(col);
              for (const g of ['todo', 'doing', 'done'] as StatusGroup[]) {
                const was = before.options.filter((o) => (before.groups[o] ?? 'todo') === g);
                const now = c.options.filter((o) => c.groups![o] === g);
                Object.assign(renames, optionRenames(was, now));
              }
            }
          }
          if (Object.keys(renames).length) c.renames = renames;
          else delete c.renames;
          if (type === 'relation') {
            c.relation = rel;
            if (twoWay) {
              // Already paired with this database: keep it. Otherwise ask the server to make the pair.
              if (col.backCol && col.relation === rel) delete c.twoWay;
              else c.twoWay = true;
            } else {
              delete c.backCol;
              c.twoWay = false;
            }
          }
          if (type === 'number' || type === 'formula' || type === 'rollup') {
            if (format === 'number') delete c.format;
            else c.format = format;
          }
          if (type === 'formula') c.formula = formula;
          if (type === 'rollup') c.rollup = { rel: relCol!.id, target: tCol!.id, fn };
          if (type === 'unique_id') {
            if (prefix.trim()) c.prefix = prefix.trim();
            else delete c.prefix;
          }
          if (type === 'date' && remind !== '') c.remind = { before: Number(remind), tz: col.remind && String(col.remind.before) === remind ? col.remind.tz : Intl.DateTimeFormat().resolvedOptions().timeZone };
          else delete c.remind;
          if (type === 'button') c.button = { label: btnLabel.trim() || name.trim(), actions: goodActions, ...(askFirst ? { confirm: confirmQ.trim() || 'Are you sure?' } : {}) };
          onSave(c);
        }}
      >
        <h3>{isNew ? 'New column' : 'Edit column'}</h3>
        <label className="lbl">Name<input className="field" autoFocus value={name} onChange={(e) => setName(e.target.value)} /></label>
        {col.type !== 'title' && (
          <label className="lbl">Type
            <select
              className="field"
              value={type}
              onChange={(e) => {
                const t = e.target.value as Column['type'];
                setType(t);
                if (t === 'rollup' && !rRel && relCols[0]) setRRel(relCols[0].id);
              }}
            >
              {TYPES.map((t) => <option key={t.v} value={t.v}>{t.label}</option>)}
            </select>
          </label>
        )}
        {(type === 'select' || type === 'multi_select') && (
          <label className="lbl">Options, one per line<textarea className="field" rows={4} value={opts} onChange={(e) => setOpts(e.target.value)} /></label>
        )}
        {type === 'status' && (
          <fieldset className="status-edit">
            <legend className="small">Options, one per line, in each group</legend>
            {(['todo', 'doing', 'done'] as StatusGroup[]).map((g) => (
              <label key={g} className="lbl"><span><span className={`pill status-${g}`}>{STATUS_GROUP_LABEL[g]}</span></span>
                <textarea className="field" rows={2} aria-label={`${STATUS_GROUP_LABEL[g]} options`} value={statusText[g]} onChange={(e) => setStatusText((s) => ({ ...s, [g]: e.target.value }))} />
              </label>
            ))}
          </fieldset>
        )}
        {(type === 'number' || type === 'formula' || type === 'rollup') && (
          <label className="lbl">Number format
            <select className="field" aria-label="Number format" value={format} onChange={(e) => setFormat(e.target.value as NumberFormat)}>
              {NUMBER_FORMATS.map((f) => <option key={f.v} value={f.v}>{f.label}</option>)}
            </select>
          </label>
        )}
        {type === 'relation' && (
          <>
            <label className="lbl">Link to rows of
              <select className="field" value={rel} onChange={(e) => setRel(e.target.value)}>
                {dbs.map((d) => <option key={d.id} value={d.id}>{d.title || 'Untitled'}{d.id === dbId ? ' (this database)' : ''}</option>)}
              </select>
            </label>
            <label className="inline-lbl">
              <input type="checkbox" checked={twoWay} onChange={(e) => setTwoWay(e.target.checked)} />
              Also show on {dbs.find((d) => d.id === rel)?.title || 'Untitled'}
            </label>
            {col.backCol && !twoWay && <p className="muted small">The column on the other database stays, but stops updating.</p>}
          </>
        )}
        {type === 'rollup' && (
          relCols.length === 0 ? (
            <p className="bad small" role="alert">Add a relation column to this database first. A rollup reads values through it.</p>
          ) : (
            <>
              <label className="lbl">Relation
                <select className="field" aria-label="Relation" value={rRel} onChange={(e) => { setRRel(e.target.value); setRTarget(''); }}>
                  {relCols.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </label>
              {!targetDb ? (
                <p className="bad small" role="alert">That relation’s database is gone.</p>
              ) : (
                <>
                  <label className="lbl">Property
                    <select className="field" aria-label="Property" value={tCol?.id ?? ''} onChange={(e) => setRTarget(e.target.value)}>
                      {targetCols.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </label>
                  <label className="lbl">Calculate
                    <select className="field" aria-label="Calculate" value={fn} onChange={(e) => setRFn(e.target.value as RollupFn)}>
                      {fns.map((f) => <option key={f.v} value={f.v}>{f.label}</option>)}
                    </select>
                  </label>
                </>
              )}
            </>
          )
        )}
        {type === 'formula' && (
          <div className="formula-edit">
            <label className="lbl">Formula
              <textarea ref={formulaRef} aria-label="Formula" className="field mono" rows={3} spellCheck={false} value={formula} onChange={(e) => setFormula(e.target.value)} placeholder='prop("Price") * prop("Quantity")' />
            </label>
            {fProblem ? (
              <p className="bad small formula-error" role="alert">{fProblem}</p>
            ) : preview ? (
              <p className="small formula-preview" aria-live="polite">
                {'none' in preview ? <span className="muted">Add a row to see a preview.</span> : <>Preview for “{preview.title}”: <strong>{preview.text || 'empty'}</strong></>}
              </p>
            ) : null}
            <div className="small muted">Properties</div>
            <div className="chips" role="group" aria-label="Insert a property">
              {schema.filter((c) => c.id !== col.id).map((c) => (
                <button key={c.id} type="button" className="chip" onClick={() => insert(`prop("${c.name.replace(/"/g, '\\"')}")`)}>{c.name}</button>
              ))}
            </div>
            <details>
              <summary className="small">Functions</summary>
              <div className="chips" role="group" aria-label="Insert a function">
                {FUNCTION_NAMES.map((f) => <button key={f} type="button" className="chip mono" onClick={() => insert(`${f}(`)}>{f}</button>)}
              </div>
            </details>
          </div>
        )}
        {type === 'date' && (
          <>
            <label className="lbl">Remind
              <select className="field" aria-label="Remind" value={remind} onChange={(e) => setRemind(e.target.value)}>
                {REMIND_CHOICES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </label>
            {remind !== '' && <p className="muted small">Each row’s date sends a reminder to the inbox of the people in its Person columns (or whoever made the row). A date with no time counts as 9:00 AM.</p>}
          </>
        )}
        {type === 'unique_id' && (
          <>
            <label className="lbl">Prefix (optional)
              <input className="field" aria-label="Prefix" value={prefix} onChange={(e) => setPrefix(e.target.value)} placeholder="TASK" />
            </label>
            {prefixBad ? <p className="bad small" role="alert">Up to 12 letters, digits or _.</p> : <p className="muted small">Every row gets the next number, e.g. {prefix.trim() ? `${prefix.trim()}-1` : '1'}. Numbers are never reused, even after a row is deleted.</p>}
          </>
        )}
        {type === 'button' && (
          <fieldset className="btn-edit">
            <legend className="small">When clicked</legend>
            <label className="lbl">Button text<input className="field" aria-label="Button text" value={btnLabel} onChange={(e) => setBtnLabel(e.target.value)} placeholder={name || 'Done'} /></label>
            {actions.map((a, i) => {
              const set = (next: ButtonAction) => setActions((as) => as.map((x, j) => (j === i ? next : x)));
              const kind = a.kind ?? 'set';
              return (
                <div key={i} className="btn-action" role="group" aria-label={`Action ${i + 1}`}>
                  <select className="field slim" aria-label="What to do" value={kind} onChange={(e) => { const n = newAction(e.target.value as NonNullable<ButtonAction['kind']>); if (n) set(n); }}>
                    <option value="set" disabled={!targets.length}>Set a property</option>
                    <option value="add_row">Add a row</option>
                    <option value="notify" disabled={!personCols.length}>Notify people</option>
                    <option value="open">Open</option>
                  </select>
                  {(!a.kind || a.kind === 'set') && (() => {
                    const t = targets.find((c) => c.id === a.col);
                    return (
                      <>
                        <select className="field slim" aria-label="Property to set" value={a.col} onChange={(e) => { const nt = targets.find((c) => c.id === e.target.value)!; set({ col: nt.id, value: defaultActionValue(nt) }); }}>
                          {!t && <option value={a.col}>(removed property)</option>}
                          {targets.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                        </select>
                        <span className="small">to</span>
                        {t && <ActionValue col={t} value={a.value} onChange={(v) => set({ col: a.col, value: v })} />}
                      </>
                    );
                  })()}
                  {a.kind === 'add_row' && (
                    <>
                      <span className="small">to</span>
                      <select className="field slim" aria-label="Database to add to" value={a.db} onChange={(e) => set({ ...a, db: e.target.value })}>
                        <option value="">This database</option>
                        {dbs.filter((d) => d.id !== dbId).map((d) => <option key={d.id} value={d.id}>{d.title || 'Untitled'}</option>)}
                      </select>
                      <input className="field slim" aria-label="Title of the new row" placeholder="Title" value={a.title} onChange={(e) => set({ ...a, title: e.target.value })} />
                    </>
                  )}
                  {a.kind === 'notify' && (
                    <>
                      <select className="field slim" aria-label="People to notify" value={a.col} onChange={(e) => set({ ...a, col: e.target.value })}>
                        {personCols.map((c) => <option key={c.id} value={c.id}>People in {c.name}</option>)}
                      </select>
                      <input className="field slim" aria-label="Message" placeholder="Message" value={a.message} onChange={(e) => set({ ...a, message: e.target.value })} />
                    </>
                  )}
                  {a.kind === 'open' && (
                    <input className="field slim" aria-label="Link to open" placeholder="This row's page, or https://…" value={a.url} onChange={(e) => set({ ...a, url: e.target.value.trim() })} />
                  )}
                  <button type="button" className="btn-quiet danger" aria-label={`Remove action ${i + 1}`} onClick={() => setActions((as) => as.filter((_, j) => j !== i))}>Remove</button>
                </div>
              );
            })}
            <button type="button" className="btn-quiet" onClick={() => setActions((as) => [...as, newAction('set') ?? newAction('add_row')!])}>+ Add action</button>
            {!goodActions.length && <p className="bad small" role="alert">Add at least one action.</p>}
            {goodActions.length < actions.length && <p className="bad small" role="alert">Actions that can't run (a removed property, or a link that isn't http or https) are left out when you save.</p>}
            <label className="inline-lbl"><input type="checkbox" checked={askFirst} onChange={(e) => setAskFirst(e.target.checked)} /> Ask before running</label>
            {askFirst && <label className="lbl">Question<input className="field" aria-label="Question" value={confirmQ} onChange={(e) => setConfirmQ(e.target.value)} placeholder="Are you sure?" /></label>}
          </fieldset>
        )}
        <p className="muted small">Changing a type or removing a column never deletes the values already in it.</p>
        <div className="row-btns">
          <button type="submit" className="btn-primary" disabled={blocked}>Save</button>
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          {onFill && !isNew && FILLABLE.includes(col.type) && <button type="button" className="btn-secondary" onClick={() => onFill(col)}>✦ Fill with AI</button>}
          {!isNew && col.type !== 'title' && <button type="button" className="btn-quiet danger" onClick={() => onRemove(col)}>Hide column</button>}
        </div>
      </form>
    </div>
  );
}

/** Choices for a date column's reminder: minutes before the date ('' = off). */
const REMIND_CHOICES: [string, string][] = [
  ['', 'No reminder'],
  ['0', 'At the time'],
  ['15', '15 minutes before'],
  ['60', '1 hour before'],
  ['1440', '1 day before'],
  ['2880', '2 days before'],
  ['10080', '1 week before'],
];
