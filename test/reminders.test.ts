import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/server/db.js';
import { Store, remindAt } from '../src/server/store.js';
import { Comments } from '../src/server/comments.js';
import { Access } from '../src/server/access.js';
import { createApp } from '../src/server/app.js';
import { blocksToText } from '../src/server/text.js';
import { blocksToMarkdown } from '../src/server/convert.js';
import { parseWhen, whenText, whenPlain } from '../src/shared/when.js';
import { zonedTime } from '../src/shared/repeat.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-remind-'));
const chip = (p: Record<string, unknown>) => ({ type: 'datemention', props: { date: '2027-01-05', time: '', remind: false, at: 0, by: '', rid: '', ...p } });
const para = (...content: unknown[]) => ({ type: 'paragraph', content: content.map((c) => (typeof c === 'string' ? { type: 'text', text: c, styles: {} } : c)), children: [] });

// Wednesday 16 Dec 2026, 10:00 local time.
const NOW = new Date(2026, 11, 16, 10, 0);

describe('reading dates people type after @', () => {
  it('reads days, weekdays, dates and times', () => {
    expect(parseWhen('today', NOW)).toEqual({ date: '2026-12-16' });
    expect(parseWhen('tomorrow 9am', NOW)).toEqual({ date: '2026-12-17', time: '09:00' });
    expect(parseWhen('yesterday', NOW)).toEqual({ date: '2026-12-15' });
    expect(parseWhen('fri', NOW)).toEqual({ date: '2026-12-18' });
    expect(parseWhen('next fri', NOW)?.date).toBe('2026-12-25');
    expect(parseWhen('wed', NOW)?.date).toBe('2026-12-23');
    expect(parseWhen('this wed', NOW)?.date).toBe('2026-12-16');
    expect(parseWhen('dec 24 at 3pm', NOW)).toEqual({ date: '2026-12-24', time: '15:00' });
    expect(parseWhen('jan 5', NOW)?.date).toBe('2027-01-05'); // already past this year: next year
    expect(parseWhen('2027-03-01 14:30', NOW)).toEqual({ date: '2027-03-01', time: '14:30' });
    expect(parseWhen('12/24', NOW)?.date).toBe('2026-12-24');
    expect(parseWhen('in 3 days', NOW)?.date).toBe('2026-12-19');
    expect(parseWhen('in 2 hours', NOW)).toEqual({ date: '2026-12-16', time: '12:00' });
    expect(parseWhen('noon', NOW)).toEqual({ date: '2026-12-16', time: '12:00' });
    for (const bad of ['ana', 'feb 30', '13/45', 'project plan', '']) expect(parseWhen(bad, NOW)).toBeNull();
  });

  it('shows days the way people say them, and plain text for Markdown and search', () => {
    expect(whenText({ date: '2026-12-16' }, NOW)).toBe('Today');
    expect(whenText({ date: '2026-12-17', time: '09:00' }, NOW)).toBe('Tomorrow 9:00 AM');
    expect(whenText({ date: '2026-12-24' }, NOW)).toBe('Thu, Dec 24');
    expect(whenText({ date: '2027-01-05' }, NOW)).toBe('Tue, Jan 5, 2027');
    expect(whenPlain({ date: '2027-01-05', time: '09:00', remind: true })).toBe('⏰ 2027-01-05 09:00');
  });

  it('a date in a page reads as text in search and in the Markdown copy', async () => {
    const blocks = [para('Call the lender ', chip({ time: '09:00', remind: true, at: 1, rid: 'r1' }))];
    expect(blocksToText(blocks as never)).toBe('Call the lender ⏰ 2027-01-05 09:00');
    expect(await blocksToMarkdown(blocks as never)).toContain('Call the lender ⏰ 2027-01-05 09:00');
  });
});

