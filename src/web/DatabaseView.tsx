import { useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, clientId, type Column } from './api';
import { navigate } from './router';

type Row = { id: string; title: string; props: Record<string, any>; head_rev: number; position: number; updated_at: number };
const TYPES: { v: Column['type']; label: string }[] = [
  { v: 'text', label: 'Text' },
  { v: 'number', label: 'Number' },
  { v: 'checkbox', label: 'Checkbox' },
  { v: 'date', label: 'Date' },
  { v: 'select', label: 'Select' },
  { v: 'url', label: 'Link' },
];

export function DatabaseView({ id, onTreeChange }: { id: string; onTreeChange: () => void }) {
  const [schema, setSchema] = useState<Column[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [sort, setSort] = useState<{ col: string; dir: 1 | -1 } | null>(null);
  const [filter, setFilter] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [editCol, setEditCol] = useState<Column | null>(null);

  const load = () =>
    api.database(id).then((d) => {
      setSchema(d.page.schema ?? []);
      setRows(d.rows);
    }).catch((e) => setErr(e.message));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const shown = useMemo(() => {
    let r = rows;
    if (filter.trim()) {
      const f = filter.toLowerCase();
      r = r.filter((x) => x.title.toLowerCase().includes(f) || Object.values(x.props).some((v) => String(v ?? '').toLowerCase().includes(f)));
    }
    if (sort) {
      const get = (x: Row) => (sort.col === 'title' ? x.title : x.props[sort.col]);
      r = [...r].sort((a, b) => {
        const av = get(a), bv = get(b);
        if (av === bv) return 0;
        if (av === null || av === undefined || av === '') return 1;
        if (bv === null || bv === undefined || bv === '') return -1;
        return (av > bv ? 1 : -1) * sort.dir;
      });
    }
    return r;
  }, [rows, sort, filter]);

  // Latest row values, and one save at a time per row, so quick edits never race each other.
  const rowsRef = useRef<Row[]>([]);
  rowsRef.current = rows;
  const queues = useRef(new Map<string, Promise<void>>());
  const saveRow = (rowId: string, patch: { title?: string; props?: Record<string, any> }) => {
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
        const res = await api.save(rowId, { baseRev: cur.head_rev, title: cur.title, props: cur.props, clientId });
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

  const addRow = async () => {
    const p = await api.create({ parentId: id, title: '', props: {} });
    setRows((rs) => [...rs, { id: p.id, title: '', props: {}, head_rev: p.head_rev, position: 0, updated_at: Date.now() }]);
    onTreeChange();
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

  return (
    <section className="db" aria-label="Database">
      <div className="db-tools">
        <input className="field" placeholder="Filter rows" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter rows" />
        <span className="muted">{shown.length} of {rows.length} rows</span>
        <button className="btn-secondary" onClick={() => setEditCol({ id: `c${Date.now().toString(36)}`, name: '', type: 'text' })}>Add column</button>
      </div>
      {err && <div className="error-banner" role="alert">{err} <button className="link" onClick={() => setErr(null)}>Dismiss</button></div>}
      <div className="table-scroll">
        <table className="db-table">
          <thead>
            <tr>
              {schema.map((c) => (
                <th key={c.id} scope="col">
                  <button className="th-btn" onClick={() => setSort((s) => (s?.col === c.id ? (s.dir === 1 ? { col: c.id, dir: -1 } : null) : { col: c.id, dir: 1 }))} title="Sort">
                    {c.name}
                    {sort?.col === c.id ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}
                  </button>
                  <button className="th-edit" aria-label={`Edit column ${c.name}`} onClick={() => setEditCol(c)}>⋯</button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.id}>
                {schema.map((c) => (
                  <td key={c.id} className={c.type === 'number' ? 'num' : ''}>
                    {c.type === 'title' ? (
                      <div className="title-cell">
                        <CellInput value={r.title} onCommit={(v) => saveRow(r.id, { title: v })} placeholder="Untitled" />
                        <a className="open" href={`/p/${r.id}`} onClick={(e) => { e.preventDefault(); navigate(`/p/${r.id}`); }}>Open</a>
                      </div>
                    ) : (
                      <Cell col={c} value={r.props[c.id]} onCommit={(v) => saveRow(r.id, { props: { [c.id]: v } })} />
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <button className="btn-secondary add-row" onClick={addRow}>New row</button>
      {editCol && (
        <ColumnEditor
          col={editCol}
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
        />
      )}
    </section>
  );
}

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

function Cell({ col, value, onCommit }: { col: Column; value: any; onCommit: (v: any) => void }) {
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

function ColumnEditor({ col, isNew, onSave, onRemove, onClose }: { col: Column; isNew: boolean; onSave: (c: Column) => void; onRemove: (c: Column) => void; onClose: () => void }) {
  const [name, setName] = useState(col.name);
  const [type, setType] = useState(col.type);
  const [opts, setOpts] = useState((col.options ?? []).join('\n'));
  return (
    <div className="modal-back" onClick={onClose}>
      <form
        className="modal"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          const c: Column = { ...col, name: name.trim(), type };
          if (type === 'select') c.options = opts.split('\n').map((s) => s.trim()).filter(Boolean);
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
        {type === 'select' && (
          <label className="lbl">Options, one per line<textarea className="field" rows={4} value={opts} onChange={(e) => setOpts(e.target.value)} /></label>
        )}
        <p className="muted small">Changing a type or removing a column never deletes the values already in it.</p>
        <div className="row-btns">
          <button type="submit" className="btn-primary">Save</button>
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          {!isNew && col.type !== 'title' && <button type="button" className="btn-quiet danger" onClick={() => onRemove(col)}>Hide column</button>}
        </div>
      </form>
    </div>
  );
}
