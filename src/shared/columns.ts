// Side-by-side columns (Notion's column layout), built on the editor's own layout blocks (MPL core,
// not the GPL add-on): a "columns" block holds two or more "column" blocks, each holding any blocks.
// When only one column is left, the row dissolves into plain blocks again.
export const columnsConfig = {
  type: 'columns',
  propSchema: {},
  content: 'none',
  layoutOnly: true,
  children: { allow: ['column'], min: 2, dissolve: true },
} as const;

export const columnConfig = {
  type: 'column',
  // Share of the row's width (Notion's width_ratio); 1 = equal.
  propSchema: { width: { default: 1 } },
  content: 'none',
  layoutOnly: true,
  placeable: 'namedOnly',
  children: { exclude: ['columns'] },
} as const;
