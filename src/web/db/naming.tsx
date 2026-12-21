// A new row starts with its name ready to type, as in Notion. Without this the "New" button keeps
// the focus, so typing a name is lost and each space or Enter adds another empty row.
import { useState } from 'react';
import { CellInput } from './CellInput';
import type { AddRow, Row, SaveRow } from './shared';

export function useNaming(addRow: AddRow) {
  const [naming, setNaming] = useState<string | null>(null);
  return {
    /** the row whose name is being typed */
    naming,
    add: async (props?: Record<string, any>) => {
      const id = await addRow(props);
      if (id) setNaming(id);
    },
    done: () => setNaming(null),
  };
}

/** Stands in for a card's title link while its name is typed. */
export function NameInput({ row, saveRow, onDone }: { row: Row; saveRow: SaveRow; onDone: () => void }) {
  return <CellInput value={row.title} onCommit={(v) => saveRow(row.id, { title: v })} placeholder="Untitled" label="Name" autoFocus onDone={onDone} />;
}
