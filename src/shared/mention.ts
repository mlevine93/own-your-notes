// A link to another page that always shows the page's current title (Notion's @-mention).
// Shared by the browser editor and the server, so live editing, history and Markdown all agree.
// `title` is the title when it was inserted: the fallback if the page is gone.
export const mentionConfig = {
  type: 'mention',
  propSchema: { pageId: { default: '' }, title: { default: '' } },
  content: 'none',
} as const;
