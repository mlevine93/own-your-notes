// MCP server at /mcp (Streamable HTTP, stateless), so Claude, ChatGPT and other AI apps can use your notes.
// Sign-in is OAuth (see oauth.ts) or a personal token from Connect apps, sent as "Authorization: Bearer".
// Every tool runs through Notes (notes.ts), the same code as the REST API, so every change is a version
// in History and nothing is ever deleted for good.
import type { Hono } from 'hono';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { ApiDeps } from './deps.js';
import { authenticate, cors, CORS_HEADERS } from './auth.js';
import { Notes, NotFound, BadRequest, Forbidden } from './notes.js';
import type { Caller } from './tokens.js';
import { CALCULATIONS, FILTER_OPS } from '../../shared/dbquery.js';
import { RELATIVE_DAYS, WITHIN } from '../../shared/dbcore.js';

export const SERVER_INFO = { name: 'own-your-notes', title: 'Own Your Notes', version: '1.0.0' };

const INSTRUCTIONS = `Own Your Notes is the user's own notes app: pages (written in Markdown here) and databases (tables of rows with typed columns).
- Find things with search, then read them with fetch. Page ids are UUIDs.
- Page bodies are Markdown. A link to another page in these notes is written as [Title](/p/<page id>) and becomes a live page link.
- Databases: read rows with query_database (columns and values are keyed by column name), add rows with create_database_row, change them with update_database_row.
- Every change is saved as a version the user can undo in History, and trash_page only moves a page to Trash.
- Prefer update_page with mode "append" to add to a page; use mode "replace" only when rewriting the whole page on purpose.`;

const ok = (data: unknown, text?: string) => ({
  content: [{ type: 'text' as const, text: text ?? JSON.stringify(data, null, 2) }],
  structuredContent: data as Record<string, unknown>,
});
const fail = (message: string) => ({ content: [{ type: 'text' as const, text: message }], isError: true });

async function run<T>(fn: () => T | Promise<T>, format?: (v: Awaited<T>) => string) {
  try {
    const v = await fn();
    return ok(v, format?.(v as Awaited<T>));
  } catch (e) {
    if (e instanceof NotFound || e instanceof BadRequest || e instanceof Forbidden) return fail(e.message);
    console.error(e);
    return fail('Something went wrong on the server. The notes were not changed.');
  }
}

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

const id = z.string().describe('Page id (a UUID, from search or list_pages)');
const values = z
  .record(z.string(), z.any())
  .describe('Column name to value. Text and url: text. Number: number. Checkbox: true/false. Date: "2026-12-31" or "2026-12-31T09:30". Select: one option. Multi-select: list of options (new options are added). Relation: list of row ids or exact row titles from the linked database. null clears a value.');

