import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/server/db.js';
import { Store } from '../src/server/store.js';
import { createApp } from '../src/server/app.js';
import { layout } from '../src/server/render.js';
import { nextRun, zonedTime, dayIn, checkRepeat, repeatText, type Repeat } from '../src/shared/repeat.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-rowtpl-'));
const para = (t: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t, styles: {} }], children: [] });
const textOf = (blocks: any[]) => blocks.map((b) => (b.content ?? []).map((c: any) => c.text).join('')).join('\n');

function tasks(s: Store) {
  const db = s.create({ title: 'Tasks', kind: 'database' });
  s.setSchema(db.id, [
    { id: 'title', name: 'Name', type: 'title' },
    { id: 'st', name: 'Status', type: 'select', options: ['Todo', 'Done'] },
    { id: 'due', name: 'Due', type: 'date' },
    { id: 'num', name: 'ID', type: 'unique_id' },
  ] as never);
  return db;
}

describe('database templates (store)', () => {
  it('a template is not a row: not in the rows, the CSV rows, the sidebar or the ID numbering', () => {
    const s = new Store(openDb(tmp()));
    const db = tasks(s);
    const t = s.addRowTemplate(db.id, { title: 'Bug report' });
    s.save(t.id, { baseRev: s.row(t.id)!.head_rev, content: [para('Steps to reproduce')] as never, props: { st: 'Todo' } });
    s.create({ parentId: db.id, title: 'Real row' });
    expect(s.database(db.id).rows.map((r) => r.title)).toEqual(['Real row']);
    expect(s.dbInfo(db.id)!.rows.map((r) => r.title)).toEqual(['Real row']);
    expect(s.tree().map((x: any) => x.title)).not.toContain('Bug report');
    // The template took no ID number, so the first real row is 1.
    expect(s.database(db.id).rows[0].props.num).toBe(1);
    expect(s.templates().map((x) => x.title)).not.toContain('Bug report');
    // Asked for, it comes with the rows (so its values can be edited on its page).
    expect(s.database(db.id, t.id).rows.map((r) => r.title)).toEqual(['Real row', 'Bug report']);
  });

  it('a row from a template copies its words, values and icon; given values and title win', () => {
    const s = new Store(openDb(tmp()));
    const db = tasks(s);
    const t = s.addRowTemplate(db.id, { title: 'Bug report' });
    s.save(t.id, { baseRev: s.row(t.id)!.head_rev, content: [para('Steps to reproduce')] as never, props: { st: 'Todo', due: '2026-12-20' }, icon: '🐞' });
    const a = s.rowFromTemplate(t.id);
    expect([a.title, a.icon, a.props?.st, a.props?.due, textOf(a.content)]).toEqual(['Bug report', '🐞', 'Todo', '2026-12-20', 'Steps to reproduce']);
    const b = s.rowFromTemplate(t.id, { title: 'Login broken', props: { st: 'Done' } });
    expect([b.title, b.props?.st]).toEqual(['Login broken', 'Done']);
    // Rows get their own ID numbers; the template still has none.
    expect([a.props?.num, b.props?.num]).toEqual([1, 2]);
    expect(s.get(t.id).props?.num).toBeUndefined();
    // Editing the row leaves the template alone.
    s.save(a.id, { baseRev: s.row(a.id)!.head_rev, content: [para('changed')] as never });
    expect(textOf(s.get(t.id).content)).toBe('Steps to reproduce');
  });

  it('a template with a two-way relation links nothing until a row is made from it', () => {
    const s = new Store(openDb(tmp()));
    const people = s.create({ title: 'People', kind: 'database' });
    const ann = s.create({ parentId: people.id, title: 'Ann' });
    const db = s.create({ title: 'Jobs', kind: 'database' });
    s.setSchema(db.id, [{ id: 'title', name: 'Job', type: 'title' }, { id: 'who', name: 'Who', type: 'relation', relation: people.id, twoWay: true }] as never);
    const back = (s.get(people.id).schema ?? []).find((c: any) => c.type === 'relation')!.id;
    const t = s.addRowTemplate(db.id, { title: 'Job for Ann' });
    s.save(t.id, { baseRev: s.row(t.id)!.head_rev, props: { who: [ann.id] } });
    expect(s.get(ann.id).props?.[back] ?? []).toEqual([]);
    const row = s.rowFromTemplate(t.id);
    expect(s.get(ann.id).props?.[back]).toEqual([row.id]);
  });

  it('one default per database; a trashed default stops being used', () => {
    const s = new Store(openDb(tmp()));
    const db = tasks(s);
    const a = s.addRowTemplate(db.id, { title: 'A' });
    const b = s.addRowTemplate(db.id, { title: 'B' });
    s.setDefaultTemplate(db.id, a.id);
    s.setDefaultTemplate(db.id, b.id);
    expect(s.rowTemplates(db.id).map((x) => [x.title, x.isDefault])).toEqual([['A', false], ['B', true]]);
    expect(s.defaultTemplate(db.id)).toBe(b.id);
    s.trash(b.id);
    expect(s.defaultTemplate(db.id)).toBeNull();
    expect(s.rowTemplates(db.id).map((x) => x.title)).toEqual(['A']);
    const other = tasks(s);
    expect(() => s.setDefaultTemplate(other.id, a.id)).toThrow(/another database/);
  });

  it('duplicating a database copies its templates and default, but not the repeat', () => {
    const s = new Store(openDb(tmp()));
    const db = tasks(s);
    const t = s.addRowTemplate(db.id, { title: 'Standup' });
    s.setDefaultTemplate(db.id, t.id);
    s.setRepeat(t.id, { every: 'day', time: '09:00', tz: 'UTC' });
    const copy = s.duplicate(db.id);
    const list = s.rowTemplates(copy.id);
    expect(list.map((x) => [x.title, x.isDefault, x.repeat])).toEqual([['Standup', true, null]]);
    expect(s.database(copy.id).rows).toHaveLength(0);
  });

  it('the Markdown copy keeps templates in the database folder under _templates', () => {
    const s = new Store(openDb(tmp()));
    const db = tasks(s);
    const t = s.addRowTemplate(db.id, { title: 'Bug report' });
    const r = s.create({ parentId: db.id, title: 'Row' });
    const paths = layout(s);
    expect(paths.get(t.id)).toBe('Tasks/_templates/Bug report');
    expect(paths.get(r.id)).toBe('Tasks/Row');
  });

  it('a repeating template makes one row when due, with the day in its Date column, then waits for the next time', () => {
    let clock = Date.UTC(2026, 11, 21, 8, 0); // Mon 21 Dec 2026, 08:00 UTC
    const s = new Store(openDb(tmp()), () => clock);
    const db = tasks(s);
    const t = s.addRowTemplate(db.id, { title: 'Daily standup' });
    const next = s.setRepeat(t.id, { every: 'day', time: '09:00', tz: 'UTC', dateCol: 'due' });
    expect(next).toBe(Date.UTC(2026, 11, 21, 9, 0));
    expect(s.dueRepeats()).toEqual([]);
    clock = Date.UTC(2026, 11, 21, 9, 0, 30);
    expect(s.dueRepeats()).toEqual([t.id]);
    const made = s.runRepeat(t.id)!;
    expect(s.get(made).props?.due).toBe('2026-12-21');
    // Already claimed: a second call makes nothing.
    expect(s.runRepeat(t.id)).toBeNull();
    expect(s.dueRepeats()).toEqual([]);
    // Server off for three days: one row, not three, and the next time is in the future.
    clock = Date.UTC(2026, 11, 24, 12, 0);
    expect(s.dueRepeats()).toEqual([t.id]);
    s.runRepeat(t.id);
    expect(s.database(db.id).rows).toHaveLength(2);
    expect(s.rowTemplates(db.id)[0].nextAt).toBe(Date.UTC(2026, 11, 25, 9, 0));
    // Stop repeating.
    s.setRepeat(t.id, null);
    clock = Date.UTC(2027, 0, 5);
    expect(s.dueRepeats()).toEqual([]);
  });
});

