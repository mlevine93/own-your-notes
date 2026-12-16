import { useSyncExternalStore } from 'react';
import { BlockNoteSchema, defaultInlineContentSpecs } from '@blocknote/core';
import { createReactInlineContentSpec } from '@blocknote/react';
import { mentionConfig } from '../shared/mention';
import type { TreeItem } from './api';

// Current titles of every page, fed from the sidebar tree, so a mention shows the live title.
let titles = new Map<string, string>();
const listeners = new Set<() => void>();
export function setTitles(tree: TreeItem[]) {
  const next = new Map(tree.map((t) => [t.id, t.title || 'Untitled']));
  if (next.size === titles.size && [...next].every(([k, v]) => titles.get(k) === v)) return;
  titles = next;
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
const useTitles = () => useSyncExternalStore(subscribe, () => titles);

function Mention({ pageId, title }: { pageId: string; title: string }) {
  const map = useTitles();
  const live = map.get(pageId);
  // Not in the tree once loaded means trashed or deleted: show the saved title, muted.
  return (
    <a className={live === undefined && map.size ? 'mention mention-gone' : 'mention'} href={`/p/${pageId}`} data-mention="">
      {live ?? (title || 'Untitled')}
    </a>
  );
}

export const mention = createReactInlineContentSpec(mentionConfig, {
  render: ({ inlineContent }) => <Mention pageId={inlineContent.props.pageId} title={inlineContent.props.title} />,
});

export const schema = BlockNoteSchema.create({ inlineContentSpecs: { ...defaultInlineContentSpecs, mention } });
