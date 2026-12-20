// Notion's HTML export -> blocks, keeping the things a plain HTML conversion loses:
// callouts (icon and color), block and inline equations (the LaTeX is in the export's
// <annotation encoding="application/x-tex">), the table of contents, and column layouts.
// Each of those is swapped for a marker before the generic conversion and put back after,
// so the text around it converts as usual. A marker that lands somewhere a block can't go
// (inside a line of text) becomes inline math or plain text: nothing is dropped.
import { htmlToBlocks, type Block } from '../convert.js';
import { CALLOUT_COLORS } from '../../shared/callout.js';
import { embedTarget } from '../../shared/embed.js';

const SPECIAL = 'figure.callout, figure.equation, nav.table_of_contents, div.column-list, .notion-text-equation-token, figure > a.bookmark.source, figure > div.source';
// Web bookmarks (<figure><a class="bookmark source">…title, description, picture…</a></figure>) and embeds
// (<figure><div class="source"><a href="https://…">) — only outside links; a file in the export stays a file.
const isWebSource = (s: Element) =>
  !s.matches('figure > div.source') || /^https?:\/\//i.test(s.querySelector('a')?.getAttribute('href') ?? '');
const MARK = /⟦oyn:(\d+)⟧/;
const MARKS = /(⟦oyn:\d+⟧)/;

type Special = { blocks: Block[]; inline: unknown[] };

const latexOf = (el: Element) => el.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim() ?? '';

function toneOf(el: Element): string {
  const m = (el.getAttribute('class') ?? '').match(/block-color-([a-z]+)(?:_background)?/);
  const c = m?.[1] ?? 'gray';
  return (CALLOUT_COLORS as readonly string[]).includes(c) ? c : 'gray';
}

const plainText = (blocks: Block[]): string =>
  blocks
    .map((b) => [((b.content as { text?: string }[] | undefined) ?? []).map((c) => c.text ?? '').join(''), plainText((b.children as Block[]) ?? [])].filter(Boolean).join(' '))
    .filter(Boolean)
    .join(' ');

/** Convert the children of `el` (Notion's .page-body, or a callout or column inside it). */
export async function notionHtmlToBlocks(el: Element): Promise<Block[]> {
  // Only the outermost special elements here; the ones inside them are handled when they convert.
  const found = [...el.querySelectorAll(SPECIAL)].filter((s) => {
    if (!isWebSource(s)) return false;
    const up = s.parentElement?.closest(SPECIAL);
    return !up || !el.contains(up);
  });
  const specials: Special[] = [];
  for (const s of found) {
    const n = specials.length;
    specials.push(await build(s));
    const doc = s.ownerDocument;
    if (s.matches('.notion-text-equation-token')) s.replaceWith(doc.createTextNode(`⟦oyn:${n}⟧`));
    else {
      const p = doc.createElement('p');
      p.textContent = `⟦oyn:${n}⟧`;
      // A bookmark or embed takes its whole figure (caption included) with it.
      (s.matches('figure > a.bookmark.source, figure > div.source') ? s.parentElement! : s).replaceWith(p);
    }
  }
  const blocks = await htmlToBlocks(el.innerHTML);
  return putBack(blocks, specials);
}

