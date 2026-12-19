import { useState } from 'react';
import { groupable as canGroup, type Column, type View, type Computer, type DbInfo } from '../../shared/dbcore';
import { VIEW_LABEL } from './shared';
import { ExtraViewSettings } from './views/ViewSettings';

export function ViewEditor({ view, schema, canRemove, onSave, onRemove, onDuplicate, onClose, comp, db }: {
  view: View; schema: Column[]; canRemove: boolean; onSave: (v: View) => void; onRemove: (v: View) => void; onDuplicate?: (v: View) => void; onClose: () => void; comp?: Computer; db?: DbInfo;
}) {
  const [draft, setDraft] = useState<View>(view);
  const [name, setName] = useState(view.name);
  const [groupBy, setGroupBy] = useState(view.groupBy ?? '');
  const [dateCol, setDateCol] = useState(view.dateCol ?? '');
  const groupable = schema.filter((c) => canGroup(c, true));
  const dated = schema.filter((c) => c.type === 'date');
  return (
    <div className="modal-back" onClick={onClose}>
      <form
        className="modal"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          onSave(
            view.type === 'board' || view.type === 'calendar'
              ? { ...draft, name: name.trim(), groupBy: groupBy || undefined, dateCol: dateCol || undefined }
              : { ...draft, name: name.trim() },
          );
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
          ) : <p className="muted">Add a Select, Status, Checkbox, Person or Multi-select column first, then group by it here.</p>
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
        {view.type === 'table' && (
          <label className="small">
            <input type="checkbox" checked={!!draft.freeze} onChange={(e) => setDraft((d) => ({ ...d, freeze: e.target.checked || undefined }))} /> Keep the first column in place when scrolling sideways
          </label>
        )}
        <ExtraViewSettings view={draft} schema={schema} comp={comp} db={db} onChange={(p) => setDraft((d) => ({ ...d, ...p }))} />
        <div className="row-btns">
          <button type="submit" className="btn-primary">Save</button>
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          {onDuplicate && <button type="button" className="btn-quiet" onClick={() => onDuplicate(view)}>Duplicate view</button>}
          {canRemove && <button type="button" className="btn-quiet danger" onClick={() => onRemove(view)}>Delete view</button>}
        </div>
      </form>
    </div>
  );
}
