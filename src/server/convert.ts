// Conversions between BlockNote blocks, Markdown and HTML, run on the server.
import { serverEditor } from './editor.js';

import type { Block } from './text.js';
import { eachInline } from '../shared/mention.js';
export { blocksToText, type Block } from './text.js';

const ed = serverEditor;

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


/** Visit every link href / media url in a block tree and allow rewriting it. null turns a link into its plain words. */
export function rewriteUrls(blocks: Block[], fn: (url: string) => string | null | undefined): void {
  const inline = (c: unknown) => {
    if (!c || typeof c !== 'object') return;
    if (Array.isArray(c)) {
      for (let i = c.length - 1; i >= 0; i--) { // backwards, so a splice doesn't shift what's left
        const l = c[i] as Record<string, unknown> | null;
        if (l?.type === 'link' && typeof l.href === 'string') {
          const n = fn(l.href);
          if (typeof n === 'string') l.href = n;
          else if (n === null && Array.isArray(l.content)) c.splice(i, 1, ...l.content);
        } else inline(l);
      }
      return;
    }
    const o = c as Record<string, unknown>;
    if (o.content) inline(o.content);
    if (o.type === 'tableContent' && Array.isArray(o.rows)) {
      for (const r of o.rows as { cells: unknown[] }[]) for (const cell of r.cells) inline((cell as { content?: unknown }).content ?? cell);
    }
  };
  const walk = (bs: Block[]) => {
    for (const b of bs) {
      if (b.props && typeof b.props.url === 'string') {
        const n = fn(b.props.url);
        if (typeof n === 'string') b.props.url = n;
      }
      inline(b.content);
      if (b.children?.length) walk(b.children);
    }
  };
  walk(blocks);
}

/** Turns page mentions into ordinary links (for Markdown), titled with the page's current title. */
export function mentionsToLinks(blocks: Block[], titleOf: (pageId: string) => string | undefined): void {
  const fix = (c: unknown): unknown => {
    if (Array.isArray(c)) return c.map(fix);
    if (!c || typeof c !== 'object') return c;
    const o = c as Record<string, any>;
    if (o.type === 'mention') {
      const title = titleOf(o.props?.pageId) ?? o.props?.title ?? '';
      return { type: 'link', href: `/p/${o.props?.pageId}`, content: [{ type: 'text', text: title || 'Untitled', styles: {} }] };
    }
    if (o.type === 'tableContent' && Array.isArray(o.rows)) for (const r of o.rows) r.cells = r.cells.map((cell: any) => (cell?.content ? { ...cell, content: fix(cell.content) } : fix(cell)));
    else if (Array.isArray(o.content)) o.content = fix(o.content);
    return o;
  };
  const walk = (bs: Block[]) => {
    for (const b of bs) {
      b.content = fix(b.content);
      if (b.children?.length) walk(b.children);
    }
  };
  walk(blocks);
}

/** Person mentions show the person's current name (they follow renames, like page mentions). */
export function currentPersonNames(blocks: Block[], nameOf: (userId: string) => string | undefined): void {
  eachInline(blocks, (o) => {
    if (o.type === 'person' && o.props) {
      const n = nameOf(String(o.props.userId ?? ''));
      if (n) o.props.name = n;
    }
  });
}
