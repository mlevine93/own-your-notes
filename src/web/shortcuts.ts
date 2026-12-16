import { useEffect } from 'react';
import { NodeSelection } from 'prosemirror-state';

// Notion's own keys, so people switching over keep their muscle memory
// (https://www.notion.com/help/keyboard-shortcuts, checked 2026-12-16):
// - Mac Cmd+Option+0..8, Windows/Linux Ctrl+Shift+0..8: text, H1-H3, to-do, bullet, numbered, toggle, code
// - Cmd/Ctrl+Enter: check a to-do, open or close a toggle
// - Cmd/Ctrl+D: duplicate the block(s)
// - Cmd/Ctrl+Shift+M: comment on the selected text
// - "> " at the start of a line: toggle list ('" ' stays a quote)
// - ~text~ strikethrough (BlockNote only knows ~~text~~)
// - Esc selects the block the cursor is in (then Backspace deletes it, Cmd/Ctrl+D duplicates it); Esc again goes back to text
// - "+" at the start of a line or after a space opens the link-a-page menu (plusShouldOpen, used by the editors)
// BlockNote's own Ctrl+Shift+6..9 map to different types, so these run first and stop it.

type Kind = { type: string; props?: Record<string, unknown> };
const BY_DIGIT: Record<string, Kind> = {
  Digit0: { type: 'paragraph' },
  Digit1: { type: 'heading', props: { level: 1 } },
  Digit2: { type: 'heading', props: { level: 2 } },
  Digit3: { type: 'heading', props: { level: 3 } },
  Digit4: { type: 'checkListItem' },
  Digit5: { type: 'bulletListItem' },
  Digit6: { type: 'numberedListItem' },
  Digit7: { type: 'toggleListItem' },
  Digit8: { type: 'codeBlock' },
};
const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Ed = any;

/** Blocks the shortcut acts on: the selected ones, or the one with the cursor. */
function current(editor: Ed): Ed[] {
  const sel = editor.getSelection?.()?.blocks;
  return sel && sel.length ? sel : [editor.getTextCursorPosition().block];
}

/** A copy without ids, so the editor gives the copy new ones. */
function copyOf(b: Ed): Ed {
  const { id: _id, children, ...rest } = b;
  return { ...rest, children: (children ?? []).map(copyOf) };
}

export function handleKey(editor: Ed, e: KeyboardEvent): boolean {
  const mod = e.metaKey || e.ctrlKey;
  // Notion's keys, plus Cmd/Ctrl+Alt+number on every system (BlockNote's own pattern for 0-3).
  const typeKeys = (mod && e.altKey && !e.shiftKey) || (!isMac() && e.ctrlKey && e.shiftKey && !e.altKey);
  if (typeKeys && BY_DIGIT[e.code]) {
    const k = BY_DIGIT[e.code];
    for (const b of current(editor)) {
      if (b.content === undefined && b.type !== 'codeBlock') continue; // images, tables, databases keep their type
      editor.updateBlock(b, { type: k.type, props: k.props ?? {} });
    }
    return true;
  }
  if (mod && !e.shiftKey && !e.altKey && e.key === 'Enter') {
    const b = editor.getTextCursorPosition().block;
    if (b.type === 'checkListItem') {
      editor.updateBlock(b, { props: { checked: !b.props.checked } });
      return true;
    }
    if (b.type === 'toggleListItem') {
      const toggle = editor.domElement?.querySelector(`[data-id="${b.id}"] .bn-toggle-button`) as HTMLElement | null;
      toggle?.click();
      return !!toggle;
    }
    return false;
  }
  if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'd') {
    const blocks = current(editor);
    const last = blocks[blocks.length - 1];
    const inserted = editor.insertBlocks(blocks.map(copyOf), last, 'after');
    const end = inserted[inserted.length - 1];
    if (end) editor.setTextCursorPosition(end, 'end');
    return true;
  }
  if (mod && e.shiftKey && !e.altKey && e.code === 'KeyM') {
    // Comment on the selected text, through the toolbar's own Comment button (shown only when commenting is possible).
    const btn = [...document.querySelectorAll<HTMLButtonElement>('.bn-formatting-toolbar button')].find((x) => x.textContent?.trim() === 'Comment');
    btn?.click();
    return !!btn;
  }
  if (e.key === '~' && !mod && !e.altKey) {
    if (strikeTilde(editor)) return true;
  }
  if (e.key === 'Escape' && !mod && !e.altKey && !e.shiftKey) {
    // Menus and dialogs handle Esc themselves first.
    if (menuOpen(editor)) return false;
    return toggleBlockSelect(editor);
  }
  if (e.key === ' ' && !mod && !e.altKey && !e.shiftKey) {
    const pos = editor.getTextCursorPosition();
    const b = pos.block;
    const text = Array.isArray(b.content) ? b.content.map((c: Ed) => c.text ?? '').join('') : null;
    const sel = editor.prosemirrorState?.selection;
    if (b.type === 'paragraph' && text === '>' && sel?.empty) {
      editor.updateBlock(b, { type: 'toggleListItem', content: [] });
      editor.setTextCursorPosition(b.id, 'start');
      return true;
    }
  }
  return false;
}

