// Person properties link to people's accounts ("user:<id>") and show their current names
// everywhere: filters, grouping, sorting, formulas, the CSV and Markdown copies and the REST API.
// Names typed in without an account keep working as before.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/server/db.js';
import { Store } from '../src/server/store.js';
import { Files } from '../src/server/files.js';
import { Mirror } from '../src/server/mirror.js';
import { Access } from '../src/server/access.js';
import { databaseCsv } from '../src/server/render.js';
import { createApp } from '../src/server/app.js';
import { Computer, applyView, groupRows, ME, type Column, type DbInfo } from '../src/shared/dbcore.js';

const schema: Column[] = [
  { id: 'title', name: 'Task', type: 'title' },
  { id: 'who', name: 'Owner', type: 'person' },
  { id: 'f', name: 'Owners', type: 'formula', formula: 'prop("Owner").join(" & ")' },
];
const row = (id: string, title: string, who: string[]) => ({ id, title, props: { who }, created_at: 0, updated_at: 0 });
const db: DbInfo = { id: 'db', title: 'Tasks', schema, rows: [row('a', 'Roof', ['user:u1']), row('b', 'Gutters', ['user:u2', 'Pat']), row('c', 'Paint', ['user:gone'])] };
const people = { u1: 'Ana Ruiz', u2: 'Ben Ode' };

describe('person values in the engine', () => {
  const comp = new Computer([db], undefined, people);
  const who = schema[1];
  it('shows accounts by name, typed names as typed, and removed accounts plainly', () => {
    expect(comp.display(who, ['user:u2', 'Pat'])).toEqual(['Ben Ode', 'Pat']);
    expect(comp.display(who, ['user:gone'])).toEqual(['Removed person']);
    expect(comp.value('b', schema[2])).toBe('Ben Ode & Pat');
  });
  it('filters, sorts and searches by name; groups by account with the name as label', () => {
    const f = applyView(db, comp, { where: { mode: 'and', rules: [{ col: 'who', op: 'contains', value: 'ana' }] } });
    expect(f.map((r) => r.id)).toEqual(['a']);
    expect(applyView(db, comp, { filter: 'ben' }).map((r) => r.id)).toEqual(['b']);
    expect(applyView(db, comp, { sorts: [{ col: 'who', dir: 1 }] }).map((r) => r.id)).toEqual(['a', 'b', 'c']);
    const g = groupRows(who, db.rows, comp);
    expect(g.find((x) => x.key === 'user:u1')).toMatchObject({ label: 'Ana Ruiz', value: ['user:u1'] });
    expect(g.find((x) => x.key === 'Pat')?.label).toBe('Pat');
  });
  it('"Me" shows each person their own rows', () => {
    const me = { where: { mode: 'and' as const, rules: [{ col: 'who', op: 'contains' as const, value: ME }] } };
    const notMe = { where: { mode: 'and' as const, rules: [{ col: 'who', op: 'not_contains' as const, value: ME }] } };
    const asBen = new Computer([db], undefined, people);
    asBen.me = 'u2';
    expect(applyView(db, asBen, me).map((r) => r.id)).toEqual(['b']);
    expect(applyView(db, asBen, notMe).map((r) => r.id)).toEqual(['a', 'c']);
    const asAna = new Computer([db], undefined, people);
    asAna.me = 'u1';
    expect(applyView(db, asAna, me).map((r) => r.id)).toEqual(['a']);
    // Nobody signed in: "Me" matches nothing rather than everything.
    expect(applyView(db, new Computer([db], undefined, people), me)).toEqual([]);
  });
});

describe('person accounts on the server', () => {
  it('links a typed email or unique name to the account, and the copies follow a rename', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-person-'));
    const sdb = openDb(dir);
    const store = new Store(sdb);
    const access = new Access(store);
    const ana = access.createUser({ name: 'Ana Ruiz', email: 'ana@example.com', passwordHash: null });
    access.createUser({ name: 'Sam Lee', email: 'sam1@example.com', passwordHash: null });
    access.createUser({ name: 'Sam Lee', email: 'sam2@example.com', passwordHash: null });
    expect(store.personRef('ANA@example.com')).toBe(`user:${ana.id}`);
    expect(store.personRef('ana ruiz')).toBe(`user:${ana.id}`);
    expect(store.personRef('Sam Lee')).toBe('Sam Lee'); // two accounts with that name: keep the text
    expect(store.personRef('Pat')).toBe('Pat');

    const t = store.create({ kind: 'database', title: 'Jobs' });
    store.setSchema(t.id, [{ id: 'title', name: 'Job', type: 'title' }, { id: 'who', name: 'Owner', type: 'person' }]);
    store.create({ parentId: t.id, title: 'Roof', props: { who: [`user:${ana.id}`, 'Pat'] } });
    expect(databaseCsv(store, t.id)).toContain('"Ana Ruiz, Pat"');
    const mirror = new Mirror(store, new Files(sdb, dir), dir, 10_000);
    await mirror.sync();
    expect(fs.readFileSync(path.join(mirror.dir, 'Jobs/Roof.md'), 'utf8')).toContain('"Owner": "Ana Ruiz, Pat"');
    access.updateUser(ana.id, { name: 'Ana Ruiz-Ortega' });
    await mirror.sync();
    expect(fs.readFileSync(path.join(mirror.dir, 'Jobs/Roof.md'), 'utf8')).toContain('"Owner": "Ana Ruiz-Ortega, Pat"');
    expect(fs.readFileSync(path.join(mirror.dir, 'Jobs.csv'), 'utf8')).toContain('Ana Ruiz-Ortega');
  });

  it('REST API: an email or name written in links the account; reading gives names', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-person-rest-'));
    const made = createApp({ dataDir: dir, publicUrl: 'https://notes.example.com', password: 'pw' });
    try {
      const ana = new Access(made.store).createUser({ name: 'Ana Ruiz', email: 'ana@example.com', passwordHash: null });
      const token = made.tokens.createPersonal('t', ['read', 'write']).token;
      const call = async (method: string, url: string, body?: unknown) => {
        const r = await made.app.request(url, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, json: (await r.json()) as any };
      };
      const t = made.store.create({ kind: 'database', title: 'Jobs' });
      made.store.setSchema(t.id, [{ id: 'title', name: 'Job', type: 'title' }, { id: 'who', name: 'Owner', type: 'person' }]);
      const r = await call('POST', `/api/v1/databases/${t.id}/rows`, { values: { Job: 'Roof', Owner: ['ana@example.com', 'Pat'] } });
      expect(r.status).toBe(201);
      expect(r.json.values.Owner).toEqual(['Ana Ruiz', 'Pat']);
      const stored = made.store.database(t.id).rows[0].props.who;
      expect(stored).toEqual([`user:${ana.id}`, 'Pat']);
    } finally {
      made.close?.();
    }
  });
});
