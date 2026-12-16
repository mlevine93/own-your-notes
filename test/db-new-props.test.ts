// Unique ID, Created by / Last edited by, buttons, and inbox items for people added to a Person property.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/server/db.js';
import { Store } from '../src/server/store.js';
import { createApp } from '../src/server/app.js';
import { databaseCsv } from '../src/server/render.js';
import { Computer, applyView, buttonPatch, cellText, ME, BUTTON_ME, BUTTON_NOW, validateColumn, type Column } from '../src/shared/dbcore.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-newprops-'));

describe('Unique ID', () => {
  const store = new Store(openDb(tmp()));
  const db = store.create({ kind: 'database', title: 'Tickets' });
  const id = db.id;
  const rows = () => store.database(id).rows;
  const num = (title: string) => rows().find((r) => r.title === title)?.props.n;

  it('a new Unique ID column numbers the rows already there, oldest first; each version is kept', () => {
    store.create({ parentId: id, title: 'First' });
    store.create({ parentId: id, title: 'Second' });
    store.setSchema(id, [{ id: 'title', name: 'Name', type: 'title' }, { id: 'n', name: 'ID', type: 'unique_id', prefix: 'TCK' }]);
    expect(num('First')).toBe(1);
    expect(num('Second')).toBe(2);
    const first = rows().find((r) => r.title === 'First')!;
    expect(store.history(first.id).length).toBeGreaterThanOrEqual(2);
  });

  it('new rows get the next number; numbers are never reused after a delete', () => {
    store.create({ parentId: id, title: 'Third' });
    expect(num('Third')).toBe(3);
    store.trash(rows().find((r) => r.title === 'Third')!.id);
    store.create({ parentId: id, title: 'Fourth' });
    expect(num('Fourth')).toBe(4);
  });

  it('nobody can change a number, and a copied row gets its own', () => {
    const second = rows().find((r) => r.title === 'Second')!;
    store.save(second.id, { baseRev: second.head_rev, props: { ...second.props, n: 99 } });
    expect(num('Second')).toBe(2);
    store.save(second.id, { baseRev: store.row(second.id)!.head_rev, props: { n: null } });
    expect(num('Second')).toBe(2);
    store.create({ parentId: id, title: 'Copy', props: { n: 2 } });
    expect(num('Copy')).toBe(5);
  });

  it('shows with its prefix in the CSV copy, sorts and filters as a number', () => {
    const col = store.get(id).schema!.find((c) => c.id === 'n')!;
    expect(cellText(col, 12)).toBe('TCK-12');
    expect(databaseCsv(store, id)).toContain('TCK-4');
    const info = store.dbInfo(id)!;
    const comp = new Computer([info]);
    const sorted = applyView(info, comp, { sorts: [{ col: 'n', dir: -1 }] }).map((r) => r.title);
    expect(sorted[0]).toBe('Copy');
    expect(applyView(info, comp, { where: { mode: 'and', rules: [{ col: 'n', op: 'gt', value: 3 }] } }).map((r) => r.title)).toEqual(['Fourth', 'Copy']);
  });

  it('a prefix must be short letters, digits or _', () => {
    expect(validateColumn({ id: 'n', name: 'ID', type: 'unique_id', prefix: 'A B' })).toMatch(/prefix/);
    expect(validateColumn({ id: 'n', name: 'ID', type: 'unique_id', prefix: 'TASK_2' })).toBeNull();
  });
});

describe('buttons', () => {
  const schema: Column[] = [
    { id: 'title', name: 'Task', type: 'title' },
    { id: 'done', name: 'Done', type: 'checkbox' },
    { id: 'when', name: 'Finished', type: 'date' },
    { id: 'who', name: 'Owner', type: 'person' },
    { id: 'st', name: 'Stage', type: 'status' },
    { id: 'f', name: 'Score', type: 'formula', formula: '1' },
  ];
  const btn: Column = {
    id: 'b', name: 'Finish', type: 'button',
    button: { label: 'Mark done', actions: [{ col: 'done', value: true }, { col: 'when', value: BUTTON_NOW }, { col: 'who', value: BUTTON_ME }, { col: 'st', value: 'Done' }, { col: 'f', value: 'x' }, { col: 'gone', value: 'y' }] },
  };
  it('sets each property; "me" is the person clicking and "now" the time of the click', () => {
    expect(buttonPatch(btn, schema, 'u7', new Date(2026, 11, 16, 9, 5))).toEqual({ done: true, when: '2026-12-16T09:05', who: ['user:u7'], st: 'Done' });
  });
  it('with nobody signed in, "me" is left alone', () => {
    expect(buttonPatch(btn, schema, null, new Date(2026, 11, 16, 9, 5))).not.toHaveProperty('who');
  });
  it('a button needs a label and at least one action', () => {
    expect(validateColumn({ id: 'b', name: 'Go', type: 'button', button: { label: 'Go', actions: [] } })).toMatch(/at least one action/);
    expect(validateColumn(btn)).toBeNull();
  });
});