describe('reminders in a page', () => {
  it('kept in step with the page: added, moved, removed; past ones never go off', () => {
    let t = Date.UTC(2026, 11, 16, 15);
    const s = new Store(openDb(tmp()), () => t);
    const at = t + 3600_000;
    const p = s.create({ title: 'Plan', content: [para('Call ', chip({ remind: true, at, rid: 'a', by: 'owner' }), ' and ', chip({}))] as never });
    expect(s.reminders(p.id)).toEqual([{ id: `${p.id}:a`, colId: null, users: ['owner'], at, label: 'Call ⏰ 2027-01-05 and 2027-01-05' }]);

    // Moved to a new time: goes off at the new time.
    const save = (content: unknown[]) => s.save(p.id, { baseRev: s.row(p.id)!.head_rev, content: content as never });
    save([para('Call ', chip({ remind: true, at: at + 60_000, rid: 'a', by: 'owner' }))]);
    expect(s.reminders(p.id).map((r) => r.at)).toEqual([at + 60_000]);

    // A reminder set for a time already gone never goes off.
    save([para('Old ', chip({ remind: true, at: t - 3600_000, rid: 'b' }))]);
    expect(s.reminders(p.id)).toEqual([]);
    expect(s.dueReminders(t + 10 * 3600_000)).toEqual([]);

    // Chip deleted: reminder gone.
    save([para('nothing')]);
    expect(s.db.prepare('SELECT COUNT(*) AS n FROM reminders').get()).toEqual({ n: 0 });

    // Restoring an old version brings it back.
    const first = s.history(p.id).at(-1) as { id: number };
    s.restoreRevision(p.id, first.id);
    expect(s.reminders(p.id).map((r) => r.id)).toEqual([`${p.id}:a`]);
  });

  it('goes to the inbox once when due, only to people who can open the page, never from the trash', () => {
    let t = Date.UTC(2026, 11, 16, 15);
    const s = new Store(openDb(tmp()), () => t);
    const comments = new Comments(s, new Access(s), () => t);
    const at = t + 60_000;
    const p = s.create({ title: 'Plan', content: [para('Send LOI ', chip({ remind: true, at, rid: 'a', by: 'owner' }))] as never });
    const gone = s.create({ title: 'Trashed', content: [para(chip({ remind: true, at, rid: 'z', by: 'owner' }))] as never });
    const stranger = s.create({ title: 'Theirs', content: [para(chip({ remind: true, at, rid: 'y', by: 'nobody' }))] as never });
    s.trash(gone.id);

    expect(comments.sendReminders(t)).toBe(0); // not due yet
    t = at;
    expect(comments.sendReminders(t)).toBe(1);
    expect(comments.sendReminders(t)).toBe(0); // never twice
    const inbox = comments.inbox('owner');
    expect(inbox.items.map((i: any) => [i.kind, i.pageId, i.snippet])).toEqual([['reminder', p.id, 'Send LOI ⏰ 2027-01-05']]);
    expect(Comments.what('reminder')).toBe('reminded you about');
    expect(stranger.id).toBeTruthy();
  });

  it('a database template keeps its chips but makes no reminder; rows made from it do', () => {
    const t = Date.UTC(2026, 11, 16, 15);
    const s = new Store(openDb(tmp()), () => t);
    const db = s.create({ title: 'Deals', kind: 'database' });
    s.setSchema(db.id, [{ id: 'title', name: 'Name', type: 'title' }] as never);
    const tpl = s.addRowTemplate(db.id, { title: 'Deal' });
    s.save(tpl.id, { baseRev: s.row(tpl.id)!.head_rev, content: [para('Follow up ', chip({ remind: true, at: t + 86400_000, rid: 'f', by: 'owner' }))] as never });
    expect(s.reminders(tpl.id)).toEqual([]);
    const row = s.rowFromTemplate(tpl.id, {});
    expect(s.reminders(row.id).length).toBe(1);
  });
});

