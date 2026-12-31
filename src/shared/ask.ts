// Ask your notes: the tools Claude looks things up with. Claude picks its own search words, opens the pages
// it wants, and counts rows with the app's own filters. Shared by the server (src/server/ai.ts) and the
// in-browser preview (src/demo/ai.ts). No Node or DOM imports.
import { CALCULATIONS, FILTER_OPS } from './dbquery.js';
import { RELATIVE_DAYS, WITHIN, type Column } from './dbcore.js';

const text = (description: string) => ({ type: 'string', description });

export const ASK_TOOLS = [
  {
    name: 'search_notes',
    description:
      'Search all the person’s notes. Finds pages whose title or text has every word you give (the start of a word is enough), and returns ids, titles and snippets. Fewer words find more. If nothing fits, try other words the person might have written, including synonyms and their own language. You can run several searches at once.',
    input_schema: { type: 'object' as const, properties: { query: text('One to three words') }, required: ['query'], additionalProperties: false },
  },
  {
    name: 'open_note',
    description: 'Read a page or database row in full, by id from search_notes. A database comes with its columns and first 50 rows.',
    input_schema: { type: 'object' as const, properties: { id: text('Page id') }, required: ['id'], additionalProperties: false },
  },
  {
    name: 'query_database',
    description:
      'Filter, sort, count and add up the rows of a database. Always use this for how many, totals, averages, highest or lowest, and lists of matching rows: the numbers cover every row. search_notes shows a database’s columns; no need to open it first.',
    input_schema: {
      type: 'object' as const,
      properties: {
        database_id: text('The database’s page id'),
        where: {
          type: 'array',
          description: `Conditions. Dates take 2026-12-31 or ${Object.keys(RELATIVE_DAYS).join(', ')}; "within" takes ${Object.keys(WITHIN).join(', ')}.`,
          items: {
            type: 'object',
            properties: { column: text('Column name'), op: { type: 'string', enum: FILTER_OPS }, value: { anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }] } },
            required: ['column', 'op'],
            additionalProperties: false,
          },
        },
        match: { type: 'string', enum: ['all', 'any'], description: 'Rows meeting all conditions (default) or any of them' },
        search: text('Only rows with this text in any column'),
        sort: { type: 'object', properties: { column: text('Column name'), direction: { type: 'string', enum: ['ascending', 'descending'] } }, required: ['column'], additionalProperties: false },
        calculate: {
          type: 'array',
          description: 'Numbers over every matching row',
          items: { type: 'object', properties: { column: text('Column name'), fn: { type: 'string', enum: CALCULATIONS } }, required: ['column', 'fn'], additionalProperties: false },
        },
        group_by: text('Column name: row counts and calculations for each of its values'),
        date_part: { type: 'string', enum: ['year', 'month', 'day'], description: 'For group_by on a date column' },
        limit: { type: 'integer', description: 'How many rows to list, 0 to 100 (default 50, or 0 with calculate or group_by)' },
      },
      required: ['database_id'],
      additionalProperties: false,
    },
  },
];

export type AskSource = { n: number; id: string; title: string };
type Input = Record<string, unknown>;

export type AskDb = { id: string; title: string; schema: Column[] };
export type AskNotes = {
  /** The databases this person can see. */
  databases: () => AskDb[];
  search: (query: string) => { id: string; title: string; kind: string; snippet: string }[];
  /** Throws an Error with plain words when the page can't be opened. */
  open: (id: string) => Promise<{ title: string; text: string }>;
  query: (id: string, q: Input) => Promise<QueryAnswer>;
};
export type QueryAnswer = { title: string; total: number; totals?: unknown; groups?: unknown[]; rows: { id: string; values: Record<string, unknown> }[] };

const PER_NOTE = 24_000; // characters of one note given to Claude
const TOTAL = 160_000; // characters of notes per question
const GROUPS = 200;
const DATABASES = 40; // listed when a search finds nothing

/** A database's columns with their choices, so Claude can tell what it holds and query it. */
const columnsOf = (d: AskDb) =>
  'Columns: ' + d.schema.map((c) => c.name + (c.options?.length ? ` (${c.options.slice(0, 20).join(', ')}${c.options.length > 20 ? ', …' : ''})` : '')).join('; ').slice(0, 1500);

