// Verification and Place properties, button actions other than "set", and rows added offline
// (the browser picks the id, so sending the same row twice never makes two).
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server/app.js';
import { Computer, applyView, cellText, placeLink, validateColumn, verificationState, verificationText, type Column } from '../src/shared/dbcore.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-moreprops-'));
const apps: ReturnType<typeof createApp>[] = [];
afterAll(async () => {
  for (const a of apps) await a.close();
});

async function team(names: string[]) {
  const made = createApp({ dataDir: tmp() });
  apps.push(made);
  const call = async (cookie: string | null, method: string, url: string, body?: unknown) => {
    const res = await made.app.request(url, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: `oyn_s=${cookie}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, data: (await res.json().catch(() => null)) as any, res };
  };
  const cookieOf = (res: Response) => /oyn_s=([^;]+)/.exec(res.headers.get('set-cookie') ?? '')![1];
  const setup = await call(null, 'POST', '/api/setup', { name: 'Olive Owner', email: 'olive@example.com', password: 'owner-password-1' });
  const people: Record<string, { id: string; cookie: string }> = { Olive: { id: 'owner', cookie: cookieOf(setup.res) } };
  for (const n of names) {
    const inv = await call(people.Olive.cookie, 'POST', '/api/workspaces/default/invites', { role: 'member' });
    const acc = await call(null, 'POST', `/api/invites/${inv.data.token}/accept`, { name: n, email: `${n.toLowerCase()}@example.com`, password: 'member-password-1' });
    const cookie = cookieOf(acc.res);
    people[n] = { id: (await call(cookie, 'GET', '/api/session')).data.me.id, cookie };
  }
  return { made, call, people };
}

describe('Verification', () => {
  const col: Column = { id: 'v', name: 'Checked', type: 'verification' };
  const today = new Date('2026-12-16T12:00:00');

  it('is Verified until its end date has passed, then Expired; no value is not verified', () => {
    expect(verificationState({ by: 'user:a', at: '2026-12-01', until: null }, today)).toBe('Verified');
    expect(verificationState({ by: 'user:a', at: '2026-12-01', until: '2026-12-16' }, today)).toBe('Verified');
    expect(verificationState({ by: 'user:a', at: '2026-12-01', until: '2026-12-15' }, today)).toBe('Expired');
    expect(verificationState(null, today)).toBeNull();
    expect(verificationState('Verified', today)).toBeNull();
  });

  it('reads as a sentence, with who verified it', () => {
    const v = { by: 'user:a', at: '2026-12-01', until: '2026-12-10' };
    expect(verificationText(v, () => 'Ana', today)).toBe('Verified by Ana until 2026-12-10 (expired)');
    expect(verificationText({ ...v, by: null, until: null }, () => 'Ana', today)).toBe('Verified');
    expect(cellText(col, null)).toBe('');
  });

  it('filters by Verified and Expired', () => {
    const now = new Date();
    const day = (d: number) => new Date(now.getTime() + d * 86400000).toISOString().slice(0, 10);
    const info = {
      id: 'db', title: 'Docs', schema: [{ id: 'title', name: 'Name', type: 'title' } as Column, col],
      rows: [
        { id: 'r1', title: 'Fresh', props: { v: { by: null, at: day(-1), until: day(30) } } },
        { id: 'r2', title: 'Stale', props: { v: { by: null, at: day(-60), until: day(-2) } } },
        { id: 'r3', title: 'Never', props: {} },
      ],
    };
    const comp = new Computer([info as never]);
    const where = (value: string) => applyView(info as never, comp, { where: { mode: 'and', rules: [{ col: 'v', op: 'is', value }] } }).map((r) => r.title);
    expect(where('Verified')).toEqual(['Fresh']);
    expect(where('Expired')).toEqual(['Stale']);
    expect(applyView(info as never, comp, { where: { mode: 'and', rules: [{ col: 'v', op: 'empty' }] } }).map((r) => r.title)).toEqual(['Never']);
  });
});

describe('Place', () => {
  it('links to the map point when known, else searches the address', () => {
    expect(placeLink({ address: 'Ferry Building', lat: 37.7955, lon: -122.3937 })).toBe('https://www.openstreetmap.org/?mlat=37.7955&mlon=-122.3937#map=16/37.7955/-122.3937');
    expect(placeLink({ address: '1 Main St, Springfield' })).toBe('https://www.openstreetmap.org/search?query=1%20Main%20St%2C%20Springfield');
    expect(cellText({ id: 'p', name: 'Office', type: 'place' }, { address: '1 Main St' })).toBe('1 Main St');
  });
});

describe('verification and place over the public API', () => {
  it('true verifies as the caller; a bad end date or address is refused', async () => {
    const made = createApp({ dataDir: tmp(), publicUrl: 'https://notes.example.com', password: 'pw' });
    apps.push(made);
    const token = made.tokens.createPersonal('script', ['read', 'write']).token;
    const call = async (method: string, url: string, body?: unknown) => {
      const r = await made.app.request(url, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, json: (await r.json().catch(() => null)) as any };
    };
    const db = await call('POST', '/api/v1/databases', { title: 'Sites', columns: [{ name: 'Checked', type: 'verification' }, { name: 'Office', type: 'place' }] });
    expect(db.status).toBe(201);
    const a = await call('POST', `/api/v1/databases/${db.json.id}/rows`, { values: { Name: 'HQ', Checked: { until: '2099-01-31' }, Office: { address: '1 Ferry Building', lat: 37.7955, lon: -122.3937 } } });
    expect(a.status).toBe(201);
    expect(a.json.values.Checked).toMatch(/^Verified by .+ until 2099-01-31$/);
    expect(a.json.values.Office).toEqual({ address: '1 Ferry Building', lat: 37.7955, lon: -122.3937 });
    const b = await call('POST', `/api/v1/databases/${db.json.id}/rows`, { values: { Name: 'Shop', Checked: true, Office: '2 Main St' } });
    expect(b.json.values).toMatchObject({ Checked: expect.stringMatching(/^Verified by /), Office: { address: '2 Main St' } });
    expect((await call('PATCH', `/api/v1/pages/${b.json.id}`, { values: { Checked: false } })).json.values.Checked).toBeNull();
    expect((await call('POST', `/api/v1/databases/${db.json.id}/rows`, { values: { Checked: { until: 'soon' } } })).status).toBe(400);
    expect((await call('POST', `/api/v1/databases/${db.json.id}/rows`, { values: { Office: 42 } })).status).toBe(400);
    // A point off the map is dropped, the address kept.
    const c = await call('POST', `/api/v1/databases/${db.json.id}/rows`, { values: { Office: { address: 'Nowhere', lat: 500, lon: 0 } } });
    expect(c.json.values.Office).toEqual({ address: 'Nowhere' });
    // Filters and search read the state and the address.
    const q = (body: unknown) => call('POST', `/api/v1/databases/${db.json.id}/query`, body).then((r) => r.json.rows.map((x: any) => x.values.Name).sort());
    expect(await q({ filter: { Checked: 'Verified' } })).toEqual(['HQ']);
    expect(await q({ filter: { Office: 'ferry' } })).toEqual(['HQ']);
    expect(await q({ search: 'main st' })).toEqual(['Shop']);
  });
});

describe('button actions', () => {
  const schema: Column[] = [{ id: 'title', name: 'Name', type: 'title' }, { id: 'who', name: 'Owner', type: 'person' }, { id: 'done', name: 'Done', type: 'checkbox' }];
  const button = (actions: unknown[], confirm?: string): Column => ({ id: 'b', name: 'Go', type: 'button', button: { label: 'Go', actions: actions as never, ...(confirm !== undefined ? { confirm } : {}) } });

  it('each kind of action is checked: add a row, notify, open a link, ask first', () => {
    expect(validateColumn(button([{ kind: 'add_row', db: '', title: 'Follow-up' }]))).toBeNull();
    expect(validateColumn(button([{ kind: 'notify', col: 'who', message: 'Ready for review' }]))).toBeNull();
    expect(validateColumn(button([{ kind: 'open', url: 'https://example.com/form' }]))).toBeNull();
    expect(validateColumn(button([{ kind: 'open', url: '' }]))).toBeNull(); // opens the row itself
    expect(validateColumn(button([{ col: 'done', value: true }], 'Mark it done?'))).toBeNull();
    expect(validateColumn(button([{ kind: 'open', url: 'javascript:alert(1)' }]))).toMatch(/can't run/);
    expect(validateColumn(button([{ kind: 'add_row', db: 5 }]))).toMatch(/can't run/);
    expect(validateColumn(button([{ kind: 'email', to: 'x' }]))).toMatch(/can't run/);
    expect(validateColumn(button([{ col: 'done', value: true }], 7 as never))).toMatch(/question/);
  });

  it('notify tells the people in the Person property, with the button\'s own message; never the clicker', async () => {
    const t = await team(['Vera', 'Cody']);
    const { call, people } = t;
    const db = await call(people.Olive.cookie, 'POST', '/api/pages', { kind: 'database', title: 'Reviews', section: 'workspace' });
    const cols = [...schema, button([{ col: 'done', value: true }, { kind: 'notify', col: 'who', message: 'Ready for review' }])];
    expect((await call(people.Olive.cookie, 'PUT', `/api/databases/${db.data.id}/schema`, { schema: cols })).status).toBe(200);
    const row = await call(people.Olive.cookie, 'POST', '/api/pages', { parentId: db.data.id, title: 'Spec', props: { who: [`user:${people.Cody.id}`, `user:${people.Vera.id}`] } });
    const told = (who: string) => call(people[who].cookie, 'GET', '/api/inbox').then((r) => r.data.items.filter((i: any) => i.kind === 'button'));
    const click = await call(people.Vera.cookie, 'POST', `/api/pages/${row.data.id}/notify`, { button: 'b', action: 1 });
    expect(click.status).toBe(200);
    expect(click.data.told).toBe(1);
    const cody = await told('Cody');
    expect(cody).toHaveLength(1);
    expect(cody[0]).toMatchObject({ pageId: row.data.id, snippet: 'Ready for review' });
    expect(cody[0].actor?.name).toBe('Vera');
    expect(await told('Vera')).toHaveLength(0);
    // Only a notify action can send, and only on a row of that database.
    expect((await call(people.Vera.cookie, 'POST', `/api/pages/${row.data.id}/notify`, { button: 'b', action: 0 })).status).toBe(400);
    expect((await call(people.Vera.cookie, 'POST', `/api/pages/${row.data.id}/notify`, { button: 'nope', action: 1 })).status).toBe(400);
    expect((await call(people.Vera.cookie, 'POST', `/api/pages/${db.data.id}/notify`, { button: 'b', action: 1 })).status).toBe(400);
    expect((await call(null, 'POST', `/api/pages/${row.data.id}/notify`, { button: 'b', action: 1 })).status).toBe(401);
  });
});

describe('a row added offline', () => {
  it('keeps the id the browser picked; sending it again returns the same row, never a second one', async () => {
    const t = await team(['Vera']);
    const { call, people } = t;
    const db = await call(people.Olive.cookie, 'POST', '/api/pages', { kind: 'database', title: 'Trips', section: 'workspace' });
    const id = '0b5f6c3e-2a8d-4f7e-9c1b-6d2e8a4f0c11';
    const first = await call(people.Vera.cookie, 'POST', '/api/pages', { id, parentId: db.data.id, title: 'Lisbon' });
    expect(first.status).toBe(201);
    expect(first.data.id).toBe(id);
    const again = await call(people.Vera.cookie, 'POST', '/api/pages', { id, parentId: db.data.id, title: 'Lisbon' });
    expect(again.status).toBe(200);
    expect(again.data.id).toBe(id);
    expect((await call(people.Olive.cookie, 'GET', `/api/databases/${db.data.id}`)).data.rows).toHaveLength(1);
    // Someone else can't claim it, and an id is only taken for database rows.
    expect((await call(people.Olive.cookie, 'POST', '/api/pages', { id, parentId: db.data.id, title: 'Mine' })).status).toBe(400);
    const page = await call(people.Olive.cookie, 'POST', '/api/pages', { id: '1b5f6c3e-2a8d-4f7e-9c1b-6d2e8a4f0c11', title: 'Plain page' });
    expect(page.status).toBe(201);
    expect(page.data.id).not.toBe('1b5f6c3e-2a8d-4f7e-9c1b-6d2e8a4f0c11');
    // A malformed id is ignored.
    const odd = await call(people.Vera.cookie, 'POST', '/api/pages', { id: '../x', parentId: db.data.id, title: 'Porto' });
    expect(odd.status).toBe(201);
    expect(odd.data.id).not.toBe('../x');
  });
});
