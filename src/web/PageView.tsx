import { useEffect, useMemo, useRef, useState } from 'react';
import { useCreateBlockNote, SuggestionMenuController, getDefaultReactSlashMenuItems } from '@blocknote/react';
import { BlockNoteView } from '@blocknote/mantine';
import { filterSuggestionItems } from '@blocknote/core';
import { api, pending, Saver, type Page, type SaveState, type TreeItem } from './api';
import { DatabaseView } from './DatabaseView';
import { HistoryPanel } from './HistoryPanel';
import { navigate } from './router';

type Props = { id: string; tree: TreeItem[]; onTreeChange: () => void; onSaveState: (s: SaveState, info?: string) => void };

export function PageView({ id, tree, onTreeChange, onSaveState }: Props) {
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    setPage(null);
    setError(null);
    setNotice(null);
    api
      .page(id)
      .then((p) => {
        if (!alive) return;
        // An edit left over from a crash or lost connection wins if nothing changed since.
        const left = pending.get(id);
        if (left && left.baseRev === p.head_rev) {
          if (left.content) p.content = left.content;
          if (left.title !== undefined) p.title = left.title;
          setNotice('Recovered an edit from this browser that had not reached the server yet. Saving it now.');
        } else if (left) {
          setNotice('An older unsaved edit from this browser was found. It has been added to this page’s History.');
        }
        setPage(p);
      })
      .catch((e) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [id, reloadKey]);

  if (error) return <div className="empty"><h2>Can’t open this page</h2><p>{error}</p></div>;
  if (!page) return <div className="loading">Loading…</div>;
  const crumbs = breadcrumbs(tree, page.id);
  return (
    <div className="page-wrap">
      <div className="page-bar">
        <nav className="crumbs" aria-label="Breadcrumb">
          {crumbs.map((c, i) => (
            <span key={c.id}>
              {i > 0 && <span className="sep">/</span>}
              <a href={`/p/${c.id}`} onClick={(e) => { e.preventDefault(); navigate(`/p/${c.id}`); }}>{c.title || 'Untitled'}</a>
            </span>
          ))}
        </nav>
        <div className="bar-actions">
          <button className="btn-quiet" onClick={() => setShowHistory((v) => !v)}>History</button>
          <PageMenu page={page} onTreeChange={onTreeChange} />
        </div>
      </div>
      {notice && <div className="notice" role="status">{notice} <button className="link" onClick={() => setNotice(null)}>Dismiss</button></div>}
      <Editor
        key={`${page.id}:${reloadKey}`}
        page={page}
        tree={tree}
        onTreeChange={onTreeChange}
        onSaveState={(s, info) => {
          onSaveState(s, info);
          if (s === 'conflict') setNotice(info ?? null);
        }}
        onReload={() => setReloadKey((k) => k + 1)}
      />
      {showHistory && (
        <HistoryPanel
          pageId={page.id}
          onClose={() => setShowHistory(false)}
          onRestored={() => {
            setShowHistory(false);
            setReloadKey((k) => k + 1);
            onTreeChange();
          }}
        />
      )}
    </div>
  );
}

function breadcrumbs(tree: TreeItem[], id: string) {
  const byId = new Map(tree.map((t) => [t.id, t]));
  const out: TreeItem[] = [];
  let cur = byId.get(id);
  while (cur && out.length < 20) {
    out.unshift(cur);
    cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
  }
  return out;
}

function PageMenu({ page, onTreeChange }: { page: Page; onTreeChange: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="menu-wrap">
      <button className="btn-quiet" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>More</button>
      {open && (
        <div className="menu" role="menu" onMouseLeave={() => setOpen(false)}>
          <a role="menuitem" href={`/api/pages/${page.id}/markdown`} download={`${page.title || 'Untitled'}.md`}>Download as Markdown</a>
          {page.kind === 'database' && <a role="menuitem" href={`/api/databases/${page.id}/csv`}>Download as CSV</a>}
          <button
            role="menuitem"
            onClick={async () => {
              const t = await api.create({ parentId: page.id, title: '' });
              onTreeChange();
              navigate(`/p/${t.id}`);
            }}
          >
            Add a page inside
          </button>
          <button
            role="menuitem"
            className="danger"
            onClick={async () => {
              await api.trash(page.id);
              onTreeChange();
              navigate(page.parent_id ? `/p/${page.parent_id}` : '/');
            }}
          >
            Move to trash
          </button>
        </div>
      )}
    </div>
  );
}

