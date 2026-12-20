// Page, history, trash, search and database routes. No Node-only imports, so the in-browser
// preview (src/demo) serves the exact same API from the same code.
import type { Context, Hono } from 'hono';
import { Store, NotFound, BadRequest, type Column } from './store.js';
import { Publisher, verifyName, verifyValue } from './publish.js';
import { Access, Forbidden, atLeast, type Role } from './access.js';
import { commentRoutes } from './comment-routes.js';
import { starterSchema } from '../shared/dbcore.js';
import { checkRepeat, type Repeat } from '../shared/repeat.js';

export type RouteHooks = {
  gen: (id: string) => string | undefined;
  refresh: (id: string) => unknown;
  /** Write any live-edited words of the page to storage first (no-op without live editing). */
  flush?: (id: string) => unknown;
  beforeEmptyTrash: () => unknown;
  /** May this request publish or unpublish the page? Defaults to yes (one user per server today). */
  canPublish?: (c: Context, pageId: string) => boolean;
  /** Called before a page is unpublished (frees its custom domain in hosted mode). */
  unpublishing?: (pageId: string) => unknown;
  /** Who is asking. Without accounts (and in the preview) it's always the one owner. */
  userId?: (c: Context) => string;
};

/** The workspace a request is about: the X-Workspace header, else the person's first workspace. */
export const askedWorkspace = (c: Context) => c.req.header('x-workspace') || c.req.query('ws') || null;

