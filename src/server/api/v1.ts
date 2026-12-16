// Public REST API at /api/v1. Every request needs "Authorization: Bearer <token>":
// a personal token from Connect apps, or an OAuth token. Reference: docs/API.md.
import { Hono, type Context } from 'hono';
import type { ApiDeps } from './deps.js';
import { authenticate, cors } from './auth.js';
import { Notes, NotFound, BadRequest, Forbidden } from './notes.js';
import type { Caller } from './tokens.js';

type Env = { Variables: { caller: Caller; notes: Notes } };

export function apiV1(app: Hono, deps: ApiDeps) {
  const v1 = new Hono<Env>();

  v1.onError((err, c) => {
    cors(c);
    if (err instanceof NotFound) return c.json({ error: 'not_found', message: err.message }, 404);
    if (err instanceof Forbidden) return c.json({ error: 'insufficient_scope', message: err.message }, 403);
    if (err instanceof BadRequest || err instanceof SyntaxError) return c.json({ error: 'bad_request', message: err instanceof SyntaxError ? 'The request body is not valid JSON' : err.message }, 400);
    console.error(err);
    return c.json({ error: 'server_error', message: 'Something went wrong on the server. Your notes were not changed.' }, 500);
  });
  v1.options('*', (c) => {
    cors(c);
    return c.body(null, 204);
  });
  v1.use('*', async (c, next) => {
    const who = authenticate(c, deps);
    if (who instanceof Response) return who;
    c.set('caller', who);
    c.set('notes', new Notes(deps, deps.baseUrl(c), who));
    cors(c);
    await next();
  });

  const body = async (c: Context): Promise<Record<string, any>> => {
    const b = await c.req.json();
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw new BadRequest('Send a JSON object');
    return b;
  };
  const n = (c: Context<Env>) => c.get('notes');

  v1.get('/me', (c) => c.json(n(c).me()));
  v1.get('/search', (c) => c.json({ results: n(c).search(c.req.query('q'), c.req.query('limit')) }));

  // pages
  v1.get('/pages', (c) => c.json(n(c).list(c.req.query('parent_id'), c.req.query('limit'), c.req.query('offset'))));
  v1.post('/pages', async (c) => c.json(await n(c).create(await body(c)), 201));
  v1.get('/pages/:id', async (c) => c.json(await n(c).get(c.req.param('id'), { blocks: c.req.query('format') === 'blocks' })));
  v1.patch('/pages/:id', async (c) => {
    const r = await n(c).update(c.req.param('id'), await body(c));
    return c.json(r, 'conflict' in r ? 409 : 200);
  });
  v1.delete('/pages/:id', (c) => c.json(n(c).trash(c.req.param('id'))));
  v1.post('/pages/:id/restore', (c) => c.json(n(c).restore(c.req.param('id'))));
  v1.post('/pages/:id/move', async (c) => {
    const b = await body(c);
    return c.json(n(c).move(c.req.param('id'), b.parent_id, b.before));
  });
  v1.get('/pages/:id/history', (c) => c.json({ versions: n(c).history(c.req.param('id')) }));
  v1.get('/pages/:id/blocks', async (c) => {
    const p = await n(c).get(c.req.param('id'), { blocks: true });
    return c.json({ id: p.id, version: p.version, blocks: p.blocks });
  });
  v1.post('/pages/:id/blocks', async (c) => c.json(await n(c).update(c.req.param('id'), { ...(await body(c)), mode: 'append' })));

  // databases
  v1.post('/databases', async (c) => c.json(n(c).createDatabase(await body(c)), 201));
  v1.get('/databases/:id', (c) => c.json(n(c).database(c.req.param('id'))));
  v1.get('/databases/:id/rows', (c) =>
    c.json(n(c).query(c.req.param('id'), { search: c.req.query('q'), limit: c.req.query('limit'), offset: c.req.query('offset') })),
  );
  v1.post('/databases/:id/query', async (c) => c.json(n(c).query(c.req.param('id'), await body(c))));
  v1.post('/databases/:id/rows', async (c) => c.json(await n(c).createRow(c.req.param('id'), await body(c)), 201));

  v1.all('*', (c) => c.json({ error: 'not_found', message: 'No such API endpoint. See docs/API.md.' }, 404));

  app.route('/api/v1', v1);
}
