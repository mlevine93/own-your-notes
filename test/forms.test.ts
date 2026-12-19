import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server/app.js';
import { checkForm, readAnswers } from '../src/shared/form.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-form-'));
const schema = [
  { id: 'title', name: 'Name', type: 'title' },
  { id: 'email', name: 'Email', type: 'email' },
  { id: 'units', name: 'Units', type: 'number' },
  { id: 'type', name: 'Asset type', type: 'select', options: ['Multifamily', 'Office'] },
  { id: 'tags', name: 'Markets', type: 'multi_select', options: ['Austin', 'Denver'] },
  { id: 'nda', name: 'Signed NDA', type: 'checkbox' },
  { id: 'when', name: 'Call date', type: 'date' },
  { id: 'notes', name: 'Notes', type: 'text' },
  { id: 'f', name: 'Score', type: 'formula', formula: '1' },
] as any;

describe('form rules', () => {
  it('checks questions', () => {
    expect(checkForm({ title: 'Deal intake', questions: [{ col: 'title', required: true }, { col: 'email', label: 'Your email', help: 'We reply here' }] }, schema)).toEqual({
      title: 'Deal intake',
      description: '',
      questions: [{ col: 'title', required: true }, { col: 'email', label: 'Your email', help: 'We reply here' }],
      signedIn: false,
      open: true,
    });
    expect(checkForm({ title: '', questions: [{ col: 'title' }] }, schema)).toMatch(/title/);
    expect(checkForm({ title: 'X', questions: [{ col: 'f' }] }, schema)).toMatch(/can’t fill/);
    expect(checkForm({ title: 'X', questions: [{ col: 'title' }, { col: 'title' }] }, schema)).toMatch(/asked twice/);
  });

  it('reads answers into values and says what is wrong', () => {
    const qs = schema.filter((c: any) => c.type !== 'formula').map((c: any) => ({ col: c.id, required: c.id === 'title' }));
    const ok = readAnswers(qs, schema, { title: ['12 Main St'], email: ['ana@example.com'], units: ['1,240'], type: ['Multifamily'], tags: ['Austin', 'Denver', 'Austin'], nda: ['on'], when: ['2027-01-05'], notes: [' Off market '] });
    expect(ok).toEqual({ title: '12 Main St', errors: {}, props: { email: 'ana@example.com', units: 1240, type: 'Multifamily', tags: ['Austin', 'Denver'], nda: true, when: '2027-01-05', notes: 'Off market' } });
    const bad = readAnswers(qs, schema, { title: [''], email: ['nope'], units: ['many'], type: ['Hotel'], tags: ['Miami'], when: ['tomorrow'] });
    expect(bad.errors).toEqual({ title: 'This question needs an answer', email: 'Enter an email address', units: 'Enter a number', type: 'Pick one of the choices', tags: 'Pick from the choices', when: 'Enter a date' });
    expect(readAnswers([{ col: 'nda', required: true }], schema, {}).errors).toEqual({ nda: 'This box needs to be checked' });
  });
});

