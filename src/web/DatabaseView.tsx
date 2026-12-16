import { FillDialog, FILLABLE } from './Ai';
import { DEMO } from './demo';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, type Column, type TreeItem, type View } from './api';
import { navigate } from './router';

type Row = { id: string; title: string; props: Record<string, any>; head_rev: number; position: number; updated_at: number };
type SaveRow = (rowId: string, patch: { title?: string; props?: Record<string, any> }) => void;
type AddRow = (props?: Record<string, any>) => Promise<void>;

const TYPES: { v: Column['type']; label: string }[] = [
  { v: 'text', label: 'Text' },
  { v: 'number', label: 'Number' },
  { v: 'checkbox', label: 'Checkbox' },
  { v: 'date', label: 'Date' },
  { v: 'select', label: 'Select' },
  { v: 'multi_select', label: 'Multi-select' },
  { v: 'url', label: 'Link' },
  { v: 'relation', label: 'Relation (link rows of a database)' },
];
const VIEW_LABEL: Record<View['type'], string> = { table: 'Table', board: 'Board', calendar: 'Calendar' };
const newId = (p: string) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

function open(e: React.MouseEvent, id: string) {
  e.preventDefault();
  navigate(`/p/${id}`);
}

export function DatabaseView({ id, tree, onTreeChange }: { id: string; tree: TreeItem[]; onTreeChange: () => void }) {
  const [schema, setSchema] = useState<Column[]>([]);
  const [views, setViews] = useState<View[]>([]);
  const [viewId, setViewIdState] = useState<string>(() => localStorage.getItem(`oyn:view:${id}`) ?? '');
  const setViewId = (v: string) => {
    setViewIdState(v);
    localStorage.setItem(`oyn:view:${id}`, v);
  };
  const [rows, setRows] = useState<Row[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [editCol, setEditCol] = useState<Column | null>(null);
  const [editView, setEditView] = useState<View | null>(null);
  const [fillCol, setFillCol] = useState<Column | null>(null);
  const [addOpen, setAddOpen] = useState(false);

  const load = () =>
    api.database(id).then((d) => {
      setSchema(d.page.schema ?? []);
      const vs = d.page.views?.length ? d.page.views : [{ id: 'table', name: 'Table', type: 'table' as const }];
      setViews(vs);
      setViewIdState((cur) => (vs.some((v) => v.id === cur) ? cur : vs[0].id));
      setRows(d.rows);
    }).catch((e) => setErr(e.message));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const view = views.find((v) => v.id === viewId) ?? views[0];

  // Views save straight away, except filter typing, which waits for a pause.
  const viewTimer = useRef<number | undefined>(undefined);
  const saveViews = (next: View[], wait = 0) => {
    setViews(next);
    window.clearTimeout(viewTimer.current);
    viewTimer.current = window.setTimeout(() => {
      api.setViews(id, next).catch((e) => setErr((e as Error).message));
    }, wait);
  };
  const patchView = (p: Partial<View>, wait = 0) => view && saveViews(views.map((v) => (v.id === view.id ? { ...v, ...p } : v)), wait);

  const shown = useMemo(() => {
    let r = rows;
    const filter = view?.filter ?? '';
    if (filter.trim()) {
      const f = filter.toLowerCase();
      const relTitle = (v: any) => (Array.isArray(v) ? v.map((x) => tree.find((t) => t.id === x)?.title ?? x).join(' ') : String(v ?? ''));
      r = r.filter((x) => x.title.toLowerCase().includes(f) || Object.values(x.props).some((v) => relTitle(v).toLowerCase().includes(f)));
    }
    const sort = view?.sort;
    if (sort) {
      const get = (x: Row) => {
        const v = sort.col === 'title' ? x.title : x.props[sort.col];
        return Array.isArray(v) ? v.join(', ') : v;
      };
      r = [...r].sort((a, b) => {
        const av = get(a), bv = get(b);
        if (av === bv) return 0;
        if (av === null || av === undefined || av === '') return 1;
        if (bv === null || bv === undefined || bv === '') return -1;
        return (av > bv ? 1 : -1) * sort.dir;
      });
    }
    return r;
  }, [rows, view, tree]);

  // Latest row values, and one save at a time per row, so quick edits never race each other.
  const rowsRef = useRef<Row[]>([]);
  rowsRef.current = rows;
  const queues = useRef(new Map<string, Promise<void>>());
  const saveRow: SaveRow = (rowId, patch) => {
    setRows((rs) => {
      const n = rs.map((r) => (r.id === rowId ? { ...r, ...(patch.title !== undefined ? { title: patch.title } : {}), props: patch.props ? { ...r.props, ...patch.props } : r.props } : r));
      rowsRef.current = n;
      return n;
    });
    const prev = queues.current.get(rowId) ?? Promise.resolve();
    const job = prev.then(async () => {
      const cur = rowsRef.current.find((r) => r.id === rowId);
      if (!cur) return;
      try {
        const res = await api.patch(rowId, { title: cur.title, props: cur.props });
        setRows((rs) => {
          const n = rs.map((r) => (r.id === rowId ? { ...r, head_rev: res.rev } : r));
          rowsRef.current = n;
          return n;
        });
        if (patch.title !== undefined) onTreeChange();
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          setErr('That row was changed somewhere else. Your edit is kept in the row’s History; showing the newest values.');
        } else setErr((e as Error).message);
        await load();
      }
    });
    queues.current.set(rowId, job);
  };

  const addRow: AddRow = async (props = {}) => {
    try {
      const p = await api.create({ parentId: id, title: '', props });
      setRows((rs) => [...rs, { id: p.id, title: '', props, head_rev: p.head_rev, position: 0, updated_at: Date.now() }]);
      onTreeChange();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const saveSchema = async (next: Column[]) => {
    setSchema(next);
    try {
      await api.setSchema(id, next);
    } catch (e) {
      setErr((e as Error).message);
      void load();
    }
  };
  const addOption = (colId: string, opt: string) => void saveSchema(schema.map((c) => (c.id === colId ? { ...c, options: [...(c.options ?? []), opt] } : c)));

  const addView = (type: View['type']) => {
    setAddOpen(false);
    const v: View = { id: newId('v'), name: VIEW_LABEL[type], type };
    if (type === 'board') v.groupBy = schema.find((c) => c.type === 'select')?.id ?? schema.find((c) => c.type === 'checkbox')?.id;
    if (type === 'calendar') v.dateCol = schema.find((c) => c.type === 'date')?.id;
    saveViews([...views, v]);
    setViewId(v.id);
  };

  const cellProps = { tree, onAddOption: addOption };

  return (
    <section className="db" aria-label="Database">
      <div className="view-tabs" role="tablist" aria-label="Views">
        {views.map((v) => (
          <button key={v.id} role="tab" aria-selected={v.id === view?.id} className={v.id === view?.id ? 'on' : ''} onClick={() => setViewId(v.id)} onDoubleClick={() => setEditView(v)}>
            {v.name}
          </button>
        ))}
        <div className="menu-wrap">
          <button className="btn-quiet" onClick={() => setAddOpen((o) => !o)} aria-expanded={addOpen}>+ Add view</button>
          {addOpen && (
            <div className="menu left" role="menu">
              {(['table', 'board', 'calendar'] as const).map((t) => (
                <button key={t} role="menuitem" onClick={() => addView(t)}>{VIEW_LABEL[t]}</button>
              ))}
            </div>
          )}
        </div>
      </div>
      <div className="db-tools">
        <input className="field" placeholder="Filter rows" value={view?.filter ?? ''} onChange={(e) => patchView({ filter: e.target.value }, 600)} aria-label="Filter rows" />
        <span className="muted">{shown.length} of {rows.length} rows</span>
        <button className="btn-secondary" onClick={() => setEditCol({ id: newId('c'), name: '', type: 'text' })}>Add column</button>
        {view && <button className="btn-quiet" onClick={() => setEditView(view)}>View settings</button>}
      </div>
      {err && <div className="error-banner" role="alert">{err} <button className="link" onClick={() => setErr(null)}>Dismiss</button></div>}

      {view?.type === 'board' ? (
        <BoardView view={view} schema={schema} rows={shown} saveRow={saveRow} addRow={addRow} onSettings={() => setEditView(view)} />
      ) : view?.type === 'calendar' ? (
        <CalendarView view={view} schema={schema} rows={shown} saveRow={saveRow} addRow={addRow} onSettings={() => setEditView(view)} />
      ) : (
        <TableView
          schema={schema}
          rows={shown}
          sort={view?.sort ?? null}
          onSort={(col) => {
            const s = view?.sort;
            patchView({ sort: s?.col === col ? (s.dir === 1 ? { col, dir: -1 } : null) : { col, dir: 1 } });
          }}
          onEditCol={setEditCol}
          saveRow={saveRow}
          addRow={addRow}
          {...cellProps}
        />
      )}

      {editCol && (
        <ColumnEditor
          col={editCol}
          tree={tree}
          dbId={id}
          isNew={!schema.some((c) => c.id === editCol.id)}
          onClose={() => setEditCol(null)}
          onSave={(c) => {
            const exists = schema.some((x) => x.id === c.id);
            void saveSchema(exists ? schema.map((x) => (x.id === c.id ? c : x)) : [...schema, c]);
            setEditCol(null);
          }}
          onRemove={(c) => {
            void saveSchema(schema.filter((x) => x.id !== c.id));
            setEditCol(null);
          }}
          onFill={(c) => {
            setEditCol(null);
            setFillCol(c);
          }}
        />
      )}
      {fillCol && <FillDialog dbId={id} col={fillCol} onClose={() => setFillCol(null)} onDone={() => void load()} />}
      {editView && (
        <ViewEditor
          view={editView}
          schema={schema}
          canRemove={views.length > 1}
          onClose={() => setEditView(null)}
          onSave={(v) => {
            saveViews(views.map((x) => (x.id === v.id ? v : x)));
            setEditView(null);
          }}
          onRemove={(v) => {
            const next = views.filter((x) => x.id !== v.id);
            saveViews(next);
            setViewId(next[0].id);
            setEditView(null);
          }}
        />
      )}
    </section>
  );
}

/* ---------- table ---------- */

function TableView({ schema, rows, sort, onSort, onEditCol, saveRow, addRow, tree, onAddOption }: {
  schema: Column[]; rows: Row[]; sort: View['sort']; onSort: (col: string) => void; onEditCol: (c: Column) => void;
  saveRow: SaveRow; addRow: AddRow; tree: TreeItem[]; onAddOption: (colId: string, opt: string) => void;
}) {
  return (
    <>
      <div className="table-scroll">
        <table className="db-table">
          <thead>
            <tr>
              {schema.map((c) => (
                <th key={c.id} scope="col">
                  <button className="th-btn" onClick={() => onSort(c.id)} title="Sort">
                    {c.name}
                    {sort?.col === c.id ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}
                  </button>
                  <button className="th-edit" aria-label={`Edit column ${c.name}`} onClick={() => onEditCol(c)}>⋯</button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                {schema.map((c) => (
                  <td key={c.id} className={c.type === 'number' ? 'num' : ''}>
                    {c.type === 'title' ? (
                      <div className="title-cell">
                        <CellInput value={r.title} onCommit={(v) => saveRow(r.id, { title: v })} placeholder="Untitled" />
                        <a className="open" href={`/p/${r.id}`} onClick={(e) => open(e, r.id)}>Open</a>
                      </div>
                    ) : (
                      <Cell col={c} value={r.props[c.id]} onCommit={(v) => saveRow(r.id, { props: { [c.id]: v } })} tree={tree} onAddOption={onAddOption} />
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <button className="btn-secondary add-row" onClick={() => void addRow()}>New row</button>
    </>
  );
}

/* ---------- board ---------- */

const NONE = '\u0000none';

function laneKey(col: Column, v: any): string {
  if (col.type === 'checkbox') return v ? 'true' : 'false';
  return typeof v === 'string' && v ? v : NONE;
}

function BoardView({ view, schema, rows, saveRow, addRow, onSettings }: {
  view: View; schema: Column[]; rows: Row[]; saveRow: SaveRow; addRow: AddRow; onSettings: () => void;
}) {
  const col = schema.find((c) => c.id === view.groupBy && (c.type === 'select' || c.type === 'checkbox'));
  const [over, setOver] = useState<string | null>(null);
  if (!col) {
    return (
      <div className="empty-view">
        <p>A board groups rows into columns by a Select or Checkbox field.</p>
        <button className="btn-secondary" onClick={onSettings}>Choose a field to group by</button>
      </div>
    );
  }
  let lanes: { key: string; label: string; value: any }[];
  if (col.type === 'checkbox') {
    lanes = [{ key: 'false', label: `Not ${col.name}`, value: false }, { key: 'true', label: col.name, value: true }];
  } else {
    const opts = [...(col.options ?? [])];
    for (const r of rows) {
      const v = r.props[col.id];
      if (typeof v === 'string' && v && !opts.includes(v)) opts.push(v);
    }
    lanes = [{ key: NONE, label: `No ${col.name}`, value: null }, ...opts.map((o) => ({ key: o, label: o, value: o }))];
  }
  const others = schema.filter((c) => c.type !== 'title' && c.id !== col.id).slice(0, 3);
  const move = (rowId: string, value: any) => saveRow(rowId, { props: { [col.id]: value } });

  return (
    <div className="board" aria-label={`Board grouped by ${col.name}`}>
      {lanes.map((l) => {
        const items = rows.filter((r) => laneKey(col, r.props[col.id]) === l.key);
        return (
          <section
            key={l.key}
            className={`lane${over === l.key ? ' over' : ''}`}
            aria-label={l.label}
            onDragOver={(e) => { e.preventDefault(); setOver(l.key); }}
            onDragLeave={() => setOver((o) => (o === l.key ? null : o))}
            onDrop={(e) => {
              e.preventDefault();
              setOver(null);
              const rowId = e.dataTransfer.getData('text/x-oyn-row');
              if (rowId) move(rowId, l.value);
            }}
          >
            <header className="lane-head">
              <span className={l.key === NONE ? 'pill none' : 'pill'}>{l.label}</span>
              <span className="muted small">{items.length}</span>
            </header>
            {items.map((r) => (
              <article
                key={r.id}
                className="board-card"
                draggable
                onDragStart={(e) => { e.dataTransfer.setData('text/x-oyn-row', r.id); e.dataTransfer.effectAllowed = 'move'; }}
              >
                <a href={`/p/${r.id}`} onClick={(e) => open(e, r.id)}>{r.title || 'Untitled'}</a>
                {others.map((c) => {
                  const v = r.props[c.id];
                  if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length) || c.type === 'relation') return null;
                  return <div key={c.id} className="card-prop"><span className="muted">{c.name}</span> {c.type === 'checkbox' ? (v ? 'Yes' : 'No') : Array.isArray(v) ? v.join(', ') : String(v)}</div>;
                })}
                <label className="touch-move">
                  <span className="sr-only">Move to</span>
                  <select value={l.key} onChange={(e) => move(r.id, lanes.find((x) => x.key === e.target.value)!.value)} aria-label={`Move ${r.title || 'Untitled'} to`}>
                    {lanes.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
                  </select>
                </label>
              </article>
            ))}
            <button className="add-card" onClick={() => void addRow(l.value === null ? {} : { [col.id]: l.value })}>+ New</button>
          </section>
        );
      })}
    </div>
  );
}

/* ---------- calendar ---------- */

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function CalendarView({ view, schema, rows, saveRow, addRow, onSettings }: {
  view: View; schema: Column[]; rows: Row[]; saveRow: SaveRow; addRow: AddRow; onSettings: () => void;
}) {
  const col = schema.find((c) => c.id === view.dateCol && c.type === 'date');
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [over, setOver] = useState<string | null>(null);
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
                  onClick={(e) => open(e, r.id)}
                >
                  {r.title || 'Untitled'}
                </a>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ---------- cells ---------- */

function CellInput({ value, onCommit, placeholder, type = 'text', list }: { value: string; onCommit: (v: string) => void; placeholder?: string; type?: string; list?: string }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <input
      className="cell"
      type={type}
      list={list}
      value={v}
      placeholder={placeholder}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v !== value && onCommit(v)}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  );
}

function Cell({ col, value, onCommit, tree, onAddOption }: { col: Column; value: any; onCommit: (v: any) => void; tree: TreeItem[]; onAddOption: (colId: string, opt: string) => void }) {
  switch (col.type) {
    case 'checkbox':
      return <input type="checkbox" className="check" checked={!!value} onChange={(e) => onCommit(e.target.checked)} aria-label={col.name} />;
    case 'number':
      return <CellInput type="number" value={value ?? ''} onCommit={(v) => onCommit(v === '' ? null : Number(v))} />;
    case 'date': {
      const s = typeof value === 'string' ? value : '';
      const isDate = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(s) || !s;
      if (!isDate) return <CellInput value={s} onCommit={(v) => onCommit(v || null)} />;
      return <CellInput type={s.includes('T') ? 'datetime-local' : 'date'} value={s} onCommit={(v) => onCommit(v || null)} />;
    }
    case 'select': {
      const listId = `opts-${col.id}`;
      return (
        <>
          <CellInput list={listId} value={value ?? ''} onCommit={(v) => onCommit(v || null)} />
          <datalist id={listId}>{(col.options ?? []).map((o) => <option key={o} value={o} />)}</datalist>
        </>
      );
    }
    case 'multi_select':
      return <MultiCell col={col} value={value} onCommit={onCommit} onAddOption={onAddOption} />;
    case 'relation':
      return <RelationCell col={col} value={value} onCommit={onCommit} tree={tree} />;
    case 'url':
      return (
        <div className="title-cell">
          <CellInput type="url" value={value ?? ''} onCommit={(v) => onCommit(v || null)} />
          {value && /^https?:\/\//.test(value) && <a className="open" href={value} target="_blank" rel="noreferrer noopener">Visit</a>}
        </div>
      );
    default:
      return <CellInput value={Array.isArray(value) ? value.join(', ') : value ?? ''} onCommit={(v) => onCommit(v || null)} />;
  }
}

/** Old imports stored multi-select as "a, b" text; read both shapes. */
function asList(v: any): string[] {
  if (Array.isArray(v)) return v.map(String);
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

/* ---------- editors ---------- */

function ColumnEditor({ col, tree, dbId, isNew, onSave, onRemove, onClose, onFill }: {
  col: Column; tree: TreeItem[]; dbId: string; isNew: boolean; onSave: (c: Column) => void; onRemove: (c: Column) => void; onClose: () => void; onFill: (c: Column) => void;
}) {
  const [name, setName] = useState(col.name);
  const [type, setType] = useState(col.type);
  const [opts, setOpts] = useState((col.options ?? []).join('\n'));
  const dbs = tree.filter((t) => t.kind === 'database');
  const [rel, setRel] = useState(col.relation ?? dbs.find((d) => d.id !== dbId)?.id ?? dbId);
  return (
    <div className="modal-back" onClick={onClose}>
      <form
        className="modal"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          const c: Column = { ...col, name: name.trim(), type };
          if (type === 'select' || type === 'multi_select') c.options = opts.split('\n').map((s) => s.trim()).filter(Boolean);
          if (type === 'relation') c.relation = rel;
          onSave(c);
        }}
      >
        <h3>{isNew ? 'New column' : 'Edit column'}</h3>
        <label className="lbl">Name<input className="field" autoFocus value={name} onChange={(e) => setName(e.target.value)} /></label>
        {col.type !== 'title' && (
          <label className="lbl">Type
            <select className="field" value={type} onChange={(e) => setType(e.target.value as Column['type'])}>
              {TYPES.map((t) => <option key={t.v} value={t.v}>{t.label}</option>)}
            </select>
          </label>
        )}
        {(type === 'select' || type === 'multi_select') && (
          <label className="lbl">Options, one per line<textarea className="field" rows={4} value={opts} onChange={(e) => setOpts(e.target.value)} /></label>
        )}
        {type === 'relation' && (
          <label className="lbl">Link to rows of
            <select className="field" value={rel} onChange={(e) => setRel(e.target.value)}>
              {dbs.map((d) => <option key={d.id} value={d.id}>{d.title || 'Untitled'}{d.id === dbId ? ' (this database)' : ''}</option>)}
            </select>
          </label>
        )}
        <p className="muted small">Changing a type or removing a column never deletes the values already in it.</p>
        <div className="row-btns">
          <button type="submit" className="btn-primary">Save</button>
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          {!DEMO && !isNew && FILLABLE.includes(col.type) && <button type="button" className="btn-secondary" onClick={() => onFill(col)}>✦ Fill with AI</button>}
          {!isNew && col.type !== 'title' && <button type="button" className="btn-quiet danger" onClick={() => onRemove(col)}>Hide column</button>}
        </div>
      </form>
    </div>
  );
}

function ViewEditor({ view, schema, canRemove, onSave, onRemove, onClose }: {
  view: View; schema: Column[]; canRemove: boolean; onSave: (v: View) => void; onRemove: (v: View) => void; onClose: () => void;
}) {
  const [name, setName] = useState(view.name);
  const [groupBy, setGroupBy] = useState(view.groupBy ?? '');
  const [dateCol, setDateCol] = useState(view.dateCol ?? '');
  const groupable = schema.filter((c) => c.type === 'select' || c.type === 'checkbox');
  const dated = schema.filter((c) => c.type === 'date');
  return (
    <div className="modal-back" onClick={onClose}>
      <form
        className="modal"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          onSave({ ...view, name: name.trim(), groupBy: groupBy || undefined, dateCol: dateCol || undefined });
        }}
      >
        <h3>{VIEW_LABEL[view.type]} view</h3>
        <label className="lbl">Name<input className="field" autoFocus value={name} onChange={(e) => setName(e.target.value)} /></label>
        {view.type === 'board' && (
          groupable.length ? (
            <label className="lbl">Group by
              <select className="field" value={groupBy} onChange={(e) => setGroupBy(e.target.value)}>
                <option value="">Choose a field</option>
                {groupable.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
          ) : <p className="muted">Add a Select or Checkbox column first, then group by it here.</p>
        )}
        {view.type === 'calendar' && (
          dated.length ? (
            <label className="lbl">Date field
              <select className="field" value={dateCol} onChange={(e) => setDateCol(e.target.value)}>
                <option value="">Choose a field</option>
                {dated.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
          ) : <p className="muted">Add a Date column first, then pick it here.</p>
        )}
        <div className="row-btns">
          <button type="submit" className="btn-primary">Save</button>
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          {canRemove && <button type="button" className="btn-quiet danger" onClick={() => onRemove(view)}>Delete view</button>}
        </div>
      </form>
    </div>
  );
}
