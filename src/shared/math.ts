// Math (Notion's block equation and inline equation), written in LaTeX and drawn with KaTeX.
// Shared by the browser editor and the server, so live editing, history and Markdown all agree.
export const equationConfig = {
  type: 'equation',
  propSchema: { latex: { default: '' } },
  content: 'none',
} as const;

export const inlineMathConfig = {
  type: 'math',
  propSchema: { latex: { default: '' } },
  content: 'none',
} as const;
