// AI meter and monthly allowance: every answer's tokens are priced and added up per person per month,
// and once the allowance is used, AI stops with a clear message (hosted plan, or a self-hoster's own cap).
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server/app.js';
import { fakeAnthropic } from './fake-anthropic.js';
import { costMicro, addAiCredit } from '../src/server/ai.js';

const PORT = 3963;
const fake = fakeAnthropic(PORT);
const KEY = 'sk-ant-test-0000000000000000wxyz';
const dirs: string[] = [];
const para = (t: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t, styles: {} }], children: [] });
const lines = async (r: Response) => (await r.text()).trim().split('\n').map((l) => JSON.parse(l));

function server() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-aiuse-'));
  dirs.push(dir);
  const made = createApp({ dataDir: dir, anthropicBaseUrl: `http://127.0.0.1:${PORT}` });
  const req = (method: string, url: string, body?: unknown, cookie?: string) =>
    made.app.request(url, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: `oyn_s=${cookie}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { made, req };
}

beforeAll(() => fake.listen());
afterAll(() => {
  fake.server.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});
afterEach(() => {
  Object.assign(fake.usage, { input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });
  for (const k of ['OYN_AI_MONTHLY_LIMIT_USD', 'OYN_AI_MANAGED', 'OYN_ANTHROPIC_API_KEY', 'OYN_AI_MODEL']) delete process.env[k];
});

describe('pricing one answer', () => {
  it('uses the published per-million-token prices', () => {
    expect(costMicro('claude-opus-5-5', { input_tokens: 1_000_000 })).toBe(4_000_000); // $4
    expect(costMicro('claude-opus-5-5', { output_tokens: 1_000_000 })).toBe(20_000_000); // $20
    expect(costMicro('claude-sonnet-5-5', { input_tokens: 1_000_000, output_tokens: 1_000_000 })).toBe(12_000_000);
    expect(costMicro('claude-sonnet-5-5', { cache_read_input_tokens: 1_000_000 })).toBe(100_000); // $0.10
    expect(costMicro('claude-sonnet-5-5', { cache_creation_input_tokens: 1_000_000 })).toBe(2_500_000); // 1.25x input
    expect(costMicro('claude-haiku-5-5', { input_tokens: 100_000, output_tokens: 1000 })).toBe(10_500);
  });
  it('charges Haiku’s higher price once the prompt passes 100,000 tokens', () => {
    expect(costMicro('claude-haiku-5-5', { input_tokens: 100_001 })).toBe(Math.ceil(100_001 * 0.5));
  });
  it('counts a model it doesn’t know at the dearer fallback price, never as free', () => {
    expect(costMicro('claude-opus-4-8', { input_tokens: 1_000_000 })).toBe(5_000_000);
  });
});

describe('monthly allowance (self-hosted)', () => {
  it('adds up every request, stops at the limit with a clear message, and shows it in settings', async () => {
    const { req } = server();
    await req('PUT', '/api/ai/settings', { apiKey: KEY });
    let s = await (await req('GET', '/api/ai/settings')).json();
    expect(s.usage).toMatchObject({ calls: 0, spentUsd: 0, limitUsd: null, percent: null });
    expect(s.usage.resetsOn).toMatch(/^\d{4}-\d{2}-01$/);

    // 1,000 in + 1,000 out on Opus 5.5 = $0.004 + $0.02 = $0.024 per request.
    Object.assign(fake.usage, { input_tokens: 1000, output_tokens: 1000 });
    s = await (await req('PUT', '/api/ai/settings', { monthlyLimitUsd: 0.05 })).json();
    expect(s.usage.limitUsd).toBe(0.05);
    for (let i = 0; i < 3; i++) expect(await (await req('POST', '/api/ai/test')).json()).toMatchObject({ ok: true }); // 0, 0.024, 0.048 are under 0.05
    const blocked = await (await req('POST', '/api/ai/test')).json();
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toMatch(/used this month’s AI allowance\. It resets on \w+ 1\./);

    s = await (await req('GET', '/api/ai/settings')).json();
    expect(s.usage).toMatchObject({ calls: 3, spentUsd: 0.072, limitUsd: 0.05, percent: 100 });

    // Ask and the writing tool refuse too, before sending anything to Claude.
    const sent = fake.seen.length;
    const w = await req('POST', '/api/ai/write', { action: 'custom', instruction: 'Shorter', text: 'Hello there' });
    expect(w.status).toBe(400);
    expect((await w.json()).error).toMatch(/AI allowance/);
    const ask = await lines(await req('POST', '/api/ai/ask', { question: 'Anything?' }));
    expect(ask.at(-1).error).toMatch(/AI allowance/);
    expect(fake.seen.length).toBe(sent);

    // Raising the limit lets it run again; clearing it removes the limit.
    expect((await (await req('PUT', '/api/ai/settings', { monthlyLimitUsd: 1 })).json()).usage.percent).toBe(7);
    expect((await (await req('POST', '/api/ai/test')).json()).ok).toBe(true);
    expect((await (await req('PUT', '/api/ai/settings', { monthlyLimitUsd: null })).json()).usage.limitUsd).toBe(null);
    expect((await req('PUT', '/api/ai/settings', { monthlyLimitUsd: -1 })).status).toBe(400);
    expect((await req('PUT', '/api/ai/settings', { monthlyLimitUsd: 'lots' })).status).toBe(400);
  });

  it('Fill with AI stops at the limit and leaves the rest of the rows as they were', async () => {
    const { made, req } = server();
    await req('PUT', '/api/ai/settings', { apiKey: KEY, model: 'claude-sonnet-5-5' });
    const db = made.store.create({ title: 'Deals', kind: 'database' });
    made.store.setSchema(db.id, [
      { id: 'title', name: 'Name', type: 'title' },
      { id: 's', name: 'Summary', type: 'text' },
    ]);
    for (let i = 0; i < 12; i++) made.store.create({ parentId: db.id, title: `Deal ${i}`, content: [para(`Notes on deal ${i}`)] });
    // 10,000 in on Sonnet 5.5 = $0.02 per row; a $0.05 limit allows 3 rows (0, 0.02, 0.04), maybe a few more
    // because three rows run at once.
    Object.assign(fake.usage, { input_tokens: 10_000, output_tokens: 0 });
    await req('PUT', '/api/ai/settings', { monthlyLimitUsd: 0.05 });
    const ls = await lines(await req('POST', '/api/ai/fill', { databaseId: db.id, columnId: 's', instruction: 'One-line summary' }));
    expect(ls.at(-1).type).toBe('error');
    expect(ls.at(-1).error).toMatch(/AI allowance/);
    const filled = made.store.database(db.id).rows.filter((r: any) => r.props?.s).length;
    expect(filled).toBeGreaterThanOrEqual(3);
    expect(filled).toBeLessThanOrEqual(5);
  });

  it('keeps a separate allowance for each person', async () => {
    const { req } = server();
    const cookieOf = (r: Response) => /oyn_s=([^;]+)/.exec(r.headers.get('set-cookie') ?? '')?.[1] ?? '';
    const owner = cookieOf(await req('POST', '/api/setup', { name: 'Olive Owner', email: 'olive@example.com', password: 'owner-password-1' }));
    const inv = await (await req('POST', '/api/workspaces/default/invites', { role: 'member' }, owner)).json();
    const sam = cookieOf(await req('POST', `/api/invites/${inv.token}/accept`, { name: 'Sam', email: 'sam@example.com', password: 'member-password-1' }));
    expect(owner && sam).toBeTruthy();
    await req('PUT', '/api/ai/settings', { apiKey: KEY, monthlyLimitUsd: 0.03 }, owner);
    Object.assign(fake.usage, { input_tokens: 1000, output_tokens: 1000 }); // $0.024
    for (let i = 0; i < 2; i++) await req('POST', '/api/ai/test', undefined, owner);
    expect((await (await req('POST', '/api/ai/test', undefined, owner)).json()).ok).toBe(false);
    expect((await (await req('POST', '/api/ai/test', undefined, sam)).json()).ok).toBe(true); // Sam's month is untouched
    expect((await (await req('GET', '/api/ai/settings', undefined, sam)).json()).usage.calls).toBe(1);
    // Only the admin sets the limit.
    expect((await req('PUT', '/api/ai/settings', { monthlyLimitUsd: 100 }, sam)).status).toBe(403);
    // A person's own key is theirs to pay for: not counted, not limited.
    await req('PUT', '/api/ai/my-key', { apiKey: 'sk-ant-olive-0000000000000000olv' }, owner);
    expect((await (await req('POST', '/api/ai/test', undefined, owner)).json())).toMatchObject({ ok: true, source: 'yours' });
    expect((await (await req('GET', '/api/ai/settings', undefined, owner)).json()).usage.calls).toBe(2);
  });
});

describe('hosted plan (AI included)', () => {
  it('uses the host’s key, model and limit, and nobody can change them', async () => {
    process.env.OYN_AI_MANAGED = '1';
    process.env.OYN_ANTHROPIC_API_KEY = 'sk-ant-host-000000000000000host';
    process.env.OYN_AI_MODEL = 'claude-sonnet-5-5';
    process.env.OYN_AI_MONTHLY_LIMIT_USD = '2';
    const { req } = server();
    const s = await (await req('GET', '/api/ai/settings')).json();
    expect(s).toMatchObject({ configured: true, managed: true, keyHint: null, model: 'claude-sonnet-5-5', limitFromHost: true });
    expect(s.usage.limitUsd).toBe(2);
    expect(JSON.stringify(s)).not.toContain('sk-ant-host');
    for (const body of [{ apiKey: KEY }, { model: 'claude-opus-5-5' }, { shared: false }, { monthlyLimitUsd: 50 }]) {
      const r = await req('PUT', '/api/ai/settings', body);
      expect(r.status).toBe(400);
    }
    expect(await (await req('POST', '/api/ai/test')).json()).toEqual({ ok: true, model: 'claude-sonnet-5-5', source: 'server' });
    expect(fake.seen.at(-1)!.key).toBe('sk-ant-host-000000000000000host');
  });

  it('a host limit also applies to a self-hosted server that sets one in the environment', async () => {
    process.env.OYN_AI_MONTHLY_LIMIT_USD = '0';
    const { req } = server();
    await req('PUT', '/api/ai/settings', { apiKey: KEY });
    expect((await req('PUT', '/api/ai/settings', { monthlyLimitUsd: 5 })).status).toBe(400);
    expect((await (await req('POST', '/api/ai/test')).json()).error).toMatch(/AI allowance/);
  });
});

describe('extra AI credit (hosted top-up)', () => {
  it('is used only after the monthly allowance, counts each payment once, and runs out', async () => {
    const { made, req } = server();
    await req('PUT', '/api/ai/settings', { apiKey: KEY, monthlyLimitUsd: 0.05 });
    Object.assign(fake.usage, { input_tokens: 1000, output_tokens: 1000 }); // $0.024 per request on Opus 5.5
    for (let i = 0; i < 3; i++) await req('POST', '/api/ai/test'); // $0.072: allowance used
    expect((await (await req('POST', '/api/ai/test')).json()).ok).toBe(false);

    // $0.05 of credit: $0.022 already went past the allowance, so $0.028 is left.
    expect(addAiCredit(made.db, 'cs_test_1', 'owner', 0.05)).toBe(true);
    expect(addAiCredit(made.db, 'cs_test_1', 'owner', 0.05)).toBe(false); // the same payment again
    let s = await (await req('GET', '/api/ai/settings')).json();
    expect(s.usage.creditUsd).toBe(0.03);
    expect(await (await req('POST', '/api/ai/test')).json()).toMatchObject({ ok: true }); // uses credit: $0.096 spent
    s = await (await req('GET', '/api/ai/settings')).json();
    expect(s.usage.creditUsd).toBe(0); // 0.05 - (0.096 - 0.05) = 0.004, shown rounded
    expect(await (await req('POST', '/api/ai/test')).json()).toMatchObject({ ok: true }); // $0.004 left still allows one
    expect((await (await req('POST', '/api/ai/test')).json()).error).toMatch(/AI allowance/);

    // Without a hosted top-up, there's nothing to buy.
    expect(s.topup).toBeNull();
    expect((await req('POST', '/api/ai/topup')).status).toBe(404);
  });
});
