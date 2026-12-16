// Ask AI inside the editor: from the / menu (whole page) or the toolbar shown over selected text.
import { useState } from 'react';
import { FormattingToolbar, FormattingToolbarController, getFormattingToolbarItems, useComponentsContext } from '@blocknote/react';
import { AiWriteDialog, type WriteTarget } from './Ai';
import { aiApi } from './ai';

type Held = WriteTarget & { blockIds: string[] };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function useEditorAi(editor: any, pageId: string) {
  const [held, setHeld] = useState<Held | null>(null);

  /** Remember what was selected now: the dialog takes the focus, and with it the selection. */
  const open = (useSelection: boolean) => {
    const sel = useSelection ? editor.getSelection() : undefined;
    if (sel?.blocks?.length) {
      setHeld({ pageId, hasSelection: true, text: editor.blocksToMarkdownLossy(sel.blocks), blockIds: sel.blocks.map((b: { id: string }) => b.id) });
    } else {
      const cur = editor.getTextCursorPosition().block;
      setHeld({ pageId, hasSelection: false, text: editor.blocksToMarkdownLossy(editor.document), blockIds: [cur.id] });
    }
  };

  // The words before AI changes them become their own version in History. If that can't be confirmed
  // (offline), the change still goes ahead: the device's live copy and earlier versions remain.
  const keep = () => aiApi.checkpoint(pageId).catch(() => undefined);
  const blocksOf = (md: string) => editor.tryParseMarkdownToBlocks(md);
  const exists = (id: string) => !!editor.getBlock(id);

  const dialog = held && (
    <AiWriteDialog
      target={held}
      onClose={() => {
        setHeld(null);
        editor.focus();
      }}
      onReplace={async (md) => {
        await keep();
        const ids = held.blockIds.filter(exists);
        if (ids.length) editor.replaceBlocks(ids, blocksOf(md));
        else editor.insertBlocks(blocksOf(md), editor.document[editor.document.length - 1], 'after');
        setHeld(null);
        editor.focus();
      }}
      onInsert={async (md) => {
        await keep();
        const ids = held.blockIds.filter(exists);
        const ref = ids.length ? ids[ids.length - 1] : editor.document[editor.document.length - 1];
        const added = editor.insertBlocks(blocksOf(md), ref, 'after');
        setHeld(null);
        // Carry on writing after what AI added.
        if (added?.length) editor.setTextCursorPosition(added[added.length - 1], 'end');
        editor.focus();
      }}
    />
  );

  const slashItem = {
    title: 'Ask AI',
    subtext: 'Summarize, find action items, continue writing, or write anything',
    aliases: ['ai', 'claude', 'summarize', 'write', 'generate'],
    group: 'AI',
    icon: <span aria-hidden="true">✦</span>,
    onItemClick: () => open(false),
  };

  const toolbar = (
    <FormattingToolbarController
      formattingToolbar={() => (
        <FormattingToolbar>
          <AiButton onClick={() => open(true)} />
          {...getFormattingToolbarItems()}
        </FormattingToolbar>
      )}
    />
  );

  // The AI button alone, for a page toolbar that adds its own buttons (Comment).
  const button = <AiButton onClick={() => open(true)} />;

  return { dialog, slashItem, toolbar, button };
}

function AiButton({ onClick }: { onClick: () => void }) {
  const C = useComponentsContext()!;
  return (
    <C.FormattingToolbar.Button className="ai-tb" mainTooltip="Ask AI to rewrite, shorten, fix or translate" label="Ask AI" onClick={onClick}>
      <span className="ai-tb-label">✦ Ask AI</span>
    </C.FormattingToolbar.Button>
  );
}