describe('repeat times', () => {
  it('keeps the wall-clock time across a daylight-saving change', () => {
    const r: Repeat = { every: 'day', time: '09:00', tz: 'America/New_York' };
    // 9:00 in New York is 14:00 UTC in winter and 13:00 UTC in summer (DST began 8 Mar 2026).
    expect(nextRun(r, Date.UTC(2026, 2, 7, 15, 0))).toBe(Date.UTC(2026, 2, 8, 13, 0));
    expect(nextRun(r, Date.UTC(2026, 2, 6, 15, 0))).toBe(Date.UTC(2026, 2, 7, 14, 0));
    expect(zonedTime(2026, 12, 19, 9, 0, 'America/New_York')).toBe(Date.UTC(2026, 11, 19, 14, 0));
  });

  it('weekly picks the next chosen weekday; monthly uses the last day of a short month', () => {
    const wk: Repeat = { every: 'week', days: [1, 3], time: '08:30', tz: 'UTC' };
    expect(new Date(nextRun(wk, Date.UTC(2026, 11, 19, 12))).toISOString()).toBe('2026-12-21T08:30:00.000Z'); // Sat -> Mon
    expect(new Date(nextRun(wk, Date.UTC(2026, 11, 21, 9))).toISOString()).toBe('2026-12-23T08:30:00.000Z'); // Mon after 8:30 -> Wed
    const mo: Repeat = { every: 'month', monthDay: 31, time: '07:00', tz: 'UTC' };
    expect(new Date(nextRun(mo, Date.UTC(2027, 1, 1))).toISOString()).toBe('2027-02-28T07:00:00.000Z');
  });

  it('the day a row is made is the day in the chosen time zone', () => {
    // 02:00 UTC on 20 Dec is still 19 Dec in Los Angeles.
    expect(dayIn(Date.UTC(2026, 11, 20, 2, 0), 'America/Los_Angeles')).toBe('2026-12-19');
  });

  it('checks what the browser sends', () => {
    expect(checkRepeat({ every: 'week', days: [], time: '09:00', tz: 'UTC' })).toMatch(/day of the week/);
    expect(checkRepeat({ every: 'day', time: '9am', tz: 'UTC' })).toMatch(/time/);
    expect(checkRepeat({ every: 'day', time: '09:00', tz: 'Mars/Base' })).toMatch(/time zone/);
    expect(checkRepeat({ every: 'week', days: [5, 1, 1, 9], time: '09:00', tz: 'UTC' })).toEqual({ every: 'week', days: [1, 5], time: '09:00', tz: 'UTC' });
    expect(repeatText({ every: 'week', days: [1, 2, 3, 4, 5], time: '09:00', tz: 'UTC' })).toBe('Every weekday at 09:00');
  });
});

