import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api';
import { ROLLUP_FNS, aggregate, groupRows, groupable, isComputed, kindOf, NO_VALUE, nestRows, subItemsCol, rowTint, type Column, type Kind, type RollupFn } from '../../../shared/dbcore';
import { open, shownCols, type Row, type ViewProps } from '../shared';
import { useNaming } from '../naming';
import { Cell } from '../cells';
import { CellInput } from '../CellInput';
import { calcFns, calcText } from '../FilterBar';
import { useRowLimit, firstRows, MoreRows } from '../MoreRows';
import '../toolbar.css';
import { askToOpenThread } from '../../Comments';
import { useOthersCells } from '../../follow';
import { CommentIcon } from '../../icons';

/* ---------- table ---------- */

export function TableView({ dbId, schema, rows, view, db, patchView, onEditCol, saveRow, addRow, tree, onAddOption, comp, fresh, reload, comments }: ViewProps) {
  const [limit, more] = useRowLimit(view.id);
  const { naming, add, done } = useNaming(addRow);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!naming) return;
    box.current?.querySelector<HTMLInputElement>(`[data-cell^="${naming}:"] .title-cell input.cell`)?.focus();
    done();
  }, [naming]);
  // Names already used in each person column, worked out once per change rather than once per
  // cell (per cell made a 10,000-row table take 40 seconds to show).
  const people = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const c of schema) {
      if (c.type !== 'person') continue;
      const names = new Set<string>();
      for (const r of db.rows) {
        const v = r.props[c.id];
        for (const x of Array.isArray(v) ? v : v ? [v] : []) if (typeof x === 'string' && x.trim()) names.add(x);
      }
      m.set(c.id, [...names]);
    }
    return m;
  }, [schema, db]);
  const sorts = view.sorts?.length ? view.sorts : view.sort ? [view.sort] : [];
  const onSort = (col: string) => {
    const s = sorts.length === 1 ? sorts[0] : sorts.find((x) => x.col === col) ?? null;
    const next = s?.col === col ? (s.dir === 1 ? { col, dir: -1 as const } : null) : { col, dir: 1 as const };
    patchView({ sort: null, sorts: next ? [next] : [] });
  };
  const cols = shownCols(schema, view);
  const kinds = useMemo(() => new Map(schema.map((c) => [c.id, kindOf(c, comp, db)])), [schema, comp, db]);
  const kindOfId = (c: Column): Kind => kinds.get(c.id) ?? 'text';
  const calcs = view.calcs ?? {};
  const hasCalcs = cols.some((c) => calcs[c.id]);
  const setCalc = (colId: string, fn: RollupFn | '') => {
    const next = { ...calcs };
    if (fn) next[colId] = fn;
    else delete next[colId];
    patchView({ calcs: next });
  };

  const groupCol = view.groupBy ? schema.find((c) => c.id === view.groupBy && groupable(c, false)) : undefined;
  const groups = useMemo(
    () => (groupCol ? groupRows(groupCol, rows, comp).filter((g) => g.rows.length || g.key !== NO_VALUE) : null),
    [groupCol, rows, comp],
  );
  const collapsed = new Set(view.collapsed ?? []);
  const toggle = (key: string) => patchView({ collapsed: collapsed.has(key) ? [...collapsed].filter((k) => k !== key) : [...collapsed, key] });

  const here = useOthersCells();
  // Rows picked for a change to all of them at once (set a property, delete).
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const shown = new Set(rows.map((r) => r.id));
  const sel = [...picked].filter((id) => shown.has(id));
  const pick = (id: string, on: boolean) => setPicked((p) => {
    const n = new Set(p);
    if (on) n.add(id);
    else n.delete(id);
    return n;
  });
  // Conditional color: worked out once per change, not per render of each row.
  const tints = useMemo(() => {
    const m = new Map<string, string>();
    if (view.colors?.length) for (const r of rows) {
      const t = rowTint(db, comp, view.colors, r);
      if (t) m.set(r.id, t);
    }
    return m;
  }, [view.colors, rows, db, comp]);
  // Sub-items: rows nest under their "Parent item" (tables that aren't grouped).
  const parentCol = subItemsCol(schema, dbId);
  const nest = useMemo(() => (parentCol ? nestRows(rows, parentCol.id) : null), [parentCol, rows]);
  const [openKids, setOpenKids] = useState<Set<string>>(new Set());
  const flip = (id: string) => setOpenKids((o) => {
    const n = new Set(o);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });
  /** A row, then (when opened) its sub-items under it, indented, and a way to add one. */
  const treeEls = (r: Row, depth: number, seen: Set<string>): React.ReactNode[] => {
    const kids = nest?.kids.get(r.id) ?? [];
    const isOpen = openKids.has(r.id);
    const out: React.ReactNode[] = [rowEl(r, depth, { count: kids.length, open: isOpen })];
    if (!isOpen || seen.has(r.id)) return out;
    const next = new Set(seen).add(r.id);
    for (const k of kids) out.push(...treeEls(k, depth + 1, next));
    out.push(
      <tr key={`${r.id}:new`} className="sub-new">
        <td colSpan={cols.length} style={{ paddingLeft: 28 + (depth + 1) * 20 }}>
          <button className="btn-quiet btn-small" aria-label={`New sub-item in ${r.title || 'Untitled'}`} onClick={() => void add({ [parentCol!.id]: [r.id] })}>+ New sub-item</button>
        </td>
      </tr>,
    );
    return out;
  };
  const rowEl = (r: Row, depth = 0, sub?: { count: number; open: boolean }) => (
    <tr key={r.id} className={[depth ? 'sub-row' : '', tints.get(r.id) ? `row-tint-${tints.get(r.id)}` : ''].filter(Boolean).join(' ') || undefined}>
      {cols.map((c) => {
        const who = here.get(`${r.id}:${c.id}`);
        return (
        <td
          key={c.id}
          data-cell={`${r.id}:${c.id}`}
          className={[c.type === 'number' ? 'num' : '', who ? 'cell-here' : ''].filter(Boolean).join(' ')}
          style={who ? ({ '--here': who[0].color } as React.CSSProperties) : undefined}
        >
          {who && <span className="cell-here-name" aria-label={`${who.map((u) => u.name).join(', ')} ${who.length === 1 ? 'is' : 'are'} here`}>{who.map((u) => u.name).join(', ')}</span>}
          {c.type === 'title' ? (
            <div className="title-cell" style={depth ? { paddingLeft: depth * 20 } : undefined}>
              {sub && (
                <button
                  type="button"
                  className="sub-toggle"
                  aria-expanded={sub.open}
                  aria-label={`${sub.open ? 'Hide' : 'Show'} sub-items of ${r.title || 'Untitled'}${sub.count ? ` (${sub.count})` : ''}`}
                  onClick={() => flip(r.id)}
                >
                  <span aria-hidden="true">{sub.open ? '▾' : '▸'}</span>
                  {sub.count > 0 && <span className="sub-count" aria-hidden="true">{sub.count}</span>}
                </button>
              )}
              <CellInput value={r.title} onCommit={(v) => saveRow(r.id, { title: v })} placeholder="Untitled" />
              {/* after the title in the page (so the title stays the row's first field), shown before it */}
              <PickBox label={`Select ${r.title || 'Untitled'}`} on={picked.has(r.id)} onChange={(on) => pick(r.id, on)} />
              <a className="open" href={`/p/${r.id}`} onClick={(e) => open(e, r.id)}>Open</a>
              <CellComment rowId={r.id} c={comments?.[r.id]?.['']} what="this row" />
            </div>
          ) : (
            <div className={comments?.[r.id]?.[c.id] ? 'cell-with-c' : undefined}>
              <Cell col={c} value={comp.value(r.id, c)} onCommit={(v) => saveRow(r.id, { props: { [c.id]: v } })} tree={tree} onAddOption={onAddOption} rowId={r.id} comp={comp} allValues={people.get(c.id)} onSetProps={(props) => saveRow(r.id, { props })} onRefresh={reload} />
              <CellComment rowId={r.id} c={comments?.[r.id]?.[c.id]} what={c.name} />
            </div>
          )}
        </td>
        );
      })}
    </tr>
  );
  const calcValue = (c: Column, rs: Row[], fn: RollupFn) => calcText(fn, aggregate(fn, rs.map((r) => comp.value(r.id, c)), kindOfId(c)), c);
  const fnLabel = (fn: RollupFn) => ROLLUP_FNS.find((f) => f.v === fn)?.label ?? fn;

  return (
    <>
      {sel.length > 0 && (
        <BulkBar
          count={sel.length}
          schema={schema}
          tree={tree}
          onAddOption={onAddOption}
          onSet={(colId, v) => { for (const id of sel) saveRow(id, { props: { [colId]: v } }); }}
          onDelete={async () => {
            for (const id of sel) await api.trash(id);
            setPicked(new Set());
            reload?.();
          }}
          onClear={() => setPicked(new Set())}
        />
      )}
      <div className="table-scroll" ref={box}>
        <table className={['db-table', view.freeze ? 'freeze' : '', sel.length ? 'picking' : ''].filter(Boolean).join(' ')}>
          <thead>
            <tr>
              {cols.map((c) => {
                const si = sorts.findIndex((s) => s.col === c.id);
                const s = sorts[si];
                return (
                  <th key={c.id} scope="col">
                    {c.type === 'title' && rows.length > 0 && (
                      <PickBox label="Select all rows shown" on={sel.length === rows.length} onChange={(on) => setPicked(on ? new Set(rows.map((r) => r.id)) : new Set())} />
                    )}
                    <button className="th-btn" onClick={() => onSort(c.id)} title="Sort">
                      {c.name}
                      {s ? (s.dir === 1 ? ' ↑' : ' ↓') : ''}
                      {s && sorts.length > 1 ? <sup className="th-sortn">{si + 1}</sup> : null}
                    </button>
                    <button className="th-edit" aria-label={`Edit column ${c.name}`} onClick={() => onEditCol(c)}>⋯</button>
                  </th>
                );
              })}
            </tr>
          </thead>
          {groups && groupCol ? (
            groups.map((g) => {
              const shut = collapsed.has(g.key);
              const value = g.key === NO_VALUE || isComputed(groupCol) ? null : g.value;
              return (
                <tbody key={g.key} className="tg-body" data-group={g.label}>
                  <tr className="tg-head">
                    <th colSpan={cols.length} scope="rowgroup">
                      <button className="tg-toggle" aria-expanded={!shut} onClick={() => toggle(g.key)}>
                        <span className="tg-caret" aria-hidden="true">{shut ? '▸' : '▾'}</span>
                        <span className="tg-name">{g.label || `No ${groupCol.name}`}</span>
                        <span className="tg-count">{g.rows.length}</span>
                      </button>
                    </th>
                  </tr>
                  {!shut && firstRows(g.rows, limit, fresh).map((r) => rowEl(r))}
                  {!shut && g.rows.length > limit && (
                    <tr className="tg-more">
                      <td colSpan={cols.length}><MoreRows shown={firstRows(g.rows, limit, fresh).length} total={g.rows.length} onMore={more} label={g.label || `No ${groupCol.name}`} /></td>
                    </tr>
                  )}
                  {!shut && hasCalcs && (
                    <tr className="tg-calc">
                      {cols.map((c) => (
                        <td key={c.id} className={c.type === 'number' ? 'num' : ''}>
                          {calcs[c.id] ? <span className="tf-val"><span className="tf-fn">{fnLabel(calcs[c.id])}</span> {calcValue(c, g.rows, calcs[c.id])}</span> : null}
                        </td>
                      ))}
                    </tr>
                  )}
                  {!shut && (
                    <tr className="tg-new">
                      <td colSpan={cols.length}>
                        <button
                          className="btn-quiet"
                          aria-label={`New row in ${g.label || `No ${groupCol.name}`}`}
                          onClick={() => void add(value === null || value === undefined ? {} : { [groupCol.id]: value })}
                        >
                          + New
                        </button>
                      </td>
                    </tr>
                  )}
                </tbody>
              );
            })
          ) : (
            <tbody>
              {nest ? firstRows(nest.top, limit, fresh).flatMap((r) => treeEls(r, 0, new Set())) : firstRows(rows, limit, fresh).map((r) => rowEl(r))}
              {(nest ? nest.top : rows).length > limit && (
                <tr className="tg-more">
                  <td colSpan={cols.length}><MoreRows shown={firstRows(nest ? nest.top : rows, limit, fresh).length} total={(nest ? nest.top : rows).length} onMore={more} /></td>
                </tr>
              )}
            </tbody>
          )}
          <tfoot>
            <tr className="tf-row">
              {cols.map((c) => {
                const fn = calcs[c.id];
                const opts = calcFns(kindOfId(c));
                return (
                  <td key={c.id} className={fn ? 'tf-cell set' : 'tf-cell'}>
                    <span className="tf-val" aria-hidden="true">
                      {fn ? <><span className="tf-fn">{fnLabel(fn)}</span> {calcValue(c, rows, fn)}</> : <span className="tf-hint">Calculate</span>}
                    </span>
                    <select className="tf-pick" aria-label={`Calculate ${c.name}`} value={fn ?? ''} onChange={(e) => setCalc(c.id, e.target.value as RollupFn | '')}>
                      <option value="">None</option>
                      {opts.map((f) => <option key={f.v} value={f.v}>{f.label}</option>)}
                    </select>
                  </td>
                );
              })}
            </tr>
          </tfoot>
        </table>
      </div>
      <button className="btn-secondary add-row" onClick={() => void add()}>New row</button>
    </>
  );
}

