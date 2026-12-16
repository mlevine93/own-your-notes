// A link to another page that always shows the page's current title (Notion's @-mention).
// Shared by the browser editor and the server, so live editing, history and Markdown all agree.
// `title` is the title when it was inserted: the fallback if the page is gone.
export const mentionConfig = {
  type: 'mention',
  propSchema: { pageId: { default: '' }, title: { default: '' } },
  content: 'none',
} as const;

// A person (@Name). Shows the person's current name; `name` is the name when inserted,
// the fallback if they left the workspace. Markdown and search get "@Name".
export const personMentionConfig = {
  type: 'person',
  propSchema: { userId: { default: '' }, name: { default: '' } },
  content: 'none',
} as const;

type Node = { type?: string; props?: Record<string, unknown>; content?: unknown; children?: unknown[]; rows?: unknown };

/** Every inline item in a block tree, table cells included. */
export function eachInline(blocks: unknown[], fn: (inline: Node, block: Node) => void) {
  const inline = (c: unknown, b: Node) => {
    if (!c || typeof c !== 'object') return;
    if (Array.isArray(c)) return c.forEach((x) => inline(x, b));
    const o = c as Node;
    if (o.type === 'tableContent' && Array.isArray(o.rows)) {
      for (const r of o.rows as { cells: unknown[] }[]) for (const cell of r.cells ?? []) inline((cell as Node)?.content ?? cell, b);
      return;
    }
    fn(o, b);
    if (Array.isArray(o.content)) inline(o.content, b);
  };
  const walk = (bs: unknown[]) => {
    for (const b of bs as Node[]) {
      if (!b || typeof b !== 'object') continue;
      inline(b.content, b);
      if (Array.isArray(b.children)) walk(b.children);
    }
  };
  walk(blocks);
}

/** Ids of the people @-mentioned in a block tree. */
export function mentionedPeople(blocks: unknown[]): Set<string> {
  const out = new Set<string>();
  eachInline(blocks, (o) => {
    if (o.type === 'person' && typeof o.props?.userId === 'string' && o.props.userId) out.add(o.props.userId);
  });
  return out;
}
