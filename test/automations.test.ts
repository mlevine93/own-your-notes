import { describe, it, expect, afterAll } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/server/app.js';
import { checkAutomation, triggerText, actionText, fillMessage, valueIs } from '../src/shared/automation.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-auto-'));

// A stand-in for Zapier/Slack: records what it was sent.
const got: { url: string; body: any }[] = [];
let answer = 200;
const hook = http.createServer((req, res) => {
  let b = '';
  req.on('data', (c) => (b += c));
  req.on('end', () => {
    got.push({ url: req.url!, body: JSON.parse(b || 'null') });
    res.writeHead(answer);
    res.end();
  });
});
const hookBase = new Promise<string>((r) => hook.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(hook.address() as AddressInfo).port}`)));
afterAll(() => hook.close());

async function setup() {
  const made = createApp({ dataDir: tmp(), repeatEveryMs: 3_600_000, automationGatherMs: 30, webhookPrivate: true, publicUrl: 'https://notes.example.com' });
  const call = async (method: string, url: string, body?: unknown) => {
    const res = await made.app.request(url, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, data: (await res.json().catch(() => null)) as any };
  };
  const db = (await call('POST', '/api/pages', { title: 'Deals', kind: 'database' })).data;
  const schema = [
    { id: 'title', name: 'Name', type: 'title' },
    { id: 'st', name: 'Status', type: 'select', options: ['New', 'Under LOI', 'Closed'] },
    { id: 'lead', name: 'Lead', type: 'person' },
    { id: 'closed', name: 'Closed on', type: 'date' },
    { id: 'units', name: 'Units', type: 'number' },
    { id: 'done', name: 'Done', type: 'checkbox' },
  ];
  await call('PUT', `/api/databases/${db.id}/schema`, { schema });
  const wait = () => new Promise((r) => setTimeout(r, 80));
  return { made, call, db, schema, wait, store: made.store };
}

describe('automation rules', () => {
  const schema = [
    { id: 'title', name: 'Name', type: 'title' },
    { id: 'st', name: 'Status', type: 'select', options: ['New', 'Closed'] },
    { id: 'lead', name: 'Lead', type: 'person' },
    { id: 'f', name: 'Score', type: 'formula', formula: '1' },
  ] as any;

  it('checks triggers and actions, and describes them', () => {
    expect(checkAutomation({ trigger: { kind: 'edited', col: 'st', to: 'Closed' }, actions: [{ kind: 'notify', col: 'lead', message: '{Name} closed' }] }, schema)).toEqual({
      name: 'When Status is set to Closed',
      enabled: true,
      trigger: { kind: 'edited', col: 'st', to: 'Closed' },
      actions: [{ kind: 'notify', col: 'lead', message: '{Name} closed' }],
    });
    expect(checkAutomation({ trigger: { kind: 'edited', col: 'nope' }, actions: [] }, schema)).toMatch(/Pick the property/);
    expect(checkAutomation({ trigger: { kind: 'added' }, actions: [] }, schema)).toMatch(/at least one action/);
    expect(checkAutomation({ trigger: { kind: 'added' }, actions: [{ kind: 'set', col: 'f', value: 1 }] }, schema)).toMatch(/property to set/);
    expect(checkAutomation({ trigger: { kind: 'added' }, actions: [{ kind: 'set', col: 'st', value: '@me' }] }, schema)).toMatch(/Person property/);
    expect(checkAutomation({ trigger: { kind: 'schedule', repeat: { every: 'day', time: '09:00', tz: 'UTC' } }, actions: [{ kind: 'set', col: 'st', value: 'New' }] }, schema)).toMatch(/schedule has no row/);
    expect(checkAutomation({ trigger: { kind: 'added' }, actions: [{ kind: 'webhook', url: 'ftp://x' }] }, schema)).toMatch(/web address/);
    expect(checkAutomation({ trigger: { kind: 'added' }, actions: [{ kind: 'slack', url: 'https://evil.example.com/hook', message: 'hi' }] }, schema)).toMatch(/hooks\.slack\.com/);
    expect(triggerText({ kind: 'added' }, schema)).toBe('When a row is added');
    expect(triggerText({ kind: 'edited', col: '*' }, schema)).toBe('When any property is edited');
    expect(triggerText({ kind: 'schedule', repeat: { every: 'week', days: [1], time: '08:00', tz: 'UTC' } }, schema)).toBe('Every Mon at 08:00');
    expect(actionText({ kind: 'set', col: 'lead', value: '@me' }, schema, () => '')).toBe('Set Lead to the person who did it');
    expect(actionText({ kind: 'add_row', db: 'x', title: 'Follow up' }, schema, () => 'Tasks')).toBe('Add a row “Follow up” to Tasks');
    expect(fillMessage('{Name} is {status} ({Nope})', schema, '12 Main', { st: 'Closed' }, (_c, v) => String(v))).toBe('12 Main is Closed ({Nope})');
    expect(valueIs(['a', 'b'], 'b')).toBe(true);
    expect(valueIs(null, false)).toBe(true);
  });
});

describe('automations (server)', () => {
  it('when a property is set to a value: set another, tell people, send a webhook; once per change', async () => {
    const { made, call, db, wait, store } = await setup();
    try {
      const base = await hookBase;
      got.length = 0;
      const a = await call('POST', `/api/databases/${db.id}/automations`, {
        trigger: { kind: 'edited', col: 'st', to: 'Closed' },
        actions: [
          { kind: 'set', col: 'closed', value: '@now' },
          { kind: 'set', col: 'done', value: true },
          { kind: 'notify', col: 'lead', message: '{Name} closed with {Units} units' },
          { kind: 'webhook', url: `${base}/zap` },
        ],
      });
      expect(a.status).toBe(201);
      const row = (await call('POST', '/api/pages', { parentId: db.id, title: '12 Main St', props: { st: 'New', lead: ['user:owner'], units: 240 } })).data;
      await wait();
      expect(got).toEqual([]); // adding a row isn't "set to Closed"

      // Typing several changes quickly counts once.
      await call('PATCH', `/api/pages/${row.id}`, { props: { st: 'Under LOI' } });
      await call('PATCH', `/api/pages/${row.id}`, { props: { st: 'Closed' } });
      await wait();
      const p = store.row(row.id)!;
      const props = JSON.parse(p.props!);
      expect(props.done).toBe(true);
      expect(props.closed).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
      expect(got.length).toBe(1);
      expect(got[0].url).toBe('/zap');
      expect(got[0].body.page).toMatchObject({ id: row.id, title: '12 Main St', url: `https://notes.example.com/p/${row.id}`, properties: { Status: 'Closed', Units: 240, Done: true } });
      expect(got[0].body.page.text.Lead).toBe('Owner');
      const inbox = (await call('GET', '/api/inbox')).data;
      expect(inbox.items.map((i: any) => [i.kind, i.snippet])).toEqual([['automation', '12 Main St closed with 240 units']]);

      // The automation's own changes (Done, Closed on) set nothing else off; nor does saving again.
      await call('PATCH', `/api/pages/${row.id}`, { props: { units: 241 } });
      await wait();
      expect(got.length).toBe(1);
      const list = (await call('GET', `/api/databases/${db.id}/automations`)).data;
      expect(list[0].runs.map((r: any) => [r.ok, r.detail])).toEqual([[true, 'Set Closed on; Set Done; Told 1 person; Webhook answered 200']]);
    } finally {
      await made.close();
    }
  });

  it('when a row is added: adds a row elsewhere; turned off it does nothing; a failing webhook is logged', async () => {
    const { made, call, db, wait } = await setup();
    try {
      const base = await hookBase;
      const tasks = (await call('POST', '/api/pages', { title: 'Tasks', kind: 'database' })).data;
      const a = (await call('POST', `/api/databases/${db.id}/automations`, {
        name: 'Kickoff',
        trigger: { kind: 'added' },
        actions: [{ kind: 'add_row', db: tasks.id, title: 'Order appraisal for {Name}' }, { kind: 'webhook', url: `${base}/broken` }],
      })).data;
      answer = 500;
      await call('POST', '/api/pages', { parentId: db.id, title: '9 Oak Ave' });
      await wait();
      answer = 200;
      const rows = (await call('GET', `/api/databases/${tasks.id}`)).data.rows;
      expect(rows.map((r: any) => r.title)).toEqual(['Order appraisal for 9 Oak Ave']);
      // The row the automation added doesn't set off Tasks' own automations (none here) or this one again.
      const runs = (await call('GET', `/api/databases/${db.id}/automations`)).data[0].runs;
      expect(runs.map((r: any) => [r.ok, r.detail])).toEqual([[false, 'Added “Order appraisal for 9 Oak Ave” to Tasks; Stopped: The webhook answered 500']]);

      await call('PUT', `/api/databases/${db.id}/automations/${a.id}`, { ...a, enabled: false });
      await call('POST', '/api/pages', { parentId: db.id, title: '10 Elm' });
      await wait();
      expect((await call('GET', `/api/databases/${tasks.id}`)).data.rows.length).toBe(1);

      // Bad input is refused; delete removes it.
      expect((await call('POST', `/api/databases/${db.id}/automations`, { trigger: { kind: 'added' }, actions: [{ kind: 'add_row', db: 'nope', title: '' }] })).status).toBe(400);
      expect((await call('DELETE', `/api/databases/${db.id}/automations/${a.id}`)).status).toBe(200);
      expect((await call('GET', `/api/databases/${db.id}/automations`)).data).toEqual([]);
    } finally {
      await made.close();
    }
  });

  it('on a schedule: runs when due, once, then waits for the next time; Run now works', async () => {
    const { made, call, db, store } = await setup();
    try {
      const base = await hookBase;
      got.length = 0;
      const a = (await call('POST', `/api/databases/${db.id}/automations`, {
        trigger: { kind: 'schedule', repeat: { every: 'week', days: [1], time: '08:00', tz: 'America/New_York' } },
        actions: [{ kind: 'add_row', db: '', title: 'Weekly pipeline review' }, { kind: 'webhook', url: `${base}/weekly` }],
      })).data;
      expect(a.nextAt).toBeGreaterThan(Date.now());
      expect(new Date(a.nextAt).toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: '2-digit' })).toBe('Mon 8:00 AM');
      store.db.prepare('UPDATE automations SET next_at = ? WHERE id = ?').run(Date.now() - 1000, a.id);
      expect(await made.automations.runDue()).toBe(1);
      expect(await made.automations.runDue()).toBe(0);
      const after = (await call('GET', `/api/databases/${db.id}/automations`)).data[0];
      expect(after.nextAt).toBeGreaterThan(Date.now());
      expect(after.runs[0]).toMatchObject({ ok: true, detail: 'Added “Weekly pipeline review” to Deals; Webhook answered 200' });
      expect(got.map((g) => g.url)).toEqual(['/weekly']);
      expect((await call('GET', `/api/databases/${db.id}`)).data.rows.map((r: any) => r.title)).toEqual(['Weekly pipeline review']);

      // Run now, with a webhook this time.
      const b = (await call('POST', `/api/databases/${db.id}/automations`, { trigger: { kind: 'schedule', repeat: { every: 'day', time: '07:00', tz: 'UTC' } }, actions: [{ kind: 'webhook', url: `${base}/daily` }] })).data;
      const ran = (await call('POST', `/api/databases/${db.id}/automations/${b.id}/run`, {})).data;
      expect(ran.runs[0]).toMatchObject({ ok: true, detail: 'Webhook answered 200', pageId: null });
      expect(got.at(-1)).toMatchObject({ url: '/daily', body: { page: null, database: { id: db.id, title: 'Deals' } } });
    } finally {
      await made.close();
    }
  });

  it('webhooks to private addresses are refused unless the server allows them', async () => {
    const made = createApp({ dataDir: tmp(), repeatEveryMs: 3_600_000, automationGatherMs: 10 });
    try {
      const call = async (method: string, url: string, body?: unknown) => {
        const res = await made.app.request(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
        return (await res.json()) as any;
      };
      const db = await call('POST', '/api/pages', { title: 'X', kind: 'database' });
      const a = await call('POST', `/api/databases/${db.id}/automations`, { trigger: { kind: 'schedule', repeat: { every: 'day', time: '07:00', tz: 'UTC' } }, actions: [{ kind: 'webhook', url: `${await hookBase}/x` }] });
      const ran = await call('POST', `/api/databases/${db.id}/automations/${a.id}/run`, {});
      expect(ran.runs[0]).toMatchObject({ ok: false, detail: 'Stopped: That address is on a private network' });
    } finally {
      await made.close();
    }
  });
});
