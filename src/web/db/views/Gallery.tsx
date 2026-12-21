import type { Column, View } from '../../../shared/dbcore';
import { useRowLimit, firstRows, MoreRows } from '../MoreRows';
import { open, type Row, type ViewProps } from '../shared';
import { NameInput, useNaming } from '../naming';
import { CardProps, cardCols } from '../CardProps';
import './views.css';

/* ---------- gallery ---------- */

// Same palette as page covers (PageView.tsx coverStyle, COVER_COLORS in server/routes.ts).
const COVER_HEX: Record<string, string> = { teal: '#006778', coral: '#ff7849', gold: '#d7a22a', sand: '#e8e1d0', green: '#cfe8d6', blue: '#d6e2f7', ink: '#101820' };
const IMAGE = /\.(png|jpe?g|gif|webp|avif|svg|bmp)(\?|#|$)/i;

export type CardImage = { color: string } | { src: string } | null;

/** The picture at the top of a gallery card: the row's cover, the first image in a files column, or nothing. */
export function cardImage(row: Pick<Row, 'cover' | 'props'>, preview: string | undefined, schema: Column[]): CardImage {
  const mode = preview ?? 'cover';
  if (mode === 'none') return null;
  if (mode === 'cover') {
    const c = row.cover;
    if (!c) return null;
    if (c.startsWith('color:')) return { color: COVER_HEX[c.slice(6)] ?? COVER_HEX.sand };
    if (c.startsWith('/files/') || c.startsWith('https://')) return { src: c };
    return null;
  }
  const col = schema.find((x) => x.id === mode && x.type === 'files');
  if (!col) return null;
  const files = Array.isArray(row.props[col.id]) ? (row.props[col.id] as unknown[]) : [];
  for (const f of files) {
    const ref = typeof f === 'string' ? { name: f, url: f } : (f as { name?: string; url?: string } | null);
    const url = ref?.url ?? '';
    if (!(url.startsWith('/files/') || url.startsWith('https://'))) continue;
    if (IMAGE.test(ref?.name ?? '') || IMAGE.test(url)) return { src: url };
  }
  return null;
}

/** Whether a gallery shows a picture area at all. */
export const showsImage = (view: View) => (view.preview ?? 'cover') !== 'none';

export function GalleryView({ view, schema, rows, saveRow, addRow, comp, fresh }: ViewProps) {
  const [limit, more] = useRowLimit(view.id);
  const { naming, add, done } = useNaming(addRow);
  const drawn = firstRows(rows, limit, fresh);
  const props = cardCols(schema, view, view.preview && view.preview !== 'cover' ? [view.preview] : [], 4);
  const pic = showsImage(view);
  return (
    <div className="gallery" aria-label="Gallery">
      {drawn.map((r) => {
        const img = pic ? cardImage(r, view.preview, schema) : null;
        return (
          <article key={r.id} className="gal-card" data-row={r.id} aria-label={r.title || 'Untitled'}>
            {pic && (img && 'src' in img ? (
              <img className="gal-img" src={img.src} alt="" loading="lazy" />
            ) : (
              <div className="gal-img" data-testid="card-cover" style={img && 'color' in img ? { background: img.color } : undefined} />
            ))}
            <div className="gal-body">
              {naming === r.id ? (
                <NameInput row={r} saveRow={saveRow} onDone={done} />
              ) : (
                <a className="gal-title" href={`/p/${r.id}`} onClick={(e) => open(e, r.id)}>
                  {r.icon && <span aria-hidden="true">{r.icon} </span>}
                  {r.title || 'Untitled'}
                </a>
              )}
              <CardProps row={r} cols={props} comp={comp} />
            </div>
          </article>
        );
      })}
      <button className="gal-new" onClick={() => void add({})}>+ New</button>
      <MoreRows shown={drawn.length} total={rows.length} onMore={more} />
    </div>
  );
}
