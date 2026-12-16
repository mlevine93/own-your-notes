import type { FC } from 'react';
import { createReactBlockSpec } from '@blocknote/react';
import { syncedConfig } from '../shared/synced';

// The editor for the synced content is supplied by PageView (it needs the live-editing setup there).
type Props = { sourceId: string; onUnsync: (content: unknown[]) => void };
let View: FC<Props> | null = null;
export function setSyncedView(v: FC<Props>) {
  View = v;
}

/** Shows the synced content in its own editor; edits go to the shared content, so every copy changes. */
export const synced = createReactBlockSpec(syncedConfig, {
  render: ({ block, editor }) => {
    const V = View;
    if (!V || !block.props.sourceId) return <div className="synced-missing muted small">Synced block</div>;
    return (
      <V
        sourceId={block.props.sourceId}
        onUnsync={(content) => {
          // Keep a plain copy of the content here and stop syncing this copy.
          if (content.length) editor.replaceBlocks([block], content as never);
          else editor.removeBlocks([block]);
        }}
      />
    );
  },
});
