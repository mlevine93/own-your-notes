// Which columns a view shows, and (for tables) which column it groups rows by.
import { groupable, type Column } from '../../shared/dbcore';
import './toolbar.css';

export function PropertiesMenu({ schema, hidden, onChange, onClose, subItems, onSubItems }: {
  schema: Column[];
  hidden: string[];
  onChange: (hidden: string[]) => void;
  onClose: () => void;
  /** whether sub-items are on, and how to turn them on or off (left out where it can't be changed) */
  subItems?: boolean;
  onSubItems?: (on: boolean) => void;
}) {
  const off = new Set(hidden);
  const others = schema.filter((c) => c.type !== 'title');
  return (
    <div className="tb-panel" role="region" aria-label="Properties">
      <div className="tb-panel-head">
        <strong>Properties</strong>
        <button className="btn-quiet" onClick={onClose}>Close</button>
      </div>
      <ul className="pm-list">
        {schema.map((c) => (
          <li key={c.id}>
            <label className="pm-item">
              <input
                type="checkbox"
                checked={c.type === 'title' || !off.has(c.id)}
                disabled={c.type === 'title'}
                onChange={(e) => onChange(e.target.checked ? hidden.filter((h) => h !== c.id) : [...hidden.filter((h) => h !== c.id), c.id])}
              />
              <span>{c.name || 'Untitled'}</span>
              {c.type === 'title' && <span className="muted pm-note">always shown</span>}
            </label>
          </li>
        ))}
      </ul>
      {others.length > 0 && (
        <div className="fb-add">
          <button className="btn-quiet" onClick={() => onChange([])}>Show all</button>
          <button className="btn-quiet" onClick={() => onChange(others.map((c) => c.id))}>Hide all</button>
        </div>
      )}
      {onSubItems && (
        <div className="pm-sub">
          <label className="pm-item">
            <input type="checkbox" checked={!!subItems} onChange={(e) => onSubItems(e.target.checked)} />
            <span>Nest rows as sub-items</span>
          </label>
          <p className="muted small">
            {subItems
              ? 'Rows nest under their Parent item in tables. Turning this off keeps the Parent item and Sub-items properties and their values.'
              : 'Adds Parent item and Sub-items properties, and nests rows under their parent in tables.'}
          </p>
        </div>
      )}
    </div>
  );
}

/** Group a table's rows by a column, or not at all. */
export function GroupControl({ schema, value, onChange }: { schema: Column[]; value: string | undefined; onChange: (colId: string | undefined) => void }) {
  const cols = schema.filter((c) => groupable(c, false));
  const cur = cols.some((c) => c.id === value) ? value! : '';
  return (
    <label className="tb-group">
      <span>Group</span>
      <select className="field" aria-label="Group by" value={cur} onChange={(e) => onChange(e.target.value || undefined)}>
        <option value="">None</option>
        {cols.map((c) => <option key={c.id} value={c.id}>{c.name || 'Untitled'}</option>)}
      </select>
    </label>
  );
}
