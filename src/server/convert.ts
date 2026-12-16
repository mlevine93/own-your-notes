// Conversions between BlockNote blocks, Markdown and HTML, run on the server.
import { ServerBlockNoteEditor } from '@blocknote/server-util';
import { getDocument } from '@blocknote/server-util/dom';

import type { Block } from './text.js';
export { blocksToText, type Block } from './text.js';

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
