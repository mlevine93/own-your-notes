// A database: its views as tabs, the toolbar (search, filters, sorts, columns) and the chosen view.
import { usePeople, peopleMap, useMe } from './people';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type CellComments, type TreeItem } from '../api';
import { useCellReporter } from '../follow';
import { Computer, applyView, type Column, type View, type DbInfo, type ViewType } from '../../shared/dbcore';
import { VIEW_LABEL, newId, type Row, type SaveRow, type AddRow, type ViewProps } from './shared';
import { ColumnEditor } from './cells';
import { FillDialog } from '../AiScreens';
import { ViewEditor } from './ViewEditor';
import { TableView } from './views/Table';
import { BoardView } from './views/Board';
import { CalendarView } from './views/Calendar';
import { ListView } from './views/List';
import { GalleryView } from './views/Gallery';
import { MapView } from './views/Map';
import { TimelineView } from './views/Timeline';
import { ChartView } from './views/Chart';
import { FilterBar, FilterChips, countRules } from './FilterBar';
import { SortMenu } from './SortMenu';
import { uuid } from '../uuid';
import { PropertiesMenu, GroupControl } from './PropertiesMenu';
import { TemplatesMenu } from './TemplatesMenu';
import { AutomationsMenu } from './AutomationsMenu';
import { FormsMenu } from './FormsMenu';
import { DEMO } from '../demo';
import { kindOf, subItemsCol } from '../../shared/dbcore';
import { keepDatabase, keptDatabase, unreachable, type DbCopy } from '../offline';
import { queueRowEdit, sendRowEdit, waitingRows, dropRowEdit, queueRowAdd, waitingAdds } from './rowqueue';

const when = (t: number) => new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** Views offered in "+ Add view", in menu order. */
const ADDABLE: ViewType[] = ['table', 'board', 'calendar', 'list', 'gallery', 'timeline', 'chart', 'map'];

/**
 * inline: shown inside another page (an inline database or linked view block).
 * startView: the view to open on until the person picks another here (remembered per block view).
 */
