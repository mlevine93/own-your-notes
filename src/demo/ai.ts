// AI in the in-browser preview. The preview page can't reach api.anthropic.com (the claude.ai page
// blocks outside connections), so instead of the person's API key it asks Claude through the
// preview's "sample" capability: the viewer's own claude.ai account, after a one-time consent.
// Same prompts and the same streamed lines as the real server (src/server/ai.ts), so the app's AI
// screens work unchanged.
import type { Hono } from 'hono';
import { Store, NotFound, BadRequest } from '../server/store';
import { blocksToText, type Block } from '../server/text';
import type { Column } from '../shared/dbcore';
import { ASK_SYSTEM, WRITE_SYSTEM, FILL_SYSTEM, REFUSED, rankPages, writeRequest, fillMessage, isEmptyValue, valueSchema } from '../shared/ai';

type SampleOpts = {
  onText?: (u: { text: string; delta: string }) => void;
  signal?: AbortSignal;
  tools?: { name: string; description: string; inputSchema?: unknown; execute: (input: any) => unknown }[];
  modelTier?: 'quick' | 'default' | 'complex';
  cache?: boolean;
};
type Msg = { role: 'user' | 'assistant'; content: string };
export type Sample = ((input: string | Msg[], opts?: SampleOpts) => Promise<{ text: string; truncated: boolean }>) & {
  json: (input: string | Msg[], opts?: SampleOpts) => Promise<unknown>;
};

let pending: Promise<Sample | null> | null = null;
/** The sample capability, or null when this page isn't running inside claude.ai (or it was refused). */
export function getSample(): Promise<Sample | null> {
  pending ??= (async () => {
    try {
      const c = (window as any).claude;
      return c?.use ? ((await c.use('sample')) as Sample | null) : null;
    } catch {
      return null;
    }
  })();
  return pending;
}
/** Waits at most `ms` for the answer (claude.use can take a while to say no). */
async function sampleWithin(ms: number) {
  return Promise.race([getSample(), new Promise<null>((r) => setTimeout(() => r(null), ms))]);
}
async function need(): Promise<Sample> {
  const s = await sampleWithin(15_000);
  if (!s) throw new BadRequest((window as any).claude
    ? 'AI in this preview needs claude.ai: open the preview there to use it.'
    : "AI isn't part of the online demo. It works in the self-hosted app with your own Claude key, and the hosted plan includes it.");
  return s;
}

function explain(e: unknown): string {
  if (e instanceof BadRequest || e instanceof NotFound) return e.message;
  const o = e as { code?: string; message?: string; name?: string };
  if (o?.name === 'AbortError') return 'Stopped.';
  if (o?.code === 'not_granted') return 'Claude wasn’t allowed for this preview. Allow it when claude.ai asks, then try again.';
  if (o?.code === 'rate_limited') return 'Your Claude account hit its usage limit for now. Try again later.';
  return `Claude had a problem: ${String(o?.message || e).slice(0, 200)}`;
}

