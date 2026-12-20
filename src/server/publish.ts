// "Publish to the web": which pages are public, under which link, and what a public page may show.
// No Node-only imports, so the in-browser preview runs the same rules. The HTML itself is made in
// publish-html.ts (Node side).
import { NotFound, BadRequest, type Store, type PageRow } from './store.js';
import type { Block } from './text.js';

export type Published = {
  page_id: string;
  slug: string;
  subpages: boolean;
  indexable: boolean;
  published_by: string | null;
  published_at: number;
  /** Its own domain (lowercase, no port), if one is connected. */
  domain: string | null;
  /** The value of the DNS TXT record that proves the domain is yours (hosted mode). */
  domain_token: string | null;
  /** When the domain started answering; null while it waits for its DNS check. */
  domain_verified_at: number | null;
};

type PubRow = Omit<Published, 'subpages' | 'indexable'> & { subpages: number; indexable: number };

/** The DNS name that holds the proof a domain is yours: a TXT record at _own-your-notes.<domain>. */
export const verifyName = (domain: string) => `_own-your-notes.${domain}`;
export const verifyValue = (token: string) => `own-your-notes-verify=${token}`;

/**
 * Cleans what someone typed ("https://Notes.Example.com/", "notes.example.com:443") into a bare
 * lowercase domain, or throws a BadRequest saying what's wrong.
 */
