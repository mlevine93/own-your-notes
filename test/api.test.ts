// Public REST API (/api/v1): tokens, pages, blocks, databases, rows, search, and the never-lose-notes rules.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server/app.js';

const BASE = 'https://notes.example.com';
let dir: string;
let made: ReturnType<typeof createApp>;
let RW: string;
let RO: string;

const call = async (method: string, url: string, body?: unknown, token = RW) => {
  const r = await made.app.request(url, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, json: (await r.json().catch(() => null)) as any, headers: r.headers };
};

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-api-'));
  made = createApp({ dataDir: dir, publicUrl: BASE, password: 'pw' });
  RW = made.tokens.createPersonal('script', ['read', 'write']).token;
  RO = made.tokens.createPersonal('reader', ['read']).token;
});
afterAll(async () => {
  await made.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('access', () => {
  it('needs a token, and answers 401 with where to sign in', async () => {
    const r = await call('GET', '/api/v1/me', undefined, '');
    expect(r.status).toBe(401);
    expect(r.headers.get('www-authenticate')).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`);
    expect((await call('GET', '/api/v1/me', undefined, 'oyn_wrong')).status).toBe(401);
  });
  it('the password cookie is not enough; a token is', async () => {
    const login = await made.app.request('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'pw' }) });
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    expect((await made.app.request('/api/v1/me', { headers: { Cookie: cookie } })).status).toBe(401);
    const me = await call('GET', '/api/v1/me');
    expect(me.json).toMatchObject({ name: 'script', scopes: ['read', 'write'], server: BASE });
  });
  it('a read-only token can read but not write', async () => {
    expect((await call('GET', '/api/v1/pages', undefined, RO)).status).toBe(200);
    const w = await call('POST', '/api/v1/pages', { title: 'x' }, RO);
    expect(w.status).toBe(403);
    expect(w.json.error).toBe('insufficient_scope');
  });
  it('a revoked or expired token stops working', async () => {
    const t = made.tokens.createPersonal('temp', ['read']);
    expect((await call('GET', '/api/v1/me', undefined, t.token)).status).toBe(200);
    made.tokens.revoke(t.id);
    expect((await call('GET', '/api/v1/me', undefined, t.token)).status).toBe(401);
    const old = made.tokens.createPersonal('old', ['read'], Date.now() - 1);
    expect((await call('GET', '/api/v1/me', undefined, old.token)).status).toBe(401);
  });
  it('token management needs the signed-in app (cookie), and lists without secrets', async () => {
    expect((await made.app.request('/api/tokens')).status).toBe(401);
    const login = await made.app.request('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'pw' }) });
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    const list = await (await made.app.request('/api/tokens', { headers: { Cookie: cookie } })).json();
    expect(list.mcpUrl).toBe(`${BASE}/mcp`);
    expect(JSON.stringify(list)).not.toContain(RW);
    expect(list.personal.find((t: any) => t.name === 'script').hint).toBe(RW.slice(-4));
  });
  it('allows browser apps (CORS) because access is by token only', async () => {
    const r = await made.app.request('/api/v1/pages', { method: 'OPTIONS' });
    expect(r.status).toBe(204);
    expect(r.headers.get('access-control-allow-headers')).toContain('Authorization');
  });
});

describe('pages', () => {
  let parent: string;
  let child: string;
  it('create from Markdown, read back as Markdown', async () => {
    const r = await call('POST', '/api/v1/pages', { title: 'Trip plan', icon: '🧭', markdown: '# Plan\n\n- pack **boots**\n- book train' });
    expect(r.status).toBe(201);
    parent = r.json.id;
    expect(r.json).toMatchObject({ title: 'Trip plan', icon: '🧭', kind: 'page', url: `${BASE}/p/${parent}`, version: 1 });
    expect(r.json.markdown).toContain('**boots**');
    const g = await call('GET', `/api/v1/pages/${parent}`);
    expect(g.json.markdown).toMatch(/# Plan/);
  });
  it('a link to another page becomes a page link that follows renames', async () => {
    const r = await call('POST', '/api/v1/pages', { title: 'Packing', parent_id: parent, markdown: `See [the plan](/p/${parent}).` });
    child = r.json.id;
    expect(r.json.path).toEqual([{ id: parent, title: 'Trip plan' }]);
    const blocks = (await call('GET', `/api/v1/pages/${child}/blocks`)).json.blocks;
    expect(JSON.stringify(blocks)).toContain(`"type":"mention"`);
    await call('PATCH', `/api/v1/pages/${parent}`, { title: 'Spring trip' });
    expect((await call('GET', `/api/v1/pages/${child}`)).json.markdown).toContain(`[Spring trip](${BASE}/p/${parent})`);
    expect((await made.app.request(`/api/pages/${parent}/backlinks`)).status).toBe(401); // the app API still needs the cookie
  });
  it('list children and the top level (templates left out)', async () => {
    made.store.create({ title: 'A template', template: true } as never);
    const top = await call('GET', '/api/v1/pages');
    expect(top.json.pages.map((p: any) => p.title)).toContain('Spring trip');
    expect(top.json.pages.map((p: any) => p.title)).not.toContain('A template');
    const kids = await call('GET', `/api/v1/pages?parent_id=${parent}`);
    expect(kids.json.pages.map((p: any) => p.id)).toEqual([child]);
    const paged = await call('GET', '/api/v1/pages?limit=1');
    expect(paged.json.pages.length).toBe(1);
  });
  it('replace keeps the old body as a version; append adds to the end', async () => {
    const before = (await call('GET', `/api/v1/pages/${parent}`)).json;
    const r = await call('PATCH', `/api/v1/pages/${parent}`, { markdown: 'Only this now' });
    expect(r.status).toBe(200);
    expect(r.json.markdown.trim()).toBe('Only this now');
    await call('POST', `/api/v1/pages/${parent}/blocks`, { markdown: 'And this at the end' });
    const after = (await call('GET', `/api/v1/pages/${parent}`)).json.markdown;
    expect(after.indexOf('Only this now')).toBeLessThan(after.indexOf('And this at the end'));
    const versions = (await call('GET', `/api/v1/pages/${parent}/history`)).json.versions;
    const old = made.store.revision(parent, versions[versions.length - 1].version_id);
    expect(JSON.stringify(old.content)).toContain('boots'); // the first body is still there
    expect(before.version).toBeGreaterThan(0);
  });
  it('a change against an old version is kept as a conflict, not applied', async () => {
    const cur = (await call('GET', `/api/v1/pages/${parent}`)).json;
    const r = await call('PATCH', `/api/v1/pages/${parent}`, { markdown: 'stale words', version: cur.version - 1 });
    expect(r.status).toBe(409);
    expect(r.json.conflict).toBe(true);
    expect((await call('GET', `/api/v1/pages/${parent}`)).json.markdown).not.toContain('stale words');
    const h = made.store.history(parent) as any[];
    expect(h.some((x) => x.source === 'conflict')).toBe(true);
  });
  it('search finds it with a full link', async () => {
    const r = await call('GET', '/api/v1/search?q=Spring');
    expect(r.json.results[0]).toMatchObject({ id: parent, title: 'Spring trip', url: `${BASE}/p/${parent}` });
    expect((await call('GET', '/api/v1/search?q=')).status).toBe(400);
  });
  it('trash is reversible and trashed pages are hidden', async () => {
    expect((await call('DELETE', `/api/v1/pages/${child}`)).status).toBe(200);
    expect((await call('GET', `/api/v1/pages/${child}`)).status).toBe(404);
    expect(made.store.row(child)).toBeTruthy(); // still stored
    expect((await call('POST', `/api/v1/pages/${child}/restore`)).status).toBe(200);
    expect((await call('GET', `/api/v1/pages/${child}`)).status).toBe(200);
  });
  it('move', async () => {
    const r = await call('POST', `/api/v1/pages/${child}/move`, { parent_id: null });
    expect(r.json.parent_id).toBeNull();
  });
  it('bad input gets a clear 400, unknown ids a 404', async () => {
    expect((await call('PATCH', `/api/v1/pages/${parent}`, {})).status).toBe(400);
    expect((await call('PATCH', `/api/v1/pages/${parent}`, { blocks: 'nope' })).status).toBe(400);
    expect((await call('POST', '/api/v1/pages', { title: 'x', icon: '<script>' })).status).toBe(400);
    expect((await call('GET', '/api/v1/pages/not-an-id')).status).toBe(404);
    const raw = await made.app.request('/api/v1/pages', { method: 'POST', headers: { Authorization: `Bearer ${RW}`, 'Content-Type': 'application/json' }, body: '{oops' });
    expect(raw.status).toBe(400);
  });
});

describe('databases', () => {
  let tasks: string;
  let people: string;
  let ann: string;
  it('create databases with typed columns', async () => {
    const p = await call('POST', '/api/v1/databases', { title: 'People', columns: [{ name: 'Email', type: 'url' }] });
    people = p.json.id;
    ann = (await call('POST', `/api/v1/databases/${people}/rows`, { values: { Name: 'Ann' } })).json.id;
    const r = await call('POST', '/api/v1/databases', {
      title: 'Tasks',
      columns: [
        { name: 'Task', type: 'title' },
        { name: 'Status', type: 'select', options: ['Todo', 'Done'] },
        { name: 'Points', type: 'number' },
        { name: 'Due', type: 'date' },
        { name: 'Urgent', type: 'checkbox' },
        { name: 'Tags', type: 'multi_select' },
        { name: 'Owner', type: 'relation', related_database_id: people },
      ],
    });
    expect(r.status).toBe(201);
    tasks = r.json.id;
    expect(r.json.columns.map((c: any) => c.name)).toEqual(['Task', 'Status', 'Points', 'Due', 'Urgent', 'Tags', 'Owner']);
    expect((await call('POST', '/api/v1/databases', { title: 'x', columns: [{ name: 'A', type: 'formula' }] })).status).toBe(400);
  });
  it('add rows by column name; relation by title; new options are added', async () => {
    const a = await call('POST', `/api/v1/databases/${tasks}/rows`, { values: { Task: 'Write intro', Status: 'Todo', Points: '3', Due: '2026-12-20', Urgent: true, Tags: ['writing'], Owner: ['Ann'] }, markdown: 'Draft it.' });
    expect(a.status).toBe(201);
    expect(a.json.values).toMatchObject({ Task: 'Write intro', Status: 'Todo', Points: 3, Due: '2026-12-20', Urgent: true, Tags: ['writing'], Owner: [{ id: ann, title: 'Ann' }] });
    expect(a.json.markdown).toContain('Draft it.');
    await call('POST', `/api/v1/databases/${tasks}/rows`, { values: { Task: 'Ship it', Status: 'Blocked', Points: 8 } });
    await call('POST', `/api/v1/databases/${tasks}/rows`, { values: { Task: 'Review', Status: 'Done', Points: 1 } });
    const d = await call('GET', `/api/v1/databases/${tasks}`);
    expect(d.json.columns.find((c: any) => c.name === 'Status').options).toEqual(['Todo', 'Done', 'Blocked']);
    expect(d.json.row_count).toBe(3);
  });
  it('wrong values are refused with the column name', async () => {
    const r = await call('POST', `/api/v1/databases/${tasks}/rows`, { values: { Points: 'many' } });
    expect(r.status).toBe(400);
    expect(r.json.message).toContain('Points');
    expect((await call('POST', `/api/v1/databases/${tasks}/rows`, { values: { Due: 'next week' } })).status).toBe(400);
    expect((await call('POST', `/api/v1/databases/${tasks}/rows`, { values: { Nope: 1 } })).json.message).toContain('No column called');
    expect((await call('POST', `/api/v1/databases/${tasks}/rows`, { values: { Owner: ['Nobody'] } })).status).toBe(400);
  });
  it('query: filter, sort, paging', async () => {
    const done = await call('POST', `/api/v1/databases/${tasks}/query`, { filter: { Status: 'done' } });
    expect(done.json.rows.map((r: any) => r.values.Task)).toEqual(['Review']);
    const sorted = await call('POST', `/api/v1/databases/${tasks}/query`, { sort: { column: 'Points', direction: 'descending' } });
    expect(sorted.json.rows.map((r: any) => r.values.Points)).toEqual([8, 3, 1]);
    const page = await call('GET', `/api/v1/databases/${tasks}/rows?limit=2`);
    expect(page.json.rows.length).toBe(2);
    expect(page.json.next_offset).toBe(2);
    const byOwner = await call('POST', `/api/v1/databases/${tasks}/query`, { filter: { Owner: 'Ann' } });
    expect(byOwner.json.total).toBe(1);
  });
  it('update a row; other values stay; the old values stay in History', async () => {
    const row = (await call('POST', `/api/v1/databases/${tasks}/query`, { filter: { Task: 'Write intro' } })).json.rows[0];
    const r = await call('PATCH', `/api/v1/pages/${row.id}`, { values: { Status: 'Done', Points: null } });
    expect(r.json.values).toMatchObject({ Status: 'Done', Points: null, Urgent: true, Task: 'Write intro' });
    const versions = made.store.history(row.id) as any[];
    expect(versions.length).toBe(2); // the version made at create, then this change
    const first = made.store.revision(row.id, versions[1].id);
    expect(first.props).toMatchObject({}); // created with its first values
    expect(Object.values(first.props)).toContain('Todo');
    expect(Object.values(first.props)).toContain(3);
  });
  it('the database page itself shows its columns and rows', async () => {
    const g = await call('GET', `/api/v1/pages/${tasks}`);
    expect(g.json.kind).toBe('database');
    expect(g.json.rows.length).toBe(3);
    expect(g.json.columns.length).toBe(7);
  });
  it('a row cannot be created as a plain page inside a database', async () => {
    expect((await call('POST', '/api/v1/pages', { title: 'x', parent_id: tasks })).status).toBe(400);
  });
});