describe('reminders on a date column', () => {
  const setup = (t: { v: number }) => {
    const s = new Store(openDb(tmp()), () => t.v);
    const db = s.create({ title: 'Closings', kind: 'database' });
    const cols = [
      { id: 'title', name: 'Name', type: 'title' },
      { id: 'due', name: 'Closing', type: 'date', remind: { before: 1440, tz: 'America/New_York' } },
      { id: 'who', name: 'Lead', type: 'person' },
    ];
    s.setSchema(db.id, cols as never);
    return { s, db, cols };
  };

  it('works out the time from the date, the time zone and how long before', () => {
    // 9:00 in New York on 5 Jan (EST, UTC-5) is 14:00 UTC; a day before.
    expect(remindAt('2027-01-05', { before: 1440, tz: 'America/New_York' })).toBe(Date.UTC(2027, 0, 4, 14));
    expect(remindAt('2027-07-05T15:30', { before: 60, tz: 'America/New_York' })).toBe(Date.UTC(2027, 6, 5, 18, 30));
    expect(remindAt('2027-01-05/2027-01-09', { before: 0, tz: 'UTC' })).toBe(Date.UTC(2027, 0, 5, 9));
    expect(remindAt(null, { before: 0, tz: 'UTC' })).toBeNull();
    expect(remindAt('soon', { before: 0, tz: 'UTC' })).toBeNull();
  });

  it('reminds the row’s people (else whoever made it), follows value and setting changes', () => {
    const t = { v: Date.UTC(2026, 11, 16, 15) };
    const { s, db, cols } = setup(t);
    const row = s.create({ parentId: db.id, title: '12 Main St', props: { due: '2027-01-05' }, createdBy: 'owner' });
    const want = zonedTime(2027, 1, 4, 9, 0, 'America/New_York');
    expect(s.reminders(row.id)).toEqual([{ id: `${row.id}:prop:due`, colId: 'due', users: ['owner'], at: want, label: 'Closing: 2027-01-05' }]);

    s.save(row.id, { baseRev: s.row(row.id)!.head_rev, props: { due: '2027-01-06T13:00', who: ['user:ana'] } });
    expect(s.reminders(row.id)).toEqual([{ id: `${row.id}:prop:due`, colId: 'due', users: ['ana'], at: zonedTime(2027, 1, 5, 13, 0, 'America/New_York'), label: 'Closing: 2027-01-06 13:00' }]);

    // Clearing the date removes it; turning the setting off removes every row's.
    s.save(row.id, { baseRev: s.row(row.id)!.head_rev, props: { due: null } });
    expect(s.reminders(row.id)).toEqual([]);
    s.save(row.id, { baseRev: s.row(row.id)!.head_rev, props: { due: '2027-01-05' } });
    expect(s.reminders(row.id).length).toBe(1);
    s.setSchema(db.id, cols.map((c) => (c.id === 'due' ? { ...c, remind: undefined } : c)) as never);
    expect(s.reminders(row.id)).toEqual([]);
    s.setSchema(db.id, cols as never);
    expect(s.reminders(row.id).length).toBe(1);
  });

  it('refuses a reminder on a non-date column, too far ahead, or with an unknown time zone', () => {
    const t = { v: Date.now() };
    const { s, db } = setup(t);
    const base = [{ id: 'title', name: 'Name', type: 'title' }];
    expect(() => s.setSchema(db.id, [...base, { id: 'x', name: 'X', type: 'text', remind: { before: 0, tz: 'UTC' } }] as never)).toThrow(/date column/);
    expect(() => s.setSchema(db.id, [...base, { id: 'x', name: 'X', type: 'date', remind: { before: 99999999, tz: 'UTC' } }] as never)).toThrow(/4 weeks/);
    expect(() => s.setSchema(db.id, [...base, { id: 'x', name: 'X', type: 'date', remind: { before: 0, tz: 'Mars/Base' } }] as never)).toThrow(/time zone/);
  });
});

describe('reminders (HTTP)', () => {
  it('the server sends due reminders to the inbox', async () => {
    const made = createApp({ dataDir: tmp(), repeatEveryMs: 3_600_000 });
    try {
      const { app, store } = made;
      const res = await app.request('/api/pages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Plan', content: [para('Order appraisal ', chip({ remind: true, at: Date.now() + 3600_000, rid: 'r', by: 'owner' }))] }),
      });
      const page = (await res.json()) as any;
      expect(store.reminders(page.id).length).toBe(1);
      store.db.prepare('UPDATE reminders SET at = ?').run(Date.now() - 1000);
      expect(made.runReminders()).toBe(1);
      const inbox = (await (await app.request('/api/inbox')).json()) as any;
      expect(inbox.items.map((i: any) => [i.kind, i.pageTitle])).toEqual([['reminder', 'Plan']]);
    } finally {
      await made.close();
    }
  });
});
