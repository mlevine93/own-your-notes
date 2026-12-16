import { useEffect, useState } from 'react';
import type { Column } from '../../shared/dbcore';
import type { TreeItem } from '../api';
import { open } from './shared';

export const TYPES: { v: Column['type']; label: string }[] = [
  { v: 'text', label: 'Text' },
  { v: 'number', label: 'Number' },
  { v: 'checkbox', label: 'Checkbox' },
  { v: 'date', label: 'Date' },
  { v: 'select', label: 'Select' },
  { v: 'multi_select', label: 'Multi-select' },
  { v: 'url', label: 'Link' },
  { v: 'relation', label: 'Relation (link rows of a database)' },
];

/* ---------- cells ---------- */

export function CellInput({ value, onCommit, placeholder, type = 'text', list }: { value: string; onCommit: (v: string) => void; placeholder?: string; type?: string; list?: string }) {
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

export function Cell({ col, value, onCommit, tree, onAddOption }: { col: Column; value: any; onCommit: (v: any) => void; tree: TreeItem[]; onAddOption: (colId: string, opt: string) => void }) {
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
export function asList(v: any): string[] {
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

export function ColumnEditor({ col, tree, dbId, isNew, onSave, onRemove, onClose }: {
  col: Column; tree: TreeItem[]; dbId: string; isNew: boolean; onSave: (c: Column) => void; onRemove: (c: Column) => void; onClose: () => void;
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
          {!isNew && col.type !== 'title' && <button type="button" className="btn-quiet danger" onClick={() => onRemove(col)}>Hide column</button>}
        </div>
      </form>
    </div>
  );
}