/** One MCP server for one caller. Stateless: a new one per request, which is how the SDK recommends it. */
export function buildServer(notes: Notes, caller: Caller, readOnly: string | null = null) {
  const server = new McpServer(SERVER_INFO, { instructions: INSTRUCTIONS });
  const canWrite = caller.scopes.includes('write') && !readOnly;
  const refusal = readOnly ?? 'This connection may only read your notes. Connect it again and allow changes.';
  const writeNote = canWrite ? '' : readOnly ? ` (Changes are paused: ${readOnly})` : ' (This connection is read only; the user has to connect again and allow changes.)';

  // ---- reading ----
  server.registerTool(
    'search',
    {
      title: 'Search notes',
      description: 'Search the user’s pages and database rows by words in their title or text. Returns up to 20 matches with id, title, url and a snippet.',
      inputSchema: { query: z.string().describe('Words to look for'), limit: z.number().int().min(1).max(100).optional() },
      annotations: READ,
    },
    ({ query, limit }) => run(() => ({ results: notes.search(query, limit) })),
  );

  server.registerTool(
    'fetch',
    {
      title: 'Read a page',
      description: 'Read one page, database row or database by id: its full text as Markdown, its place in the page tree, the pages inside it, and for databases the columns and first rows.',
      inputSchema: { id },
      annotations: READ,
    },
    ({ id }) =>
      run(async () => {
        const p = await notes.get(id);
        return { id: p.id, title: p.title, url: p.url, text: pageText(p), metadata: p } as Record<string, unknown>;
      }, (v) => String(v.text)),
  );

  server.registerTool(
    'list_pages',
    {
      title: 'List pages',
      description: 'List the pages inside a page, or the top-level pages when parent_id is left out. Use it to browse the page tree.',
      inputSchema: { parent_id: z.string().optional().describe('Page id; leave out for the top level'), limit: z.number().int().min(1).max(100).optional(), offset: z.number().int().min(0).optional() },
      annotations: READ,
    },
    ({ parent_id, limit, offset }) => run(() => notes.list(parent_id, limit, offset)),
  );

  server.registerTool(
    'query_database',
    {
      title: 'Query a database',
      description: 'Read, count and add up rows of a database, with filters, text search, sort, calculations and groups. total, totals and groups cover every matching row, not only the rows returned. Also returns the columns, so call it first to learn a database’s columns.',
      inputSchema: {
        database_id: z.string().describe('Database id'),
        filter: z.record(z.string(), z.any()).optional().describe('Column name to wanted value, e.g. {"Status": "Done"}. Text columns match if they contain the value; null matches empty.'),
        where: z
          .array(z.object({ column: z.string(), op: z.enum(FILTER_OPS as [string, ...string[]]), value: z.union([z.string(), z.number(), z.boolean()]).optional() }))
          .optional()
          .describe(`Conditions, e.g. [{"column": "Units", "op": "gt", "value": 200}]. Dates take 2026-12-31 or ${Object.keys(RELATIVE_DAYS).join(', ')}; "within" takes ${Object.keys(WITHIN).join(', ')}.`),
        match: z.enum(['all', 'any']).optional().describe('Rows meeting all where conditions (default) or any of them'),
        calculate: z.array(z.object({ column: z.string(), fn: z.enum(CALCULATIONS as [string, ...string[]]) })).optional().describe('Numbers over every matching row, e.g. [{"column": "Units", "fn": "sum"}]'),
        group_by: z.string().optional().describe('Column name: row counts and calculations for each of its values'),
        date_part: z.enum(['year', 'month', 'day']).optional().describe('For group_by on a date column'),
        search: z.string().optional().describe('Only rows containing these words anywhere'),
        sort: z.object({ column: z.string(), direction: z.enum(['ascending', 'descending']).optional() }).optional(),
        limit: z.number().int().min(0).max(100).optional().describe('Rows to return (default 50; 0 for only the numbers)'),
        offset: z.number().int().min(0).optional(),
      },
      annotations: READ,
    },
    (a) => run(() => ({ ...notes.database(a.database_id), ...notes.query(a.database_id, a) })),
  );

  // ---- changing ----
  const guard = <T>(fn: () => T | Promise<T>) => (canWrite ? fn() : Promise.reject(new Forbidden(refusal)));

  server.registerTool(
    'create_page',
    {
      title: 'Create a page',
      description: 'Create a new page from Markdown, at the top level or inside another page. Returns the new page.' + writeNote,
      inputSchema: {
        title: z.string().describe('Page title'),
        markdown: z.string().optional().describe('Page body in Markdown'),
        parent_id: z.string().optional().describe('Put it inside this page; leave out for the top level'),
        icon: z.string().optional().describe('One emoji'),
      },
      annotations: WRITE,
    },
    (a) => run(() => guard(() => notes.create(a)), (p) => `Created "${p.title}" (${p.id}) ${p.url}`),
  );

  server.registerTool(
    'update_page',
    {
      title: 'Change a page',
      description:
        'Change a page’s title, icon or body. mode "append" (default) adds the Markdown to the end; mode "replace" swaps the whole body, so read the page first. The earlier state stays in the page’s History.' + writeNote,
      inputSchema: {
        id,
        title: z.string().optional(),
        icon: z.string().optional().describe('One emoji, or "" to remove'),
        markdown: z.string().optional().describe('Markdown to add (append) or the whole new body (replace)'),
        mode: z.enum(['append', 'replace']).optional(),
        version: z.number().int().optional().describe('The version you read (from fetch). If the page changed since, your change is kept in History instead of applied.'),
      },
      annotations: WRITE,
    },
    (a) =>
      run(
        () => guard(() => notes.update(a.id, { ...a, mode: a.mode ?? 'append' })),
        (r) => ('conflict' in r ? String(r.message) : `Saved "${r.title}" (version ${r.version}) ${r.url}`),
      ),
  );

  server.registerTool(
    'move_page',
    {
      title: 'Move a page',
      description: 'Move a page inside another page, or to the top level when parent_id is left out.' + writeNote,
      inputSchema: { id, parent_id: z.string().optional() },
      annotations: { ...WRITE, idempotentHint: true },
    },
    (a) => run(() => guard(() => notes.move(a.id, a.parent_id))),
  );

  server.registerTool(
    'trash_page',
    {
      title: 'Move a page to Trash',
      description: 'Move a page (and the pages inside it) to Trash. Nothing is deleted for good: the user can restore it from Trash, or call restore_page.' + writeNote,
      inputSchema: { id },
      annotations: { ...WRITE, destructiveHint: true, idempotentHint: true },
    },
    (a) => run(() => guard(() => notes.trash(a.id))),
  );

  server.registerTool(
    'restore_page',
    {
      title: 'Restore a page from Trash',
      description: 'Bring a page back from Trash.' + writeNote,
      inputSchema: { id },
      annotations: { ...WRITE, idempotentHint: true },
    },
    (a) => run(() => guard(() => notes.restore(a.id))),
  );

  server.registerTool(
    'create_database',
    {
      title: 'Create a database',
      description: 'Create a database (a table of rows). Every database has a title column called Name; list the other columns here.' + writeNote,
      inputSchema: {
        title: z.string(),
        parent_id: z.string().optional().describe('Put it inside this page; leave out for the top level'),
        columns: z
          .array(
            z.object({
              name: z.string(),
              type: z.enum(['text', 'number', 'checkbox', 'date', 'select', 'multi_select', 'url', 'relation', 'verification', 'place']),
              options: z.array(z.string()).optional().describe('For select and multi_select'),
              related_database_id: z.string().optional().describe('For relation: the database its values link to'),
            }),
          )
          .optional(),
      },
      annotations: WRITE,
    },
    (a) => run(() => guard(() => notes.createDatabase(a))),
  );

  server.registerTool(
    'create_database_row',
    {
      title: 'Add a database row',
      description: 'Add a row to a database. Call query_database first to see its columns.' + writeNote,
      inputSchema: { database_id: z.string(), values, markdown: z.string().optional().describe('Text of the row’s own page, in Markdown') },
      annotations: WRITE,
    },
    (a) => run(() => guard(() => notes.createRow(a.database_id, a))),
  );

  server.registerTool(
    'update_database_row',
    {
      title: 'Change a database row',
      description: 'Change some values of a database row. Columns you leave out keep their values.' + writeNote,
      inputSchema: { row_id: z.string(), values },
      annotations: WRITE,
    },
    (a) => run(() => guard(() => notes.update(a.row_id, { values: a.values }))),
  );

  return server;
}