export function DatabaseView({ id, tree, onTreeChange, inline = false, startView }: { id: string; tree: TreeItem[]; onTreeChange: () => void; inline?: boolean; startView?: string }) {
  const [schema, setSchema] = useState<Column[]>([]);
  const [views, setViews] = useState<View[]>([]);
  const viewKey = startView ? `oyn:view:${id}@${startView}` : `oyn:view:${id}`;
  const [viewId, setViewIdState] = useState<string>(() => localStorage.getItem(viewKey) ?? startView ?? '');
  const setViewId = (v: string) => {
    setViewIdState(v);
    localStorage.setItem(viewKey, v);
  };
  const [rows, setRows] = useState<Row[]>([]);
  const [related, setRelated] = useState<DbInfo[]>([]);
  const [title, setTitle] = useState('');
  // Which database is on screen. Until it has arrived there is nothing to click: "+ Add view" pressed that
  // early would save a list with only the new view, and the views already there would be gone.
  const [loadedId, setLoadedId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [editCol, setEditCol] = useState<Column | null>(null);
  const [editView, setEditView] = useState<View | null>(null);
  const [fillCol, setFillCol] = useState<Column | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  /** the toolbar panel that is open: filters, sorts or properties */
  const [panel, setPanel] = useState<'filter' | 'sort' | 'props' | 'templates' | 'automations' | 'forms' | null>(null);
  const togglePanel = (p: 'filter' | 'sort' | 'props' | 'templates' | 'automations' | 'forms') => setPanel((cur) => (cur === p ? null : p));

  const fail = (e: unknown) =>
    setErr(unreachable(e) ? 'Can’t reach the server, so that change wasn’t saved. With no connection you can change values in rows; new rows, properties and views need the connection.' : (e as Error).message);
  /** Set when the server can't be reached: what is shown is this device's copy. */
  const [offline, setOffline] = useState<string | null>(null);
  const [cellComments, setCellComments] = useState<CellComments>({});
  const show = (d: DbCopy) => {
    setSchema(d.page.schema ?? []);
    const vs = d.page.views?.length ? d.page.views : [{ id: 'table', name: 'Table', type: 'table' as const }];
    setViews(vs);
    setViewIdState((cur) => (vs.some((v) => v.id === cur) ? cur : vs[0].id));
    // Edits made on this device that the server hasn't confirmed yet stay on screen.
    const waiting = waitingRows(id);
    const overlay = (r: Row): Row => {
      const w = waiting.get(r.id);
      return w ? { ...r, ...(w.title !== undefined ? { title: w.title } : {}), props: { ...r.props, ...w.props } } : r;
    };
    // Rows added on this device with no connection, not on the server yet.
    const added = waitingAdds(id).filter((a) => !d.rows.some((r) => r.id === a.id));
    setRows([
      ...d.rows.map(overlay),
      ...added.map((a) => overlay({ id: a.id, title: '', props: a.add.props, head_rev: 0, position: 0, created_at: a.add.at, updated_at: a.add.at, created_by: me, edited_by: me })),
    ]);
    setRelated(d.related ?? []);
    setCellComments(d.comments ?? {});
    setTitle(d.page.title);
    setLoadedId(id);
    return { waiting, added };
  };
  const load = () =>
    api.database(id).then((d) => {
      setOffline(null);
      const { waiting, added } = show(d);
      if (!DEMO) void keepDatabase(id, d);
      for (const rowId of waiting.keys()) if (d.rows.some((r) => r.id === rowId)) sendRow(rowId);
      for (const a of added) sendRow(a.id, true);
    }).catch(async (e) => {
      // No connection: open the copy kept on this device.
      const k = !DEMO && unreachable(e) ? await keptDatabase(id) : undefined;
      if (k) {
        show(k.value);
        setOffline(`Can’t reach the server. This is the copy saved on this device on ${when(k.at)}. Changes to values are kept here and sent when the connection is back.`);
      } else setErr(unreachable(e) ? 'Can’t reach the server, and this database hasn’t been saved on this device yet.' : (e as Error).message);
    });
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const view = views.find((v) => v.id === viewId) ?? views[0];

  // Views save straight away, except filter typing, which waits for a pause.
  const viewTimer = useRef<number | undefined>(undefined);
  const pendingViews = useRef<View[] | null>(null);
  const sendViews = (next: View[], keepalive = false) => {
    pendingViews.current = null;
    api.setViews(id, next, keepalive).catch(fail);
  };
  // Clicks save at once; typing in the search box waits for a pause. A waiting change is still sent
  // if the tab closes or the person leaves this database first.
  const saveViews = (next: View[], wait = 0) => {
    setViews(next);
    window.clearTimeout(viewTimer.current);
    if (!wait) return sendViews(next);
    pendingViews.current = next;
    viewTimer.current = window.setTimeout(() => sendViews(next), wait);
  };
  useEffect(() => {
    const flush = () => {
      window.clearTimeout(viewTimer.current);
      if (pendingViews.current) sendViews(pendingViews.current, true);
    };
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  const patchView = (p: Partial<View>, wait = 0) => view && saveViews(views.map((v) => (v.id === view.id ? { ...v, ...p } : v)), wait);

  // Rows of linked databases that point back at this one see this database's live edits too.
  const db: DbInfo = useMemo(() => ({ id, title, schema, rows }), [id, title, schema, rows]);
  const people = usePeople();
  const me = useMe();
  const comp = useMemo(() => {
    const c = new Computer([db, ...related.filter((r) => r.id !== id)], undefined, peopleMap(people));
    c.me = me;
    return c;
  }, [db, related, id, people, me]);
  const shown = useMemo(() => (view ? (applyView(db, comp, view) as Row[]) : rows), [db, comp, view, rows]);

  // Latest row values, and one save at a time per row, so quick edits never race each other.
  const rowsRef = useRef<Row[]>([]);
  rowsRef.current = rows;
  const queues = useRef(new Map<string, Promise<void>>());
  /** Send what is waiting for a row, one request at a time per row. */
  const sendRow = (rowId: string, reloadAfter = false) => {
    const prev = queues.current.get(rowId) ?? Promise.resolve();
    const job = prev.then(async () => {
      try {
        const rev = await sendRowEdit(rowId);
        if (rev === null) return;
        setRows((rs) => {
          const n = rs.map((r) => (r.id === rowId ? { ...r, head_rev: rev, updated_at: Date.now(), edited_by: me ?? r.edited_by } : r));
          rowsRef.current = n;
          return n;
        });
        if (reloadAfter) void load();
      } catch (e) {
        if (unreachable(e)) {
          // Kept on this device; sent again when the connection is back (see the effect below).
          setOffline((o) => o ?? 'Can’t reach the server. Your changes are kept on this device and sent when the connection is back.');
          return;
        }
        dropRowEdit(rowId);
        setErr((e as Error).message);
        await load();
      }
    });
    queues.current.set(rowId, job);
  };
  const saveRow: SaveRow = (rowId, patch) => {
    setRows((rs) => {
      const n = rs.map((r) => (r.id === rowId ? { ...r, ...(patch.title !== undefined ? { title: patch.title } : {}), props: patch.props ? { ...r.props, ...patch.props } : r.props } : r));
      rowsRef.current = n;
      return n;
    });
    queueRowEdit(id, rowId, patch);
    // A two-way relation also changes the linked rows; fetch them after.
    sendRow(rowId, !!patch.props && schema.some((c) => c.type === 'relation' && c.backCol && c.id in patch.props!));
    if (patch.title !== undefined) void queues.current.get(rowId)?.then(onTreeChange);
  };
  // Back online: send what waited, then show the server's newest values.
  useEffect(() => {
    if (!offline) return;
    const retry = () => void load();
    window.addEventListener('online', retry);
    const t = window.setInterval(retry, 10_000);
    return () => {
      window.removeEventListener('online', retry);
      window.clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offline, id]);

  // Rows added or changed elsewhere (another person, a form answer, an automation, the API) show up
  // without reopening: ask the server for a small fingerprint every 10 s while the tab is visible,
  // and reload only when it moved and nothing is being typed or waiting to be sent here.
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    if (DEMO || offline) return;
    let last: string | null = null;
    let busy = false;
    const typing = () => {
      const a = document.activeElement as HTMLElement | null;
      return !!a && !!a.closest('.db') && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName));
    };
    const check = async () => {
      if (busy || document.visibilityState !== 'visible') return;
      busy = true;
      try {
        const { stamp } = await api.dbStamp(id);
        if (last !== null && stamp !== last && !typing() && !waitingRows(id).size && !waitingAdds(id).length) {
          await loadRef.current();
          last = stamp;
        } else if (last === null) last = stamp;
      } catch {
        // No connection: the next try, or the offline copy, takes over.
      } finally {
        busy = false;
      }
    };
    void check();
    const t = window.setInterval(() => void check(), 10_000);
    const onShow = () => void check();
    document.addEventListener('visibilitychange', onShow);
    window.addEventListener('focus', onShow);
    return () => {
      window.clearInterval(t);
      document.removeEventListener('visibilitychange', onShow);
      window.removeEventListener('focus', onShow);
    };
  }, [id, offline]);

  const fresh = useRef(new Set<string>());
  const addRow: AddRow = async (props = {}) => {
    // With no connection the row is made here first and sent when the connection is back.
    const offlineAdd = () => {
      const rowId = uuid();
      try {
        queueRowAdd(id, rowId, props);
      } catch {
        setErr('Can’t reach the server, and this browser has no room to keep a new row.');
        return undefined;
      }
      fresh.current.add(rowId);
      const t = Date.now();
      setRows((rs) => [...rs, { id: rowId, title: '', props, head_rev: 0, position: 0, created_at: t, updated_at: t, created_by: me, edited_by: me }]);
      setOffline((o) => o ?? 'Can’t reach the server. Your changes are kept on this device and sent when the connection is back.');
      return rowId;
    };
    if (offline && !DEMO) return offlineAdd();
    try {
      const p = await api.create({ parentId: id, title: '', props });
      fresh.current.add(p.id);
      setRows((rs) => [...rs, { id: p.id, title: p.title ?? '', props: p.props ?? props, head_rev: p.head_rev, position: 0, created_at: p.created_at, updated_at: p.updated_at, created_by: p.created_by, edited_by: p.edited_by }]);
      // Two-way relations may have changed rows in other databases.
      if (Object.keys(props).length) void load();
      onTreeChange();
      return p.id;
    } catch (e) {
      if (!DEMO && unreachable(e)) return offlineAdd();
      fail(e);
      return undefined;
    }
  };

  const saveSchema = async (next: Column[]) => {
    const renamed = next.some((c) => c.renames);
    // Renames are sent once; they must not be sent again with a later save.
    setSchema(next.map(({ renames: _r, ...c }) => c));
    try {
      await api.setSchema(id, next);
      // The server may have paired a two-way relation (new column ids on both sides) or renamed
      // option values in rows; use its version.
      if (renamed || next.some((c) => c.type === 'relation') || next.length !== schema.length) await load();
    } catch (e) {
      fail(e);
      void load();
    }
  };
  const addOption = (colId: string, opt: string) => void saveSchema(schema.map((c) => (c.id === colId ? { ...c, options: [...(c.options ?? []), opt] } : c)));

  const addView = (type: View['type']) => {
    setAddOpen(false);
    const v: View = { id: newId('v'), name: VIEW_LABEL[type], type };
    const first = (...types: Column['type'][]) => types.map((t) => schema.find((c) => c.type === t)?.id).find(Boolean);
    if (type === 'board') v.groupBy = first('status', 'select', 'checkbox', 'person', 'multi_select');
    if (type === 'calendar') v.dateCol = first('date');
    if (type === 'timeline') {
      v.dateCol = first('date');
      v.scale = 'week';
    }
    if (type === 'map') v.placeCol = first('place');
    if (type === 'chart') v.chart = { kind: 'bar', x: first('status', 'select', 'multi_select', 'checkbox', 'person') ?? '', agg: 'count' };
    saveViews([...views, v]);
    setViewId(v.id);
  };

  // Which cell this person is in, for the others on the page (table view).
  const cellReporter = useCellReporter();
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
    fresh: fresh.current,
    reload: () => { void load(); onTreeChange(); },
    comments: cellComments,
  });

  if (loadedId !== id)
    return (
      <section className={inline ? 'db inline' : 'db'} aria-label="Database" aria-busy={!err}>
        {err ? <div className="error-banner" role="alert">{err}</div> : <div className="loading">Loading…</div>}
      </section>
    );

  return (
    <section className={inline ? 'db inline' : 'db'} aria-label={inline ? `Database ${title || 'Untitled'}` : 'Database'} {...cellReporter}>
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
        <input className="field" placeholder="Search rows" value={view?.filter ?? ''} onChange={(e) => patchView({ filter: e.target.value }, 600)} aria-label="Search rows" />
        <span className="muted">{shown.length} of {rows.length} rows</span>
        {view && (
          <>
            <button className={panel === 'filter' || countRules(view.where) ? 'btn-quiet tb-btn on' : 'btn-quiet tb-btn'} aria-expanded={panel === 'filter'} onClick={() => togglePanel('filter')}>
              Filter{countRules(view.where) ? <span className="tb-count">{countRules(view.where)}</span> : null}
            </button>
            <button className={panel === 'sort' || view.sorts?.length || view.sort ? 'btn-quiet tb-btn on' : 'btn-quiet tb-btn'} aria-expanded={panel === 'sort'} onClick={() => togglePanel('sort')}>
              Sort{view.sorts?.length || view.sort ? <span className="tb-count">{view.sorts?.length || 1}</span> : null}
            </button>
            {view.type === 'table' && <GroupControl schema={schema} value={view.groupBy} onChange={(g) => patchView({ groupBy: g, collapsed: [] })} />}
            <button className={panel === 'props' || view.hidden?.length ? 'btn-quiet tb-btn on' : 'btn-quiet tb-btn'} aria-expanded={panel === 'props'} onClick={() => togglePanel('props')}>
              Properties
            </button>
          </>
        )}
        {!offline && (
          <button className={panel === 'templates' ? 'btn-quiet tb-btn on' : 'btn-quiet tb-btn'} aria-expanded={panel === 'templates'} onClick={() => togglePanel('templates')}>
            Templates
          </button>
        )}
        {!offline && !DEMO && (
          <button className={panel === 'automations' ? 'btn-quiet tb-btn on' : 'btn-quiet tb-btn'} aria-expanded={panel === 'automations'} onClick={() => togglePanel('automations')}>
            Automations
          </button>
        )}
        {!offline && !DEMO && (
          <button className={panel === 'forms' ? 'btn-quiet tb-btn on' : 'btn-quiet tb-btn'} aria-expanded={panel === 'forms'} onClick={() => togglePanel('forms')}>
            Forms
          </button>
        )}
        <button className="btn-quiet" onClick={() => setEditCol({ id: newId('c'), name: '', type: 'text' })}>Add column</button>
        {view && <button className="btn-quiet" onClick={() => setEditView(view)}>View settings</button>}
        {view && panel !== 'filter' && (
          <FilterChips where={view.where} schema={schema} kindOfCol={(c) => kindOf(c, comp, db)} onOpen={() => setPanel('filter')} />
        )}
        {view && panel === 'filter' && (
          <FilterBar where={view.where} schema={schema} kindOfCol={(c) => kindOf(c, comp, db)} onChange={(w, wait) => patchView({ where: w }, wait)} onClose={() => setPanel(null)} />
        )}
        {view && panel === 'sort' && (
          <SortMenu schema={schema} sorts={view.sorts?.length ? view.sorts : view.sort ? [view.sort] : []} onChange={(s) => patchView({ sorts: s, sort: null })} onClose={() => setPanel(null)} />
        )}
        {panel === 'forms' && <FormsMenu dbId={id} dbTitle={title} schema={schema} onClose={() => setPanel(null)} />}
        {panel === 'automations' && <AutomationsMenu dbId={id} schema={schema} tree={tree} onClose={() => setPanel(null)} onRan={() => { void load(); onTreeChange(); }} />}
        {panel === 'templates' && <TemplatesMenu dbId={id} schema={schema} onClose={() => setPanel(null)} onMade={() => { void load(); onTreeChange(); }} />}
        {view && panel === 'props' && (
          <PropertiesMenu
            schema={schema}
            hidden={view.hidden ?? []}
            onChange={(h) => patchView({ hidden: h })}
            onClose={() => setPanel(null)}
            subItems={!!subItemsCol(schema, id)}
            onSubItems={offline ? undefined : (on) => {
              if (!on) return void saveSchema(schema.map(({ subItems: _s, ...c }) => c));
              // Turned on before: the same pair of properties comes back, with its values.
              const again = schema.find((c) => c.type === 'relation' && c.relation === id && c.backCol && c.name === 'Parent item');
              void saveSchema(again
                ? schema.map((c) => (c.id === again.id ? { ...c, subItems: true } : c))
                : [...schema, { id: newId('c'), name: 'Parent item', type: 'relation', relation: id, twoWay: true, backName: 'Sub-items', subItems: true }]);
            }}
          />
        )}
      </div>
      {offline && <div className="notice db-offline" role="status">{offline}</div>}
      {err && <div className="error-banner" role="alert">{err} <button className="link" onClick={() => setErr(null)}>Dismiss</button></div>}

      {view && <ViewBody {...viewProps(view)} />}

      {editCol && (
        <ColumnEditor
          col={editCol}
          tree={tree}
          dbId={id}
          db={db}
          related={related}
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
          onFill={(c) => {
            setEditCol(null);
            setFillCol(c);
          }}
        />
      )}
      {fillCol && <FillDialog dbId={id} col={fillCol} onClose={() => setFillCol(null)} onDone={() => void load()} />}
      {editView && (
        <ViewEditor
          view={editView}
          schema={schema}
          comp={comp}
          db={db}
          canRemove={views.length > 1}
          onClose={() => setEditView(null)}
          onSave={(v) => {
            saveViews(views.map((x) => (x.id === v.id ? v : x)));
            setEditView(null);
          }}
          onDuplicate={(v) => {
            // A copy with every setting (filters, sorts, grouping, hidden columns), placed right after it.
            const copy: View = { ...structuredClone(v), id: newId('v'), name: `${v.name} (copy)` };
            const i = views.findIndex((x) => x.id === v.id);
            saveViews([...views.slice(0, i + 1), copy, ...views.slice(i + 1)]);
            setViewId(copy.id);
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
    case 'list':
      return <ListView {...p} />;
    case 'gallery':
      return <GalleryView {...p} />;
    case 'timeline':
      return <TimelineView {...p} />;
    case 'chart':
      return <ChartView {...p} />;
    case 'map':
      return <MapView {...p} />;
    default:
      return <TableView {...p} />;
  }
}
