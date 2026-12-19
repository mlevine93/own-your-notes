// Block type and plain-text extraction. No Node or DOM imports (used by the in-browser preview too).
export type Block = {
  id?: string;
  type: string;
  props?: Record<string, unknown>;
  content?: unknown;
  children?: Block[];
};

/** Plain text of a block tree, for search. */
export function blocksToText(blocks: Block[]): string {
  const out: string[] = [];
  const inline = (c: unknown): string => {
    if (!c) return '';
    if (typeof c === 'string') return c;
    if (Array.isArray(c)) return c.map(inline).join('');
    const o = c as Record<string, unknown>;
    if (typeof o.text === 'string') return o.text;
    if (o.type === 'mention') return String((o.props as Record<string, unknown> | undefined)?.title ?? '');
    if (o.type === 'person') return `@${String((o.props as Record<string, unknown> | undefined)?.name ?? '')}`;
    if (o.type === 'datemention') {
      const p = (o.props ?? {}) as Record<string, unknown>;
      return `${p.remind ? '⏰ ' : ''}${String(p.date ?? '')}${p.time ? ` ${String(p.time)}` : ''}`;
    }
    if (o.content) return inline(o.content);
    if (o.type === 'tableContent' && Array.isArray(o.rows)) {
      return (o.rows as { cells: unknown[] }[])
        .map((r) => r.cells.map((cell) => inline((cell as { content?: unknown }).content ?? cell)).join(' '))
        .join('\n');
    }
    return '';
  };
  const walk = (bs: Block[]) => {
    for (const b of bs) {
      const t = inline(b.content);
      if (t) out.push(t);
      if (b.props && typeof b.props.caption === 'string' && b.props.caption) out.push(b.props.caption);
      // Bookmarks and embeds: their title, description and address are searchable.
      if ((b.type === 'bookmark' || b.type === 'embed') && b.props) {
        const line = [b.props.title, b.props.description, b.props.url].filter((x) => typeof x === 'string' && x).join(' ');
        if (line) out.push(line);
      }
      if (b.children?.length) walk(b.children);
    }
  };
  walk(blocks);
  return out.join('\n');
}
