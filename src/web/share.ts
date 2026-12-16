// Turning something shared from another app (title, text, link, files) into a page.

export type Shared = { title: string; text: string; url: string };
export type SharedFile = { url: string; name: string; type: string };

const URL_RE = /\bhttps?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]'”’]/g;

/** A short title: what the app sent as the title, else the first line of the text, else the link's site. */
export function sharedTitle(s: Shared): string {
  const t = s.title.trim();
  if (t) return clip(t);
  const first = s.text.split('\n').map((l) => l.trim()).find((l) => l && !/^https?:\/\/\S+$/.test(l));
  if (first) return clip(first);
  const link = s.url.trim() || s.text.match(URL_RE)?.[0] || '';
  if (link) {
    try {
      return new URL(link).hostname.replace(/^www\./, '');
    } catch {
      /* not a link after all */
    }
  }
  return 'Shared note';
}

function clip(s: string) {
  return s.length > 90 ? s.slice(0, 89).trimEnd() + '…' : s;
}

/** Text with its web addresses turned into links, as editor inline content. */
export function linkify(line: string): any[] {
  const out: any[] = [];
  let at = 0;
  for (const m of line.matchAll(URL_RE)) {
    if (m.index! > at) out.push({ type: 'text', text: line.slice(at, m.index), styles: {} });
    out.push({ type: 'link', href: m[0], content: [{ type: 'text', text: m[0], styles: {} }] });
    at = m.index! + m[0].length;
  }
  if (at < line.length) out.push({ type: 'text', text: line.slice(at), styles: {} });
  return out;
}

const para = (content: any[]) => ({ type: 'paragraph', content, children: [] });

/** The page body: every line of the text, the link (unless the text already has it), then the files. */
export function sharedBlocks(s: Shared, files: SharedFile[] = []): any[] {
  const blocks: any[] = [];
  const title = sharedTitle(s);
  const lines = s.text.replace(/\r\n?/g, '\n').split('\n');
  // When the title was taken from the text's first line, don't repeat that line (unless it holds a link).
  if (!s.title.trim() && lines.length && clip(lines[0].trim()) === title && !URL_RE.test(lines[0])) lines.shift();
  URL_RE.lastIndex = 0;
  for (const l of lines) if (l.trim()) blocks.push(para(linkify(l.trim())));
  const url = s.url.trim();
  if (url && !s.text.includes(url)) blocks.push(para(linkify(url).length ? linkify(url) : [{ type: 'text', text: url, styles: {} }]));
  for (const f of files) {
    if (f.type.startsWith('image/')) blocks.push({ type: 'image', props: { url: f.url, name: f.name, caption: '' }, children: [] });
    else if (f.type.startsWith('video/')) blocks.push({ type: 'video', props: { url: f.url, name: f.name, caption: '' }, children: [] });
    else if (f.type.startsWith('audio/')) blocks.push({ type: 'audio', props: { url: f.url, name: f.name, caption: '' }, children: [] });
    else blocks.push({ type: 'file', props: { url: f.url, name: f.name, caption: '' }, children: [] });
  }
  return blocks;
}

/** The top-level page called "Inbox", if there is one. */
export function findInbox(tree: { id: string; parent_id: string | null; kind: string; title: string; is_row: boolean }[]) {
  return tree.find((t) => t.parent_id === null && t.kind === 'page' && !t.is_row && t.title.trim().toLowerCase() === 'inbox') ?? null;
}
