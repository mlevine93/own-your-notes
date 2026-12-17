// Notion's inline database and linked view of a database: a page block that shows a database.
// The block only stores the database's id (props are all Yjs syncs); rows live in the database,
// so deleting the block never deletes the database.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { createReactBlockSpec } from '@blocknote/react';
import { DRAG_EXCLUSION_CLASSNAME } from '@blocknote/core/extensions';
import { dbBlockConfig } from '../shared/dbblock';
import { schema as baseSchema } from './mention';
import { DatabaseView } from './db/DatabaseView';
import { api, type TreeItem } from './api';
import { navigate } from './router';
import './dbblock.css';

// The sidebar tree and its refresh, fed from PageView. The database inside the block is drawn in
// its own React root (see DbBlockHost), so it reads these from here rather than through props.
let ctx: { tree: TreeItem[]; onTreeChange: () => void; loaded: boolean } = { tree: [], onTreeChange: () => {}, loaded: false };
const listeners = new Set<() => void>();
export function setDbBlockTree(tree: TreeItem[], onTreeChange: () => void) {
  if (ctx.tree === tree && ctx.onTreeChange === onTreeChange) return;
  ctx = { tree, onTreeChange, loaded: ctx.loaded || tree.length > 0 };
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
const useCtx = () => useSyncExternalStore(subscribe, () => ctx);

/** Databases that can be shown in a linked view (not rows, not templates' own pages). */
export function databasesIn(tree: TreeItem[]) {
  return tree.filter((t) => t.kind === 'database' && !t.is_row);
}

// Events from inside the database never reach the page editor: typing in a cell, Ctrl+Z in a cell,
// clicking a card or dragging it between lanes act on the database only, never on the page text.
// Mouse moves still pass, so the block's drag handle and + button show as for any block.
const ISOLATED = [
  'keydown', 'keyup', 'keypress', 'beforeinput', 'input', 'compositionstart', 'compositionupdate', 'compositionend',
  'paste', 'copy', 'cut', 'mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu',
  'dragstart', 'drag', 'dragend', 'dragenter', 'dragover', 'dragleave', 'drop',
];
const ROW_DRAG = 'text/x-oyn-row';

function isolate(host: HTMLElement) {
  const stop = (e: Event) => {
    // A block being dragged over the database (from the page's drag handle) is the editor's business.
    if ((e.type === 'dragover' || e.type === 'dragenter' || e.type === 'dragleave' || e.type === 'drop') && !(e as DragEvent).dataTransfer?.types.includes(ROW_DRAG)) return;
    e.stopPropagation();
    // Ctrl/Cmd+K still opens search while typing in a cell.
    const k = e as KeyboardEvent;
    if (e.type === 'keydown' && (k.ctrlKey || k.metaKey) && k.key.toLowerCase() === 'k') {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: k.key, ctrlKey: k.ctrlKey, metaKey: k.metaKey, bubbles: true, cancelable: true }));
    }
  };
  ISOLATED.forEach((t) => host.addEventListener(t, stop));
  return () => ISOLATED.forEach((t) => host.removeEventListener(t, stop));
}

/**
 * The editor's part: a non-editable box. The database is mounted in a React root of its own inside
 * it, so its events are handled there first and then stopped at the box (see isolate) before the
 * editor sees them; with one shared root, stopping them would also stop the database's own handlers.
 */
function DbBlockHost({ dbId, viewId }: { dbId: string; viewId: string }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const off = isolate(el);
    const inner = document.createElement('div');
    inner.className = 'dbblock-inner';
    el.appendChild(inner);
    const root = createRoot(inner);
    root.render(<DbBlockBody dbId={dbId} viewId={viewId} />);
    return () => {
      off();
      // Unmounting a root while React renders the editor's root warns; wait a tick.
      window.setTimeout(() => {
        root.unmount();
        inner.remove();
      });
    };
  }, [dbId, viewId]);
  return <div ref={host} className={`dbblock ${DRAG_EXCLUSION_CLASSNAME}`} contentEditable={false} data-dbblock={dbId} />;
}

/** viewId: the view this block opens on (a linked view of a database from Notion shows its own view). */
function DbBlockBody({ dbId, viewId }: { dbId: string; viewId?: string }) {
  const { tree, loaded } = useCtx();
  const db = tree.find((t) => t.id === dbId && t.kind === 'database');
  if (!loaded) return <p className="muted small dbblock-note">Loading database…</p>;
  if (!db) return <Missing dbId={dbId} viewId={viewId} />;
  return <Shown id={db.id} title={db.title} icon={db.icon} viewId={viewId} />;
}

function Shown({ id, title, icon, viewId }: { id: string; title: string; icon: string | null; viewId?: string }) {
  const { tree, onTreeChange } = useCtx();
  const open = `/p/${id}`;
  return (
    <div className="dbblock-body">
      <a
        className="dbblock-title"
        href={open}
        onClick={(e) => {
          e.preventDefault();
          navigate(open);
        }}
        title="Open as a full page"
      >
        {icon && <span aria-hidden="true">{icon} </span>}
        {title || 'Untitled'}
      </a>
      <DatabaseView key={id} id={id} tree={tree} onTreeChange={onTreeChange} inline startView={viewId || undefined} />
    </div>
  );
}

/** The database is in the trash or gone: say so plainly. The block stays until you remove it. */
function Missing({ dbId, viewId }: { dbId: string; viewId?: string }) {
  type Found = { title: string; icon: string | null; trashed: boolean; isDb: boolean };
  const [state, setState] = useState<Found | null | 'gone'>(null);
  useEffect(() => {
    let alive = true;
    if (!dbId) {
      setState('gone');
      return;
    }
    api
      .page(dbId)
      .then((p) => alive && setState({ title: p.title, icon: p.icon ?? null, trashed: !!(p as { deleted_at?: number | null }).deleted_at, isDb: p.kind === 'database' }))
      .catch(() => alive && setState('gone'));
    return () => {
      alive = false;
    };
  }, [dbId]);
  const toTrash = (
    <a
      href="/trash"
      onClick={(e) => {
        e.preventDefault();
        navigate('/trash');
      }}
    >
      Open the trash
    </a>
  );
  // Just made and the sidebar has not caught up yet: show it.
  if (state && state !== 'gone' && !state.trashed && state.isDb) return <Shown id={dbId} title={state.title} icon={state.icon} viewId={viewId} />;
  return (
    <div className="dbblock-missing" role="note">
      {state === null ? (
        <span className="muted">Looking for this database…</span>
      ) : state === 'gone' ? (
        <span>This database no longer exists. You can remove this block.</span>
      ) : state.trashed ? (
        <span>
          The database “{state.title || 'Untitled'}” is in the trash. {toTrash} to restore it.
        </span>
      ) : (
        <span>“{state.title || 'Untitled'}” is a page, not a database, so it can’t be shown here.</span>
      )}
    </div>
  );
}

export const dbBlock = createReactBlockSpec(dbBlockConfig, {
  render: ({ block }) => <DbBlockHost dbId={block.props.dbId} viewId={block.props.viewId} />,
});

/** The editor schema: the shared one (mention.tsx) plus this block. */
export const schema = baseSchema.extend({ blockSpecs: { database: dbBlock() } });