function Editor({ page, tree, onTreeChange, onSaveState, onReload }: {
  page: Page; tree: TreeItem[]; onTreeChange: () => void; onSaveState: (s: SaveState, info?: string) => void; onReload: () => void;
}) {
  const [conflict, setConflict] = useState(false);
  const saver = useMemo(() => {
    const s = new Saver(page.id, page.head_rev);
    s.onState = (st, info) => {
      setConflict(st === 'conflict');
      onSaveState(st, info);
    };
    return s;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page.id]);
  const [title, setTitle] = useState(page.title);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const titleDirty = useRef(false);
  saver.onRev = () => {
    // Refresh the sidebar and breadcrumbs once a new title has reached the server.
    if (titleDirty.current) {
      titleDirty.current = false;
      onTreeChange();
    }
  };

  const editor = useCreateBlockNote({
    initialContent: page.content.length ? page.content : undefined,
    uploadFile: async (file: File) => (await api.upload(file, page.id)).url,
  });

  // Finish an edit recovered from this browser.
  useEffect(() => {
    const left = pending.get(page.id);
    onSaveState('saved');
    if (left && left.baseRev === page.head_rev) {
      saver.change({ title: left.title, content: left.content });
    } else if (left) {
      // Edited elsewhere since: keep the leftover edit as a version in History.
      api
        .save(page.id, { baseRev: left.baseRev, title: left.title, content: left.content, clientId: 'recovered' })
        .catch(() => undefined)
        .finally(() => pending.clear(page.id, left.at));
    }
    if (!page.title && !page.content.length) titleRef.current?.focus();
    const flushOnHide = () => {
      if (document.visibilityState === 'hidden') void saver.flush(true);
    };
    const warn = (e: BeforeUnloadEvent) => {
      if (saver.dirty) {
        void saver.flush(true);
        e.preventDefault();
      }
    };
    const online = () => void saver.flush();
    document.addEventListener('visibilitychange', flushOnHide);
    window.addEventListener('beforeunload', warn);
    window.addEventListener('online', online);
    return () => {
      void saver.flush(true);
      document.removeEventListener('visibilitychange', flushOnHide);
      window.removeEventListener('beforeunload', warn);
      window.removeEventListener('online', online);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saver]);

  useEffect(() => {
    const el = titleRef.current;
    if (el) {
      el.style.height = 'auto';
      el.style.height = el.scrollHeight + 'px';
    }
  }, [title]);

  const slashItems = async (query: string) => {
    const custom = [
      {
        title: 'Page inside',
        subtext: 'Create a new page inside this one and link to it',
        aliases: ['page', 'subpage', 'new page'],
        group: 'Pages',
        onItemClick: async () => {
          const child = await api.create({ parentId: page.id, title: 'Untitled' });
          editor.insertInlineContent([{ type: 'link', href: `/p/${child.id}`, content: 'Untitled' }, ' ']);
          onTreeChange();
          await saver.flush();
          navigate(`/p/${child.id}`);
        },
      },
      ...tree
        .filter((t) => t.id !== page.id && !t.is_row)
        .filter((t) => query.length > 0 && (t.title || 'Untitled').toLowerCase().includes(query.toLowerCase()))
        .slice(0, 6)
        .map((t) => ({
          title: `Link to ${t.title || 'Untitled'}`,
          subtext: 'Link to an existing page',
          aliases: [t.title],
          group: 'Link to page',
          onItemClick: () => editor.insertInlineContent([{ type: 'link', href: `/p/${t.id}`, content: t.title || 'Untitled' }, ' ']),
        })),
    ];
    return [...filterSuggestionItems([...getDefaultReactSlashMenuItems(editor)], query), ...custom.filter((c) => c.group === 'Link to page' || filterSuggestionItems([c as never], query).length)];
  };

  return (
    <div
      className="doc"
      onClick={(e) => {
        const a = (e.target as HTMLElement).closest('a');
        const href = a?.getAttribute('href');
        if (href && href.startsWith('/p/') && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
          e.preventDefault();
          void saver.flush();
          navigate(href);
        }
      }}
    >
      <textarea
        ref={titleRef}
        className="title-input"
        rows={1}
        value={title}
        placeholder="Untitled"
        aria-label="Page title"
        onChange={(e) => {
          const t = e.target.value.replace(/\n/g, ' ');
          setTitle(t);
          titleDirty.current = true;
          saver.change({ title: t });
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            editor.focus();
          }
        }}
      />
      {page.kind === 'database' && <DatabaseView id={page.id} onTreeChange={onTreeChange} />}
      <BlockNoteView
        editor={editor}
        theme="light"
        slashMenu={false}
        onChange={() => saver.change({ content: editor.document as any[] })}
      >
        <SuggestionMenuController triggerCharacter="/" getItems={slashItems as never} />
      </BlockNoteView>
      {page.kind === 'page' && <Inside tree={tree} id={page.id} />}
      {conflict && (
        <div className="notice">
          <button className="btn-secondary" onClick={onReload}>Load the newest version</button>
        </div>
      )}
    </div>
  );
}

function Inside({ tree, id }: { tree: TreeItem[]; id: string }) {
  const kids = tree.filter((t) => t.parent_id === id);
  if (!kids.length) return null;
  return (
    <section className="inside" aria-label="Pages inside">
      <h3>Pages inside</h3>
      <ul>
        {kids.map((k) => (
          <li key={k.id}>
            <a href={`/p/${k.id}`} onClick={(e) => { e.preventDefault(); navigate(`/p/${k.id}`); }}>
              {k.kind === 'database' && <span className="tag-db">DB</span>} {k.title || 'Untitled'}
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
