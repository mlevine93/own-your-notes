// Ask AI inside the editor: from the / menu (whole page) or the toolbar shown over selected text.
import { useState } from 'react';
import { FormattingToolbar, FormattingToolbarController, getFormattingToolbarItems, useComponentsContext } from '@blocknote/react';
import { AiWriteDialog, type WriteTarget } from './AiScreens';
import { aiApi } from './ai';
import { PenIcon } from './icons';
import { planReplace, plain, selectedBlocks, units, type Block, type Held, type Inline } from '../shared/rewrite';

type Target = WriteTarget & { blockIds: string[]; parts: Held[] };

/** What's selected right now, block by block, down to the character. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function selectedParts(editor: any): Held[] {
  const { doc, selection } = editor.prosemirrorState;
  const { from, to } = selection;
  const parts: Held[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  doc.nodesBetween(from, to, (node: any, pos: number) => {
    if (node.type.name !== 'blockContainer') return true;
    const body = node.firstChild;
    const open = pos + 2; // where the block's own text starts
    const id = node.attrs.id as string;
    if (!body || to < open || from > pos + 1 + body.nodeSize) return true;
    const content = editor.getBlock(id)?.content;
    if (!body.isTextblock) {
      if (from < pos + 1 + body.nodeSize && to > pos + 1) parts.push({ id, kind: body.type.name === 'table' ? 'table' : 'other', start: 0, end: 0, text: JSON.stringify(content) ?? '' });
      return true;
    }
    const us = units(content);
    const size = body.content.size;
    const exact = size === us.length;
    const start = exact ? Math.max(0, from - open) : 0;
    const end = exact ? Math.min(size, to - open) : us.length;
    if (end > start || !size) parts.push({ id, kind: 'text', start, end, text: plain(us.slice(start, end)) });
    return true;
  });
  return parts;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function useEditorAi(editor: any, pageId: string) {
  const [held, setHeld] = useState<Target | null>(null);

  /** Remember what was selected now: the dialog takes the focus, and with it the selection. */
  const open = (useSelection: boolean) => {
    const parts = useSelection && !editor.prosemirrorState.selection.empty ? selectedParts(editor) : [];
    const text = parts.length ? editor.blocksToMarkdownLossy(selectedBlocks(editor.document, parts)) : '';
    if (text.trim()) {
      setHeld({ pageId, hasSelection: true, text, blockIds: parts.map((p) => p.id), parts });
    } else {
      const cur = editor.getTextCursorPosition().block;
      setHeld({ pageId, hasSelection: false, text: editor.blocksToMarkdownLossy(editor.document), blockIds: [cur.id], parts: [] });
    }
  };

  // The words before AI changes them become their own version in History. If that can't be confirmed
  // (offline), the change still goes ahead: the device's live copy and earlier versions remain.
  const keep = () => aiApi.checkpoint(pageId).catch(() => undefined);
  const blocksOf = (md: string) => editor.tryParseMarkdownToBlocks(md);
  /** A chip's words in Markdown, to find it again in what AI wrote. */
  const label = (chip: Inline) => {
    const md = editor.blocksToMarkdownLossy([{ type: 'paragraph', content: [chip] }]);
    return plain(units(blocksOf(md)[0]?.content)).trim();
  };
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
        const next = blocksOf(md);
        const plan = planReplace(editor.document as Block[], held.parts, blocksOf(held.text), next, label);
        const last = held.blockIds.filter(exists).pop() ?? editor.document[editor.document.length - 1];
        editor.transact(() => {
          // The selected words changed while AI was writing: add the new text below instead of guessing.
          if (!plan) editor.insertBlocks(next, last, 'after');
          for (const u of plan?.updates ?? []) editor.updateBlock(u.id, { content: u.content });
          if (plan?.replace) editor.replaceBlocks(plan.replace.ids, plan.replace.blocks);
        });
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
    icon: <PenIcon />,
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

  return { dialog, slashItem, toolbar, askSelection: () => open(true) };
}

export function AiButton({ onClick }: { onClick: () => void }) {
  const C = useComponentsContext()!;
  return (
    <C.FormattingToolbar.Button className="ai-tb" mainTooltip="Ask AI to rewrite, shorten, fix or translate" label="Ask AI" onClick={onClick}>
      <span className="ai-tb-label">Ask AI</span>
    </C.FormattingToolbar.Button>
  );
}
