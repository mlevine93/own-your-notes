import { useState } from 'react';
import type { Column, View } from '../../shared/dbcore';
import { VIEW_LABEL } from './shared';

export function ViewEditor({ view, schema, canRemove, onSave, onRemove, onClose }: {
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
