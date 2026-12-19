import { useTheme } from './theme';
import { Component, useEffect, useState, type ReactNode } from 'react';
import { useCreateBlockNote } from '@blocknote/react';
import { BlockNoteView } from '@blocknote/mantine';
import { api } from './api';
import { schema } from './dbblock';

const LABEL: Record<string, string> = {
  create: 'Created',
  edit: 'Edited',
  import: 'Imported',
  restore: 'Restored an older version',
  conflict: 'Edit from another device (not applied)',
};

export function when(ms: number) {
  const d = new Date(ms);
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function HistoryPanel({ pageId, onClose, onRestored }: { pageId: string; onClose: () => void; onRestored: () => void }) {
  const [list, setList] = useState<any[] | null>(null);
  const [sel, setSel] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.history(pageId).then((l) => {
      setList(l);
      if (l[0]) api.revision(pageId, l[0].id).then(setSel);
    });
  }, [pageId]);

  return (
    <aside className="history" aria-label="Page history">
      <div className="history-head">
        <h3>History</h3>
        <button className="btn-quiet" onClick={onClose}>Close</button>
      </div>
      <p className="muted small">Every version is kept. Restoring adds a new version, so nothing in between is lost.</p>
      <div className="history-body">
        <ol className="history-list">
          {list?.map((r) => (
            <li key={r.id}>
              <button className={sel?.id === r.id ? 'picked' : ''} onClick={() => api.revision(pageId, r.id).then(setSel)}>
                <span className="h-when">{when(r.updated_at)}</span>
                <span className={`h-what ${r.source === 'conflict' ? 'warn' : ''}`}>{LABEL[r.source] ?? r.source}</span>
                {/* Say which versions have nothing in them, so nobody restores a blank page by mistake. */}
                {r.size <= 2 && <span className="h-empty">Empty page</span>}
              </button>
            </li>
          ))}
        </ol>
        {sel && (
          <div className="history-preview">
            <div className="preview-title">{sel.title || 'Untitled'}</div>
            <PreviewGuard key={sel.id}><Preview content={sel.content} /></PreviewGuard>
            <button
              className="btn-primary"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                await api.restoreRevision(pageId, sel.id);
                setBusy(false);
                onRestored();
              }}
            >
              Restore this version
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}

/** A version the editor can't draw must not take the whole app down; it can still be restored. */
class PreviewGuard extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? <p className="muted small">This version can’t be shown here, but it is kept and can be restored.</p> : this.props.children;
  }
}

function Preview({ content }: { content: any[] }) {
  const theme = useTheme();
  // Same blocks as the page editor (mentions, columns, math, databases), so every version can be drawn.
  const editor = useCreateBlockNote({ schema, initialContent: content.length ? (content as never) : undefined });
  return <BlockNoteView editor={editor} editable={false} theme={theme} />;
}
