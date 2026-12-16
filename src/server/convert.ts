// Conversions between BlockNote blocks, Markdown and HTML, run on the server.
import { ServerBlockNoteEditor } from '@blocknote/server-util';
import { getDocument } from '@blocknote/server-util/dom';

export type Block = {
  id?: string;
  type: string;
  props?: Record<string, unknown>;
  content?: unknown;
  children?: Block[];
};

let editor: ServerBlockNoteEditor | null = null;
function ed(): ServerBlockNoteEditor {
  if (!editor) editor = ServerBlockNoteEditor.create({}, getDocument());
  return editor;
}

export async function markdownToBlocks(md: string): Promise<Block[]> {
  return (await ed().tryParseMarkdownToBlocks(md)) as Block[];
}

export async function htmlToBlocks(html: string): Promise<Block[]> {
  return (await ed().tryParseHTMLToBlocks(html)) as Block[];
}

export async function blocksToMarkdown(blocks: Block[]): Promise<string> {
  if (!blocks.length) return '';
  return ed().blocksToMarkdownLossy(blocks as never);
}

/** Plain text of a block tree, for search. No DOM needed. */
export function blocksToText(blocks: Block[]): string {
  const out: string[] = [];
  const inline = (c: unknown): string => {
    if (!c) return '';
    if (typeof c === 'string') return c;
    if (Array.isArray(c)) return c.map(inline).join('');
    const o = c as Record<string, unknown>;
    if (typeof o.text === 'string') return o.text;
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
      if (b.children?.length) walk(b.children);
    }
  };
  walk(blocks);
  return out.join('\n');
}

/** Visit every link href / media url in a block tree and allow rewriting it. */
export function rewriteUrls(blocks: Block[], fn: (url: string) => string | undefined): void {
  const inline = (c: unknown) => {
    if (!c || typeof c !== 'object') return;
    if (Array.isArray(c)) return c.forEach(inline);
    const o = c as Record<string, unknown>;
    if (o.type === 'link' && typeof o.href === 'string') {
      const n = fn(o.href);
      if (n !== undefined) o.href = n;
    }
    if (o.content) inline(o.content);
    if (o.type === 'tableContent' && Array.isArray(o.rows)) {
      for (const r of o.rows as { cells: unknown[] }[]) for (const cell of r.cells) inline((cell as { content?: unknown }).content ?? cell);
    }
  };
  const walk = (bs: Block[]) => {
    for (const b of bs) {
      if (b.props && typeof b.props.url === 'string') {
        const n = fn(b.props.url);
        if (n !== undefined) b.props.url = n;
      }
      inline(b.content);
      if (b.children?.length) walk(b.children);
    }
  };
  walk(blocks);
}
