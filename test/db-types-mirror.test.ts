// Every database property type reaches the plain-file copies: the database CSV and each row's
// Markdown front matter show the same text the app shows (formatted numbers, formula and rollup
// results, linked titles, file names), and a two-way relation shows its back link on the other side.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/server/db.js';
import { Store } from '../src/server/store.js';
import { databaseCsv, pageMarkdown, layout } from '../src/server/render.js';
import type { Column } from '../src/shared/dbcore.js';

const pad = (n: number) => String(n).padStart(2, '0');
const localStamp = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

function setup() {
  const clock = { t: Date.UTC(2026, 11, 16, 9, 30) };
  const store = new Store(openDb(fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-types-'))), () => clock.t);
  const projects = store.create({ kind: 'database', title: 'Projects' });
  const work = store.create({ kind: 'database', title: 'Work log' });

  const workSchema: Column[] = [
    { id: 'title', name: 'Name', type: 'title' },
    { id: 'st', name: 'Stage', type: 'status', options: ['Not started', 'In progress', 'Done'], groups: { 'Not started': 'todo', 'In progress': 'doing', Done: 'done' } },
    { id: 'who', name: 'People', type: 'person' },
    { id: 'att', name: 'Attachments', type: 'files' },
    { id: 'mail', name: 'Email', type: 'email' },
    { id: 'tel', name: 'Phone', type: 'phone' },
    { id: 'hrs', name: 'Hours', type: 'number' },
    { id: 'rate', name: 'Rate', type: 'number', format: 'dollar' },
    { id: 'cost', name: 'Cost', type: 'formula', formula: 'prop("Hours") * prop("Rate")', format: 'dollar' },
    { id: 'made', name: 'Created', type: 'created_time' },
  ];
  store.setSchema(work.id, workSchema);

  // Projects links to Work log, both ways, and sums the cost of linked entries.
  store.setSchema(projects.id, [
    { id: 'title', name: 'Name', type: 'title' },
    { id: 'logs', name: 'Logs', type: 'relation', relation: work.id, twoWay: true },
    { id: 'total', name: 'Total cost', type: 'rollup', rollup: { rel: 'logs', target: 'cost', fn: 'sum' }, format: 'dollar' },
  ]);

  const a = store.create({
    parentId: work.id,
    title: 'Design review',
    props: {
      st: 'In progress',
      who: ['Ana Ruiz', 'Ben Cole'],
      att: [{ name: 'brief.pdf', url: '/files/00000000-0000-0000-0000-000000000001/brief.pdf' }, { name: 'Spec', url: 'https://example.com/spec' }],
      mail: 'ana@example.com',
      tel: '+1 555 0100',
      hrs: 3,
      rate: 150,
    },
  });
  const b = store.create({ parentId: work.id, title: 'Copy edits', props: { st: 'Done', hrs: 2, rate: 80 } });
  const p = store.create({ parentId: projects.id, title: 'Launch' });
  const head = store.row(p.id)!.head_rev;
  store.save(p.id, { baseRev: head, props: { logs: [a.id, b.id] }, clientId: 'test' });
  return { store, projects, work, a, b, p, created: clock.t };
}

describe('database property types in the Markdown mirror', () => {
  it('the paired column exists on the other database and holds the back links', () => {
    const { store, projects, work, a, b, p } = setup();
    const ws = store.get(work.id).schema as Column[];
    const back = ws.find((c) => c.type === 'relation')!;
    expect(back).toMatchObject({ name: 'Related to Projects', relation: projects.id, backCol: 'logs' });
    const ps = store.get(projects.id).schema as Column[];
    expect(ps.find((c) => c.id === 'logs')!.backCol).toBe(back.id);
    expect(store.get(a.id).props![back.id]).toEqual([p.id]);
    expect(store.get(b.id).props![back.id]).toEqual([p.id]);
  });

  it('writes every type to the database CSV with computed and formatted values', () => {
    const { store, work, created } = setup();
    const csv = databaseCsv(store, work.id).replace(/^﻿/, '');
    const lines = csv.trimEnd().split('\r\n');
    expect(lines[0]).toBe('Name,Stage,People,Attachments,Email,Phone,Hours,Rate,Cost,Created,Related to Projects');
    const stamp = localStamp(created);
    expect(lines[1]).toBe(
      `Design review,In progress,"Ana Ruiz, Ben Cole","brief.pdf, Spec (https://example.com/spec)",ana@example.com,+1 555 0100,3,$150.00,$450.00,${stamp},Launch`,
    );
    expect(lines[2]).toBe(`Copy edits,Done,,,,,2,$80.00,$160.00,${stamp},Launch`);
  });

  it('the other database CSV shows the linked titles and the rollup sum of the formula', () => {
    const { store, projects } = setup();
    const csv = databaseCsv(store, projects.id).replace(/^﻿/, '');
    expect(csv.trimEnd().split('\r\n')).toEqual(['Name,Logs,Total cost', 'Launch,"Design review, Copy edits",$610.00']);
  });

  it('writes the same values to each row page front matter', async () => {
    const { store, a, p, created } = setup();
    const paths = layout(store);
    const href = (id: string, name: string) => `_files/${id}/${name}`;
    const md = await pageMarkdown(store, a.id, paths, href);
    expect(md).toContain('properties:\n');
    for (const line of [
      '  "Stage": "In progress"',
      '  "People": "Ana Ruiz, Ben Cole"',
      '  "Attachments": "brief.pdf, Spec (https://example.com/spec)"',
      '  "Email": "ana@example.com"',
      '  "Phone": "+1 555 0100"',
      '  "Hours": "3"',
      '  "Rate": "$150.00"',
      '  "Cost": "$450.00"',
      `  "Created": "${localStamp(created)}"`,
      '  "Related to Projects": "Launch"',
    ]) expect(md).toContain(line);
    const pm = await pageMarkdown(store, p.id, paths, href);
    expect(pm).toContain('  "Logs": "Design review, Copy edits"');
    expect(pm).toContain('  "Total cost": "$610.00"');
  });

  it('unlinking on one side removes the back link, and a changed value updates the rollup', () => {
    const { store, projects, work, a, b, p } = setup();
    store.save(b.id, { baseRev: store.row(b.id)!.head_rev, props: { ...store.get(b.id).props, hrs: 5 }, clientId: 'test' });
    expect(databaseCsv(store, projects.id)).toContain('Launch,"Design review, Copy edits",$850.00');
    store.save(p.id, { baseRev: store.row(p.id)!.head_rev, props: { logs: [a.id] }, clientId: 'test' });
    const back = (store.get(work.id).schema as Column[]).find((c) => c.type === 'relation')!;
    expect(store.get(b.id).props![back.id] ?? null).toBeNull();
    expect(databaseCsv(store, projects.id)).toContain('Launch,Design review,$450.00');
  });

  it('turning two-way off keeps both columns but unpairs them', () => {
    const { store, projects, work } = setup();
    const ps = store.get(projects.id).schema as Column[];
    store.setSchema(projects.id, ps.map((c) => (c.id === 'logs' ? { ...c, backCol: undefined, twoWay: false } : c)));
    expect((store.get(projects.id).schema as Column[]).find((c) => c.id === 'logs')!.backCol).toBeUndefined();
    const back = (store.get(work.id).schema as Column[]).find((c) => c.type === 'relation')!;
    expect(back.backCol).toBeUndefined();
  });
});

// The public REST API (/api/v1) reads computed values and accepts the newer column types.
import { createApp } from '../src/server/app.js';
describe('REST API with the newer column types', () => {
  it('reads formulas, writes status, person, email, files and date ranges, refuses computed columns', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-rest-types-'));
    const made = createApp({ dataDir: dir, publicUrl: 'https://notes.example.com', password: 'pw' });
    try {
      const token = made.tokens.createPersonal('t', ['read', 'write']).token;
      const call = async (method: string, url: string, body?: unknown) => {
        const r = await made.app.request(url, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, json: (await r.json()) as any };
      };
      const db = made.store.create({ kind: 'database', title: 'Jobs' });
      made.store.setSchema(db.id, [
        { id: 'title', name: 'Job', type: 'title' },
        { id: 'h', name: 'Hours', type: 'number' },
        { id: 'st', name: 'Stage', type: 'status', options: ['Lead', 'Won'], groups: { Lead: 'todo', Won: 'done' } },
        { id: 'who', name: 'Owner', type: 'person' },
        { id: 'em', name: 'Email', type: 'email' },
        { id: 'f', name: 'Docs', type: 'files' },
        { id: 'd', name: 'When', type: 'date' },
        { id: 'x', name: 'Double', type: 'formula', formula: 'prop("Hours") * 2' },
      ]);
      const r = await call('POST', `/api/v1/databases/${db.id}/rows`, {
        values: { Job: 'Roof', Hours: 3, Stage: 'Won', Owner: ['Ana'], Email: 'ana@example.com', Docs: ['https://example.com/a.pdf'], When: '2026-12-01/2026-12-03' },
      });
      expect(r.status).toBe(201);
      expect(r.json.values).toMatchObject({ Job: 'Roof', Hours: 3, Stage: 'Won', Owner: ['Ana'], Email: 'ana@example.com', Docs: [{ name: 'a.pdf', url: 'https://example.com/a.pdf' }], When: '2026-12-01/2026-12-03', Double: 6 });
      const q = await call('GET', `/api/v1/databases/${db.id}/rows`);
      expect(q.json.rows[0].values.Double).toBe(6);
      const bad = await call('POST', `/api/v1/databases/${db.id}/rows`, { values: { Double: 1 } });
      expect(bad.status).toBe(400);
      expect(bad.json.message).toContain('computed');
    } finally {
      await made.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
