// AI with the person's own Claude key: ask your notes, write and rewrite, fill database columns.
// The key lives on this server only (data/ai.json, readable by the server's user only) and is never
// sent back to a browser. Every change AI makes goes through Notes/Store, so it is a normal version in
// History and can be undone there.
import fs from 'node:fs';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import type { Context, Hono } from 'hono';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Store, BadRequest, NotFound, type Column } from './store.js';
import { ASK_SYSTEM, WRITE_SYSTEM, FILL_SYSTEM, REFUSED, keywords, rankPages, writeRequest, fillMessage, isEmptyValue, valueSchema, WRITE_ACTIONS } from '../shared/ai.js';

export { keywords, valueSchema, WRITE_ACTIONS };
import { Notes } from './api/notes.js';
import { pageText } from './api/mcp.js';

export const MODELS = [
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', note: 'Best answers. $4 / $20 per million tokens in / out.' },
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', note: 'Faster, half the price. $2 / $10.' },
  { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', note: 'Fastest and cheapest. $0.10 / $0.50 (more for very long requests).' },
] as const;
const DEFAULT_MODEL = 'claude-opus-5-5';

export type AiDeps = {
  store: Store;
  dataDir: string;
  refresh: (id: string) => unknown;
  flush: (id: string) => unknown;
  /** Who may read / change which page, and who runs the server (sets the key). Everything, without accounts. */
  canView?: (id: string, c: Context) => boolean;
  canEdit?: (id: string, c: Context) => boolean;
  isAdmin?: (c: Context) => boolean;
  /** Tests only: a stand-in for api.anthropic.com. */
  baseURL?: string;
};

type Settings = { apiKey?: string; model?: string };

export class Ai {
  private file: string;
  constructor(private deps: AiDeps) {
    this.file = path.join(deps.dataDir, 'ai.json');
  }

  private read(): Settings {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8')) as Settings;
    } catch {
      return {};
    }
  }
  key() {
    return this.read().apiKey || process.env.OYN_ANTHROPIC_API_KEY || '';
  }
  model() {
    const m = this.read().model;
    return MODELS.some((x) => x.id === m) ? (m as string) : DEFAULT_MODEL;
  }
  settings() {
    const k = this.key();
    return {
      configured: !!k,
      fromEnv: !this.read().apiKey && !!process.env.OYN_ANTHROPIC_API_KEY,
      keyHint: k ? `…${k.slice(-4)}` : null,
      model: this.model(),
      models: MODELS,
    };
  }
  save(b: { apiKey?: unknown; model?: unknown }) {
    const cur = this.read();
    if (b.apiKey !== undefined) {
      if (b.apiKey === null || b.apiKey === '') delete cur.apiKey;
      else if (typeof b.apiKey !== 'string' || !/^[\x21-\x7e]{20,300}$/.test(b.apiKey.trim())) throw new BadRequest('That doesn’t look like a Claude API key. It starts with sk-ant-.');
      else cur.apiKey = b.apiKey.trim();
    }
    if (b.model !== undefined) {
      if (!MODELS.some((x) => x.id === b.model)) throw new BadRequest('Pick one of the listed models');
      cur.model = b.model as string;
    }
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(cur, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    return this.settings();
  }

  client() {
    const apiKey = this.key();
    if (!apiKey) throw new BadRequest('Add your Claude API key in AI settings first.');
    // This runs on the server, never in a browser. The Markdown converter loads jsdom, which puts a fake
    // `window` on the server's globals; the SDK sees it and would refuse to start without this flag.
    return new Anthropic({ apiKey, baseURL: this.deps.baseURL, maxRetries: 2, dangerouslyAllowBrowser: true });
  }

  /** Request fields shared by every call: model, effort, and server-side fallback where the model has it. */
  base(effort: 'low' | 'medium' | 'high') {
    const model = this.model();
    const fallback = model !== 'claude-haiku-5-5';
    return {
      model,
      output_config: { effort },
      ...(fallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
    };
  }

  get store() {
    return this.deps.store;
  }
  notes() {
    return new Notes({ store: this.deps.store, refresh: this.deps.refresh, flush: this.deps.flush }, '', {
      tokenId: 'ai',
      name: 'AI',
      scopes: ['read', 'write'],
      kind: 'personal',
      grantId: null,
      clientId: null,
      resource: null,
    });
  }
  flush(id: string) {
    return this.deps.flush(id);
  }
  // The request being answered, so every check below is for the person asking.
  readonly req = new AsyncLocalStorage<Context>();
  viewable(id: string) {
    const c = this.req.getStore();
    return this.deps.canView && c ? this.deps.canView(id, c) : !this.deps.canView;
  }
  editable(id: string) {
    const c = this.req.getStore();
    return this.deps.canEdit && c ? this.deps.canEdit(id, c) : !this.deps.canEdit;
  }
  admin(c: Context) {
    return this.deps.isAdmin ? this.deps.isAdmin(c) : true;
  }
}

// ---------- prompts ----------

// ---------- routes ----------

type Line = Record<string, unknown>;

/** A streamed answer: one JSON object per line. */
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
        send({ type: 'error', error: explainAi(e) });
      }
      try {
        ctl.close();
      } catch {
        /* closed */
      }
    },
  });
  return new Response(body, { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' } });
}

export function explainAi(e: unknown): string {
  if (e instanceof BadRequest || e instanceof NotFound) return e.message;
  if (e instanceof Anthropic.AuthenticationError) return 'Claude refused the API key. Check it in AI settings.';
  if (e instanceof Anthropic.PermissionDeniedError) return 'This Claude key isn’t allowed to use that model. Pick another model in AI settings, or check the key’s workspace.';
  if (e instanceof Anthropic.RateLimitError) return 'Your Claude key hit its rate limit. Try again in a minute.';
  if (e instanceof Anthropic.BadRequestError) {
    const m = e.message || '';
    if (/credit balance/i.test(m)) return 'Your Claude account is out of credit. Add credit at console.anthropic.com.';
    return `Claude couldn’t take that request: ${m.slice(0, 300)}`;
  }
  if (e instanceof Anthropic.APIConnectionError) return 'Couldn’t reach Claude (api.anthropic.com) from your server. Check its internet connection.';
  if (e instanceof Anthropic.APIError) return `Claude had a problem (${e.status ?? 'no status'}). Try again.`;
  if ((e as Error)?.name === 'AbortError') return 'Stopped.';
  console.error(e);
  return 'Something went wrong with AI. Your notes were not changed.';
}

/** Pages most likely to hold the answer. */
export function retrieve(store: Store, question: string, viewable: (id: string) => boolean, limit = 8): string[] {
  return rankPages((w, n) => store.search(w, n) as { id: string }[], question, (id) => {
    const r = store.row(id);
    return !!r && !r.deleted_at && !(r as { template?: number }).template && viewable(id);
  }, limit);
}

const PER_PAGE = 24_000; // characters of one page given to Claude
const TOTAL = 160_000; // characters of notes per question

export function aiRoutes(app: Hono, ai: Ai) {
  app.use('/api/ai/*', (c, next) => ai.req.run(c, next));
  app.get('/api/ai/settings', (c) => c.json(ai.settings()));
  app.put('/api/ai/settings', async (c) => {
    if (!ai.admin(c)) return c.json({ error: 'Only the person who runs this server can change the AI key or model.' }, 403);
    return c.json(ai.save((await c.req.json().catch(() => ({}))) as { apiKey?: unknown; model?: unknown }));
  });

  // A tiny request, so the person knows the key works before relying on it.
  app.post('/api/ai/test', async (c) => {
    try {
      const r = await ai.client().beta.messages.create({ ...ai.base('low'), max_tokens: 200, messages: [{ role: 'user', content: 'Reply with the single word: ready' }] });
      return c.json({ ok: true, model: r.model });
    } catch (e) {
      return c.json({ ok: false, error: explainAi(e) }, 200);
    }
  });

  // Before AI changes words in the editor: save what's there now as its own version.
  app.post('/api/ai/checkpoint', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { pageId?: unknown };
    const id = typeof b.pageId === 'string' ? b.pageId : '';
    if (!ai.store.row(id) || !ai.viewable(id)) throw new NotFound('Page not found');
    if (!ai.editable(id)) return c.json({ error: 'You can read this page but not change it.' }, 403);
    await ai.flush(id);
    ai.store.checkpoint(id);
    return c.json({ ok: true });
  });

  // ----- ask your notes -----
  app.post('/api/ai/ask', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { question?: unknown; pageId?: unknown; history?: unknown };
    const question = typeof b.question === 'string' ? b.question.trim() : '';
    if (!question || question.length > 4000) throw new BadRequest('Ask a question (up to 4,000 characters).');
    const client = ai.client();
    const notes = ai.notes();
    const pageId = typeof b.pageId === 'string' ? b.pageId : null;
    const history = Array.isArray(b.history)
      ? (b.history as { q?: unknown; a?: unknown }[]).slice(-6).filter((h) => typeof h.q === 'string' && typeof h.a === 'string')
      : [];

    return ndjson(async (send, signal) => {
      const sources: { n: number; id: string; title: string }[] = [];
      let budget = TOTAL;
      const add = async (id: string): Promise<string | null> => {
        if (!ai.viewable(id)) return null;
        const have = sources.find((s) => s.id === id);
        if (have) return `(Already given as note ${have.n}.)`;
        let p: Record<string, unknown>;
        try {
          p = await notes.get(id, { rowLimit: 50 });
        } catch {
          return null;
        }
        const n = sources.length + 1;
        const title = String(p.title || 'Untitled');
        sources.push({ n, id, title });
        send({ type: 'sources', sources });
        let text = pageText(p);
        const room = Math.max(2000, Math.min(PER_PAGE, budget));
        if (text.length > room) text = text.slice(0, room) + '\n[…cut, the page is longer]';
        budget -= text.length;
        return `<note n="${n}" title="${title.replace(/"/g, '“')}">\n${text}\n</note>`;
      };

      const ids = [...(pageId ? [pageId] : []), ...retrieve(ai.store, question + ' ' + history.map((h) => h.q).join(' '), (id) => ai.viewable(id))];
      const blocks: string[] = [];
      for (const id of [...new Set(ids)]) {
        if (budget <= 0) break;
        const t = await add(id);
        if (t) blocks.push(t);
      }

      const messages: Anthropic.Beta.BetaMessageParam[] = [];
      for (const h of history) messages.push({ role: 'user', content: String(h.q) }, { role: 'assistant', content: String(h.a) });
      messages.push({
        role: 'user',
        content:
          (blocks.length ? `Notes that may help:\n\n${blocks.join('\n\n')}\n\n` : 'No notes matched the question by keyword. Use search_notes to look.\n\n') +
          (pageId ? `The person is looking at note 1 right now.\n\n` : '') +
          `Question: ${question}`,
      });

      const tools: Anthropic.Beta.BetaTool[] = [
        {
          name: 'search_notes',
          description: 'Full-text search of all the person’s notes. Returns note numbers, titles and a snippet; matching notes are added in full to the conversation.',
          input_schema: { type: 'object', properties: { query: { type: 'string', description: 'A few keywords' } }, required: ['query'], additionalProperties: false },
          strict: true,
        },
      ];

      for (let turn = 0; turn < 5; turn++) {
        const stream = client.beta.messages.stream(
          { ...ai.base('medium'), max_tokens: 32000, system: ASK_SYSTEM, messages, tools },
          { signal },
        );
        stream.on('text', (t) => send({ type: 'text', text: t }));
        const msg = await stream.finalMessage();
        if (msg.stop_reason === 'refusal') {
          send({ type: 'text', text: (turn || msg.content.some((x) => x.type === 'text') ? '\n\n' : '') + REFUSED });
          return;
        }
        if (msg.stop_reason !== 'tool_use') return;
        messages.push({ role: 'assistant', content: msg.content as Anthropic.Beta.BetaContentBlockParam[] });
        const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
        for (const block of msg.content) {
          if (block.type !== 'tool_use') continue;
          const q = String((block.input as { query?: unknown })?.query ?? '').slice(0, 200);
          send({ type: 'status', text: `Searching your notes for “${q}”` });
          const found = retrieve(ai.store, q, (id) => ai.viewable(id), 5);
          const parts: string[] = [];
          for (const id of found) {
            if (budget <= 0) break;
            const t = await add(id);
            if (t) parts.push(t);
          }
          results.push({ type: 'tool_result', tool_use_id: block.id, content: parts.length ? parts.join('\n\n') : 'No notes matched.' });
        }
        messages.push({ role: 'user', content: results });
      }
    }, c.req.raw.signal);
  });

  // ----- write and rewrite -----
  app.post('/api/ai/write', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { action?: unknown; text?: unknown; instruction?: unknown; lang?: unknown; pageId?: unknown };
    let pageTitle = '';
    if (typeof b.pageId === 'string' && ai.viewable(b.pageId)) pageTitle = ai.store.row(b.pageId)?.title ?? '';
    let content: string;
    try {
      content = writeRequest(b, pageTitle);
    } catch (e) {
      throw new BadRequest((e as Error).message);
    }
    const client = ai.client();

    return ndjson(async (send, signal) => {
      const stream = client.beta.messages.stream(
        { ...ai.base('low'), max_tokens: 32000, system: WRITE_SYSTEM, messages: [{ role: 'user', content }] },
        { signal },
      );
      stream.on('text', (t) => send({ type: 'text', text: t }));
      const msg = await stream.finalMessage();
      if (msg.stop_reason === 'refusal') throw new BadRequest(REFUSED);
      if (msg.stop_reason === 'max_tokens') send({ type: 'text', text: '\n\n[Stopped: the answer reached its length limit.]' });
    }, c.req.raw.signal);
  });

  // ----- fill a database column -----
  app.post('/api/ai/fill', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { databaseId?: unknown; columnId?: unknown; instruction?: unknown; onlyEmpty?: unknown; rowIds?: unknown };
    const dbId = typeof b.databaseId === 'string' ? b.databaseId : '';
    const dbRow = ai.store.row(dbId);
    if (!dbRow || dbRow.kind !== 'database' || dbRow.deleted_at || !ai.viewable(dbId)) throw new NotFound('Database not found');
    if (!ai.editable(dbId)) return c.json({ error: 'You can read this database but not change it.' }, 403);
    const cols: Column[] = dbRow.schema ? JSON.parse(dbRow.schema) : [];
    const col = cols.find((x) => x.id === b.columnId);
    if (!col) throw new BadRequest('Pick a column');
    const schema = valueSchema(col);
    if (!schema) throw new BadRequest('AI can fill text, number, checkbox, date, select, status, multi-select, link, email and phone columns.');
    const instruction = typeof b.instruction === 'string' ? b.instruction.trim().slice(0, 2000) : '';
    if (!instruction) throw new BadRequest('Say what AI should put in this column, for example “One-line summary of the page”.');
    const client = ai.client();
    const notes = ai.notes();
    const onlyEmpty = b.onlyEmpty !== false;
    const wanted = Array.isArray(b.rowIds) ? new Set(b.rowIds.filter((x): x is string => typeof x === 'string')) : null;
    const all = ai.store.database(dbId).rows as { id: string; title: string; props: Record<string, unknown> }[];
    const rows = all.filter((r) => (!wanted || wanted.has(r.id)) && ai.editable(r.id) && (!onlyEmpty || isEmptyValue(r.props?.[col.id])));
    if (rows.length > 500) throw new BadRequest('That’s more than 500 rows. Filter the view or fill in parts.');

    return ndjson(async (send, signal) => {
      send({ type: 'start', total: rows.length });
      let next = 0;
      let done = 0;
      let failed = 0;
      const worker = async () => {
        while (next < rows.length && !signal.aborted) {
          const row = rows[next++];
          try {
            const page = pageText(await notes.get(row.id, { rowLimit: 0 }));
            const msg = await client.beta.messages.create(
              {
                ...ai.base('low'),
                max_tokens: 4000,
                system: FILL_SYSTEM,
                messages: [{ role: 'user', content: fillMessage(dbRow.title, col, instruction, page) }],
                output_config: { ...ai.base('low').output_config, format: { type: 'json_schema', schema } },
              },
              { signal },
            );
            if (msg.stop_reason === 'refusal') throw new BadRequest(REFUSED);
            const t = msg.content.find((x) => x.type === 'text');
            const value = t && t.type === 'text' ? (JSON.parse(t.text) as { value: unknown }).value : null;
            await notes.update(row.id, { values: { [col.id]: value } });
            send({ type: 'row', id: row.id, title: row.title, value });
          } catch (e) {
            if (signal.aborted) return;
            failed++;
            send({ type: 'row', id: row.id, title: row.title, error: explainAi(e) });
          }
          send({ type: 'progress', done: ++done, failed, total: rows.length });
        }
      };
      await Promise.all([worker(), worker(), worker()]);
    }, c.req.raw.signal);
  });
}


/** JSON schema for one column's value, wrapped as { value }. */
