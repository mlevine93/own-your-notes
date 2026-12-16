// A page that was downloaded for offline reading but never opened for editing on this device:
// shown read-only from the saved copy. Editing starts when the connection is back, so the live
// document on the server is never replaced by a copy made here.
import { useCreateBlockNote } from '@blocknote/react';
import { BlockNoteView } from '@blocknote/mantine';
import type { Page } from './api';
import { schema } from './mention';
import { useTheme } from './theme';

export function OfflineCopy({ page }: { page: Page }) {
  const theme = useTheme();
  const editor = useCreateBlockNote({ schema, initialContent: page.content as never });
  return (
    <div className="offline-copy">
      <div className="notice" role="status">Not connected: reading the copy saved on this device. Editing opens when the connection is back.</div>
      <BlockNoteView editor={editor} theme={theme} editable={false} />
    </div>
  );
}
