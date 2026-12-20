import { useState } from 'react';
import { groupable as canGroup, kindOf, TINTS, type Column, type View, type Computer, type DbInfo, type ColorRule, type Tint } from '../../shared/dbcore';
import { RuleEditor, defaultRule } from './FilterBar';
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
        {view.type === 'table' && comp && db && (
          <ColorRules
            rules={draft.colors ?? []}
            schema={schema}
            kindOfCol={(c) => kindOf(c, comp, db)}
            onChange={(colors) => setDraft((d) => ({ ...d, colors: colors.length ? colors : undefined }))}
          />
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

const TINT_LABEL: Record<Tint, string> = { gray: 'Gray', brown: 'Brown', orange: 'Orange', yellow: 'Yellow', green: 'Green', blue: 'Blue', purple: 'Purple', pink: 'Pink', red: 'Red' };

/** Conditional color: rows that match a rule get its color (the first matching rule wins). */
function ColorRules({ rules, schema, kindOfCol, onChange }: { rules: ColorRule[]; schema: Column[]; kindOfCol: (c: Column) => import('../../shared/dbcore').Kind; onChange: (r: ColorRule[]) => void }) {
  const first = schema[0];
  return (
    <fieldset className="color-rules">
      <legend className="small">Color rows</legend>
      {rules.map((r, i) => (
        <div className="color-rule" key={i} role="group" aria-label={`Color rule ${i + 1}`}>
          <select
            className={`field tint-pick row-tint-${r.color}`}
            aria-label="Color"
            value={r.color}
            onChange={(e) => onChange(rules.map((x, j) => (j === i ? { ...x, color: e.target.value as Tint } : x)))}
          >
            {TINTS.map((t) => <option key={t} value={t}>{TINT_LABEL[t]}</option>)}
          </select>
          <span className="small muted">when</span>
          <RuleEditor
            rule={r.rule}
            ctx={{ schema, kindOfCol }}
            onChange={(rule) => onChange(rules.map((x, j) => (j === i ? { ...x, rule } : x)))}
            onRemove={() => onChange(rules.filter((_, j) => j !== i))}
          />
        </div>
      ))}
      {first && (
        <button type="button" className="btn-quiet btn-small" onClick={() => onChange([...rules, { color: TINTS[(rules.length + 5) % TINTS.length], rule: defaultRule(first, kindOfCol(first)) }])}>
          + Add color rule
        </button>
      )}
      {rules.length > 1 && <p className="muted small">When a row matches more than one rule, the first one wins.</p>}
    </fieldset>
  );
}