describe('forms (server)', () => {
  async function setup() {
    const made = createApp({ dataDir: tmp(), repeatEveryMs: 3_600_000, automationGatherMs: 10 });
    const call = async (method: string, url: string, body?: unknown) => {
      const res = await made.app.request(url, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, data: (await res.json().catch(() => null)) as any };
    };
    const db = (await call('POST', '/api/pages', { title: 'Deal intake', kind: 'database' })).data;
    await call('PUT', `/api/databases/${db.id}/schema`, { schema });
    const post = (token: string, fields: [string, string][]) =>
      made.app.request(`/f/${token}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });
    return { made, call, db, post };
  }

  it('shows a public form, takes answers as new rows, re-shows mistakes, and counts responses', async () => {
    const { made, call, db, post } = await setup();
    try {
      const f = (await call('POST', `/api/databases/${db.id}/forms`, {
        title: 'Send us a deal',
        description: 'Off-market only',
        questions: [{ col: 'title', label: 'Property', required: true }, { col: 'units' }, { col: 'tags' }, { col: 'nda', required: true }],
      })).data;
      expect(f.token).toMatch(/^[\w-]{24}$/);
      const page = await made.app.request(`/f/${f.token}`);
      expect(page.status).toBe(200);
      expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");
      expect(page.headers.get('content-security-policy')).toContain("form-action 'self'");
      const html = await page.text();
      expect(html).toContain('<h1>Send us a deal</h1>');
      expect(html).toContain('Property <span class="form-req"');
      expect(html).toContain('name="tags" value="Austin"');
      expect(html).not.toContain('<script');

      // Mistakes: shown again with what was typed kept.
      const bad = await post(f.token, [['title', '<b>12 Main</b>'], ['units', 'lots']]);
      expect(bad.status).toBe(400);
      const badHtml = await bad.text();
      expect(badHtml).toContain('Enter a number');
      expect(badHtml).toContain('This box needs to be checked');
      expect(badHtml).toContain('value="&lt;b&gt;12 Main&lt;/b&gt;"');

      const good = await post(f.token, [['title', '12 Main St'], ['units', '240'], ['tags', 'Austin'], ['tags', 'Denver'], ['nda', 'on']]);
      expect(good.status).toBe(200);
      expect(await good.text()).toContain('Thanks, your answers were sent.');
      const rows = (await call('GET', `/api/databases/${db.id}`)).data.rows;
      expect(rows.map((r: any) => [r.title, r.props.units, r.props.tags, r.props.nda])).toEqual([['12 Main St', 240, ['Austin', 'Denver'], true]]);
      expect((await call('GET', `/api/databases/${db.id}/forms`)).data[0].responses).toBe(1);

      // A bot that fills the hidden field gets thanks and no row.
      const bot = await post(f.token, [['title', 'Spam'], ['nda', 'on'], ['oyn_website', 'http://spam']]);
      expect(bot.status).toBe(200);
      expect((await call('GET', `/api/databases/${db.id}`)).data.rows.length).toBe(1);

      // Closed: no answers. New link: the old one is dead.
      await call('PUT', `/api/databases/${db.id}/forms/${f.id}`, { ...f, open: false });
      expect((await made.app.request(`/f/${f.token}`)).status).toBe(410);
      expect((await post(f.token, [['title', 'Late'], ['nda', 'on']])).status).toBe(410);
      await call('PUT', `/api/databases/${db.id}/forms/${f.id}`, { ...f, open: true });
      const moved = (await call('POST', `/api/databases/${db.id}/forms/${f.id}/new-link`)).data;
      expect(moved.token).not.toBe(f.token);
      expect((await made.app.request(`/f/${f.token}`)).status).toBe(404);
      expect((await made.app.request(`/f/${moved.token}`)).status).toBe(200);

      // Deleting the database ends the form.
      await call('DELETE', `/api/pages/${db.id}`);
      expect((await made.app.request(`/f/${moved.token}`)).status).toBe(404);
    } finally {
      await made.close();
    }
  });

  it('limits answers per address, and a new answer sets off "row added" automations', async () => {
    const { made, call, db, post } = await setup();
    try {
      const f = (await call('POST', `/api/databases/${db.id}/forms`, { title: 'Intake', questions: [{ col: 'title' }] })).data;
      await call('POST', `/api/databases/${db.id}/automations`, { trigger: { kind: 'added' }, actions: [{ kind: 'set', col: 'notes', value: 'From the form' }] });
      for (let i = 0; i < 20; i++) expect((await post(f.token, [['title', `Deal ${i}`]])).status).toBe(200);
      expect((await post(f.token, [['title', 'One too many']])).status).toBe(429);
      await made.automations.settle();
      const rows = (await call('GET', `/api/databases/${db.id}`)).data.rows;
      expect(rows.length).toBe(20);
      expect(rows.every((r: any) => r.props.notes === 'From the form')).toBe(true);
    } finally {
      await made.close();
    }
  });
});

describe('database fingerprint for open tables', () => {
  it('moves when a row is added, edited, trashed or restored, or views change; not otherwise', async () => {
    let t = Date.UTC(2026, 11, 19, 12);
    const { Store } = await import('../src/server/store.js');
    const { openDb } = await import('../src/server/db.js');
    const s = new Store(openDb(tmp()), () => t);
    const db = s.create({ title: 'Deals', kind: 'database' });
    // Each change gives a stamp unlike the one before it (an open table compares with what it last saw).
    let prev = '';
    const step = (what: string) => {
      t += 1000;
      const st = s.dbStamp(db.id);
      expect(st, what).not.toBe(prev);
      prev = st;
    };
    step('start');
    expect(s.dbStamp(db.id)).toBe(prev); // asking twice changes nothing
    const row = s.create({ parentId: db.id, title: '12 Main St' });
    step('row added');
    s.save(row.id, { baseRev: s.row(row.id)!.head_rev, props: { status: 'Done' } } as never);
    step('row edited');
    s.trash(row.id);
    step('row trashed');
    s.restore(row.id);
    step('row restored');
    s.setViews(db.id, [{ id: 'b', name: 'Board', type: 'board' }] as never);
    step('views changed');
    expect(() => s.dbStamp('nope')).toThrow();
  });
});
