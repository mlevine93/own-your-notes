// The property lines under a row's title on board, gallery and list cards.
import { cellText, statusGroup, type Column, type Computer, type View } from '../../shared/dbcore';
import type { Row } from './shared';

/** Columns shown on cards: everything but the title, minus hidden ones, at most `max`. */
export function cardCols(schema: Column[], view: View, skip: string[] = [], max = 4): Column[] {
  const hidden = new Set([...(view.hidden ?? []), ...skip]);
  return schema.filter((c) => c.type !== 'title' && !hidden.has(c.id)).slice(0, max);
}

export function CardProps({ row, cols, comp, inline = false }: { row: Row; cols: Column[]; comp: Computer; inline?: boolean }) {
  return (
    <>
      {cols.map((c) => {
        const v = comp.value(row.id, c);
        if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) return null;
        let body: React.ReactNode;
        if (c.type === 'relation' && Array.isArray(v)) body = (v as string[]).map((id) => comp.row(id)?.title).filter(Boolean).join(', ');
        else if (c.type === 'status') body = <span className={`pill status-${statusGroup(c, v)}`}>{String(v)}</span>;
        else if (c.type === 'select' || c.type === 'multi_select') body = (Array.isArray(v) ? v : [v]).map((x) => <span key={String(x)} className="pill">{String(x)}</span>);
        else body = cellText(c, comp.display(c, v));
        if (body === '') return null;
        return inline ? (
          <span key={c.id} className="card-prop inline" title={c.name}>{body}</span>
        ) : (
          <div key={c.id} className="card-prop"><span className="muted">{c.name}</span> {body}</div>
        );
      })}
    </>
  );
}
