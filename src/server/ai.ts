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

// US dollars per million tokens, from platform.claude.com/docs/en/about-claude/pricing (read 2026-12-16).
// Cache writes (5-minute) cost 1.25x the input price. Haiku 5.5 costs more once a prompt passes 100,000 tokens.
type Price = { in: number; out: number; cacheRead: number };
export const PRICES: Record<string, Price & { long?: Price }> = {
  'claude-opus-5-5': { in: 4, out: 20, cacheRead: 0.2 },
  'claude-sonnet-5-5': { in: 2, out: 10, cacheRead: 0.1 },
  'claude-haiku-5-5': { in: 0.1, out: 0.5, cacheRead: 0.01, long: { in: 0.5, out: 2.5, cacheRead: 0.05 } },
};
// A model we don't list (a server-side fallback, say) is counted at Opus 4.8 prices ($5 / $25), the
// dearest fallback the API picks, so the meter errs toward stopping early rather than late.
const UNKNOWN_PRICE: Price = { in: 5, out: 25, cacheRead: 0.5 };

export type Usage = { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null };

/** What one answer cost, in millionths of a US dollar. */
export function costMicro(model: string, u: Usage): number {
  const inT = u.input_tokens ?? 0, outT = u.output_tokens ?? 0, rd = u.cache_read_input_tokens ?? 0, wr = u.cache_creation_input_tokens ?? 0;
  const known = PRICES[model];
  const p: Price = !known ? UNKNOWN_PRICE : known.long && inT + rd + wr > 100_000 ? known.long : known;
  // tokens x $/million = millionths of a dollar
  return Math.ceil(inT * p.in + outT * p.out + rd * p.cacheRead + wr * p.in * 1.25);
}

/** Thrown when the person has used this month's AI allowance. */
export class LimitReached extends BadRequest {}