export function checkDomain(raw: unknown): string {
  let d = String(raw ?? '').trim().toLowerCase();
  d = d.replace(/^[a-z]+:\/\//, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').replace(/\.$/, '');
  if (!d) throw new BadRequest('Type a domain, like notes.example.com');
  if (/[^\x00-\x7f]/.test(d)) throw new BadRequest('Type the domain in its xn-- form (your domain company shows it).');
  if (d.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/.test(d) || !/[a-z]/.test(d.split('.').pop()!))
    throw new BadRequest('That doesn’t look like a domain. Use one like notes.example.com, without https:// or a path.');
  if (d === 'localhost' || d.endsWith('.localhost') || d.endsWith('.local') || d.endsWith('.internal')) throw new BadRequest('Use a domain people can reach from the internet.');
  return d;
}

export type Resolved = {
  pub: Published;
  root: PageRow;
  page: PageRow;
  /** From the published page down to `page`, both included. */
  trail: PageRow[];
};

const UUID = /^[0-9a-f-]{36}$/;
const SLUG = /^[a-z0-9-]{1,80}$/;

/** "Q1 plan: Austin" -> "q1-plan-austin". */
export function slugify(title: string): string {
  const s = (title || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
  return s || 'page';
}

function randomTail(n = 6): string {
  const abc = 'abcdefghijkmnpqrstuvwxyz23456789';
  const bytes = new Uint8Array(n);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => abc[b % abc.length]).join('');
}

const fromRow = (r: PubRow): Published => ({ ...r, subpages: !!r.subpages, indexable: !!r.indexable });

export class Publisher {
  constructor(private store: Store, private now: () => number = Date.now) {}

  private get db() {
    return this.store.db;
  }

  status(pageId: string): Published | null {
    const r = this.db.prepare('SELECT * FROM published WHERE page_id = ?').get(pageId) as PubRow | undefined;
    return r ? fromRow(r) : null;
  }

  bySlug(slug: string): Published | null {
    if (!SLUG.test(slug)) return null;
    const r = this.db.prepare('SELECT * FROM published WHERE slug = ?').get(slug) as PubRow | undefined;
    return r ? fromRow(r) : null;
  }

  /**
   * Makes a page public (or changes its settings). Returns the link's slug, which stays the same
   * when the page is published again or renamed. Unpublishing forgets it, so old links stop working for good.
   */
  publish(pageId: string, o: { subpages?: boolean; indexable?: boolean; by?: string | null } = {}): string {
    const page = this.store.row(pageId);
    if (!page || page.deleted_at) throw new NotFound('Page not found');
    const cur = this.status(pageId);
    const subpages = o.subpages ?? cur?.subpages ?? true;
    const indexable = o.indexable ?? cur?.indexable ?? false;
    if (cur) {
      this.db.prepare('UPDATE published SET subpages = ?, indexable = ? WHERE page_id = ?').run(subpages ? 1 : 0, indexable ? 1 : 0, pageId);
      return cur.slug;
    }
    let slug = '';
    for (let i = 0; i < 20 && (!slug || this.bySlug(slug)); i++) slug = `${slugify(page.title)}-${randomTail()}`;
    this.db
      .prepare('INSERT INTO published (page_id, slug, subpages, indexable, published_by, published_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(pageId, slug, subpages ? 1 : 0, indexable ? 1 : 0, o.by ?? null, this.now());
    return slug;
  }

  /** The published page a domain shows, once the domain is verified. */
  byDomain(domain: string): Published | null {
    const r = this.db.prepare('SELECT * FROM published WHERE domain = ? AND domain_verified_at IS NOT NULL').get(domain.toLowerCase()) as PubRow | undefined;
    return r ? fromRow(r) : null;
  }

  /** Any published page that has asked for this domain, verified or not. */
  domainOwner(domain: string): Published | null {
    const r = this.db.prepare('SELECT * FROM published WHERE domain = ?').get(domain.toLowerCase()) as PubRow | undefined;
    return r ? fromRow(r) : null;
  }

  /**
   * Connects a domain to a published page (or, with null, disconnects it). A new domain gets a new
   * proof token; `verified` makes it answer right away (self-hosted). Returns the new status.
   */
  setDomain(pageId: string, raw: string | null, o: { verified: boolean }): Published {
    const cur = this.status(pageId);
    if (!cur) throw new BadRequest('Publish the page first, then connect a domain.');
    if (raw === null) {
      this.db.prepare('UPDATE published SET domain = NULL, domain_token = NULL, domain_verified_at = NULL WHERE page_id = ?').run(pageId);
      return this.status(pageId)!;
    }
    const domain = checkDomain(raw);
    const other = this.domainOwner(domain);
    if (other && other.page_id !== pageId) throw new BadRequest('That domain is already connected to another published page here. Disconnect it there first.');
    if (cur.domain !== domain) {
      this.db.prepare('UPDATE published SET domain = ?, domain_token = ?, domain_verified_at = ? WHERE page_id = ?').run(domain, randomTail(24), o.verified ? this.now() : null, pageId);
    } else if (o.verified && !cur.domain_verified_at) {
      this.markVerified(pageId);
    }
    return this.status(pageId)!;
  }

  markVerified(pageId: string) {
    this.db.prepare('UPDATE published SET domain_verified_at = ? WHERE page_id = ? AND domain IS NOT NULL').run(this.now(), pageId);
  }

  unpublish(pageId: string): boolean {
    return (this.db.prepare('DELETE FROM published WHERE page_id = ?').run(pageId) as { changes: number }).changes > 0;
  }

  /**
   * The page a public link may show: the published page itself, or (only when subpages are on)
   * a page under it. Pages in the trash, or under a page in the trash, are never shown.
   */
  resolve(slug: string, subPageId?: string): Resolved | null {
    const pub = this.bySlug(slug);
    if (!pub) return null;
    const root = this.store.row(pub.page_id);
    if (!root || root.deleted_at) return null;
    if (!subPageId || subPageId === root.id) return { pub, root, page: root, trail: [root] };
    if (!pub.subpages || !UUID.test(subPageId)) return null;
    const trail: PageRow[] = [];
    let cur = this.store.row(subPageId);
    for (let guard = 0; cur && guard < 1000; guard++) {
      if (cur.deleted_at) return null;
      if (cur.restricted && cur.id !== root.id) return null; // a restricted page inside stays private
      trail.unshift(cur);
      if (cur.id === root.id) return { pub, root, page: trail[trail.length - 1], trail };
      cur = cur.parent_id ? this.store.row(cur.parent_id) : undefined;
    }
    return null;
  }

  /** The pages a public link shows. A restricted page inside (and everything under it) stays private. */
  pageIds(pub: Published): Set<string> {
    if (!pub.subpages) {
      const r = this.store.row(pub.page_id);
      return new Set(r && !r.deleted_at ? [r.id] : []);
    }
    const rows = this.db
      .prepare(
        `WITH RECURSIVE t(id) AS (
           SELECT id FROM pages WHERE id = ? AND deleted_at IS NULL
           UNION ALL SELECT p.id FROM pages p JOIN t ON p.parent_id = t.id WHERE p.deleted_at IS NULL AND p.restricted = 0
         ) SELECT id FROM t`,
      )
      .all(pub.page_id) as { id: string }[];
    return new Set(rows.map((r) => r.id));
  }

  /**
   * A file may be shown on a public page when it was added to a page in the published set,
   * or when a page in the set uses it (an image copied over from another page, say).
   */
  fileAllowed(pub: Published, fileId: string, ids = this.pageIds(pub)): boolean {
    if (!UUID.test(fileId)) return false;
    const f = this.db.prepare('SELECT page_id FROM files WHERE id = ?').get(fileId) as { page_id: string | null } | undefined;
    if (!f) return false;
    if (f.page_id && ids.has(f.page_id)) return true;
    const needle = `/files/${fileId}/`;
    for (const id of ids) {
      const r = this.store.row(id);
      if (!r) continue;
      if (r.cover?.startsWith(needle)) return true;
      const rev = this.db.prepare('SELECT content FROM revisions WHERE page_id = ? AND rev_no = ?').get(id, r.head_rev) as { content: string } | undefined;
      if (rev && rev.content.includes(needle)) return true;
    }
    return false;
  }
}

/** Where links and pictures on a public page may point. */
export type PublicLinks = {
  /** Public address of a page, or undefined when it isn't part of what was published. */
  page: (pageId: string) => string | undefined;
  /** Public address of an attached file, or undefined when it may not be shown. */
  file: (fileId: string, name: string) => string | undefined;
  /** Current title of a page (mentions show the page's current title). */
  title: (pageId: string) => string | undefined;
};

/** Rewrites a page's blocks for the public: links to published pages and files point at /pub/...,
 * links to anything private become plain text, and only web links (http, https, mailto) stay links. */
export function publicBlocks(blocks: Block[], links: PublicLinks): Block[] {
  const mapHref = (href: string): string | undefined => {
    const pm = href.match(/^\/p\/([0-9a-f-]{36})(?:[?#].*)?$/);
    if (pm) return links.page(pm[1]);
    const fm = href.match(/^\/files\/([0-9a-f-]{36})\/([^/?#]*)$/);
    if (fm) return links.file(fm[1], safeDecode(fm[2]));
    if (/^(https?:\/\/|mailto:)[^\s"'<>]+$/i.test(href)) return href;
    return undefined;
  };
  const text = (t: string) => ({ type: 'text', text: t, styles: {} });
  const inline = (c: unknown): unknown => {
    if (!Array.isArray(c)) {
      if (c && typeof c === 'object' && (c as { type?: string }).type === 'tableContent') {
        const t = c as { rows?: { cells: unknown[] }[] };
        return {
          ...t,
          rows: (t.rows ?? []).map((r) => ({
            ...r,
            cells: r.cells.map((cell) =>
              cell && typeof cell === 'object' && !Array.isArray(cell) ? { ...(cell as object), content: inline((cell as { content?: unknown }).content ?? []) } : inline(cell),
            ),
          })),
        };
      }
      return c;
    }
    const out: unknown[] = [];
    for (const n of c) {
      if (!n || typeof n !== 'object') {
        out.push(n);
        continue;
      }
      const o = n as Record<string, any>;
      if (o.type === 'mention') {
        const id = String(o.props?.pageId ?? '');
        const title = links.title(id) ?? o.props?.title ?? '';
        const href = links.page(id);
        out.push(href ? { type: 'link', href, content: [text(title || 'Untitled')] } : text(title || 'Untitled'));
      } else if (o.type === 'person') {
        out.push(text(`@${String(o.props?.name ?? '') || 'someone'}`));
      } else if (o.type === 'datemention') {
        // A published page shows the date; who set a reminder stays private.
        out.push(text(`${String(o.props?.date ?? '')}${o.props?.time ? ` ${String(o.props.time)}` : ''}`));
      } else if (o.type === 'link') {
        const href = typeof o.href === 'string' ? mapHref(o.href) : undefined;
        const kids = inline(o.content ?? []) as unknown[];
        if (href) out.push({ type: 'link', href, content: kids });
        else out.push(...kids);
      } else if (o.type === 'text') {
        out.push({ type: 'text', text: String(o.text ?? ''), styles: o.styles ?? {} });
      }
      // Any other inline type is left out: the public page shows only what it knows how to show safely.
    }
    return out;
  };
  const walk = (bs: Block[]): Block[] => {
    const out: Block[] = [];
    for (const b of bs) {
      const nb: Block = { ...b, props: b.props ? { ...b.props } : b.props };
      if (nb.props && typeof nb.props.url === 'string' && nb.props.url) {
        const url = nb.props.url;
        // Pictures and files: our own attachments, https links, or (preview only) pasted images.
        const mapped =
          /^data:image\/(png|jpeg|gif|webp);/.test(url) && b.type === 'image' ? url
          : url.startsWith('/files/') || /^https:\/\/[^\s"'<>]+$/i.test(url) ? mapHref(url)
          : undefined;
        if (!mapped) continue; // a picture or file that isn't shared is left out
        nb.props.url = mapped;
      }
      if (typeof nb.content === 'string') nb.content = [text(nb.content)];
      else nb.content = inline(nb.content);
      nb.children = b.children?.length ? walk(b.children) : [];
      out.push(nb);
    }
    return out;
  };
  return walk(structuredClone(blocks));
}

function safeDecode(s: string) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
