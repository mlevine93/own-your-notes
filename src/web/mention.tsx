import { useSyncExternalStore } from 'react';
import { BlockNoteSchema, defaultBlockSpecs, defaultInlineContentSpecs } from '@blocknote/core';
import { callout } from './callout';
import { equation, math } from './math';
import { toc } from './toc';
import { columns, column } from './columns';
import { synced } from './synced';
import { createReactInlineContentSpec } from '@blocknote/react';
import { mentionConfig } from '../shared/mention';
import type { TreeItem } from './api';

// Current titles of every page, fed from the sidebar tree, so a mention shows the live title.
let titles = new Map<string, string>();
let icons = new Map<string, string>();
const listeners = new Set<() => void>();
export function setTitles(tree: TreeItem[]) {
  const next = new Map(tree.map((t) => [t.id, t.title || 'Untitled']));
  if (next.size === titles.size && [...next].every(([k, v]) => titles.get(k) === v) && tree.every((t) => (t.icon ?? undefined) === icons.get(t.id))) return;
  titles = next;
  icons = new Map(tree.filter((t) => t.icon).map((t) => [t.id, t.icon!]));
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
const useTitles = () => useSyncExternalStore(subscribe, () => titles);

function Mention({ pageId, title }: { pageId: string; title: string }) {
  const map = useTitles();
  const live = map.get(pageId);
  // Not in the tree once loaded means trashed or deleted: show the saved title, muted.
  return (
    <a className={`${live === undefined && map.size ? 'mention mention-gone' : 'mention'}${icons.get(pageId) ? ' has-icon' : ''}`} href={`/p/${pageId}`} data-mention="">
      {icons.get(pageId) && <span className="mention-icon">{icons.get(pageId)} </span>}
      {live ?? (title || 'Untitled')}
    </a>
  );
}

export const mention = createReactInlineContentSpec(mentionConfig, {
  render: ({ inlineContent }) => <Mention pageId={inlineContent.props.pageId} title={inlineContent.props.title} />,
});

export const schema = BlockNoteSchema.create({
  blockSpecs: { ...defaultBlockSpecs, callout: callout(), equation: equation(), toc: toc(), columns: columns(), column: column(), synced: synced() },
  inlineContentSpecs: { ...defaultInlineContentSpecs, mention, math },
});
