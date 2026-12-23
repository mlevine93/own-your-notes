// A database row's properties, shown and edited on the row's own page (under its title).
import { usePeople, peopleMap } from './people';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type Thread, type TreeItem } from '../api';
import { Computer, type Column, type DbInfo } from '../../shared/dbcore';
import { Cell } from './cells';
import type { Row } from './shared';
import { CommentIcon } from '../icons';

export function RowProps({ rowId, dbId, tree: treeProp, onTreeChange, threads, onComment, onOpenThread, isTemplate }: {
  rowId: string;
  /** The page is one of the database's templates (not a row): its values are what new rows start with. */
  isTemplate?: boolean;
  dbId: string;
  /** The row page's comment threads: ones on a property show next to it. */
  threads?: Thread[];
  /** Start a comment on one property (missing where commenting isn't possible). */
  onComment?: (colId: string, colName: string) => void;
  onOpenThread?: (t: Thread) => void;
  /** the sidebar tree (relation cells show linked titles from it); fetched when not given */
  tree?: TreeItem[];
  /** called after a change that renames or relinks pages */
  onTreeChange?: () => void;
}) {
  const [schema, setSchema] = useState<Column[] | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [related, setRelated] = useState<DbInfo[]>([]);
  const [title, setTitle] = useState('');
  const [ownTree, setOwnTree] = useState<TreeItem[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const tree = treeProp ?? ownTree;

  const load = () =>
    api
      .database(dbId, isTemplate ? rowId : undefined)
      .then((d) => {
        setSchema(d.page.schema ?? []);
        setRows(d.rows);
        setRelated(d.related ?? []);
        setTitle(d.page.title);
      })
      .catch((e) => setErr((e as Error).message));
  const loadTree = () => {
    if (!treeProp) api.tree().then(setOwnTree).catch(() => undefined);
  };
  useEffect(() => {
    setSchema(null);
    void load();
    loadTree();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowId, dbId]);

  const db: DbInfo = useMemo(() => ({ id: dbId, title, schema: schema ?? [], rows }), [dbId, title, schema, rows]);
  const people = usePeople();
  const comp = useMemo(() => new Computer([db, ...related.filter((r) => r.id !== dbId)], undefined, peopleMap(people)), [db, related, dbId, people]);

  // One save at a time, in order, so quick edits never race each other.
  const queue = useRef<Promise<void>>(Promise.resolve());
  const save = (col: Column, v: unknown) => saveMany({ [col.id]: v }, col.type === 'relation');
  const saveMany = (props: Record<string, unknown>, relinks = false) => {
    setRows((rs) => rs.map((r) => (r.id === rowId ? { ...r, props: { ...r.props, ...props }, updated_at: Date.now() } : r)));
    queue.current = queue.current.then(async () => {
      try {
        await api.patch(rowId, { props });
        // A two-way relation also changed rows elsewhere; fetch them so rollups and links are current.
        if (relinks) {
          void load();
          loadTree();
          onTreeChange?.();
        }
      } catch (e) {
        setErr(`Not saved: ${(e as Error).message}`);
        await load();
      }
    });
  };
  const addOption = (colId: string, opt: string) => {
    if (!schema) return;
    const next = schema.map((c) => (c.id === colId ? { ...c, options: [...(c.options ?? []), opt] } : c));
    setSchema(next);
    api.setSchema(dbId, next).catch((e) => setErr((e as Error).message));
  };

  const row = rows.find((r) => r.id === rowId);
  if (!schema || !row) return err ? <div className="error-banner" role="alert">{err}</div> : null;
  const cols = schema.filter((c) => c.type !== 'title');
  if (!cols.length) return null;
  return (
    <section className="row-props" aria-label="Properties">
      {cols.map((c) => (
        <div key={c.id} className="row-prop" data-col={c.name} data-col-id={c.id}>
          <span className="name" title={c.name}>{c.name}</span>
          <div className="val">
            <Cell
              col={c}
              value={comp.value(rowId, c)}
              onCommit={(v) => save(c, v)}
              tree={tree}
              onAddOption={addOption}
              allValues={rows.map((r) => r.props[c.id])}
              rowId={rowId}
              comp={comp}
              onSetProps={(props) => saveMany(props)}
              onRefresh={() => { void load(); loadTree(); onTreeChange?.(); }}
            />
          </div>
          <PropComments col={c} threads={threads} onComment={onComment} onOpenThread={onOpenThread} />
        </div>
      ))}
      {err && <div className="error-banner" role="alert">{err} <button className="link" onClick={() => setErr(null)}>Dismiss</button></div>}
    </section>
  );
}

/** Comments on one property: a count that opens them, and a button to start one. */
function PropComments({ col, threads, onComment, onOpenThread }: { col: Column; threads?: Thread[]; onComment?: (colId: string, colName: string) => void; onOpenThread?: (t: Thread) => void }) {
  const open = (threads ?? []).filter((t) => t.blockId === `prop:${col.id}` && !t.resolvedAt);
  if (!open.length && !onComment) return null;
  return (
    <span className="prop-c">
      {open.length > 0 && (
        <button type="button" className="prop-c-count" aria-label={`${open.length} ${open.length === 1 ? 'comment' : 'comments'} on ${col.name}`} onClick={() => onOpenThread?.(open[0])}>
          <CommentIcon /> {open.length}
        </button>
      )}
      {onComment && (
        <button type="button" className="prop-c-add" aria-label={`Comment on ${col.name}`} title={`Comment on ${col.name}`} onClick={() => onComment(col.id, col.name)}>
          <CommentIcon />
        </button>
      )}
    </span>
  );
}
