// The MCP server, driven by the official MCP client (the same SDK Claude Code uses) over real HTTP:
// sign in with OAuth exactly as a connector does (discovery, registration, PKCE, consent), then use every tool.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { createApp } from '../src/server/app.js';

let dir: string;
let made: ReturnType<typeof createApp>;
let server: ReturnType<typeof serve>;
let base: string;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-mcp-'));
  // publicUrl is filled in once the port is known (baseUrl reads opts lazily through the request).
  made = createApp({ dataDir: dir, password: 'pw' });
  server = serve({ fetch: made.app.fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.close();
  await made.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** An OAuth client like Claude's: registers itself, opens the consent page, the person types the password and allows. */
class TestProvider implements OAuthClientProvider {
  info: any;
  saved: any;
  verifier = '';
  code: string | null = null;
  constructor(private allowWrite: boolean) {}
  get redirectUrl() {
    return 'http://127.0.0.1:33418/callback';
  }
  get clientMetadata() {
    return { client_name: 'Test AI app', redirect_uris: ['http://127.0.0.1:33418/callback'], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' };
  }
  clientInformation() {
    return this.info;
  }
  saveClientInformation(i: any) {
    this.info = i;
  }
  tokens() {
    return this.saved;
  }
  saveTokens(t: any) {
    this.saved = t;
  }
  saveCodeVerifier(v: string) {
    this.verifier = v;
  }
  codeVerifier() {
    return this.verifier;
  }
  async redirectToAuthorization(url: URL) {
    // The "browser": open the consent page, then press Allow with the password.
    const page = await fetch(url);
    const html = await page.text();
    expect(html).toContain('Test AI app');
    const nonce = html.match(/name="nonce" value="([^"]+)"/)![1];
    const form = new URLSearchParams({ nonce, action: 'allow', password: 'pw', ...(this.allowWrite ? { write: '1' } : {}) });
    const r = await fetch(new URL('/oauth/authorize', url), { method: 'POST', body: form, redirect: 'manual' });
    const loc = new URL(r.headers.get('location')!);
    this.code = loc.searchParams.get('code');
  }
}

async function connect(allowWrite = true) {
  const provider = new TestProvider(allowWrite);
  let transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { authProvider: provider });
  const client = new Client({ name: 'test', version: '1.0.0' });
  try {
    await client.connect(transport);
    throw new Error('expected sign-in to be needed');
  } catch (e) {
    if (!(e instanceof UnauthorizedError)) throw e;
  }
  expect(provider.code).toBeTruthy();
  await transport.finishAuth(provider.code!);
  transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { authProvider: provider });
  const c2 = new Client({ name: 'test', version: '1.0.0' });
  await c2.connect(transport);
  return { client: c2, provider };
}

const call = async (client: Client, name: string, args: Record<string, unknown>) => {
  const r: any = await client.callTool({ name, arguments: args });
  return { error: !!r.isError, text: r.content?.[0]?.text as string, data: r.structuredContent as any };
};

