// A database: its views as tabs, the toolbar (search, filters, sorts, columns) and the chosen view.
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, type TreeItem } from '../api';
import { Computer, applyView, type Column, type View, type DbInfo, type ViewType } from '../../shared/dbcore';
import { VIEW_LABEL, newId, type Row, type SaveRow, type AddRow, type ViewProps } from './shared';
import { ColumnEditor } from './cells';
import { ViewEditor } from './ViewEditor';
import { TableView } from './views/Table';
import { BoardView } from './views/Board';
import { CalendarView } from './views/Calendar';

/** Views offered in "+ Add view", in menu order. */
const ADDABLE: ViewType[] = ['table', 'board', 'calendar'];

export function DatabaseView({ id, tree, onTreeChange }: { id: string; tree: TreeItem[]; onTreeChange: () => void }) {
  const [schema, setSchema] = useState<Column[]>([]);
  const [views, setViews] = useState<View[]>([]);
  const [viewId, setViewIdState] = useState<string>(() => localStorage.getItem(`oyn:view:${id}`) ?? '');
  const setViewId = (v: string) => {
    setViewIdState(v);
    localStorage.setItem(`oyn:view:${id}`, v);
  };
  const [rows, setRows] = useState<Row[]>([]);
  const [related, setRelated] = useState<DbInfo[]>([]);
  const [title, setTitle] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [editCol, setEditCol] = useState<Column | null>(null);
  const [editView, setEditView] = useState<View | null>(null);
  const [addOpen, setAddOpen] = useState(false);

  const load = () =>
    api.database(id).then((d) => {
      setSchema(d.page.schema ?? []);
      const vs = d.page.views?.length ? d.page.views : [{ id: 'table', name: 'Table', type: 'table' as const }];
      setViews(vs);
      setViewIdState((cur) => (vs.some((v) => v.id === cur) ? cur : vs[0].id));
      setRows(d.rows);
      setRelated(d.related ?? []);
      setTitle(d.page.title);
    }).catch((e) => setErr(e.message));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const view = views.find((v) => v.id === viewId) ?? views[0];

  // Views save straight away, except filter typing, which waits for a pause.
  const viewTimer = useRef<number | undefined>(undefined);
  const saveViews = (next: View[], wait = 0) => {
    setViews(next);
    window.clearTimeout(viewTimer.current);
    viewTimer.current = window.setTimeout(() => {
      api.setViews(id, next).catch((e) => setErr((e as Error).message));
    }, wait);
  };
  const patchView = (p: Partial<View>, wait = 0) => view && saveViews(views.map((v) => (v.id === view.id ? { ...v, ...p } : v)), wait);

  // Rows of linked databases that point back at this one see this database's live edits too.
  const db: DbInfo = useMemo(() => ({ id, title, schema, rows }), [id, title, schema, rows]);
  const comp = useMemo(() => new Computer([db, ...related.filter((r) => r.id !== id)]), [db, related, id]);
  const shown = useMemo(() => (view ? (applyView(db, comp, view) as Row[]) : rows), [db, comp, view, rows]);

  // Latest row values, and one save at a time per row, so quick edits never race each other.
  const rowsRef = useRef<Row[]>([]);
  rowsRef.current = rows;
  const queues = useRef(new Map<string, Promise<void>>());
  const saveRow: SaveRow = (rowId, patch) => {
    setRows((rs) => {
      const n = rs.map((r) => (r.id === rowId ? { ...r, ...(patch.title !== undefined ? { title: patch.title } : {}), props: patch.props ? { ...r.props, ...patch.props } : r.props } : r));
      rowsRef.current = n;
      return n;
    });
    const prev = queues.current.get(rowId) ?? Promise.resolve();
    const job = prev.then(async () => {
      const cur = rowsRef.current.find((r) => r.id === rowId);
      if (!cur) return;
      try {
        const res = await api.patch(rowId, { title: cur.title, props: cur.props });
        setRows((rs) => {
          const n = rs.map((r) => (r.id === rowId ? { ...r, head_rev: res.rev, updated_at: Date.now() } : r));
          rowsRef.current = n;
          return n;
        });
        if (patch.title !== undefined) onTreeChange();
        // A two-way relation also changed the linked rows; fetch them.
        if (patch.props && schema.some((c) => c.type === 'relation' && c.backCol && c.id in patch.props!)) void load();
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          setErr('That row was changed somewhere else. Your edit is kept in the row’s History; showing the newest values.');
        } else setErr((e as Error).message);
        await load();
      }
    });
    queues.current.set(rowId, job);
  };

  const addRow: AddRow = async (props = {}) => {
    try {
      const p = await api.create({ parentId: id, title: '', props });
      setRows((rs) => [...rs, { id: p.id, title: '', props, head_rev: p.head_rev, position: 0, created_at: p.created_at, updated_at: p.updated_at }]);
      // Two-way relations may have changed rows in other databases.
      if (Object.keys(props).length) void load();
      onTreeChange();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const saveSchema = async (next: Column[]) => {
    setSchema(next);
    try {
      await api.setSchema(id, next);
    } catch (e) {
      setErr((e as Error).message);
      void load();
    }
  };
  const addOption = (colId: string, opt: string) => void saveSchema(schema.map((c) => (c.id === colId ? { ...c, options: [...(c.options ?? []), opt] } : c)));

  const addView = (type: View['type']) => {
    setAddOpen(false);
    const v: View = { id: newId('v'), name: VIEW_LABEL[type], type };
    if (type === 'board') v.groupBy = schema.find((c) => c.type === 'select')?.id ?? schema.find((c) => c.type === 'checkbox')?.id;
    if (type === 'calendar') v.dateCol = schema.find((c) => c.type === 'date')?.id;
    saveViews([...views, v]);
    setViewId(v.id);
  };

  const viewProps = (v: View): ViewProps => ({
    dbId: id,
    view: v,
    schema,
    rows: shown,
    db,
    comp,
    saveRow,
    addRow,
    patchView: (p) => patchView(p),
    onSettings: () => setEditView(v),
    onEditCol: setEditCol,
    onAddOption: addOption,
    tree,
  });

  return (
    <section className="db" aria-label="Database">
      <div className="view-tabs" role="tablist" aria-label="Views">
        {views.map((v) => (
          <button key={v.id} role="tab" aria-selected={v.id === view?.id} className={v.id === view?.id ? 'on' : ''} onClick={() => setViewId(v.id)} onDoubleClick={() => setEditView(v)}>
            {v.name}
          </button>
        ))}
        <div className="menu-wrap">
          <button className="btn-quiet" onClick={() => setAddOpen((o) => !o)} aria-expanded={addOpen}>+ Add view</button>
          {addOpen && (
            <div className="menu left" role="menu">
              {ADDABLE.map((t) => (
                <button key={t} role="menuitem" onClick={() => addView(t)}>{VIEW_LABEL[t]}</button>
              ))}
            </div>
          )}
        </div>
      </div>
      <div className="db-tools">
        <input className="field" placeholder="Filter rows" value={view?.filter ?? ''} onChange={(e) => patchView({ filter: e.target.value }, 600)} aria-label="Filter rows" />
        <span className="muted">{shown.length} of {rows.length} rows</span>
        <button className="btn-secondary" onClick={() => setEditCol({ id: newId('c'), name: '', type: 'text' })}>Add column</button>
        {view && <button className="btn-quiet" onClick={() => setEditView(view)}>View settings</button>}
      </div>
      {err && <div className="error-banner" role="alert">{err} <button className="link" onClick={() => setErr(null)}>Dismiss</button></div>}

      {view && <ViewBody {...viewProps(view)} />}

      {editCol && (
        <ColumnEditor
          col={editCol}
          tree={tree}
          dbId={id}
          isNew={!schema.some((c) => c.id === editCol.id)}
          onClose={() => setEditCol(null)}
          onSave={(c) => {
            const exists = schema.some((x) => x.id === c.id);
            void saveSchema(exists ? schema.map((x) => (x.id === c.id ? c : x)) : [...schema, c]);
            setEditCol(null);
          }}
          onRemove={(c) => {
            void saveSchema(schema.filter((x) => x.id !== c.id));
            setEditCol(null);
          }}
        />
      )}
      {editView && (
        <ViewEditor
          view={editView}
          schema={schema}
          canRemove={views.length > 1}
          onClose={() => setEditView(null)}
          onSave={(v) => {
            saveViews(views.map((x) => (x.id === v.id ? v : x)));
            setEditView(null);
          }}
          onRemove={(v) => {
            const next = views.filter((x) => x.id !== v.id);
            saveViews(next);
            setViewId(next[0].id);
            setEditView(null);
          }}
        />
      )}
    </section>
  );
}

/** Picks the component for a view type. New view types are added here and to ADDABLE. */
function ViewBody(p: ViewProps) {
  switch (p.view.type) {
    case 'board':
      return <BoardView {...p} />;
    case 'calendar':
      return <CalendarView {...p} />;
    default:
      return <TableView {...p} />;
  }
}