/** A count of open comments in a cell; opens the row with its comments. */
function CellComment({ rowId, c, what }: { rowId: string; c?: { n: number; first: string }; what: string }) {
  if (!c) return null;
  return (
    <a
      className="cell-c"
      href={`/p/${rowId}`}
      aria-label={`${c.n} ${c.n === 1 ? 'comment' : 'comments'} on ${what}`}
      onClick={(e) => {
        askToOpenThread(rowId, c.first);
        open(e, rowId);
      }}
    >
      <CommentIcon /> {c.n}
    </a>
  );
}

/** What to do with the picked rows: set one property on all of them, or move them to the trash. */
function BulkBar({ count, schema, tree, onAddOption, onSet, onDelete, onClear }: {
  count: number;
  schema: Column[];
  tree: ViewProps['tree'];
  onAddOption: ViewProps['onAddOption'];
  onSet: (colId: string, v: unknown) => void;
  onDelete: () => Promise<void>;
  onClear: () => void;
}) {
  const [colId, setColId] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const settable = schema.filter((c) => c.type !== 'title' && !isComputed(c) && c.type !== 'button' && c.type !== 'unique_id');
  const col = settable.find((c) => c.id === colId);
  return (
    <div className="bulk-bar" role="toolbar" aria-label="Selected rows">
      <strong>{count} selected</strong>
      <select className="field" aria-label="Property to set" value={colId} onChange={(e) => setColId(e.target.value)}>
        <option value="">Set a property…</option>
        {settable.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
      {col && (
        <span className="bulk-value" aria-label={`New ${col.name}`}>
          <Cell col={col} value={null} tree={tree} onAddOption={onAddOption} onCommit={(v) => { onSet(col.id, v); setColId(''); }} />
        </span>
      )}
      <button
        className="btn-quiet btn-small"
        disabled={busy}
        onClick={() => {
          if (!window.confirm(`Move ${count} ${count === 1 ? 'row' : 'rows'} to the trash? You can restore them from Trash.`)) return;
          setBusy(true);
          setErr('');
          onDelete().catch((e) => setErr((e as Error).message)).finally(() => setBusy(false));
        }}
      >
        Delete
      </button>
      <button className="btn-quiet btn-small" onClick={onClear}>Clear</button>
      {err && <span className="bad small" role="alert">{err}</span>}
    </div>
  );
}

/** A tick box for picking rows. A button, not an <input>, so a row's only text fields stay its values. */
function PickBox({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button type="button" role="checkbox" aria-checked={on} aria-label={label} className={on ? 'row-pick on' : 'row-pick'} onClick={() => onChange(!on)}>
      <span aria-hidden="true">{on ? '✓' : ''}</span>
    </button>
  );
}
