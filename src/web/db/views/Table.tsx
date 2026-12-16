import { open, type ViewProps } from '../shared';
import { Cell, CellInput } from '../cells';

/* ---------- table ---------- */

export function TableView({ schema, rows, view, patchView, onEditCol, saveRow, addRow, tree, onAddOption, comp }: ViewProps) {
  const sort = view.sorts?.[0] ?? view.sort ?? null;
  const onSort = (col: string) => {
    const s = sort;
    const next = s?.col === col ? (s.dir === 1 ? { col, dir: -1 as const } : null) : { col, dir: 1 as const };
    patchView({ sort: null, sorts: next ? [next] : [] });
  };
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
                      <Cell col={c} value={comp.value(r.id, c)} onCommit={(v) => saveRow(r.id, { props: { [c.id]: v } })} tree={tree} onAddOption={onAddOption} />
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

