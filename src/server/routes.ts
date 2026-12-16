// Page, history, trash, search and database routes. No Node-only imports, so the in-browser
// preview (src/demo) serves the exact same API from the same code.
import type { Context, Hono } from 'hono';
import { Store, NotFound, BadRequest, type Column } from './store.js';
import { Publisher } from './publish.js';

export type RouteHooks = {
  gen: (id: string) => string | undefined;
  refresh: (id: string) => unknown;
  /** Write any live-edited words of the page to storage first (no-op without live editing). */
  flush?: (id: string) => unknown;
  beforeEmptyTrash: () => unknown;
  /** May this request publish or unpublish the page? Defaults to yes (one user per server today). */
  canPublish?: (c: Context, pageId: string) => boolean;
};

export function pageRoutes(app: Hono, store: Store, hooks: RouteHooks) {
  // ----- pages -----
  app.get('/api/tree', (c) => c.json(store.tree()));
  app.post('/api/pages', async (c) => {
    const b: any = await c.req.json();
    const template = b.template === true;
    const page = store.create({
      parentId: template ? null : b.parentId ?? null,
      template,
      title: typeof b.title === 'string' ? b.title : '',
      kind: b.kind === 'database' && !template ? 'database' : 'page',
      props: b.props ?? null,
      content: Array.isArray(b.content) ? b.content : [],
    });
    return c.json(page, 201);
  });
  app.get('/api/pages/:id', (c) => {
    const page = store.get(c.req.param('id'));
    // ?copy=1 is the background copy for offline reading: it doesn't open a live document.
    if (c.req.query('copy')) return c.json(page);
    return c.json({ ...page, gen: hooks.gen(page.id) });
  });
  // Title, icon and database values. Last write wins; every write is still a version in History.
  app.patch('/api/pages/:id', async (c) => {
    const b: any = await c.req.json();
    const id = c.req.param('id');
    const row = store.row(id);
    if (!row) throw new NotFound('Page not found');
    const r = store.save(id, {
      baseRev: row.head_rev,
      ...(typeof b.title === 'string' ? { title: b.title } : {}),
      ...(b.icon !== undefined ? { icon: checkIcon(b.icon) } : {}),
      ...(b.cover !== undefined ? { cover: checkCover(b.cover) } : {}),
      ...(b.props && typeof b.props === 'object' ? { props: { ...(row.props ? JSON.parse(row.props) : {}), ...b.props } } : {}),
      clientId: typeof b.clientId === 'string' ? `meta:${b.clientId}` : undefined,
    });
    return c.json(r);
  });
  app.put('/api/pages/:id', async (c) => {
    const b: any = await c.req.json();
    if (typeof b.baseRev !== 'number') throw new BadRequest('baseRev is required');
    if (b.content !== undefined && !Array.isArray(b.content)) throw new BadRequest('content must be a list of blocks');
    if (b.icon !== undefined) b.icon = checkIcon(b.icon);
    if (b.cover !== undefined) b.cover = checkCover(b.cover);
    const r = store.save(c.req.param('id'), b);
    if (r.ok) await hooks.refresh(c.req.param('id'));
    return c.json(r, r.ok ? 200 : 409);
  });
  app.post('/api/pages/:id/move', async (c) => {
    const b: any = await c.req.json();
    const parentId = typeof b.parentId === 'string' ? b.parentId : null;
    const place =
      b.before !== undefined
        ? { before: typeof b.before === 'string' ? b.before : null }
        : typeof b.position === 'number' ? b.position : undefined;
    store.move(c.req.param('id'), parentId, place);
    return c.json({ ok: true });
  });
  app.post('/api/pages/:id/duplicate', async (c) => {
    const b: any = await c.req.json().catch(() => ({}));
    await hooks.flush?.(c.req.param('id'));
    const page = store.duplicate(c.req.param('id'), {
      asTemplate: b.asTemplate === true,
      ...(b.parentId !== undefined ? { parentId: typeof b.parentId === 'string' ? b.parentId : null } : {}),
    });
    return c.json(page);
  });
  app.get('/api/templates', (c) => c.json(store.templates()));
  // Fill a page from a template. The page's earlier state stays in its History.
  app.post('/api/pages/:id/apply-template', async (c) => {
    const b: any = await c.req.json();
    const id = c.req.param('id');
    await hooks.flush?.(id);
    await hooks.flush?.(String(b.templateId));
    const page = store.get(id);
    const tpl = store.get(String(b.templateId));
    if (!tpl.template || tpl.deleted_at) throw new BadRequest('That template is gone');
    const r = store.save(id, {
      baseRev: page.head_rev,
      content: tpl.content,
      title: page.title || tpl.title,
      icon: page.icon ?? tpl.icon,
      cover: page.cover ?? tpl.cover,
      clientId: 'template',
    });
    await hooks.refresh(id);
    return c.json(r);
  });
  app.post('/api/pages/:id/favorite', async (c) => {
    const b: any = await c.req.json();
    if (typeof b.on !== 'boolean') throw new BadRequest('on must be true or false');
    store.setFavorite(c.req.param('id'), b.on);
    return c.json({ ok: true });
  });
  app.delete('/api/pages/:id', (c) => {
    store.trash(c.req.param('id'));
    return c.json({ ok: true });
  });
  app.post('/api/pages/:id/restore', (c) => {
    store.restore(c.req.param('id'));
    return c.json({ ok: true });
  });
  app.get('/api/pages/:id/backlinks', (c) => c.json(store.backlinks(c.req.param('id'))));
  app.get('/api/pages/:id/history', (c) => c.json(store.history(c.req.param('id'))));
  app.get('/api/pages/:id/history/:rev', (c) => c.json(store.revision(c.req.param('id'), Number(c.req.param('rev')))));
  app.post('/api/pages/:id/history/:rev/restore', async (c) => {
    const r = store.restoreRevision(c.req.param('id'), Number(c.req.param('rev')));
    await hooks.refresh(c.req.param('id'));
    return c.json(r);
  });

  app.get('/api/trash', (c) => c.json(store.trashList()));
  app.post('/api/trash/empty', async (c) => {
    const b: any = await c.req.json().catch(() => ({}));
    if (b.confirm !== 'DELETE') throw new BadRequest('Type DELETE to confirm');
    hooks.beforeEmptyTrash(); // one last safety copy before the only hard delete in the app
    return c.json({ deleted: store.emptyTrash(Array.isArray(b.ids) ? b.ids : undefined) });
  });

  // ----- publish to the web (the public pages themselves are served by app.ts at /pub/...) -----
  const publisher = new Publisher(store);
  const pubStatus = (id: string) => {
    const p = publisher.status(id);
    return p
      ? { published: true, slug: p.slug, url: `/pub/${p.slug}`, subpages: p.subpages, indexable: p.indexable, published_at: p.published_at }
      : { published: false };
  };
  const mayPublish = (c: Context, id: string) => {
    const row = store.row(id);
    if (!row || row.deleted_at) throw new NotFound('Page not found');
    return hooks.canPublish ? hooks.canPublish(c, id) : true;
  };
  app.get('/api/pages/:id/publish', (c) => {
    if (!store.row(c.req.param('id'))) throw new NotFound('Page not found');
    return c.json(pubStatus(c.req.param('id')));
  });
  app.post('/api/pages/:id/publish', async (c) => {
    const id = c.req.param('id');
    if (!mayPublish(c, id)) return c.json({ error: 'You need full access to this page to publish it.' }, 403);
    const b: any = await c.req.json().catch(() => ({}));
    if (b.subpages !== undefined && typeof b.subpages !== 'boolean') throw new BadRequest('subpages must be true or false');
    if (b.indexable !== undefined && typeof b.indexable !== 'boolean') throw new BadRequest('indexable must be true or false');
    publisher.publish(id, { subpages: b.subpages, indexable: b.indexable });
    return c.json(pubStatus(id));
  });
  app.delete('/api/pages/:id/publish', (c) => {
    const id = c.req.param('id');
    if (!store.row(id)) throw new NotFound('Page not found');
    if (hooks.canPublish && !hooks.canPublish(c, id)) return c.json({ error: 'You need full access to this page to unpublish it.' }, 403);
    publisher.unpublish(id);
    return c.json(pubStatus(id));
  });

  app.get('/api/search', (c) => c.json(store.search(c.req.query('q') ?? '')));

  // ----- databases -----
  app.get('/api/databases/:id', (c) => c.json(store.database(c.req.param('id'))));
  app.put('/api/databases/:id/schema', async (c) => {
    const b: any = await c.req.json();
    store.setSchema(c.req.param('id'), b.schema as Column[]);
    return c.json({ ok: true });
  });
  app.put('/api/databases/:id/views', async (c) => {
    const b: any = await c.req.json();
    store.setViews(c.req.param('id'), b.views);
    return c.json({ ok: true });
  });
}

export { NotFound, BadRequest };

/** An icon is a short piece of text: one emoji (which can be several code points). */
export function checkIcon(v: unknown): string | null {
  if (v === null || v === '') return null;
  if (typeof v !== 'string' || [...v].length > 12 || /[<>"'\s]/.test(v)) throw new BadRequest('An icon is one emoji');
  return v;
}
export const COVER_COLORS = ['teal', 'coral', 'gold', 'sand', 'green', 'blue', 'ink'];
/** A cover is a flat color from the palette, an uploaded image, or an https image link. */
export function checkCover(v: unknown): string | null {
  if (v === null || v === '') return null;
  if (typeof v === 'string' && v.length < 2000) {
    if (v.startsWith('color:') && COVER_COLORS.includes(v.slice(6))) return v;
    if (/^\/files\/[0-9a-f-]{36}\/[^/]+$/.test(v)) return v;
    if (/^https:\/\/[^\s"'<>]+$/.test(v)) return v;
  }
  throw new BadRequest('A cover is a color, an uploaded image or an https image link');
}
