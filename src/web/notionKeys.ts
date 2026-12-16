// Keyboard shortcuts Notion users type without thinking, on top of BlockNote's own
// (https://www.notion.com/help/keyboard-shortcuts). Runs before BlockNote sees the key.
import type { KeyboardEvent } from 'react';

type Ed = {
  getTextCursorPosition: () => { block: Blk };
  updateBlock: (b: Blk, update: Partial<Blk>) => unknown;
  insertBlocks: (blocks: Partial<Blk>[], ref: Blk, placement: 'before' | 'after') => unknown;
  document: Blk[];
};
type Blk = { id: string; type: string; props: Record<string, unknown>; content?: unknown; children: Blk[] };

const mod = (e: KeyboardEvent) => e.metaKey || e.ctrlKey;
/** Notion's Cmd/Ctrl + Option/Alt + number: turn the block into ... (0 text and 1-3 headings are BlockNote's too). */
const TURN: Record<string, { type: string; props?: Record<string, unknown> }> = {
  '4': { type: 'checkListItem' },
  '5': { type: 'bulletListItem' },
  '6': { type: 'numberedListItem' },
  '7': { type: 'toggleListItem' },
  '8': { type: 'codeBlock' },
};
const withoutIds = (b: Blk): Partial<Blk> => ({ type: b.type, props: b.props, content: b.content, children: b.children.map(withoutIds) as Blk[] });

export function notionKeys(editor: unknown) {
  const ed = editor as Ed;
  return (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    const digit = e.code.startsWith('Digit') ? e.code.slice(5) : '';
    // Turn into to-do, bullet, numbered, toggle, code.
    if (mod(e) && e.altKey && !e.shiftKey && TURN[digit]) {
      e.preventDefault();
      e.stopPropagation();
      const { block } = ed.getTextCursorPosition();
      ed.updateBlock(block, { type: TURN[digit].type, props: {} });
      return;
    }
    // Duplicate the block.
    if (mod(e) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      e.stopPropagation();
      const { block } = ed.getTextCursorPosition();
      ed.insertBlocks([withoutIds(block)], block, 'after');
      return;
    }
    // Check or uncheck a to-do, open or close a toggle.
    if (mod(e) && e.key === 'Enter') {
      const { block } = ed.getTextCursorPosition();
      if (block.type === 'checkListItem') {
        e.preventDefault();
        e.stopPropagation();
        ed.updateBlock(block, { props: { ...block.props, checked: !block.props.checked } });
      }
      return;
    }
    // ``` starts a code block straight away, as in Notion (BlockNote waits for a space).
    if (e.key === '`' && !mod(e) && !e.altKey) {
      const { block } = ed.getTextCursorPosition();
      const c = block.content as { type: string; text?: string }[] | undefined;
      if (block.type === 'paragraph' && Array.isArray(c) && c.length === 1 && c[0].type === 'text' && c[0].text === '``' && window.getSelection()?.isCollapsed) {
        e.preventDefault();
        e.stopPropagation();
        ed.updateBlock(block, { type: 'codeBlock', props: {}, content: [] });
      }
      return;
    }
    // Backspace in an empty first line goes up to the title.
    if (e.key === 'Backspace' && !mod(e) && !e.shiftKey && !e.altKey) {
      const { block } = ed.getTextCursorPosition();
      const first = ed.document[0];
      const empty = !block.content || (Array.isArray(block.content) && block.content.length === 0);
      if (first && block.id === first.id && empty && block.type === 'paragraph' && !block.children.length && window.getSelection()?.isCollapsed) {
        e.preventDefault();
        e.stopPropagation();
        focusTitle();
      }
    }
  };
}

/** From the title, Down arrow at the end moves into the page. */
export function titleDown(e: KeyboardEvent<HTMLTextAreaElement>) {
  const t = e.currentTarget;
  if (e.key !== 'ArrowDown' || t.selectionStart !== t.value.length || t.selectionEnd !== t.value.length) return;
  const body = document.querySelector('.doc .bn-editor') as HTMLElement | null;
  if (!body) return;
  e.preventDefault();
  body.focus();
}

/** Put the cursor at the end of the page title. */
export function focusTitle() {
  const t = document.querySelector('textarea[aria-label="Page title"]') as HTMLTextAreaElement | null;
  if (!t) return;
  t.focus();
  t.setSelectionRange(t.value.length, t.value.length);
}