/** One question's worth of looking things up: numbers each note for citing and keeps to a size limit. */
export function askTools(notes: AskNotes, send: (l: Record<string, unknown>) => void) {
  const sources: AskSource[] = [];
  const read = new Set<string>();
  let room = TOTAL;

  const note = (id: string, title: string, body: string) => {
    let s = sources.find((x) => x.id === id);
    if (!s) {
      s = { n: sources.length + 1, id, title: title || 'Untitled' };
      sources.push(s);
      send({ type: 'sources', sources: [...sources] });
    }
    const max = Math.max(0, Math.min(PER_NOTE, room));
    const cut = body.length > max ? body.slice(0, max) + '\n[…cut here, there is more]' : body;
    room -= Math.min(body.length, max);
    return `<note n="${s.n}" title="${s.title.replace(/"/g, '“')}" id="${id}">\n${cut}\n</note>`;
  };

  const open = async (id: string) => {
    if (read.has(id)) return `(Already given as note ${sources.find((s) => s.id === id)!.n}.)`;
    if (room <= 0) return 'No room for more notes. Answer from the ones you have.';
    const p = await notes.open(id);
    read.add(id);
    return note(id, p.title, p.text);
  };

  const run = async (name: string, input: Input): Promise<string> => {
    if (name === 'search_notes') {
      const q = String(input.query ?? '').trim().slice(0, 200);
      if (!q) return 'Give some words to search for.';
      send({ type: 'status', text: `Searching your notes for “${q}”` });
      const hits = notes.search(q);
      const dbs = notes.databases();
      const line = (h: { id: string; title: string; kind: string; snippet: string }) => {
        const d = h.kind === 'database' && dbs.find((x) => x.id === h.id);
        return JSON.stringify({ id: h.id, title: h.title || 'Untitled', kind: h.kind, snippet: d ? columnsOf(d) : h.snippet });
      };
      if (hits.length) return hits.map(line).join('\n');
      // Search reads titles and text, not column names, so a question about "closing" would miss a "Close date".
      const shown = dbs.slice(0, DATABASES);
      return (
        'No notes have all those words. Try fewer or different ones.' +
        (shown.length ? `\n\nOr look in a database${dbs.length > DATABASES ? ` (first ${DATABASES} of ${dbs.length})` : ''}:\n${shown.map((d) => line({ ...d, kind: 'database', snippet: '' })).join('\n')}` : '')
      );
    }
    if (name === 'open_note') {
      send({ type: 'status', text: 'Reading your notes…' });
      return open(String(input.id ?? ''));
    }
    if (name === 'query_database') {
      if (room <= 0) return 'No room for more notes. Answer from the ones you have.';
      send({ type: 'status', text: 'Going through a database…' });
      const { database_id, ...q } = input;
      if (q.limit === undefined && (q.group_by || (Array.isArray(q.calculate) && q.calculate.length))) q.limit = 0;
      const id = String(database_id ?? '');
      const a = await notes.query(id, q);
      const out = [`Rows that match: ${a.total}`];
      if (a.totals) out.push(`Over all ${a.total}: ${JSON.stringify(a.totals)}`);
      if (a.groups) out.push(`Groups (${a.groups.length}${a.groups.length > GROUPS ? `, first ${GROUPS} shown` : ''}):`, ...a.groups.slice(0, GROUPS).map((g) => JSON.stringify(g)));
      if (a.rows.length) out.push(`Rows (${a.rows.length} of ${a.total}):`, ...a.rows.map((r) => JSON.stringify({ id: r.id, ...r.values })));
      return note(id, a.title, out.join('\n'));
    }
    return `There is no tool called ${name}.`;
  };

  return { open, run };
}

/** What Claude gets with the question. `today` is the day where the person is. */
export function askMessage(question: string, today: string, openNote: string | null): string {
  return `${openNote ? `The person is looking at this note right now:\n\n${openNote}\n\n` : ''}Today is ${today}.\n\nQuestion: ${question}`;
}

/** The day the browser says it is, or the server's. */
export function askDay(given: unknown, now = new Date()): Date {
  const m = typeof given === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(given) : null;
  const d = m ? new Date(+m[1], +m[2] - 1, +m[3], now.getHours(), now.getMinutes()) : now;
  return Number.isNaN(d.getTime()) ? now : d;
}
export const dayText = (d: Date) => d.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });

/** Earlier questions in this chat. Their citation numbers go: each question numbers its notes afresh. */
export function askHistory(v: unknown): { role: 'user' | 'assistant'; content: string }[] {
  return (Array.isArray(v) ? (v as { q?: unknown; a?: unknown }[]) : [])
    .slice(-6)
    .filter((h) => typeof h?.q === 'string' && typeof h.a === 'string' && !!h.a)
    .flatMap((h) => [{ role: 'user' as const, content: String(h.q) }, { role: 'assistant' as const, content: String(h.a).replace(/ ?\[\d{1,3}\]/g, '') || '(no answer)' }]);
}