const month = (t = Date.now()) => new Date(t).toISOString().slice(0, 7); // "2026-12", UTC
const nextMonth = (t = Date.now()) => {
  const d = new Date(t);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
};
const envLimit = () => {
  const v = process.env.OYN_AI_MONTHLY_LIMIT_USD;
  if (v === undefined || v.trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};
/** Hosted mode: the host supplies the key and model and sets the limit; people can't change them. */
const managed = () => process.env.OYN_AI_MANAGED === '1';

export type AiDeps = {
  store: Store;
  dataDir: string;
  refresh: (id: string) => unknown;
  flush: (id: string) => unknown;
  /** Who may read / change which page, and who runs the server (sets the key). Everything, without accounts. */
  canView?: (id: string, c: Context) => boolean;
  canEdit?: (id: string, c: Context) => boolean;
  isAdmin?: (c: Context) => boolean;
  /** Whose monthly AI allowance a request counts against: the signed-in person ('' without accounts). */
  personOf?: (c: Context) => string;
  /** Tests only: a stand-in for api.anthropic.com. */
  baseURL?: string;
};

type Settings = { apiKey?: string; model?: string; monthlyLimitUsd?: number };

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
    if (managed()) return process.env.OYN_ANTHROPIC_API_KEY || '';
    return this.read().apiKey || process.env.OYN_ANTHROPIC_API_KEY || '';
  }
  model() {
    const ok = (m: unknown) => MODELS.some((x) => x.id === m);
    const env = process.env.OYN_AI_MODEL;
    if (managed() && ok(env)) return env as string;
    const m = this.read().model;
    return ok(m) ? (m as string) : ok(env) ? (env as string) : DEFAULT_MODEL;
  }

  // ----- monthly allowance -----
  /** Dollars per person per month, or null for no limit. A limit set by the host (environment) wins. */
  limitUsd(): number | null {
    const e = envLimit();
    if (e !== null) return e;
    const s = this.read().monthlyLimitUsd;
    return typeof s === 'number' && s >= 0 ? s : null;
  }
  private person() {
    const c = this.req.getStore();
    return (c && this.deps.personOf?.(c)) || '';
  }
  /** What the person asking has used this month. */
  usage(who = this.person()) {
    const r = this.deps.store.db.prepare('SELECT calls, cost_micro FROM ai_usage WHERE month = ? AND who = ?').get(month(), who) as { calls: number; cost_micro: number } | undefined;
    const limit = this.limitUsd();
    const spent = (r?.cost_micro ?? 0) / 1e6;
    return { calls: r?.calls ?? 0, spentUsd: Math.round(spent * 10000) / 10000, limitUsd: limit, percent: limit ? Math.min(100, Math.round((spent / limit) * 100)) : null, resetsOn: nextMonth() };
  }
  /** Call before every request to Claude. Throws once the person's allowance is used up. */
  allow() {
    const u = this.usage();
    if (u.limitUsd !== null && u.spentUsd >= u.limitUsd) {
      const when = new Date(u.resetsOn + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
      throw new LimitReached(`You’ve used this month’s AI allowance. It resets on ${when}. Your notes are fine and everything else keeps working.`);
    }
  }
  /** Call after every answer from Claude, with its usage, so the allowance stays exact. */
  record(msg: { model?: string; usage?: Usage | null }) {
    if (!msg?.usage) return;
    const u = msg.usage;
    const cost = costMicro(msg.model || this.model(), u);
    this.deps.store.db
      .prepare(
        `INSERT INTO ai_usage (month, who, calls, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_micro)
         VALUES (?, ?, 1, ?, ?, ?, ?, ?)
         ON CONFLICT(month, who) DO UPDATE SET calls = calls + 1, input_tokens = input_tokens + excluded.input_tokens,
           output_tokens = output_tokens + excluded.output_tokens, cache_read_tokens = cache_read_tokens + excluded.cache_read_tokens,
           cache_write_tokens = cache_write_tokens + excluded.cache_write_tokens, cost_micro = cost_micro + excluded.cost_micro`,
      )
      .run(month(), this.person(), u.input_tokens ?? 0, u.output_tokens ?? 0, u.cache_read_input_tokens ?? 0, u.cache_creation_input_tokens ?? 0, cost);
  }

  settings() {
    const k = this.key();
    const m = managed();
    return {
      configured: !!k,
      fromEnv: m || (!this.read().apiKey && !!process.env.OYN_ANTHROPIC_API_KEY),
      keyHint: m ? null : k ? `…${k.slice(-4)}` : null,
      model: this.model(),
      models: MODELS,
      managed: m,
      limitFromHost: envLimit() !== null,
      usage: this.usage(),
    };
  }
  save(b: { apiKey?: unknown; model?: unknown; monthlyLimitUsd?: unknown }) {
    if (managed() && (b.apiKey !== undefined || b.model !== undefined)) throw new BadRequest('AI is included with your plan, so the key and model are set for you.');
    if (b.monthlyLimitUsd !== undefined && envLimit() !== null) throw new BadRequest('The monthly limit is set by whoever runs this server.');
    const cur = this.read();
    if (b.monthlyLimitUsd !== undefined) {
      if (b.monthlyLimitUsd === null || b.monthlyLimitUsd === '') delete cur.monthlyLimitUsd;
      else if (typeof b.monthlyLimitUsd !== 'number' || !Number.isFinite(b.monthlyLimitUsd) || b.monthlyLimitUsd < 0 || b.monthlyLimitUsd > 100000) throw new BadRequest('The monthly limit is a dollar amount, like 5.');
      else cur.monthlyLimitUsd = Math.round(b.monthlyLimitUsd * 100) / 100;
    }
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
    return c.json(ai.save((await c.req.json().catch(() => ({}))) as { apiKey?: unknown; model?: unknown; monthlyLimitUsd?: unknown }));
  });

  // A tiny request, so the person knows the key works before relying on it.
  app.post('/api/ai/test', async (c) => {
    try {
      ai.allow();
      const r = await ai.client().beta.messages.create({ ...ai.base('low'), max_tokens: 200, messages: [{ role: 'user', content: 'Reply with the single word: ready' }] });
      ai.record(r);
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
        ai.allow();
        const stream = client.beta.messages.stream(
          { ...ai.base('medium'), max_tokens: 32000, system: ASK_SYSTEM, messages, tools },
          { signal },
        );
        stream.on('text', (t) => send({ type: 'text', text: t }));
        const msg = await stream.finalMessage();
        ai.record(msg);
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

    ai.allow();
    return ndjson(async (send, signal) => {
      const stream = client.beta.messages.stream(
        { ...ai.base('low'), max_tokens: 32000, system: WRITE_SYSTEM, messages: [{ role: 'user', content }] },
        { signal },
      );
      stream.on('text', (t) => send({ type: 'text', text: t }));
      const msg = await stream.finalMessage();
      ai.record(msg);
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
    ai.allow();

    return ndjson(async (send, signal) => {
      send({ type: 'start', total: rows.length });
      let next = 0;
      let done = 0;
      let failed = 0;
      let limit: LimitReached | null = null;
      const worker = async () => {
        while (next < rows.length && !signal.aborted && !limit) {
          const row = rows[next++];
          try {
            ai.allow();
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
            ai.record(msg);
            if (msg.stop_reason === 'refusal') throw new BadRequest(REFUSED);
            const t = msg.content.find((x) => x.type === 'text');
            const value = t && t.type === 'text' ? (JSON.parse(t.text) as { value: unknown }).value : null;
            await notes.update(row.id, { values: { [col.id]: value } });
            send({ type: 'row', id: row.id, title: row.title, value });
          } catch (e) {
            if (signal.aborted) return;
            if (e instanceof LimitReached) {
              limit = e;
              return;
            }
            failed++;
            send({ type: 'row', id: row.id, title: row.title, error: explainAi(e) });
          }
          send({ type: 'progress', done: ++done, failed, total: rows.length });
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      if (limit) throw limit;
    }, c.req.raw.signal);
  });
}


/** JSON schema for one column's value, wrapped as { value }. */
