// Several sorts for a view: the first decides, the next ones break ties.
import type { Column, SortRule } from '../../shared/dbcore';
import './toolbar.css';

export function SortMenu({ schema, sorts, onChange, onClose }: {
  schema: Column[];
  sorts: SortRule[];
  onChange: (s: SortRule[]) => void;
  onClose: () => void;
}) {
  const live = sorts.filter((s) => schema.some((c) => c.id === s.col));
  const set = (i: number, p: Partial<SortRule>) => onChange(live.map((s, j) => (j === i ? { ...s, ...p } : s)));
  const move = (i: number, d: -1 | 1) => {
    const n = [...live];
    [n[i], n[i + d]] = [n[i + d], n[i]];
    onChange(n);
  };
  const unused = schema.find((c) => !live.some((s) => s.col === c.id));
  return (
    <div className="tb-panel" role="region" aria-label="Sorts">
      <div className="tb-panel-head">
        <strong>Sort</strong>
        <button className="btn-quiet" onClick={onClose}>Close</button>
      </div>
      {!live.length && <p className="muted fb-empty">No sorts. Rows keep the order they were added in.</p>}
      <ol className="sm-list">
        {live.map((s, i) => (
          <li key={i} className="fb-rule">
            <select className="field" aria-label={`Sort ${i + 1} property`} value={s.col} onChange={(e) => set(i, { col: e.target.value })}>
              {schema.map((c) => <option key={c.id} value={c.id}>{c.name || 'Untitled'}</option>)}
            </select>
            <select className="field" aria-label={`Sort ${i + 1} direction`} value={s.dir} onChange={(e) => set(i, { dir: Number(e.target.value) as 1 | -1 })}>
              <option value={1}>Ascending</option>
              <option value={-1}>Descending</option>
            </select>
            <span className="sm-btns">
              <button className="btn-quiet" aria-label={`Move sort ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
              <button className="btn-quiet" aria-label={`Move sort ${i + 1} down`} disabled={i === live.length - 1} onClick={() => move(i, 1)}>↓</button>
              <button className="btn-quiet fb-x" aria-label={`Remove sort ${i + 1}`} onClick={() => onChange(live.filter((_, j) => j !== i))}>×</button>
            </span>
          </li>
        ))}
      </ol>
      <div className="fb-add">
        {unused && <button className="btn-quiet" onClick={() => onChange([...live, { col: unused.id, dir: 1 }])}>+ Add sort</button>}
        {live.length > 0 && <button className="btn-quiet" onClick={() => onChange([])}>Remove all sorts</button>}
      </div>
    </div>
  );
}