describe('database templates (HTTP)', () => {
  const call = async (app: any, method: string, url: string, body?: unknown) => {
    const res = await app.request(url, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, data: (await res.json().catch(() => null)) as any };
  };

  it('new rows use the default template unless they ask for another one or for a blank row', async () => {
    const made = createApp({ dataDir: tmp(), repeatEveryMs: 3_600_000 });
    try {
      const { app } = made;
      const db = (await call(app, 'POST', '/api/pages', { title: 'Deals', kind: 'database', starter: true })).data;
      const status = db.schema.find((c: any) => c.type === 'status').id;
      const t = (await call(app, 'POST', `/api/databases/${db.id}/templates`, { title: 'New deal' })).data;
      expect(t.template).toBe(1);
      await call(app, 'PATCH', `/api/pages/${t.id}`, { props: { [status]: 'In progress' } });
      await call(app, 'PUT', `/api/pages/${t.id}`, { baseRev: made.store.row(t.id)!.head_rev, content: [para('Checklist: rent roll, T12')], clientId: 'x' });
      const other = (await call(app, 'POST', `/api/databases/${db.id}/templates`, { title: 'Other' })).data;

      // No default yet: a plain new row is blank.
      const plain = (await call(app, 'POST', '/api/pages', { parentId: db.id, title: '' })).data;
      expect(plain.content).toEqual([]);

      const list = (await call(app, 'PUT', `/api/databases/${db.id}/templates/default`, { templateId: t.id })).data;
      expect(list.map((x: any) => [x.title, x.isDefault])).toEqual([['New deal', true], ['Other', false]]);

      // A board column's value wins over the template's.
      const row = (await call(app, 'POST', '/api/pages', { parentId: db.id, title: '', props: { [status]: 'Done' } })).data;
      expect([row.title, row.props[status], textOf(row.content)]).toEqual(['New deal', 'Done', 'Checklist: rent roll, T12']);
      const blank = (await call(app, 'POST', '/api/pages', { parentId: db.id, title: 'Blank', blank: true })).data;
      expect(blank.content).toEqual([]);
      const picked = (await call(app, 'POST', '/api/pages', { parentId: db.id, title: '', templateId: other.id })).data;
      expect(picked.title).toBe('Other');

      // A template from another database is refused.
      const db2 = (await call(app, 'POST', '/api/pages', { title: 'Other db', kind: 'database' })).data;
      expect((await call(app, 'POST', '/api/pages', { parentId: db2.id, templateId: t.id })).status).toBe(400);

      // Rows list leaves templates out; ?template= adds one for its own page.
      const rows = (await call(app, 'GET', `/api/databases/${db.id}`)).data.rows.map((r: any) => r.id);
      expect(rows).toEqual([plain.id, row.id, blank.id, picked.id]);
      expect((await call(app, 'GET', `/api/databases/${db.id}?template=${t.id}`)).data.rows.map((r: any) => r.id)).toContain(t.id);
    } finally {
      await made.close();
    }
  });

  it('repeat settings are checked, and the server makes the due row', async () => {
    const made = createApp({ dataDir: tmp(), repeatEveryMs: 3_600_000 });
    try {
      const { app, store } = made;
      const db = (await call(app, 'POST', '/api/pages', { title: 'Journal', kind: 'database', starter: true })).data;
      const status = db.schema.find((c: any) => c.type === 'status').id;
      const date = db.schema.find((c: any) => c.type === 'date').id;
      const t = (await call(app, 'POST', `/api/databases/${db.id}/templates`, { title: 'Today' })).data;
      expect((await call(app, 'PUT', `/api/databases/${db.id}/templates/${t.id}/repeat`, { repeat: { every: 'day', time: '25:00', tz: 'UTC' } })).status).toBe(400);
      expect((await call(app, 'PUT', `/api/databases/${db.id}/templates/${t.id}/repeat`, { repeat: { every: 'day', time: '09:00', tz: 'UTC', dateCol: status } })).status).toBe(400);
      const ok = await call(app, 'PUT', `/api/databases/${db.id}/templates/${t.id}/repeat`, { repeat: { every: 'day', time: '09:00', tz: 'UTC', dateCol: date } });
      expect(ok.status).toBe(200);
      expect(ok.data[0].repeat).toEqual({ every: 'day', time: '09:00', tz: 'UTC', dateCol: date });
      expect(ok.data[0].nextAt).toBeGreaterThan(Date.now());
      // Pretend the time came.
      store.db.prepare('UPDATE row_templates SET next_at = ? WHERE template_id = ?').run(Date.now() - 1000, t.id);
      await made.runRepeats();
      const rows = (await call(app, 'GET', `/api/databases/${db.id}`)).data.rows;
      expect(rows.map((r: any) => r.title)).toEqual(['Today']);
      expect(rows[0].props[date]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    } finally {
      await made.close();
    }
  });
});
