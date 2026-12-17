// Public, read-only HTML for published pages (/pub/<slug>). No scripts: the page is plain HTML
// plus one stylesheet, and the Content-Security-Policy header forbids scripts outright.
import type { Store, PageRow, Column, PropValue } from './store.js';
import { Publisher, publicBlocks, type Published, type Resolved, type PublicLinks } from './publish.js';
import { serverEditor } from './editor.js';
import { propToText } from './render.js';
import type { Block } from './text.js';

export const PUB_CSP =
  "default-src 'none'; style-src 'self'; img-src 'self' https: data:; media-src 'self' https:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export const pubHeaders = (indexable: boolean): Record<string, string> => ({
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': PUB_CSP,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-cache',
  ...(indexable ? {} : { 'X-Robots-Tag': 'noindex' }),
});

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (ch) => ESC[ch]);

const COVER_COLORS: Record<string, string> = { teal: '#006778', coral: '#ff7849', gold: '#d7a22a', sand: '#e8e1d0', green: '#cfe8d6', blue: '#d6e2f7', ink: '#101820' };

export class PublicPages {
  publisher: Publisher;
  constructor(private store: Store) {
    this.publisher = new Publisher(store);
  }

  /** Full HTML for a public page, or a 404 page. */
  /**
   * `base` is where the published page lives: /pub/<slug> on this server, or '' on its own domain
   * (then the page is at / and pages inside at /<id>).
   */
  async render(slug: string, subPageId?: string, base?: string): Promise<{ status: 200 | 404; html: string; indexable: boolean }> {
    const r = this.publisher.resolve(slug, subPageId);
    if (!r) return { status: 404, html: notFoundPage(), indexable: false };
    return { status: 200, html: await this.page(r, base ?? `/pub/${r.pub.slug}`), indexable: r.pub.indexable };
  }

  /** May this file be downloaded through this public link? */
  fileAllowed(slug: string, fileId: string): boolean {
    const r = this.publisher.resolve(slug);
    return !!r && this.publisher.fileAllowed(r.pub, fileId);
  }

  private links(pub: Published, ids: Set<string>, base: string): PublicLinks {
    const allowedFiles = new Map<string, boolean>();
    return {
      page: (id: string) => (ids.has(id) ? (id === pub.page_id ? base || '/' : `${base}/${id}`) : undefined),
      file: (id: string, name: string) => {
        if (!allowedFiles.has(id)) allowedFiles.set(id, this.publisher.fileAllowed(pub, id, ids));
        return allowedFiles.get(id) ? `${base}/files/${id}/${encodeURIComponent(name)}` : undefined;
      },
      // Current titles only for published pages; a mention of any other page keeps the words it was written with.
      title: (id: string) => {
        if (!ids.has(id)) return undefined;
        const row = this.store.row(id);
        return row && !row.deleted_at ? row.title : undefined;
      },
    };
  }

