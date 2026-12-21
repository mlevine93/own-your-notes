import { groupRows, groupable, isComputed, NO_VALUE, type Column, type Group, type PropValue } from '../../../shared/dbcore';
import { useRowLimit, firstRows, MoreRows } from '../MoreRows';
import { open, type Row, type ViewProps } from '../shared';
import { NameInput, useNaming } from '../naming';
import { CardProps, cardCols } from '../CardProps';
import './views.css';

/* ---------- list ---------- */

/** The value a new row gets when it is added inside a group, or undefined when the group can't be set (dates by month, computed columns). */
export function groupValue(col: Column, g: Group<any>): PropValue | undefined {
  if (isComputed(col) || col.type === 'created_time' || col.type === 'edited_time') return undefined;
  if (g.key === NO_VALUE) return undefined;
  if (col.type === 'checkbox') return g.value;
  if (g.value === null || g.value === undefined) return undefined;
  return g.value;
}

export function ListView({ view, schema, rows, saveRow, addRow, comp, fresh }: ViewProps) {
  const [limit, more] = useRowLimit(view.id);
  const { naming, add, done } = useNaming(addRow);
  const col = schema.find((c) => c.id === view.groupBy && groupable(c, false));
  const props = cardCols(schema, view, col ? [col.id] : [], 5);
  const line = (r: Row) => (
    <li key={r.id} className="list-row" data-row={r.id}>
      {naming === r.id ? (
        <NameInput row={r} saveRow={saveRow} onDone={done} />
      ) : (
        <a className="list-title" href={`/p/${r.id}`} onClick={(e) => open(e, r.id)}>
          {r.icon && <span aria-hidden="true">{r.icon}</span>}
          {r.title || 'Untitled'}
        </a>
      )}
      <span className="list-props"><CardProps row={r} cols={props} comp={comp} inline /></span>
    </li>
  );

  if (!col) {
    return (
      <div className="list-view" aria-label="List">
        {rows.length ? <ul className="list-rows">{firstRows(rows, limit, fresh).map(line)}</ul> : <p className="muted list-empty">No rows yet.</p>}
        <MoreRows shown={firstRows(rows, limit, fresh).length} total={rows.length} onMore={more} />
        <button className="list-add" onClick={() => void add({})}>+ New</button>
      </div>
    );
  }

  const groups = groupRows(col, rows, comp).filter((g) => g.key !== NO_VALUE || g.rows.length);
  return (
    <div className="list-view" aria-label={`List grouped by ${col.name}`}>
      {groups.map((g) => {
        const v = groupValue(col, g);
        return (
          <section key={g.key} className="list-group" aria-label={g.label}>
            <header className="list-group-head">
              <span className={g.key === NO_VALUE ? 'pill none' : 'pill'}>{g.label}</span>
              <span className="muted small">{g.rows.length}</span>
            </header>
            {g.rows.length > 0 && <ul className="list-rows">{firstRows(g.rows, limit, fresh).map(line)}</ul>}
            <MoreRows shown={firstRows(g.rows, limit, fresh).length} total={g.rows.length} onMore={more} label={g.label} />
            {v !== undefined && (
              <button className="list-add" aria-label={`New row in ${g.label}`} onClick={() => void add({ [col.id]: v })}>+ New</button>
            )}
          </section>
        );
      })}
      <button className="list-add" onClick={() => void add({})}>+ New</button>
    </div>
  );
}
