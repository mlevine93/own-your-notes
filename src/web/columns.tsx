import { createReactBlockSpec } from '@blocknote/react';
import { columnsConfig, columnConfig } from '../shared/columns';

/** A row of columns. Each column is a "column" block holding ordinary blocks. */
export const columns = createReactBlockSpec(columnsConfig, {
  renderFrame: ({ slotRef }) => <div className="oyn-columns" ref={slotRef} />,
});

export const column = createReactBlockSpec(columnConfig, {
  renderFrame: ({ block, slotRef }) => <div className="oyn-column" style={{ flexGrow: Number(block.props.width) || 1 }} ref={slotRef} />,
});