/** A server with accounts on: the owner plus people who joined through invite links. */
async function team(names: string[]) {
  const made = createApp({ dataDir: tmp() });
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

describe('people in a shared database', () => {
  it('Created by / Last edited by follow who did it; "Me" works on them', async () => {
    const t = await team(['Vera']);
    const { call, people } = t;
    const db = await call(people.Olive.cookie, 'POST', '/api/pages', { kind: 'database', title: 'Jobs', section: 'workspace' });
    expect(db.status).toBe(201);
    const schema: Column[] = [{ id: 'title', name: 'Job', type: 'title' }, { id: 'by', name: 'Made by', type: 'created_by' }, { id: 'ed', name: 'Changed by', type: 'edited_by' }];
    expect((await call(people.Olive.cookie, 'PUT', `/api/databases/${db.data.id}/schema`, { schema })).status).toBe(200);
    const row = await call(people.Vera.cookie, 'POST', '/api/pages', { parentId: db.data.id, title: 'Roof' });
    expect(row.status).toBe(201);
    await call(people.Olive.cookie, 'PATCH', `/api/pages/${row.data.id}`, { title: 'Roof repair' });
    const got = await call(people.Olive.cookie, 'GET', `/api/databases/${db.data.id}`);
    const r = got.data.rows[0];
    expect(r.created_by).toBe(people.Vera.id);
    expect(r.edited_by).toBe('owner');
    const info = { id: db.data.id, title: 'Jobs', schema, rows: got.data.rows };
    const comp = new Computer([info], undefined, { owner: 'Olive Owner', [people.Vera.id]: 'Vera' });
    expect(comp.display(schema[1], comp.value(r.id, schema[1]))).toEqual(['Vera']);
    expect(comp.display(schema[2], comp.value(r.id, schema[2]))).toEqual(['Olive Owner']);
    comp.me = people.Vera.id;
    expect(applyView(info, comp, { where: { mode: 'and', rules: [{ col: 'by', op: 'contains', value: ME }] } })).toHaveLength(1);
    expect(applyView(info, comp, { where: { mode: 'and', rules: [{ col: 'ed', op: 'contains', value: ME }] } })).toHaveLength(0);
    // And in the CSV copy, by name.
    expect(databaseCsv(t.made.store, db.data.id)).toContain('Vera');
    t.made.close?.();
  });

  it('someone added to a Person property gets one inbox item; never the person who did it', async () => {
    const t = await team(['Vera', 'Cody']);
    const { call, people } = t;
    const db = await call(people.Olive.cookie, 'POST', '/api/pages', { kind: 'database', title: 'Chores', section: 'workspace' });
    await call(people.Olive.cookie, 'PUT', `/api/databases/${db.data.id}/schema`, { schema: [{ id: 'title', name: 'Chore', type: 'title' }, { id: 'who', name: 'Assignee', type: 'person' }] });
    const row = await call(people.Vera.cookie, 'POST', '/api/pages', { parentId: db.data.id, title: 'Gutters' });
    const inbox = async (who: string) => (await call(people[who].cookie, 'GET', '/api/inbox')).data.items.filter((i: any) => i.kind === 'assigned');
    // Vera adds Cody and herself.
    await call(people.Vera.cookie, 'PATCH', `/api/pages/${row.data.id}`, { props: { who: [`user:${people.Cody.id}`, `user:${people.Vera.id}`] } });
    const cody = await inbox('Cody');
    expect(cody).toHaveLength(1);
    expect(cody[0]).toMatchObject({ pageId: row.data.id, snippet: 'In “Assignee”' });
    expect(cody[0].actor?.name).toBe('Vera');
    expect(await inbox('Vera')).toHaveLength(0);
    // Saving the row again, or changing other values, adds nothing.
    await call(people.Olive.cookie, 'PATCH', `/api/pages/${row.data.id}`, { title: 'Gutters and downspouts' });
    await call(people.Olive.cookie, 'PATCH', `/api/pages/${row.data.id}`, { props: { who: [`user:${people.Cody.id}`] } });
    expect(await inbox('Cody')).toHaveLength(1);
    // A new row made with someone already in it counts too.
    await call(people.Olive.cookie, 'POST', '/api/pages', { parentId: db.data.id, title: 'Fence', props: { who: [`user:${people.Vera.id}`] } });
    expect(await inbox('Vera')).toHaveLength(1);
    t.made.close?.();
  });
});
