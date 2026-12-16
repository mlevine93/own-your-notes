// A database shown inside a page (Notion's inline database and linked view of a database).
// The block only stores which database to show; the rows live in the database itself, so
// deleting the block never deletes the database. Shared by the browser editor and the server.
export const dbBlockConfig = {
  type: 'database',
  propSchema: {
    dbId: { default: '' },
    // Kept for a linked view that opens on a chosen view; empty = the database's remembered view.
    viewId: { default: '' },
  },
  content: 'none',
} as const;

/** Columns shown in the Markdown copy of an inline database, besides the title. */
export const MD_COLUMNS = 5;
/** Rows shown in the Markdown copy; the CSV next to it always has all of them. */
export const MD_ROWS = 100;
