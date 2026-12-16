// A highlighted note with an icon (Notion's callout). Shared by the browser editor and the server.
export const CALLOUT_COLORS = ['gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red'] as const;
export const calloutConfig = {
  type: 'callout',
  propSchema: {
    icon: { default: '💡' },
    // Not called backgroundColor: the editor would paint its own box behind ours.
    tone: { default: 'gray' },
  },
  content: 'inline',
} as const;