/** Notion-style keys for one editor. Listens before the editor so its own keys don't also fire. */
export function useNotionKeys(editor: Ed) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const dom: HTMLElement | undefined = editor.domElement;
      if (!dom || !editor.isEditable || !(e.target instanceof Node) || !dom.contains(e.target)) return;
      // Keys inside a nested editor (synced block) belong to that editor.
      const own = (e.target as HTMLElement).closest?.('.bn-editor');
      if (own && own !== dom) return;
      if (e.isComposing) return;
      if (handleKey(editor, e)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [editor]);
}

/** "~text" before the cursor and "~" typed: make "text" strikethrough, as Notion does. */
function strikeTilde(editor: Ed): boolean {
  const view = editor.prosemirrorView;
  const state = view?.state;
  const sel = state?.selection;
  const strike = state?.schema.marks.strike;
  if (!sel || !sel.empty || !strike) return false;
  const $from = sel.$from;
  if ($from.parent.type.spec.code) return false;
  const before: string = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc');
  // "~" then text that doesn't start or end with a space, not "~~" (that's BlockNote's own rule), at a word start.
  const m = /(?:^|[\s(])~([^~\s](?:[^~]*[^~\s])?)$/.exec(before);
  if (!m) return false;
  const inner = m[1];
  if (inner.includes('\ufffc')) return false;
  const end = $from.pos;
  const start = end - inner.length - 1;
  const tr = state.tr.delete(start, end).insert(start, state.schema.text(inner, [...$from.marks(), strike.create()]));
  tr.removeStoredMark(strike);
  view.dispatch(tr);
  return true;
}

/** Esc: select the whole block (Notion's block selection), or go back to the text if it already is. */
/**
 * A suggestion menu, link box or dialog that is open. The menu's own state is asked first: a closed
 * BlockNote menu stays in the page while it fades out, so its DOM can't tell.
 */
function menuOpen(editor: Ed): boolean {
  if (editor.getExtension?.('suggestionMenu')?.shown?.()) return true;
  return [...document.querySelectorAll<HTMLElement>('[role="dialog"], .bn-link-toolbar')].some((el) => {
    if (typeof el.checkVisibility === 'function') return el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    for (let n: HTMLElement | null = el; n; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.opacity === '0' || cs.display === 'none' || cs.visibility === 'hidden') return false;
    }
    return true;
  });
}

function toggleBlockSelect(editor: Ed): boolean {
  const view = editor.prosemirrorView;
  const state = view?.state;
  if (!state) return false;
  const sel = state.selection;
  if (sel.node && sel.node.type.name === 'blockContainer') {
    editor.setTextCursorPosition(sel.node.attrs.id, 'end');
    return true;
  }
  const $from = sel.$from;
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.name !== 'blockContainer') continue;
    view.dispatch(state.tr.setSelection(NodeSelection.create(state.doc, $from.before(d))));
    return true;
  }
  return false;
}

/** BlockNote's suggestion menu asks before opening on "+": only at the start of a block or after a space, so "2+2" stays text. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function plusShouldOpen(tr: any): boolean {
  const $from = tr.selection.$from;
  if (!tr.selection.empty || $from.parent.type.spec.code) return false;
  const before: string = $from.parent.textBetween(0, $from.parentOffset);
  return before === '' || /\s$/.test(before);
}
