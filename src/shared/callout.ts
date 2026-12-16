// A highlighted note with an icon (Notion's callout). Shared by the browser editor and the server.
export const CALLOUT_COLORS = ['gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red'] as const;
export const calloutConfig = {
  type: 'callout',
  propSchema: {
    icon: { default: '💡' },
    backgroundColor: { default: 'gray' },
    textColor: { default: 'default' },
  },
  content: 'inline',
} as const;
