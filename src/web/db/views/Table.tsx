import { Fragment, useMemo } from 'react';
import { ROLLUP_FNS, aggregate, groupRows, groupable, isComputed, kindOf, NO_VALUE, type Column, type Kind, type RollupFn } from '../../../shared/dbcore';
import { open, shownCols, type Row, type ViewProps } from '../shared';
import { Cell, CellInput } from '../cells';
import { calcFns, calcText } from '../FilterBar';
import { useRowLimit, firstRows, MoreRows } from '../MoreRows';
import '../toolbar.css';
import { askToOpenThread } from '../../Comments';
import { useOthersCells } from '../../follow';

/* ---------- table ---------- */

export function TableView({ schema, rows, view, db, patchView, onEditCol, saveRow, addRow, tree, onAddOption, comp, fresh, reload, comments }: ViewProps) {
  const [limit, more] = useRowLimit(view.id);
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
  const rowEl = (r: Row) => (
    <tr key={r.id}>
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
            <div className="title-cell">
              <CellInput value={r.title} onCommit={(v) => saveRow(r.id, { title: v })} placeholder="Untitled" />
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
      <div className="table-scroll">
        <table className="db-table">
          <thead>
            <tr>
              {cols.map((c) => {
                const si = sorts.findIndex((s) => s.col === c.id);
                const s = sorts[si];
                return (
                  <th key={c.id} scope="col">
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
                  {!shut && firstRows(g.rows, limit, fresh).map(rowEl)}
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
                          onClick={() => void addRow(value === null || value === undefined ? {} : { [groupCol.id]: value })}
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
              {firstRows(rows, limit, fresh).map(rowEl)}
              {rows.length > limit && (
                <tr className="tg-more">
                  <td colSpan={cols.length}><MoreRows shown={firstRows(rows, limit, fresh).length} total={rows.length} onMore={more} /></td>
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
      <button className="btn-secondary add-row" onClick={() => void addRow()}>New row</button>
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
      💬 {c.n}
    </a>
  );
}
