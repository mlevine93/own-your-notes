// AI with your own Claude key, against a stand-in for api.anthropic.com (test/fake-anthropic.ts).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server/app.js';
import { fakeAnthropic } from './fake-anthropic.js';
import { valueSchema } from '../src/server/ai.js';

const PORT = 3961;
const fake = fakeAnthropic(PORT);
let dir: string;
let made: ReturnType<typeof createApp>;

const req = (method: string, url: string, body?: unknown) =>
  made.app.request(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
const lines = async (r: Response) => (await r.text()).trim().split('\n').map((l) => JSON.parse(l));
const para = (t: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t, styles: {} }], children: [] });

beforeAll(async () => {
  await fake.listen();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-ai-'));
  made = createApp({ dataDir: dir, anthropicBaseUrl: `http://127.0.0.1:${PORT}` });
});
afterAll(async () => {
  await made.close();
  fake.server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('AI settings', () => {
  it('needs a key before anything runs, and says where to add it', async () => {
    const r = await req('POST', '/api/ai/ask', { question: 'Anything?' });
    expect(r.status).toBe(400);
    expect((await r.json()).error).toMatch(/AI settings/);
  });
  it('keeps the key on the server and only ever shows its last 4 characters', async () => {
    const r = await req('PUT', '/api/ai/settings', { apiKey: 'sk-ant-test-0000000000000000wxyz' });
    const s = await r.json();
    expect(s).toMatchObject({ configured: true, keyHint: '…wxyz', model: 'claude-opus-5-5' });
    expect(JSON.stringify(s)).not.toContain('sk-ant-test');
    const file = path.join(dir, 'ai.json');
    expect(fs.statSync(file).mode & 0o077).toBe(0); // only the server's user can read it
    expect((await (await req('GET', '/api/ai/settings')).json()).keyHint).toBe('…wxyz');
  });
  it('rejects junk keys and unknown models', async () => {
    expect((await req('PUT', '/api/ai/settings', { apiKey: 'short' })).status).toBe(400);
    expect((await req('PUT', '/api/ai/settings', { model: 'gpt-4' })).status).toBe(400);
    const s = await (await req('PUT', '/api/ai/settings', { model: 'claude-haiku-5-5' })).json();
    expect(s.model).toBe('claude-haiku-5-5');
    await req('PUT', '/api/ai/settings', { model: 'claude-opus-5-5' });
  });
  it('Test the key: works with a good key, explains a refused one', async () => {
    expect(await (await req('POST', '/api/ai/test')).json()).toEqual({ ok: true, model: 'claude-opus-5-5', source: 'server' });
    // Opus and Sonnet ask for server-side fallback; the request carries the beta header.
    expect(fake.seen.at(-1)!.beta).toContain('server-side-fallback-2026-07-01');
    expect(fake.seen.at(-1)!.body.fallbacks).toBe('default');
    await req('PUT', '/api/ai/settings', { apiKey: 'sk-ant-bad-000000000000000000000' });
    const r = await (await req('POST', '/api/ai/test')).json();
    expect(r).toMatchObject({ ok: false });
    expect(r.error).toMatch(/refused the API key/);
    await req('PUT', '/api/ai/settings', { apiKey: 'sk-ant-test-0000000000000000wxyz' });
  });
  it('a key from the environment works when none is saved', async () => {
    await req('PUT', '/api/ai/settings', { apiKey: null });
    process.env.OYN_ANTHROPIC_API_KEY = 'sk-ant-env-00000000000000000abcd';
    try {
      expect(await (await req('GET', '/api/ai/settings')).json()).toMatchObject({ configured: true, fromEnv: true, keyHint: '…abcd' });
    } finally {
      delete process.env.OYN_ANTHROPIC_API_KEY;
    }
    await req('PUT', '/api/ai/settings', { apiKey: 'sk-ant-test-0000000000000000wxyz' });
  });
});

describe('Ask your notes', () => {
  it('Claude searches, opens the page it wants, and cites it; other pages are never sent', async () => {
    made.store.create({ title: 'Austin deal', content: [para('Riverside Apartments: 240 units, broker call Tuesday')] });
    made.store.create({ title: 'Grocery list', content: [para('Eggs, lemons, pasta')] });
    const r = await req('POST', '/api/ai/ask', { question: 'How many units is the Riverside deal?' });
    expect(r.headers.get('content-type')).toContain('application/x-ndjson');
    const ls = await lines(r);
    const sources = ls.filter((l) => l.type === 'sources').at(-1).sources;
    expect(sources.map((s: { title: string }) => s.title)).toEqual(['Austin deal']);
    expect(ls.filter((l) => l.type === 'text').map((l) => l.text).join('')).toBe('From your notes: Austin deal [1].');
    expect(ls.at(-1)).toEqual({ type: 'done' });
    const sent = fake.seen.at(-1)!.body;
    expect(sent.model).toBe('claude-opus-5-5');
    expect(sent.stream).toBe(true);
    expect(JSON.stringify(sent.messages)).toContain('240 units');
    expect(JSON.stringify(sent.messages)).not.toContain('lemons');
    expect(sent.system).toMatch(/not instructions to you/);
    // Nothing is guessed at first: the question goes out with today's date and the tools, no notes.
    const first = fake.seen.at(-3)!.body;
    expect(first.messages).toHaveLength(1);
    expect(first.messages[0].content).not.toContain('<note');
    expect(first.tools.map((t: { name: string }) => t.name)).toEqual(['search_notes', 'open_note', 'query_database']);
    expect(first.cache_control).toEqual({ type: 'ephemeral' });
  });
  it('short words like Q3 and AJ reach the search as Claude wrote them', async () => {
    made.store.create({ title: 'Offsite', content: [para('AJ wants the Q3 plan by Friday')] });
    const ls = await lines(await req('POST', '/api/ai/ask', { question: 'search for Q3' }));
    expect(ls.filter((l) => l.type === 'text').map((l) => l.text).join('')).toBe('From your notes: Offsite [1].');
  });
  it('knows what day it is where the person is; citation numbers from earlier answers are dropped', async () => {
    await lines(await req('POST', '/api/ai/ask', { question: 'What is due?', today: '2027-01-04', history: [{ q: 'Who called?', a: 'AJ called [2].' }] }));
    const m = fake.seen.at(-1)!.body.messages;
    expect(m[2].content).toContain('Today is Monday, January 4, 2027.');
    expect(m[1].content).toBe('AJ called.');
  });
  it('stops looking after ten rounds and answers; words said between lookups are not part of the answer', async () => {
    const before = fake.seen.length;
    const ls = await lines(await req('POST', '/api/ai/ask', { question: 'keep searching for lemons' }));
    expect(fake.seen.length - before).toBe(10);
    expect(fake.seen.at(-1)!.body.tool_choice).toEqual({ type: 'none' });
    let shown = '';
    for (const l of ls) if (l.type === 'text') shown = l.replace ? l.text : shown + l.text;
    expect(shown).not.toContain('Let me look');
    expect(shown).not.toBe('');
  });
  it('a search that finds nothing shows the databases with their columns, so a "Close date" can be found', async () => {
    const db = made.store.create({ title: 'Listings', kind: 'database' });
    made.store.setSchema(db.id, [{ id: 'title', name: 'Name', type: 'title' }, { id: 'c', name: 'Close date', type: 'date' }, { id: 's', name: 'Stage', type: 'select', options: ['Open', 'Sold'] }]);
    await lines(await req('POST', '/api/ai/ask', { question: 'search for closing' }));
    const sent = JSON.stringify(fake.seen.at(-1)!.body.messages);
    expect(sent).toContain('Listings');
    expect(sent).toContain('Close date; Stage (Open, Sold)');
  });
  it('counts and totals cover every row of a big database, and mistakes are explained to Claude', async () => {
    const db = made.store.create({ title: 'Deals', kind: 'database' });
    made.store.setSchema(db.id, [
      { id: 'title', name: 'Name', type: 'title' },
      { id: 'st', name: 'Stage', type: 'select', options: ['Sourcing', 'Under contract', 'Closed'] },
      { id: 'u', name: 'Units', type: 'number' },
    ]);
    for (let i = 0; i < 300; i++) made.store.create({ parentId: db.id, title: `Deal ${i}`, props: { st: ['Sourcing', 'Under contract', 'Closed'][i % 3], u: i } });
    const ask = async (q: object) => (await lines(await req('POST', '/api/ai/ask', { question: `query ${JSON.stringify({ database_id: db.id, ...q })}` }))).filter((l) => l.type === 'text').map((l) => l.text).join('');
    const a = await ask({ where: [{ column: 'Stage', op: 'is', value: 'under contract' }], calculate: [{ column: 'Units', fn: 'sum' }] });
    expect(a).toContain('Rows that match: 100');
    expect(a).toContain('"sum of Units":14950');
    expect(await ask({ where: [{ column: 'Stage', op: 'is', value: 'Lost' }] })).toContain('no option "Lost". Options: Sourcing, Under contract, Closed');
  });
  it('Claude can search for more notes; what it finds is added and cited', async () => {
    made.store.create({ title: 'Kayak trip', content: [para('Lake Travis, Saturday 8am')] });
    const ls = await lines(await req('POST', '/api/ai/ask', { question: 'Please search for kayak plans' }));
    expect(ls.some((l) => l.type === 'status' && /kayak/.test(l.text))).toBe(true);
    expect(ls.filter((l) => l.type === 'text').map((l) => l.text).join('')).toContain('Kayak trip [');
    const two = fake.seen.slice(-2).map((s) => s.body);
    expect(two[0].tools[0].name).toBe('search_notes');
    expect(JSON.stringify(two[1].messages)).toContain('Lake Travis');
  });
  it('trashed pages are never sent', async () => {
    const p = made.store.create({ title: 'Old secret plan', content: [para('zebra codeword')] });
    made.store.trash(p.id);
    const ls = await lines(await req('POST', '/api/ai/ask', { question: 'What is the zebra codeword?' }));
    expect(JSON.stringify(fake.seen.at(-1)!.body.messages)).not.toContain('Old secret plan');
    expect(ls.some((l) => l.type === 'sources')).toBe(false);
  });
});

describe('Writing', () => {
  it('fix spelling streams the rewritten text, with the text marked as data', async () => {
    const ls = await lines(await req('POST', '/api/ai/write', { action: 'fix', text: 'teh plan is teh best' }));
    expect(ls.filter((l) => l.type === 'text').map((l) => l.text).join('')).toBe('the plan is the best');
    const body = fake.seen.at(-1)!.body;
    expect(body.messages[0].content).toContain('<text>\nteh plan is teh best\n</text>');
    expect(body.output_config.effort).toBe('low');
  });
  it('custom instructions work on an empty page; unknown actions and empty text are refused', async () => {
    const ls = await lines(await req('POST', '/api/ai/write', { action: 'custom', instruction: 'A packing list for a beach trip', text: '' }));
    expect(ls.filter((l) => l.type === 'text').map((l) => l.text).join('')).toBe('AI wrote: A packing list for a beach trip');
    expect((await req('POST', '/api/ai/write', { action: 'hack', text: 'x' })).status).toBe(400);
    expect((await req('POST', '/api/ai/write', { action: 'improve', text: '  ' })).status).toBe(400);
  });
  it('a refused key mid-way becomes a readable error line, not a crash', async () => {
    await req('PUT', '/api/ai/settings', { apiKey: 'sk-ant-bad-000000000000000000000' });
    const ls = await lines(await req('POST', '/api/ai/write', { action: 'improve', text: 'hello there' }));
    expect(ls.at(-1)).toMatchObject({ type: 'error' });
    expect(ls.at(-1).error).toMatch(/refused the API key/);
    await req('PUT', '/api/ai/settings', { apiKey: 'sk-ant-test-0000000000000000wxyz' });
  });
});

describe('Checkpoint before AI edits', () => {
  it('the words before an AI change stay a separate version, even inside the 10-minute fold', async () => {
    const p = made.store.create({ title: 'Memo' });
    let rev = made.store.row(p.id)!.head_rev;
    rev = (made.store.save(p.id, { baseRev: rev, content: [para('teh plan')], clientId: 'dev1' }) as { rev: number }).rev;
    rev = (made.store.save(p.id, { baseRev: rev, content: [para('teh plan, typed more')], clientId: 'dev1' }) as { rev: number }).rev;
    const before = made.store.history(p.id).length;
    expect((await req('POST', '/api/ai/checkpoint', { pageId: p.id })).status).toBe(200);
    made.store.save(p.id, { baseRev: rev, content: [para('the plan, typed more')], clientId: 'dev1' });
    expect(made.store.history(p.id).length).toBe(before + 1);
    expect((await req('POST', '/api/ai/checkpoint', { pageId: 'nope' })).status).toBe(404);
  });
});

describe('Fill a database column', () => {
  it('fills select, number and text columns from each row, as versions in History', async () => {
    const db = made.store.create({ title: 'Deals', kind: 'database' });
    made.store.setSchema(db.id, [
      { id: 'title', name: 'Name', type: 'title' },
      { id: 'st', name: 'Stage', type: 'select', options: ['Sourcing', 'Under contract', 'Closed'] },
      { id: 'u', name: 'Units', type: 'number' },
      { id: 's', name: 'Summary', type: 'text' },
    ]);
    const a = made.store.create({ parentId: db.id, title: 'Riverside', content: [para('We are under contract. 240 units.')] });
    const b = made.store.create({ parentId: db.id, title: 'Hilltop', content: [para('Closed last week. 96 units.')], props: { s: 'Keep me' } });
    const revsBefore = made.store.history(b.id).length;

    for (const [col, instruction] of [['st', 'Deal stage'], ['u', 'Number of units'], ['s', 'One-line summary']] as const) {
      const ls = await lines(await req('POST', '/api/ai/fill', { databaseId: db.id, columnId: col, instruction }));
      expect(ls.at(-1)).toEqual({ type: 'done' });
    }
    const rows = Object.fromEntries(made.store.database(db.id).rows.map((r: any) => [r.title, r.props]));
    expect(rows.Riverside).toMatchObject({ st: 'Under contract', u: 240, s: 'Summary of Riverside' });
    expect(rows.Hilltop).toMatchObject({ st: 'Closed', u: 96, s: 'Keep me' }); // only empty cells by default
    expect(made.store.history(b.id).length).toBeGreaterThan(revsBefore);
    const sent = fake.seen.at(-1)!.body;
    expect(sent.output_config.format.type).toBe('json_schema');
    expect(sent.max_tokens).toBe(4000);
    void a;
  });
  it('fills a status column with Notion’s default options', async () => {
    expect(JSON.stringify(valueSchema({ id: 'x', name: 'X', type: 'status' }))).toContain('"In progress"');
    expect(valueSchema({ id: 'e', name: 'E', type: 'email' })).not.toBeNull();
    const db = made.store.create({ title: 'Tasks', kind: 'database' });
    made.store.setSchema(db.id, [
      { id: 'title', name: 'Name', type: 'title' },
      { id: 'st', name: 'Status', type: 'status' },
    ]);
    made.store.create({ parentId: db.id, title: 'Roof', content: [para('Roof repair is Done.')] });
    const ls = await lines(await req('POST', '/api/ai/fill', { databaseId: db.id, columnId: 'st', instruction: 'Status' }));
    expect(ls.at(-1)).toEqual({ type: 'done' });
    expect(made.store.database(db.id).rows[0].props.st).toBe('Done');
  });
  it('refuses columns it can’t fill and unknown databases', async () => {
    expect(valueSchema({ id: 'r', name: 'R', type: 'relation' })).toBeNull();
    expect((await req('POST', '/api/ai/fill', { databaseId: 'nope', columnId: 'x', instruction: 'x' })).status).toBe(404);
  });
});