type Line = Record<string, unknown>;
function ndjson(run: (send: (l: Line) => void, signal: AbortSignal) => Promise<void>, signal: AbortSignal) {
  const enc = new TextEncoder();
  const body = new ReadableStream({
    async start(ctl) {
      const send = (l: Line) => {
        try {
          ctl.enqueue(enc.encode(JSON.stringify(l) + '\n'));
        } catch {
          /* reader went away */
        }
      };
      try {
        await run(send, signal);
        send({ type: 'done' });
      } catch (e) {
        send({ type: 'error', error: explain(e) });
      }
      try {
        ctl.close();
      } catch {
        /* closed */
      }
    },
  });
  return new Response(body, { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' } });
}

/** The answer so far as stream lines: a delta when it only grew, the whole text when it changed. */
function streamer(send: (l: Line) => void) {
  let sent = '';
  return (text: string) => {
    if (text === sent || text === 'Thinking...') return;
    if (text.startsWith(sent)) send({ type: 'text', text: text.slice(sent.length) });
    else send({ type: 'text', text, replace: true });
    sent = text;
  };
}

function show(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return v.map((x) => (x && typeof x === 'object' ? String((x as { title?: string }).title ?? '') : String(x))).join(', ');
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  return String(v);
}

/** One page as plain text for Claude: title, property values, body; a database lists its rows. */
export function demoPageText(store: Store, id: string): string {
  const p = store.get(id);
  const out = [`# ${p.title || 'Untitled'}`, ''];
  const parent = p.parent_id ? store.row(p.parent_id) : undefined;
  if (parent?.kind === 'database' && p.props) {
    const cols: Column[] = parent.schema ? JSON.parse(parent.schema) : [];
    for (const c of cols) if (c.type !== 'title' && p.props[c.id] !== undefined) out.push(`- ${c.name}: ${show(p.props[c.id])}`);
    out.push('');
  }
  out.push(blocksToText(p.content as Block[]));
  if (p.kind === 'database') {
    const cols: Column[] = (p.schema as Column[] | null) ?? [];
    const rows = store.children(id).slice(0, 50);
    out.push('', `Database with ${rows.length} rows. Columns: ${cols.map((c) => `${c.name} (${c.type})`).join(', ')}`);
    for (const r of rows) {
      const props = r.props ? JSON.parse(r.props) : {};
      out.push(`- ${r.title || 'Untitled'}: ${cols.filter((c) => c.type !== 'title').map((c) => `${c.name}=${show(props[c.id])}`).join('; ')}`);
    }
  }
  return out.join('\n').trim();
}

/** Checks a value Claude gave against the column, the way the server's JSON schema would. */
export function coerce(col: Column, v: unknown): unknown {
  if (v === null || v === undefined) return null;
  const schema = JSON.stringify(valueSchema(col) ?? {});
  const opts = [...schema.matchAll(/"enum":\[(.*?)\]/g)].flatMap((m) => JSON.parse(`[${m[1]}]`) as string[]);
  switch (col.type) {
    case 'number': {
      const n = typeof v === 'number' ? v : Number(String(v).replace(/[^0-9.-]/g, ''));
      return Number.isFinite(n) ? n : null;
    }
    case 'checkbox':
      return v === true || v === 'true';
    case 'date':
      return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
    case 'select':
    case 'status':
      return typeof v === 'string' && (!opts.length || opts.includes(v)) ? v : null;
    case 'multi_select': {
      const a = Array.isArray(v) ? v : [v];
      return a.filter((x): x is string => typeof x === 'string' && (!opts.length || opts.includes(x)));
    }
    default:
      return typeof v === 'string' ? v : String(v);
  }
}

const PER_PAGE = 24_000;
const TOTAL = 160_000;

export function demoAiRoutes(app: Hono, store: Store) {
  const ok = (id: string) => {
    const r = store.row(id);
    return !!r && !r.deleted_at && !(r as { template?: number }).template;
  };
  const retrieve = (q: string, limit = 8) => rankPages((w, n) => store.search(w, n) as { id: string }[], q, ok, limit);

  app.get('/api/ai/settings', async (c) => {
    const s = await sampleWithin(8_000);
    return c.json({ configured: !!s, fromEnv: false, keyHint: null, model: '', models: [], preview: true });
  });
  app.put('/api/ai/settings', () => {
    throw new BadRequest('The preview uses your Claude account, so there’s no key to save here.');
  });
  app.post('/api/ai/test', async (c) => {
    try {
      const s = await need();
      const r = await s('Reply with the single word: ready', { modelTier: 'quick', cache: false });
      return c.json({ ok: /ready/i.test(r.text), model: 'your Claude account' });
    } catch (e) {
      return c.json({ ok: false, error: explain(e) });
    }
  });
  app.post('/api/ai/checkpoint', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { pageId?: unknown };
    if (typeof b.pageId !== 'string' || !store.row(b.pageId)) throw new NotFound('Page not found');
    store.checkpoint(b.pageId);
    return c.json({ ok: true });
  });

  app.post('/api/ai/ask', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { question?: unknown; pageId?: unknown; history?: unknown };
    const question = typeof b.question === 'string' ? b.question.trim() : '';
    if (!question || question.length > 4000) throw new BadRequest('Ask a question (up to 4,000 characters).');
    const pageId = typeof b.pageId === 'string' ? b.pageId : null;
    const history = Array.isArray(b.history)
      ? (b.history as { q?: unknown; a?: unknown }[]).slice(-6).filter((h) => typeof h.q === 'string' && typeof h.a === 'string')
      : [];
    return ndjson(async (send, signal) => {
      const sample = await need();
      const sources: { n: number; id: string; title: string }[] = [];
      let budget = TOTAL;
      const add = (id: string): string | null => {
        if (!ok(id)) return null;
        const have = sources.find((s) => s.id === id);
        if (have) return `(Already given as note ${have.n}.)`;
        const n = sources.length + 1;
        const title = store.row(id)?.title || 'Untitled';
        sources.push({ n, id, title });
        send({ type: 'sources', sources: [...sources] });
        let text = demoPageText(store, id);
        const room = Math.max(2000, Math.min(PER_PAGE, budget));
        if (text.length > room) text = text.slice(0, room) + '\n[…cut, the page is longer]';
        budget -= text.length;
        return `<note n="${n}" title="${title.replace(/"/g, '“')}">\n${text}\n</note>`;
      };
      const ids = [...(pageId ? [pageId] : []), ...retrieve(question + ' ' + history.map((h) => h.q).join(' '))];
      const blocks: string[] = [];
      for (const id of [...new Set(ids)]) {
        if (budget <= 0) break;
        const t = add(id);
        if (t) blocks.push(t);
      }
      const messages: Msg[] = [];
      for (const h of history) messages.push({ role: 'user', content: String(h.q) }, { role: 'assistant', content: String(h.a) });
      messages.push({
        role: 'user',
        content:
          `${ASK_SYSTEM}\n\n` +
          (blocks.length ? `Notes that may help:\n\n${blocks.join('\n\n')}\n\n` : 'No notes matched the question by keyword. Use search_notes to look.\n\n') +
          (pageId ? 'The person is looking at note 1 right now.\n\n' : '') +
          `Question: ${question}`,
      });
      const push = streamer(send);
      const r = await sample(messages, {
        signal,
        cache: false,
        onText: (u) => push(u.text),
        tools: [
          {
            name: 'search_notes',
            description: 'Full-text search of all the person’s notes. Returns matching notes in full, numbered for citing.',
            inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'A few keywords' } }, required: ['query'] },
            execute: (input: { query?: unknown }) => {
              const q = String(input?.query ?? '').slice(0, 200);
              send({ type: 'status', text: `Searching your notes for “${q}”` });
              const parts = retrieve(q, 5).map(add).filter(Boolean);
              return parts.length ? parts.join('\n\n') : 'No notes matched.';
            },
          },
        ],
      });
      push(r.text || REFUSED);
    }, c.req.raw.signal);
  });

  app.post('/api/ai/write', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { action?: unknown; text?: unknown; instruction?: unknown; lang?: unknown; pageId?: unknown };
    const pageTitle = typeof b.pageId === 'string' ? store.row(b.pageId)?.title ?? '' : '';
    let content: string;
    try {
      content = writeRequest(b, pageTitle);
    } catch (e) {
      throw new BadRequest((e as Error).message);
    }
    return ndjson(async (send, signal) => {
      const sample = await need();
      const push = streamer(send);
      const r = await sample(`${WRITE_SYSTEM}\n\n${content}`, { signal, cache: false, onText: (u) => push(u.text) });
      push(r.text);
      if (r.truncated) send({ type: 'text', text: '\n\n[Stopped: the answer reached its length limit.]' });
    }, c.req.raw.signal);
  });

  app.post('/api/ai/fill', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { databaseId?: unknown; columnId?: unknown; instruction?: unknown; onlyEmpty?: unknown };
    const dbId = typeof b.databaseId === 'string' ? b.databaseId : '';
    const dbRow = store.row(dbId);
    if (!dbRow || dbRow.kind !== 'database' || dbRow.deleted_at) throw new NotFound('Database not found');
    const cols: Column[] = dbRow.schema ? JSON.parse(dbRow.schema) : [];
    const col = cols.find((x) => x.id === b.columnId);
    if (!col) throw new BadRequest('Pick a column');
    const schema = valueSchema(col);
    if (!schema) throw new BadRequest('AI can fill text, number, checkbox, date, select, status, multi-select, link, email and phone columns.');
    const instruction = typeof b.instruction === 'string' ? b.instruction.trim().slice(0, 2000) : '';
    if (!instruction) throw new BadRequest('Say what AI should put in this column, for example “One-line summary of the page”.');
    const onlyEmpty = b.onlyEmpty !== false;
    const rows = store.database(dbId).rows.filter((r) => !onlyEmpty || isEmptyValue(r.props?.[col.id]));
    if (rows.length > 500) throw new BadRequest('That’s more than 500 rows. Filter the view or fill in parts.');
    return ndjson(async (send, signal) => {
      const sample = await need();
      send({ type: 'start', total: rows.length });
      let done = 0;
      let failed = 0;
      for (const row of rows) {
        if (signal.aborted) return;
        try {
          const prompt =
            `${FILL_SYSTEM}\nReply with JSON only, matching this schema: ${JSON.stringify(schema)}\n\n` +
            fillMessage(dbRow.title, col, instruction, demoPageText(store, row.id));
          const got = (await sample.json(prompt, { signal, modelTier: 'quick' })) as { value?: unknown } | null;
          const value = coerce(col, got && typeof got === 'object' ? got.value : null);
          const res = await app.request(`/api/pages/${row.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ props: { [col.id]: value } }),
          });
          if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error || 'Couldn’t save the value');
          send({ type: 'row', id: row.id, title: row.title, value });
        } catch (e) {
          if (signal.aborted) return;
          failed++;
          send({ type: 'row', id: row.id, title: row.title, error: explain(e) });
        }
        send({ type: 'progress', done: ++done, failed, total: rows.length });
      }
    }, c.req.raw.signal);
  });
}