describe('MCP connector', () => {
  let client: Client;
  let pageId: string;
  let dbId: string;

  it('signs in with OAuth like Claude and ChatGPT do, and lists the tools', async () => {
    ({ client } = await connect(true));
    expect(client.getServerVersion()?.name).toBe('own-your-notes');
    expect(client.getInstructions()).toContain('History');
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual(['create_database', 'create_database_row', 'create_page', 'fetch', 'list_pages', 'move_page', 'query_database', 'restore_page', 'search', 'trash_page', 'update_database_row', 'update_page']);
    for (const t of tools) {
      const reads = ['search', 'fetch', 'list_pages', 'query_database'].includes(t.name);
      expect(t.annotations?.readOnlyHint, t.name).toBe(reads);
    }
    expect(tools.find((t) => t.name === 'trash_page')!.annotations!.destructiveHint).toBe(true);
    // The app shows under Connected apps.
    expect(made.tokens.list().apps.map((a) => a.name)).toContain('Test AI app');
  });

  it('create, search, fetch and append to a page', async () => {
    const c = await call(client, 'create_page', { title: 'Meeting notes', markdown: '## Decisions\n\n- Launch in March', icon: '📝' });
    expect(c.error).toBe(false);
    pageId = c.data.id;
    expect(c.text).toContain('Meeting notes');
    const s = await call(client, 'search', { query: 'March' });
    expect(s.data.results[0]).toMatchObject({ id: pageId, title: 'Meeting notes', url: `${base}/p/${pageId}` });
    await call(client, 'update_page', { id: pageId, markdown: '- Hire a designer' });
    const f = await call(client, 'fetch', { id: pageId });
    expect(f.data).toMatchObject({ id: pageId, title: 'Meeting notes', url: `${base}/p/${pageId}` });
    expect(f.text).toContain('Launch in March');
    expect(f.text).toContain('Hire a designer'); // append is the default for AI apps
    expect(f.text.indexOf('Launch in March')).toBeLessThan(f.text.indexOf('Hire a designer'));
  });

  it('replace keeps the earlier body in History', async () => {
    await call(client, 'update_page', { id: pageId, markdown: 'Rewritten', mode: 'replace' });
    const f = await call(client, 'fetch', { id: pageId });
    expect(f.text).not.toContain('Launch in March');
    const versions = made.store.history(pageId) as any[];
    const all = versions.map((v) => JSON.stringify(made.store.revision(pageId, v.id).content)).join();
    expect(all).toContain('Launch in March');
  });

  it('databases: create, add rows, query, change a row', async () => {
    const d = await call(client, 'create_database', { title: 'Reading list', columns: [{ name: 'Status', type: 'select', options: ['To read', 'Read'] }, { name: 'Rating', type: 'number' }] });
    expect(d.error).toBe(false);
    dbId = d.data.id;
    await call(client, 'create_database_row', { database_id: dbId, values: { Name: 'Dune', Status: 'Read', Rating: 5 } });
    const r2 = await call(client, 'create_database_row', { database_id: dbId, values: { Name: 'Emma', Status: 'To read' } });
    const q = await call(client, 'query_database', { database_id: dbId, filter: { Status: 'Read' } });
    expect(q.data.rows.map((r: any) => r.values.Name)).toEqual(['Dune']);
    expect(q.data.columns.map((c: any) => c.name)).toEqual(['Name', 'Status', 'Rating']);
    const n = await call(client, 'query_database', { database_id: dbId, where: [{ column: 'Rating', op: 'gt', value: 4 }], calculate: [{ column: 'Rating', fn: 'sum' }], group_by: 'Status', limit: 0 });
    expect(n.data).toMatchObject({ total: 1, rows: [], next_offset: null, totals: { 'sum of Rating': 5 }, groups: [{ value: 'Read', rows: 1 }] });
    expect((await call(client, 'query_database', { database_id: dbId, where: [{ column: 'Pages', op: 'gt', value: 4 }] })).text).toContain('No column called "Pages"');
    const u = await call(client, 'update_database_row', { row_id: r2.data.id, values: { Status: 'Read', Rating: 4 } });
    expect(u.data.values).toMatchObject({ Name: 'Emma', Status: 'Read', Rating: 4 });
    const f = await call(client, 'fetch', { id: dbId });
    expect(f.text).toContain('| Name | Status | Rating | id |');
    expect(f.text).toContain('| Emma | Read | 4 |');
  });

  it('mistakes come back as readable tool errors', async () => {
    const bad = await call(client, 'create_database_row', { database_id: dbId, values: { Rating: 'great' } });
    expect(bad.error).toBe(true);
    expect(bad.text).toContain('Rating');
    const missing = await call(client, 'fetch', { id: '00000000-0000-0000-0000-000000000000' });
    expect(missing).toMatchObject({ error: true, text: 'Page not found' });
  });

  it('trash and restore; list and move pages', async () => {
    const child = (await call(client, 'create_page', { title: 'Inside', parent_id: pageId })).data.id;
    expect((await call(client, 'list_pages', { parent_id: pageId })).data.pages.map((p: any) => p.title)).toEqual(['Inside']);
    await call(client, 'move_page', { id: child });
    expect((await call(client, 'list_pages', {})).data.pages.map((p: any) => p.title)).toContain('Inside');
    expect((await call(client, 'trash_page', { id: child })).text).toContain('Trash');
    expect((await call(client, 'fetch', { id: child })).error).toBe(true);
    expect((await call(client, 'restore_page', { id: child })).error).toBe(false);
    expect((await call(client, 'fetch', { id: child })).error).toBe(false);
  });

  it('a read-only sign-in can read but every change is refused', async () => {
    const { client: ro } = await connect(false);
    expect((await call(ro, 'search', { query: 'Rewritten' })).data.results.length).toBe(1);
    const w = await call(ro, 'create_page', { title: 'nope' });
    expect(w.error).toBe(true);
    expect(w.text).toContain('only read');
    const tools = (await ro.listTools()).tools;
    expect(tools.find((t) => t.name === 'create_page')!.description).toContain('read only');
  });

  it('a personal token works as a header (Claude Code, Claude Desktop, scripts)', async () => {
    const { token } = made.tokens.createPersonal('cli', ['read']);
    const t = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
    const c = new Client({ name: 'cli', version: '1' });
    await c.connect(t);
    expect((await call(c, 'search', { query: 'Dune' })).data.results[0].title).toBe('Dune');
    await c.close();
  });

  it('without a token: 401 that points to sign-in, and the metadata is reachable', async () => {
    const r = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) });
    expect(r.status).toBe(401);
    const meta = r.headers.get('www-authenticate')!.match(/resource_metadata="([^"]+)"/)![1];
    const prm = await (await fetch(meta)).json();
    expect(prm.resource).toBe(`${base}/mcp`);
    const as = await (await fetch(`${prm.authorization_servers[0]}/.well-known/oauth-authorization-server`)).json();
    expect(as.code_challenge_methods_supported).toEqual(['S256']);
  });

  it('signing the app out in Connect apps stops it', async () => {
    for (const app of made.tokens.list().apps.filter((a) => a.name === 'Test AI app')) made.tokens.revokeGrant(app.id);
    expect(made.tokens.list().apps).toEqual([]);
    await expect(client.callTool({ name: 'search', arguments: { query: 'x' } })).rejects.toThrow();
  });
});
