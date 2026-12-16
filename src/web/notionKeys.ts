// Keyboard shortcuts Notion users type without thinking, on top of BlockNote's own
// (https://www.notion.com/help/keyboard-shortcuts). Runs before BlockNote sees the key.
import type { KeyboardEvent } from 'react';

type Ed = {
  getTextCursorPosition: () => { block: Blk };
  updateBlock: (b: Blk, update: Partial<Blk>) => unknown;
  document: Blk[];
};
type Blk = { id: string; type: string; props: Record<string, unknown>; content?: unknown; children: Blk[] };

const mod = (e: KeyboardEvent) => e.metaKey || e.ctrlKey;

export function notionKeys(editor: unknown) {
  const ed = editor as Ed;
  return (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    // Block types, duplicate and Cmd/Ctrl+Enter live in shortcuts.ts (both editors use it).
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