export function pageRoutes(app: Hono, store: Store, hooks: RouteHooks) {
  const access = new Access(store);
  const me = (c: Context) => (hooks.userId ? hooks.userId(c) : 'owner');
  const ws = (c: Context) => access.pickWorkspace(me(c), askedWorkspace(c));
  const visible = (c: Context) => access.visible(me(c), ws(c));

  // Every route about one page checks the person's access to it first.
  // Reading needs view; changing needs edit; sharing and publishing need full.
  // Routes added later under /api/pages/:id get the same check (comments set their own below).
  const PAGE = /^\/api\/(pages|databases)\/([^/]+)(\/.*)?$/;
  app.use('/api/pages/*', async (c, next) => {
    const m = PAGE.exec(c.req.path);
    if (!m) return next();
    const [, , id, sub = ''] = m;
    const method = c.req.method;
    let need: Role = 'edit';
    if (method === 'GET' || method === 'HEAD') need = 'view';
    else if (sub === '/favorite' || sub === '/duplicate' || sub === '/follow') need = 'view';
    else if (sub.startsWith('/comments')) need = 'comment';
    else if (sub === '/publish' || sub.startsWith('/publish/') || sub.startsWith('/sharing')) need = 'full';
    c.set('role' as never, access.need(me(c), id, need) as never);
    return next();
  });
  app.use('/api/databases/*', async (c, next) => {
    const m = PAGE.exec(c.req.path);
    if (!m) return next();
    access.need(me(c), m[2], c.req.method === 'GET' ? 'view' : 'edit');
    return next();
  });

  // Comments and the inbox (comment-routes.ts). The checks above already apply to them.
  const comments = commentRoutes(app, store, access, me);

  // ----- pages -----
  app.get('/api/tree', (c) => {
    const vis = visible(c);
    const items = store
      .tree(me(c))
      .filter((t: any) => vis.has(t.id))
      .map((t: any) => {
        const v = vis.get(t.id)!;
        // A page whose parent you can't open shows at the top of your sidebar.
        const top = !t.parent_id || !vis.has(t.parent_id);
        return { ...t, parent_id: top ? null : t.parent_id, role: v.role, section: top ? v.section : undefined };
      });
    return c.json(items);
  });
  app.post('/api/pages', async (c) => {
    const b: any = await c.req.json();
    const template = b.template === true;
    const parentId = template ? null : typeof b.parentId === 'string' ? b.parentId : null;
    const userId = me(c);
    const wsId = ws(c);
    if (parentId) access.need(userId, parentId, 'edit');
    else if (access.memberRole(wsId, userId) === 'guest') throw new Forbidden('Guests can add pages inside pages shared with them.');
    // A page made in a teamspace's section is shared with that teamspace.
    const team = !parentId && typeof b.section === 'string' && b.section.startsWith('team:') ? b.section : null;
    if (team && !access.myTeams(userId, wsId).has(team.slice(5))) throw new Forbidden('Join this teamspace to add pages to it.');
    // A row added with no connection comes with the id the browser gave it. Sending it twice (the answer
    // was lost) returns the row already made instead of a second one.
    const ownId = parentId && typeof b.id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(b.id) && store.row(parentId)?.kind === 'database' ? b.id : undefined;
    if (ownId) {
      const had = store.row(ownId);
      if (had) {
        if (had.parent_id !== parentId || had.created_by !== userId) throw new BadRequest('That id is taken');
        return c.json(store.get(ownId), 200);
      }
    }
    // A new database row starts from the template asked for, else the database's default one.
    // Rows that come with their own words (or ask to start blank) don't.
    if (parentId && !template && b.kind !== 'database' && store.row(parentId)?.kind === 'database') {
      const asked = typeof b.templateId === 'string' && b.templateId ? b.templateId : null;
      if (asked && store.row(asked)?.parent_id !== parentId) throw new BadRequest('That template belongs to another database');
      const tplId = asked ?? (b.blank === true || (Array.isArray(b.content) && b.content.length) ? null : store.defaultTemplate(parentId));
      if (tplId) {
        await hooks.flush?.(tplId);
        const row = store.rowFromTemplate(tplId, { id: ownId, props: b.props ?? null, title: typeof b.title === 'string' ? b.title : '', createdBy: userId });
        return c.json(row, 201);
      }
    }
    const page = store.create({
      id: ownId,
      parentId,
      template,
      title: typeof b.title === 'string' ? b.title : '',
      kind: template ? 'page' : b.kind === 'database' ? 'database' : b.kind === 'synced' ? 'synced' : 'page',
      props: b.props ?? null,
      content: Array.isArray(b.content) ? b.content : [],
      // "New database" in the app starts with Status and Date, so Board and Calendar work at once.
      schema: !template && b.kind === 'database' && b.starter === true ? starterSchema() : undefined,
      workspaceId: wsId,
      createdBy: userId,
    });
    // Top-level pages start private unless made in the Workspace section; templates are for everyone.
    // Synced blocks show up on other people's pages, so they're shared with the workspace too.
    if (!parentId) access.placeNewPage(page.id, userId, template || b.kind === 'synced' || b.section === 'workspace' ? 'workspace' : (team as `team:${string}` | null) ?? 'private');
    // You follow pages you make: others' edits to them reach your inbox.
    if (page.kind === 'page' && !template) comments.autoFollow(page.id, userId);
    return c.json(page, 201);
  });
  app.get('/api/pages/:id', async (c) => {
    // ?fresh=1 writes any live-edited words to storage first.
    if (c.req.query('fresh')) await hooks.flush?.(c.req.param('id'));
    const page = { ...store.get(c.req.param('id')), role: c.get('role' as never) as Role };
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
      userId: me(c),
    });
    return c.json(r);
  });
  app.put('/api/pages/:id/style', async (c) => {
    const b: any = await c.req.json().catch(() => ({}));
    return c.json({ style: store.setStyle(c.req.param('id'), b.style) });
  });
  app.put('/api/pages/:id/lock', async (c) => {
    const b: any = await c.req.json().catch(() => ({}));
    if (typeof b.locked !== 'boolean') throw new BadRequest('locked must be true or false');
    store.setLocked(c.req.param('id'), b.locked);
    return c.json({ locked: b.locked });
  });
  app.put('/api/pages/:id', async (c) => {
    const b: any = await c.req.json();
    if (typeof b.baseRev !== 'number') throw new BadRequest('baseRev is required');
    if (b.content !== undefined && !Array.isArray(b.content)) throw new BadRequest('content must be a list of blocks');
    if (b.icon !== undefined) b.icon = checkIcon(b.icon);
    if (b.cover !== undefined) b.cover = checkCover(b.cover);
    const id = c.req.param('id');
    const before = Array.isArray(b.content) ? store.get(id).content : null;
    const r = store.save(id, { ...b, userId: me(c), setsIds: false });
    if (r.ok) {
      // People newly @-mentioned get an inbox item (compared with the content before this save).
      if (before) comments.pageSaved(id, me(c), before, b.content);
      await hooks.refresh(id);
    }
    return c.json(r, r.ok ? 200 : 409);
  });
  app.post('/api/pages/:id/move', async (c) => {
    const b: any = await c.req.json();
    const parentId = typeof b.parentId === 'string' ? b.parentId : null;
    const place =
      b.before !== undefined
        ? { before: typeof b.before === 'string' ? b.before : null }
        : typeof b.position === 'number' ? b.position : undefined;
    const id = c.req.param('id');
    const userId = me(c);
    if (parentId) access.need(userId, parentId, 'edit');
    const row = store.row(id)!;
    if (!parentId && row.parent_id) {
      // Out to the top level: it keeps who it was shared with, and the mover keeps access.
      if (access.memberRole(row.workspace_id, userId) === 'guest') throw new Forbidden('Guests can’t move pages to the top level.');
      const had = access.role(userId, id);
      store.move(id, parentId, place);
      if (!atLeast(access.role(userId, id), had ?? 'full')) access.share(id, `user:${userId}`, had ?? 'full');
      return c.json({ ok: true });
    }
    store.move(id, parentId, place);
    return c.json({ ok: true });
  });
  app.post('/api/pages/:id/duplicate', async (c) => {
    const b: any = await c.req.json().catch(() => ({}));
    const srcId = c.req.param('id');
    const src = store.row(srcId)!;
    const userId = me(c);
    const target = b.parentId !== undefined ? (typeof b.parentId === 'string' ? b.parentId : null) : b.asTemplate === true ? null : src.parent_id;
    if (target) access.need(userId, target, 'edit');
    else if (access.memberRole(src.workspace_id, userId) === 'guest') throw new Forbidden('Guests can’t add top-level pages.');
    await hooks.flush?.(srcId);
    const page = store.duplicate(srcId, {
      asTemplate: b.asTemplate === true,
      ...(b.parentId !== undefined ? { parentId: typeof b.parentId === 'string' ? b.parentId : null } : {}),
    });
    const copy = store.row(page.id)!;
    if (copy.workspace_id !== src.workspace_id && !copy.parent_id) store.setWorkspace(page.id, src.workspace_id);
    if (!copy.parent_id) {
      // A top-level copy goes where the original was: the workspace section, or private to you.
      const was = access.visible(userId, src.workspace_id).get(srcId)?.section;
      const sec = b.asTemplate === true ? 'workspace' : was === 'workspace' || (was?.startsWith('team:') && access.myTeams(userId, src.workspace_id).has(was.slice(5))) ? (was as 'workspace' | `team:${string}`) : 'private';
      access.placeNewPage(page.id, userId, sec);
    }
    return c.json(page);
  });
  app.get('/api/templates', (c) => {
    const vis = visible(c);
    return c.json(store.templates().filter((t) => vis.has(t.id)));
  });
  app.get('/api/synced', (c) => {
    const vis = visible(c);
    return c.json((store.syncedList() as { id: string }[]).filter((t) => vis.has(t.id)));
  });
  // Fill a page from a template. The page's earlier state stays in its History.
  app.post('/api/pages/:id/apply-template', async (c) => {
    const b: any = await c.req.json();
    const id = c.req.param('id');
    await hooks.flush?.(id);
    await hooks.flush?.(String(b.templateId));
    const page = store.get(id);
    access.need(me(c), String(b.templateId), 'view');
    const tpl = store.get(String(b.templateId));
    if (!tpl.template || tpl.deleted_at) throw new BadRequest('That template is gone');
    const r = store.save(id, {
      baseRev: page.head_rev,
      content: tpl.content,
      title: page.title || tpl.title,
      icon: page.icon ?? tpl.icon,
      cover: page.cover ?? tpl.cover,
      clientId: 'template',
      userId: me(c),
    });
    await hooks.refresh(id);
    return c.json(r);
  });
  app.post('/api/pages/:id/favorite', async (c) => {
    const b: any = await c.req.json();
    if (typeof b.on !== 'boolean') throw new BadRequest('on must be true or false');
    store.setFavorite(c.req.param('id'), b.on, me(c));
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
  app.get('/api/pages/:id/backlinks', (c) => {
    const userId = me(c);
    return c.json(store.backlinks(c.req.param('id')).filter((b) => access.role(userId, b.id)));
  });
  app.get('/api/pages/:id/history', (c) => c.json(store.history(c.req.param('id'))));
  // Your reminders on this page that haven't gone off yet (after saving any live edits).
  app.get('/api/pages/:id/reminders', async (c) => {
    const id = c.req.param('id');
    await hooks.flush?.(id);
    return c.json(store.reminders(id).filter((r) => r.users.includes(me(c))).map(({ id: rid, colId, at, label }) => ({ id: rid, colId, at, label })));
  });
  app.get('/api/pages/:id/history/:rev', (c) => c.json(store.revision(c.req.param('id'), Number(c.req.param('rev')))));
  // Opening a page to edit ends the version it is on, so coming back to a page always leaves the words
  // from before as their own version, even from the same device within the 10-minute fold.
  app.post('/api/pages/:id/checkpoint', async (c) => {
    await hooks.flush?.(c.req.param('id'));
    store.checkpoint(c.req.param('id'));
    return c.json({ ok: true });
  });
  app.post('/api/pages/:id/history/:rev/restore', async (c) => {
    const r = store.restoreRevision(c.req.param('id'), Number(c.req.param('rev')));
    await hooks.refresh(c.req.param('id'));
    return c.json(r);
  });

  // Trash shows what you could edit; emptying it only deletes what you have full access to.
  app.get('/api/trash', (c) => {
    const vis = visible(c);
    return c.json((store.trashList() as { id: string }[]).filter((t) => atLeast(vis.get(t.id)?.role, 'edit')));
  });
  app.post('/api/trash/empty', async (c) => {
    const b: any = await c.req.json().catch(() => ({}));
    if (b.confirm !== 'DELETE') throw new BadRequest('Type DELETE to confirm');
    hooks.beforeEmptyTrash(); // one last safety copy before the only hard delete in the app
    const vis = visible(c);
    const mine = (store.trashList() as { id: string }[]).map((t) => t.id).filter((id) => atLeast(vis.get(id)?.role, 'full'));
    const ids = Array.isArray(b.ids) ? b.ids.filter((id: unknown) => typeof id === 'string' && mine.includes(id)) : mine;
    if (!ids.length) return c.json({ deleted: 0 });
    return c.json({ deleted: store.emptyTrash(ids) });
  });

  // ----- publish to the web (the public pages themselves are served by app.ts at /pub/...) -----
  const publisher = new Publisher(store);
  const pubStatus = (id: string) => {
    const p = publisher.status(id);
    return p
      ? {
          published: true,
          slug: p.slug,
          url: `/pub/${p.slug}`,
          subpages: p.subpages,
          indexable: p.indexable,
          published_at: p.published_at,
          domain: p.domain ? { name: p.domain, verified: !!p.domain_verified_at, txtName: verifyName(p.domain), txtValue: verifyValue(p.domain_token ?? '') } : null,
        }
      : { published: false };
  };
  const mayPublish = (c: Context, id: string) => {
    const row = store.row(id);
    if (!row || row.deleted_at) throw new NotFound('Page not found');
    return hooks.canPublish ? hooks.canPublish(c, id) : atLeast(access.role(me(c), id), 'full');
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
    hooks.unpublishing?.(id);
    publisher.unpublish(id);
    return c.json(pubStatus(id));
  });

  app.get('/api/search', (c) => {
    const vis = visible(c);
    return c.json((store.search(c.req.query('q') ?? '', 300) as { id: string }[]).filter((r) => vis.has(r.id)).slice(0, 30));
  });

  // ----- databases -----
  // Open comments per row and property, for the little counts in table cells.
  app.get('/api/databases/:id/stamp', (c) => c.json({ stamp: store.dbStamp(c.req.param('id')) }));
  app.get('/api/databases/:id', (c) => c.json({ ...store.database(c.req.param('id'), c.req.query('template') || undefined), comments: comments.cellCounts(c.req.param('id')) }));
  // ----- database templates: new rows start from one; the default is used for every new row; one can repeat -----
  app.get('/api/databases/:id/templates', (c) => c.json(store.rowTemplates(c.req.param('id'))));
  app.post('/api/databases/:id/templates', async (c) => {
    const b: any = await c.req.json().catch(() => ({}));
    return c.json(store.addRowTemplate(c.req.param('id'), { title: typeof b.title === 'string' ? b.title : '', createdBy: me(c) }), 201);
  });
  app.put('/api/databases/:id/templates/default', async (c) => {
    const b: any = await c.req.json().catch(() => ({}));
    store.setDefaultTemplate(c.req.param('id'), typeof b.templateId === 'string' && b.templateId ? b.templateId : null);
    return c.json(store.rowTemplates(c.req.param('id')));
  });
  app.put('/api/databases/:id/templates/:tid/repeat', async (c) => {
    const b: any = await c.req.json().catch(() => ({}));
    const id = c.req.param('id');
    const tid = c.req.param('tid');
    if (store.row(tid)?.parent_id !== id) throw new NotFound('That template is gone');
    let repeat: Repeat | null = null;
    if (b.repeat) {
      const r = checkRepeat(b.repeat);
      if (typeof r === 'string') throw new BadRequest(r);
      const col = r.dateCol ? (store.get(id).schema ?? []).find((x) => x.id === r.dateCol) : null;
      if (r.dateCol && col?.type !== 'date') throw new BadRequest('Pick a Date column for the day');
      repeat = r;
    }
    store.setRepeat(tid, repeat);
    return c.json(store.rowTemplates(id));
  });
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
  return { pubStatus, publisher };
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