/** The text an AI reads for a page: row values first, then the body, then what's inside. */
export function pageText(p: Record<string, any>): string {
  const out: string[] = [`# ${p.title}`, ''];
  if (p.path?.length) out.push(`In: ${p.path.map((x: { title: string }) => x.title).join(' / ')}`, '');
  if (p.values) {
    for (const [k, v] of Object.entries(p.values as Record<string, unknown>)) out.push(`- ${k}: ${show(v)}`);
    out.push('');
  }
  if (p.markdown) out.push(p.markdown, '');
  if (p.kind === 'database') {
    const cols = (p.columns as { name: string; type: string }[]) ?? [];
    out.push(`Database with ${p.row_count} rows. Columns: ${cols.map((c) => `${c.name} (${c.type})`).join(', ')}`, '');
    if (p.rows?.length) {
      out.push(`| ${cols.map((c) => c.name).join(' | ')} | id |`, `|${cols.map(() => ' --- |').join('')} --- |`);
      for (const r of p.rows) out.push(`| ${cols.map((c) => show(r.values[c.name]).replace(/\|/g, '\\|').replace(/\n/g, ' ')).join(' | ')} | ${r.id} |`);
      if (p.row_count > p.rows.length) out.push('', `Showing ${p.rows.length} of ${p.row_count}. Use query_database for more.`);
    }
  } else if (p.children?.length) {
    out.push('Pages inside:', ...p.children.map((c: { id: string; title: string }) => `- ${c.title} (${c.id})`));
  }
  return out.join('\n').trim();
}

function show(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return v.map((x) => (x && typeof x === 'object' ? (x as { title: string }).title : String(x))).join(', ');
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'object' && typeof (v as { address?: unknown }).address === 'string') return (v as { address: string }).address;
  return String(v);
}

export function mcpRoutes(app: Hono, deps: ApiDeps) {
  app.options('/mcp', (c) => {
    cors(c);
    return c.body(null, 204);
  });
  app.all('/mcp', async (c) => {
    const who = authenticate(c, deps);
    if (who instanceof Response) return who;
    const notes = new Notes(deps, deps.baseUrl(c), who);
    const server = buildServer(notes, who, deps.readOnly?.() ?? null);
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    try {
      const res = await transport.handleRequest(c.req.raw);
      const headers = new Headers(res.headers);
      for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v);
      return new Response(res.body, { status: res.status, headers });
    } finally {
      // JSON responses are complete when handleRequest returns.
      void transport.close();
      void server.close();
    }
  });
}