async function build(s: Element): Promise<Special> {
  if (s.matches('.notion-text-equation-token')) {
    const latex = latexOf(s);
    return { blocks: [{ type: 'paragraph', content: [{ type: 'math', props: { latex } }], children: [] } as Block], inline: [{ type: 'math', props: { latex } }] };
  }
  if (s.matches('figure.equation')) {
    const latex = latexOf(s);
    return { blocks: [{ type: 'equation', props: { latex }, children: [] } as Block], inline: [{ type: 'math', props: { latex } }] };
  }
  if (s.matches('figure > a.bookmark.source')) {
    const url = s.getAttribute('href') ?? '';
    const txt = (sel: string) => s.querySelector(sel)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    const image = s.querySelector('img.bookmark-image')?.getAttribute('src') ?? '';
    const site = (() => {
      try {
        return new URL(url).hostname.replace(/^www\./, '');
      } catch {
        return '';
      }
    })();
    const props = { url, title: txt('.bookmark-title'), description: txt('.bookmark-description'), image: /^https?:\/\//i.test(image) ? image : '', site };
    return { blocks: [{ type: 'bookmark', props, children: [] } as Block], inline: [{ type: 'link', href: url, content: [{ type: 'text', text: props.title || url, styles: {} }] }] };
  }
  if (s.matches('figure > div.source')) {
    const url = s.querySelector('a')?.getAttribute('href') ?? '';
    const caption = s.parentElement?.querySelector('figcaption')?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    const link = { type: 'link', href: url, content: [{ type: 'text', text: caption || url, styles: {} }] };
    return embedTarget(url)
      ? { blocks: [{ type: 'embed', props: { url, caption, height: 0 }, children: [] } as Block], inline: [link] }
      : { blocks: [{ type: 'paragraph', content: [link], children: [] } as Block], inline: [link] };
  }
  if (s.matches('nav.table_of_contents')) return { blocks: [{ type: 'toc', props: {}, children: [] } as Block], inline: [] };
  if (s.matches('div.column-list')) {
    const cols = [...s.children].filter((c) => c.matches('.column'));
    const made: Block[] = [];
    for (const c of cols) {
      const inside = await notionHtmlToBlocks(c);
      const w = (c.getAttribute('style') ?? '').match(/width:\s*([\d.]+)%/);
      made.push({ type: 'column', props: { width: w ? Number(w[1]) / 100 : 1 }, children: inside.length ? inside : [{ type: 'paragraph', content: [], children: [] }] } as Block);
    }
    const flat = made.flatMap((c) => c.children as Block[]);
    return made.length >= 2 ? { blocks: [{ type: 'columns', props: {}, children: made } as Block], inline: [{ type: 'text', text: plainText(flat), styles: {} }] } : { blocks: flat, inline: [{ type: 'text', text: plainText(flat), styles: {} }] };
  }
  // Callout: <figure class="block-color-X_background callout"><div><span class="icon">💡</span></div><div style="width:100%">…</div></figure>
  // An emoji icon comes over as is; Notion's own picture icons get the default bulb.
  const iconEl = s.querySelector(':scope > div > .icon');
  const icon = iconEl?.textContent?.trim() || (iconEl ? '💡' : '');
  const textDiv = [...s.children].find((c) => /width:\s*100%/.test(c.getAttribute('style') ?? '')) ?? s.lastElementChild;
  const inside = textDiv ? await notionHtmlToBlocks(textDiv) : [];
  const first = inside[0];
  const lead = first && first.type === 'paragraph' ? (first.content as unknown[]) : [];
  const rest = first && first.type === 'paragraph' ? inside.slice(1) : inside;
  const callout = { type: 'callout', props: { icon, tone: toneOf(s) }, content: lead, children: rest } as Block;
  return { blocks: [callout], inline: [{ type: 'text', text: `${icon ? icon + ' ' : ''}${plainText(inside)}`, styles: {} }] };
}

function putBack(blocks: Block[], specials: Special[]): Block[] {
  const out: Block[] = [];
  for (const b of blocks) {
    const content = b.content as { type: string; text?: string }[] | undefined;
    // A paragraph that is only a marker becomes the special block(s).
    if (b.type === 'paragraph' && Array.isArray(content) && content.length === 1 && content[0].type === 'text') {
      const m = content[0].text?.trim().match(new RegExp(`^${MARK.source}$`));
      if (m && specials[+m[1]]) {
        out.push(...specials[+m[1]].blocks);
        continue;
      }
    }
    if (Array.isArray(content)) b.content = splitInline(content, specials) as never;
    else if (content && (content as { type?: string }).type === 'tableContent') {
      for (const r of (content as unknown as { rows: { cells: { content?: unknown[] }[] }[] }).rows)
        for (const cell of r.cells) if (Array.isArray(cell.content)) cell.content = splitInline(cell.content as never, specials);
    }
    if (Array.isArray(b.children)) b.children = putBack(b.children as Block[], specials);
    out.push(b);
  }
  return out;
}

function splitInline(items: { type: string; text?: string; content?: unknown[] }[], specials: Special[]): unknown[] {
  const out: unknown[] = [];
  for (const it of items) {
    if (it.type === 'link' && Array.isArray(it.content)) {
      out.push({ ...it, content: splitInline(it.content as never, specials).filter((x) => (x as { type: string }).type === 'text') });
      continue;
    }
    if (it.type !== 'text' || !it.text || !MARKS.test(it.text)) {
      out.push(it);
      continue;
    }
    for (const part of it.text.split(MARKS)) {
      if (!part) continue;
      const m = part.match(new RegExp(`^${MARK.source}$`));
      if (m && specials[+m[1]]) out.push(...specials[+m[1]].inline);
      else out.push({ ...it, text: part });
    }
  }
  return out;
}
