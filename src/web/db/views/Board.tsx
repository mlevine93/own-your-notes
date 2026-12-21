import { useState } from 'react';
import { groupRows, groupable, NO_VALUE, asList, type Group } from '../../../shared/dbcore';
import { useRowLimit, firstRows, MoreRows } from '../MoreRows';
import { open, type ViewProps } from '../shared';
import { NameInput, useNaming } from '../naming';
import { CardProps, cardCols } from '../CardProps';

/* ---------- board ---------- */

export function BoardView({ view, schema, rows, saveRow, addRow, onSettings, comp, fresh }: ViewProps) {
  const col = schema.find((c) => c.id === view.groupBy && groupable(c, true));
  const [over, setOver] = useState<string | null>(null);
  const [limit, more] = useRowLimit(view.id);
  const { naming, add, done } = useNaming(addRow);
  if (!col) {
    return (
      <div className="empty-view">
        <p>A board groups rows into columns by a Select, Status, Checkbox, Person or Multi-select field.</p>
        <button className="btn-secondary" onClick={onSettings}>Choose a field to group by</button>
      </div>
    );
  }
  const all = groupRows(col, rows, comp);
  // An empty "No Stage" lane is just noise in front of the real ones; it comes back once a card has no value.
  const lanes = all.filter((l) => l.key !== NO_VALUE || l.rows.length > 0 || all.length === 1);
  const multi = col.type === 'multi_select' || col.type === 'person';
  const others = cardCols(schema, view, [col.id], 3);
  // Moving a card between lanes of a multi-value field swaps that one value and keeps the others.
  const move = (rowId: string, from: Group | undefined, to: Group) => {
    if (!multi) return saveRow(rowId, { props: { [col.id]: to.value } });
    const cur = asList(rows.find((r) => r.id === rowId)?.props[col.id]).filter((x) => !from || x !== from.key);
    const next = to.key === NO_VALUE ? [] : cur.includes(to.key) ? cur : [...cur, to.key];
    saveRow(rowId, { props: { [col.id]: next.length ? next : null } });
  };

  return (
    <div className="board" aria-label={`Board grouped by ${col.name}`}>
      {lanes.map((l) => {
        const items = firstRows(l.rows, limit, fresh);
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
              const from = lanes.find((x) => x.key === e.dataTransfer.getData('text/x-oyn-lane'));
              if (rowId && from?.key !== l.key) move(rowId, from, l);
            }}
          >
            <header className="lane-head">
              <span className={l.key === NO_VALUE ? 'pill none' : 'pill'}>{l.label}</span>
              <span className="muted small">{l.rows.length}</span>
            </header>
            {items.map((r) => (
              <article
                key={r.id}
                className="board-card"
                draggable
                onDragStart={(e) => { e.dataTransfer.setData('text/x-oyn-row', r.id); e.dataTransfer.setData('text/x-oyn-lane', l.key); e.dataTransfer.effectAllowed = 'move'; }}
              >
                {naming === r.id ? <NameInput row={r} saveRow={saveRow} onDone={done} /> : <a href={`/p/${r.id}`} onClick={(e) => open(e, r.id)}>{r.title || 'Untitled'}</a>}
                <CardProps row={r} cols={others} comp={comp} />
                <label className="touch-move">
                  <span className="sr-only">Move to</span>
                  <select value={l.key} onChange={(e) => move(r.id, l, lanes.find((x) => x.key === e.target.value)!)} aria-label={`Move ${r.title || 'Untitled'} to`}>
                    {lanes.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
                  </select>
                </label>
              </article>
            ))}
            <MoreRows shown={items.length} total={l.rows.length} onMore={more} label={l.label} />
            <button className="add-card" onClick={() => void add(l.key === NO_VALUE ? {} : { [col.id]: l.value })}>+ New</button>
          </section>
        );
      })}
    </div>
  );
}

