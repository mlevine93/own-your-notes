// Paste a bare link into a page and a small menu offers what Notion offers: keep it as a link, or turn
// it into a bookmark card or an embed. The paste itself happens as usual first, so ignoring the menu
// (typing on, clicking elsewhere, Esc) leaves the link exactly as pasted.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from './api';
import { siteOf, pastedLink } from '../shared/embed';

/** Text blocks where a pasted link may become a block of its own. */
const TEXT_BLOCKS = new Set(['paragraph', 'heading', 'bulletListItem', 'numberedListItem', 'checkListItem', 'toggleListItem', 'quote']);

type Pasted = { url: string; from: number; to: number; blockId: string; x: number; y: number };
const CHOICES = [
  { id: 'link', label: 'Keep as link' },
  { id: 'bookmark', label: 'Bookmark' },
  { id: 'embed', label: 'Embed' },
] as const;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Editor = any;

export function usePasteLink() {
  const [open, setOpen] = useState<Pasted | null>(null);
  const [pick, setPick] = useState(0);
  const editorRef = useRef<Editor>(null);
  const openRef = useRef<Pasted | null>(null);
  openRef.current = open;
  const close = () => setOpen(null);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pasteHandler = ({ event, editor, defaultPasteHandler }: { event: ClipboardEvent; editor: Editor; defaultPasteHandler: (c?: any) => boolean | undefined }) => {
    editorRef.current = editor;
    const url = pastedLink(event.clipboardData?.getData('text/plain') ?? '');
    const view = editor.prosemirrorView;
    let block: { id: string; type: string } | undefined;
    try {
      block = editor.getTextCursorPosition().block;
    } catch {
      block = undefined;
    }
    if (!url || !view || !block || !TEXT_BLOCKS.has(block.type)) {
      setOpen(null);
      return defaultPasteHandler();
    }
    const from = view.state.selection.from;
    const done = defaultPasteHandler();
    const to = view.state.selection.from;
    // Only offer when the link went in as its own text (not, say, over a selection that became a link).
    if (to <= from || view.state.doc.textBetween(from, to) !== url) return done;
    const at = view.coordsAtPos(to);
    setPick(0);
    setOpen({ url, from, to, blockId: block.id, x: at.left, y: at.bottom + 6 });
    return done;
  };

  const choose = async (id: (typeof CHOICES)[number]['id']) => {
    const p = openRef.current;
    const editor = editorRef.current;
    setOpen(null);
    if (!p || !editor || id === 'link') return;
    const view = editor.prosemirrorView;
    // Changed since the paste (typing, another device): leave it alone rather than cut the wrong text.
    if (!view || p.to > view.state.doc.content.size || view.state.doc.textBetween(p.from, p.to) !== p.url) return;
    view.dispatch(view.state.tr.delete(p.from, p.to));
    const block = editor.getBlock(p.blockId);
    if (!block) return;
    const isEmpty = !Array.isArray(block.content) || block.content.every((c: { type: string; text?: string }) => c.type === 'text' && !c.text?.trim());
    const next = id === 'bookmark'
      ? { type: 'bookmark', props: { url: p.url, site: siteOf(p.url) } }
      : { type: 'embed', props: { url: p.url } };
    const added = isEmpty && !block.children?.length
      ? editor.replaceBlocks([block.id], [next]).insertedBlocks[0]
      : editor.insertBlocks([next], block.id, 'after')[0];
    if (id !== 'bookmark' || !added) return;
    try {
      const r = await api.linkPreview(p.url);
      if (editor.getBlock(added.id)) editor.updateBlock(added.id, { props: { url: p.url, title: r.title, description: r.description, image: r.image, site: r.site } });
    } catch {
      // The card shows the address; Refresh on the card tries again.
    }
  };

  // Keys while the menu is up: arrows move, Enter picks, Esc closes; anything else closes it and types.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        setPick((i) => (i + (e.key === 'ArrowDown' ? 1 : CHOICES.length - 1)) % CHOICES.length);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        setPick((i) => {
          void choose(CHOICES[i].id);
          return i;
        });
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
      } else if (!['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) close();
    };
    const onDown = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest?.('.paste-link-menu')) close();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('scroll', close, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const menu = open
    ? createPortal(
        <div
          className="paste-link-menu"
          role="menu"
          aria-label="Pasted link"
          style={{ left: Math.max(8, Math.min(open.x, window.innerWidth - 220)), top: Math.min(open.y, window.innerHeight - 140) }}
        >
          {CHOICES.map((c, i) => (
            <button
              key={c.id}
              type="button"
              role="menuitem"
              className={i === pick ? 'on' : undefined}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setPick(i)}
              onClick={() => void choose(c.id)}
            >
              {c.label}
            </button>
          ))}
        </div>,
        document.body,
      )
    : null;

  return { pasteHandler, menu };
}