  private async page(r: Resolved, base: string): Promise<string> {
    const { pub, page, trail } = r;
    const ids = this.publisher.pageIds(pub);
    const links = this.links(pub, ids, base);
    const full = this.store.get(page.id);
    const blocks = publicBlocks(full.content as Block[], links);
    const body = blocks.length ? await blocksHtml(blocks) : '';

    const crumbs =
      trail.length > 1
        ? `<nav class="crumbs" aria-label="Breadcrumb">${trail
            .map((t, i) =>
              i === trail.length - 1
                ? `<span aria-current="page">${esc(t.icon ? `${t.icon} ` : '')}${esc(t.title || 'Untitled')}</span>`
                : `<a href="${esc(links.page(t.id))}">${esc(t.icon ? `${t.icon} ` : '')}${esc(t.title || 'Untitled')}</a>`,
            )
            .join('<span class="sep" aria-hidden="true">/</span>')}</nav>`
        : '';

    let cover = '';
    if (page.cover) {
      if (page.cover.startsWith('color:')) cover = `<div class="cover cover-${esc(page.cover.slice(6))}" role="presentation"></div>`;
      else {
        const src = page.cover.startsWith('/files/') ? coverFile(page.cover, links.file) : /^https:\/\/[^\s"'<>]+$/.test(page.cover) ? page.cover : undefined;
        if (src) cover = `<img class="cover" src="${esc(src)}" alt="">`;
      }
    }

    const parent = page.parent_id ? this.store.row(page.parent_id) : undefined;
    const props = parent?.kind === 'database' && page.props ? this.propsList(JSON.parse(parent.schema || '[]'), JSON.parse(page.props), links) : '';
    const table = page.kind === 'database' ? this.dbTable(page.id, links) : '';

    const kids =
      page.kind === 'page' && pub.subpages
        ? this.store.children(page.id).filter((k) => ids.has(k.id))
        : [];
    const inside = kids.length
      ? `<section class="inside" aria-label="Pages inside"><h2>Pages inside</h2><ul>${kids
          .map((k) => `<li><a href="${esc(links.page(k.id))}">${k.icon ? `<span aria-hidden="true">${esc(k.icon)}</span> ` : ''}${esc(k.title || 'Untitled')}</a></li>`)
          .join('')}</ul></section>`
      : '';

    const title = page.title || 'Untitled';
    return shell({
      title,
      indexable: pub.indexable,
      main: `${cover}<header class="head${cover ? ' has-cover' : ''}">${crumbs}${page.icon ? `<div class="icon" aria-hidden="true">${esc(page.icon)}</div>` : ''}<h1>${esc(title)}</h1></header>${props}${table}<article class="content">${body}</article>${inside}`,
    });
  }

  private cell(col: Column, v: PropValue | undefined, links: PublicLinks): string {
    if (col.type === 'relation') {
      // Linked rows show only if they are part of what was published.
      const ids = Array.isArray(v) ? (v as unknown[]).filter((x): x is string => typeof x === 'string') : [];
      return ids
        .map((id) => links.page(id) && `<a href="${esc(links.page(id))}">${esc(links.title(id) || 'Untitled')}</a>`)
        .filter(Boolean)
        .join(', ');
    }
    if (col.type === 'url' && typeof v === 'string' && /^https?:\/\/[^\s"'<>]+$/i.test(v)) return `<a href="${esc(v)}" rel="nofollow noopener">${esc(v)}</a>`;
    if (col.type === 'checkbox') return v ? '<span aria-label="Yes">✓</span>' : '<span class="no" aria-label="No"></span>';
    return esc(propToText(v));
  }

  private propsList(cols: Column[], props: Record<string, PropValue>, links: PublicLinks): string {
    const rows = cols.filter((c) => c.type !== 'title').map((c) => `<dt>${esc(c.name)}</dt><dd>${this.cell(c, props[c.id], links) || '<span class="empty">Empty</span>'}</dd>`);
    return rows.length ? `<dl class="props">${rows.join('')}</dl>` : '';
  }

  private dbTable(id: string, links: PublicLinks): string {
    const { page, rows } = this.store.database(id);
    const cols = (page.schema ?? []) as Column[];
    const head = cols.map((c) => `<th scope="col">${esc(c.name)}</th>`).join('');
    const body = rows
      .map(
        (r) =>
          `<tr>${cols
            .map((c) => {
              if (c.type !== 'title') return `<td>${this.cell(c, r.props[c.id], links)}</td>`;
              const t = `${r.icon ? `${esc(r.icon)} ` : ''}${esc(r.title || 'Untitled')}`;
              const href = links.page(r.id);
              return `<th scope="row">${href ? `<a href="${esc(href)}">${t}</a>` : t}</th>`;
            })
            .join('')}</tr>`,
      )
      .join('');
    return `<div class="table-scroll"><table class="db"><thead><tr>${head}</tr></thead><tbody>${body || `<tr><td colspan="${cols.length || 1}" class="empty">No rows yet</td></tr>`}</tbody></table></div>`;
  }
}

function coverFile(url: string, file: (id: string, name: string) => string | undefined) {
  const m = url.match(/^\/files\/([0-9a-f-]{36})\/([^/]*)$/);
  if (!m) return undefined;
  try {
    return file(m[1], decodeURIComponent(m[2]));
  } catch {
    return undefined;
  }
}

/** BlockNote blocks to plain semantic HTML (the lossy exporter makes clean h1/p/ul/figure markup). */
export async function blocksHtml(blocks: Block[]): Promise<string> {
  const html = await serverEditor().blocksToHTMLLossy(blocks as never);
  return (
    html
      // Belt and braces next to the CSP: nothing that runs code or loads other pages.
      .replace(/<\/?(script|iframe|object|embed|style|link|meta|base|form|frame|frameset)\b[^>]*>/gi, '')
      // Only inside tags: text is already escaped (&lt;), so every "<" here starts a real tag.
      .replace(/<[^>]*>/g, (tag) => tag.replace(/\s(on[a-z]+|srcdoc|formaction)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, ''))
      .replace(/<input type="checkbox"/g, '<input type="checkbox" disabled')
      .replace(/\sclassname="[^"]*"/g, '')
      .replace(/<a href="(https?:|mailto:)/g, '<a rel="nofollow noopener" href="$1')
      .replace(/\starget="_blank"/g, '')
  );
}

function shell(o: { title: string; indexable: boolean; main: string }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
${o.indexable ? '' : '<meta name="robots" content="noindex">\n'}<title>${esc(o.title)}</title>
<link rel="stylesheet" href="/pub/site.css">
</head>
<body>
<main class="pub">${o.main}</main>
<footer class="foot">Published with <a href="https://github.com/mlevine93/own-your-notes" rel="noopener">Own Your Notes</a></footer>
</body>
</html>
`;
}

export function notFoundPage() {
  return shell({
    title: 'Page not found',
    indexable: false,
    main: `<header class="head"><h1>This page isn’t published</h1></header><p class="lede">The link may be wrong, or the owner stopped sharing this page.</p>`,
  });
}

/** The one stylesheet for public pages: the flat Own Your look, light and dark, phone friendly. */
export const PUB_CSS = `
:root { --ink:#101820; --ink-2:#4a5361; --canvas:#f7f5ef; --surface:#fff; --line:#ddd8cc; --teal:#006778; --teal-dark:#004f5c; --accent:#ff7849; --accent-tint:#fff0e8; --callout:#f1efe9; --head-bg:#101820; --on-head:#fff; color-scheme: light dark; }
@media (prefers-color-scheme: dark) {
  :root { --ink:#f2efe8; --ink-2:#b4afa4; --canvas:#0f151b; --surface:#18212a; --line:#2e3842; --teal:#5fc1cf; --teal-dark:#8fd6e0; --accent-tint:#3b2419; --callout:#1f2a34; --head-bg:#05090d; }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--canvas); color: var(--ink); font: 17px/1.6 "Inter", "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif; -webkit-font-smoothing: antialiased; }
::selection { background: var(--accent); color: #101820; }
a { color: var(--teal); text-underline-offset: 2px; }
a:hover { color: var(--teal-dark); }
:focus-visible { outline: 3px solid var(--teal); outline-offset: 3px; }
.pub { max-width: 820px; margin: 0 auto; padding: 0 22px 64px; overflow-wrap: anywhere; }
.cover { display: block; width: calc(100% + 44px); height: 220px; margin: 0 -22px; object-fit: cover; border: 1px solid var(--line); border-top: 0; border-radius: 0 0 14px 14px; }
.cover-teal { background: #006778; } .cover-coral { background: #ff7849; } .cover-gold { background: #d7a22a; } .cover-sand { background: #e8e1d0; }
.cover-green { background: #cfe8d6; } .cover-blue { background: #d6e2f7; } .cover-ink { background: #101820; }
.head { padding-top: 40px; }
.head.has-cover { padding-top: 12px; }
.head.has-cover .icon { margin-top: -48px; }
.icon { font-size: 64px; line-height: 1.1; margin-bottom: 6px; }
h1 { font-weight: 850; font-size: clamp(30px, 6vw, 42px); line-height: 1.12; letter-spacing: -0.025em; margin: 0 0 20px; text-wrap: balance; }
.content h1 { font-size: 30px; margin: 32px 0 10px; }
.content h2 { font-weight: 800; font-size: 24px; letter-spacing: -0.015em; margin: 28px 0 8px; }
.content h3 { font-weight: 750; font-size: 20px; margin: 24px 0 6px; }
.content p { margin: 6px 0; }
.content ul, .content ol { padding-left: 26px; margin: 6px 0; }
.content li > p { margin: 2px 0; }
.content li[data-checked] { list-style: none; display: flex; gap: 8px; align-items: baseline; margin-left: -24px; }
.content li[data-checked="true"] > p { color: var(--ink-2); text-decoration: line-through; }
.content input[type="checkbox"] { width: 17px; height: 17px; accent-color: var(--teal); margin: 0; }
.content blockquote { margin: 10px 0; padding: 4px 16px; border-left: 3px solid var(--accent); color: var(--ink); }
.content blockquote[data-callout] { border: 1px solid var(--line); border-radius: 12px; background: var(--callout); padding: 12px 14px; }
.content pre { background: var(--surface); border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; overflow-x: auto; font-size: 14px; line-height: 1.5; }
.content code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.content figure { margin: 16px 0; }
.content img, .content video { max-width: 100%; height: auto; border-radius: 10px; border: 1px solid var(--line); }
.content audio { width: 100%; }
.content figcaption { color: var(--ink-2); font-size: 14px; margin-top: 6px; }
.content table { border-collapse: collapse; margin: 12px 0; display: block; overflow-x: auto; max-width: 100%; }
.content td, .content th { border: 1px solid var(--line); padding: 8px 12px; vertical-align: top; }
.content td p, .content th p { margin: 0; }
.content hr { border: 0; border-top: 1px solid var(--line); margin: 24px 0; }
.crumbs { font-size: 14px; color: var(--ink-2); margin-bottom: 18px; }
.crumbs a { color: var(--ink-2); text-decoration: none; }
.crumbs a:hover { color: var(--ink); text-decoration: underline; }
.crumbs .sep { margin: 0 8px; color: var(--line); }
.props { display: grid; grid-template-columns: minmax(110px, 180px) 1fr; gap: 6px 16px; margin: 0 0 22px; padding: 0 0 18px; border-bottom: 1px solid var(--line); font-size: 15px; }
.props dt { color: var(--ink-2); font-weight: 600; }
.props dd { margin: 0; }
.empty { color: var(--ink-2); }
.table-scroll { overflow-x: auto; border: 1px solid var(--line); border-radius: 12px; background: var(--surface); margin: 0 0 24px; }
table.db { border-collapse: collapse; width: 100%; font-size: 15px; }
table.db thead th { background: var(--head-bg); color: var(--on-head); text-align: left; font-weight: 700; padding: 10px 12px; white-space: nowrap; }
table.db td, table.db tbody th { border-top: 1px solid var(--line); padding: 9px 12px; text-align: left; vertical-align: top; }
table.db tbody th { font-weight: 600; }
.inside { margin-top: 36px; border-top: 1px solid var(--line); padding-top: 16px; }
.inside h2 { font-size: 15px; color: var(--ink-2); font-weight: 700; margin: 0 0 8px; }
.inside ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
.inside a { display: block; padding: 8px 10px; border-radius: 8px; color: var(--ink); font-weight: 600; text-decoration: none; }
.inside a:hover { background: var(--surface); }
.lede { color: var(--ink-2); font-size: 18px; }
.foot { max-width: 820px; margin: 0 auto; padding: 18px 22px 40px; border-top: 1px solid var(--line); color: var(--ink-2); font-size: 13px; }
.foot a { color: var(--ink-2); font-weight: 700; }
@media (max-width: 600px) {
  body { font-size: 16px; }
  .pub { padding: 0 16px 48px; }
  .cover { width: calc(100% + 32px); margin: 0 -16px; height: 150px; }
  .head { padding-top: 24px; }
  .icon { font-size: 52px; }
  .props { grid-template-columns: 1fr; gap: 2px; }
  .props dd { margin-bottom: 8px; }
  .foot { padding: 16px 16px 32px; }
}
`;
