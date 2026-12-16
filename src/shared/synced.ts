// Synced block (Notion's synced block): the same content shown on several pages; edit it on any
// of them and every copy changes. The content lives in a hidden page (kind 'synced') with its own
// history; the block only points at it, so deleting a copy never deletes the content.
export const syncedConfig = {
  type: 'synced',
  propSchema: { sourceId: { default: '' } },
  content: 'none',
} as const;
