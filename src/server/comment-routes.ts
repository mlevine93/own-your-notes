// Comment and inbox routes. No Node-only imports (the in-browser preview serves them too).
// Every route under /api/pages/:id/comments goes through the page check in routes.ts first:
// reading needs view access, anything else needs comment access.
import type { Context, Hono } from 'hono';
import type { Store } from './store.js';
import { BadRequest } from './store.js';
import type { Access, Role } from './access.js';
import { Comments } from './comments.js';

export function commentRoutes(app: Hono, store: Store, access: Access, me: (c: Context) => string) {
  const comments = new Comments(store, access);
  // Someone put in a Person property gets an inbox item. Never fails a save over it.
  store.on('props', (e) => {
    try {
      comments.propsSaved(e);
    } catch (err) {
      console.error('Could not record an assignment:', err);
    }
  });
  const role = (c: Context) => c.get('role' as never) as Role;
  const body = async (c: Context): Promise<any> => c.req.json().catch(() => ({}));

  // "On removed text" is worked out from the last saved version (live edits are saved within seconds).
  app.get('/api/pages/:id/comments', (c) => c.json({ ...comments.list(c.req.param('id')), me: me(c), role: role(c) }));
  app.post('/api/pages/:id/comments', async (c) => {
    const b = await body(c);
    return c.json(comments.create(c.req.param('id'), me(c), b), 201);
  });
  app.post('/api/pages/:id/comments/:thread/replies', async (c) => {
    const b = await body(c);
    return c.json(comments.reply(c.req.param('id'), c.req.param('thread'), me(c), b.body), 201);
  });
  app.post('/api/pages/:id/comments/:thread/resolve', async (c) => {
    const b = await body(c);
    if (typeof b.resolved !== 'boolean') throw new BadRequest('resolved must be true or false');
    return c.json(comments.resolve(c.req.param('id'), c.req.param('thread'), me(c), role(c), b.resolved));
  });
  app.put('/api/pages/:id/comments/:thread/:comment/reactions', async (c) => {
    const b = await body(c);
    if (typeof b.on !== 'boolean') throw new BadRequest('on must be true or false');
    return c.json(comments.react(c.req.param('id'), c.req.param('thread'), c.req.param('comment'), me(c), b.emoji, b.on));
  });
  // Following: edits by others to a page you follow reach your inbox.
  app.get('/api/pages/:id/follow', (c) => c.json({ following: comments.following(c.req.param('id'), me(c)) }));
  app.put('/api/pages/:id/follow', async (c) => {
    const b = await body(c);
    if (typeof b.on !== 'boolean') throw new BadRequest('on must be true or false');
    comments.setFollow(c.req.param('id'), me(c), b.on);
    return c.json({ following: b.on });
  });
  app.patch('/api/pages/:id/comments/:thread/:comment', async (c) => {
    const b = await body(c);
    return c.json(comments.edit(c.req.param('id'), c.req.param('thread'), c.req.param('comment'), me(c), b.body));
  });
  app.delete('/api/pages/:id/comments/:thread/:comment', (c) =>
    c.json(comments.remove(c.req.param('id'), c.req.param('thread'), c.req.param('comment'), me(c))),
  );

  // ----- inbox -----
  app.get('/api/inbox', (c) => c.json(comments.inbox(me(c))));
  // A button's "notify" action. The message and the people come from the button's own settings, so a
  // click can't send anything else. Needs edit access (checked in routes.ts), like any button click.
  app.post('/api/pages/:id/notify', async (c) => {
    const b = await body(c);
    if (typeof b.button !== 'string' || !Number.isInteger(b.action)) throw new BadRequest('button and action are required');
    return c.json({ told: comments.buttonNotify(c.req.param('id'), b.button, b.action, me(c)).length });
  });
  app.post('/api/inbox/read', async (c) => {
    const b = await body(c);
    const read = b.read !== false;
    if (b.all === true) comments.markRead(me(c), 'all', read);
    else if (Array.isArray(b.ids) && b.ids.every((x: unknown) => typeof x === 'string')) comments.markRead(me(c), b.ids.slice(0, 500), read);
    else throw new BadRequest('Send ids or all: true');
    return c.json({ ok: true });
  });

  return comments;
}
