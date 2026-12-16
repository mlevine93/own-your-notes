// Reactions, comments on database properties, following pages and email notices, through the HTTP API.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp, type AppOptions } from '../src/server/app.js';
import { fakeSmtp } from './fake-smtp.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-notices-'));
const cookieOf = (res: Response) => /oyn_s=([^;]+)/.exec(res.headers.get('set-cookie') ?? '')?.[1] ?? '';
const para = (t: string, id: string) => ({ id, type: 'paragraph', props: {}, content: [{ type: 'text', text: t, styles: {} }], children: [] });

/** Owner turns on accounts; the named people join as members. */
async function team(names: string[], opts: Partial<AppOptions> = {}) {
  const made = createApp({ ...opts, dataDir: tmp() });
  const call = async (cookie: string | null, method: string, url: string, body?: unknown) => {
    const res = await made.app.request(url, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: `oyn_s=${cookie}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => null);
    return { status: res.status, data: data as any };
  };
  const setup = await made.app.request('/api/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Olive Owner', email: 'olive@example.com', password: 'owner-password-1' }) });
  const people: Record<string, { id: string; cookie: string }> = { owner: { id: '', cookie: cookieOf(setup) } };
  people.owner.id = (await call(people.owner.cookie, 'GET', '/api/session')).data.me.id;
  for (const n of names) {
    const inv = await call(people.owner.cookie, 'POST', '/api/workspaces/default/invites', { role: 'member' });
    const res = await made.app.request(`/api/invites/${inv.data.token}/accept`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: n, email: `${n.toLowerCase()}@example.com`, password: 'member-password-1' }) });
    const cookie = cookieOf(res);
    people[n] = { id: (await call(cookie, 'GET', '/api/session')).data.me.id, cookie };
  }
  /** Save new page content as someone (the way older clients and the API do). */
  const save = async (who: string, id: string, content: unknown[]) => {
    const p = await call(people[who].cookie, 'GET', `/api/pages/${id}`);
    return call(people[who].cookie, 'PUT', `/api/pages/${id}`, { baseRev: p.data.head_rev, content, clientId: `dev-${who}` });
  };
  const inbox = async (who: string) => (await call(people[who].cookie, 'GET', '/api/inbox')).data.items as any[];
  return { made, call, people, save, inbox };
}

describe('emoji reactions on comments', () => {
  it('people react, see who reacted, and take theirs back; only real emoji; viewers can’t react', async () => {
    const t = await team(['Ana', 'Ben']);
    const page = (await t.call(t.people.Ana.cookie, 'POST', '/api/pages', { title: 'Plan', section: 'workspace' })).data;
    const th = (await t.call(t.people.Ana.cookie, 'POST', `/api/pages/${page.id}/comments`, { body: 'Ship Friday?' })).data;
    const url = `/api/pages/${page.id}/comments/${th.threadId}/${th.commentId}/reactions`;
    expect((await t.call(t.people.Ben.cookie, 'PUT', url, { emoji: '👍', on: true })).status).toBe(200);
    expect((await t.call(t.people.Ana.cookie, 'PUT', url, { emoji: '👍', on: true })).status).toBe(200);
    expect((await t.call(t.people.Ana.cookie, 'PUT', url, { emoji: '🎉', on: true })).status).toBe(200);
    // Same reaction twice counts once.
    await t.call(t.people.Ana.cookie, 'PUT', url, { emoji: '🎉', on: true });
    let list = (await t.call(t.people.Ana.cookie, 'GET', `/api/pages/${page.id}/comments`)).data;
    expect(list.threads[0].comments[0].reactions).toEqual([
      { emoji: '👍', users: [t.people.Ben.id, t.people.Ana.id] },
      { emoji: '🎉', users: [t.people.Ana.id] },
    ]);
    expect(list.people[t.people.Ben.id].name).toBe('Ben');
    await t.call(t.people.Ana.cookie, 'PUT', url, { emoji: '🎉', on: false });
    list = (await t.call(t.people.Ana.cookie, 'GET', `/api/pages/${page.id}/comments`)).data;
    expect(list.threads[0].comments[0].reactions.map((r: any) => r.emoji)).toEqual(['👍']);
    for (const bad of ['hello', '', '<b>', '👍'.repeat(20), 42]) expect((await t.call(t.people.Ana.cookie, 'PUT', url, { emoji: bad, on: true })).status).toBe(400);
    // Someone with view access can read reactions but not add one.
    await t.call(t.people.Ana.cookie, 'PUT', `/api/pages/${page.id}/sharing`, { subject: 'workspace', role: 'view' });
    expect((await t.call(t.people.Ben.cookie, 'PUT', url, { emoji: '👀', on: true })).status).toBe(403);
    // A reaction never puts anything in the inbox.
    expect((await t.inbox('Ana')).filter((i) => i.kind !== 'edit')).toEqual([]);
  });
});

describe('comments on a database row’s properties', () => {
  it('a thread on one property is listed with the row, counted in the table, and marked when the property is removed', async () => {
    const t = await team(['Ana']);
    const db = (await t.call(t.people.owner.cookie, 'POST', '/api/pages', { title: 'Deals', kind: 'database', section: 'workspace' })).data;
    const schema = [{ id: 'title', name: 'Name', type: 'title' }, { id: 'stage', name: 'Stage', type: 'select', options: ['LOI', 'Closed'] }];
    await t.call(t.people.owner.cookie, 'PUT', `/api/databases/${db.id}/schema`, { schema });
    const row = (await t.call(t.people.owner.cookie, 'POST', '/api/pages', { parentId: db.id, title: 'Austin', props: { stage: 'LOI' } })).data;
    const r = await t.call(t.people.Ana.cookie, 'POST', `/api/pages/${row.id}/comments`, { body: 'Is LOI right?', blockId: 'prop:stage', quote: 'Stage' });
    expect(r.status).toBe(201);
    await t.call(t.people.Ana.cookie, 'POST', `/api/pages/${row.id}/comments`, { body: 'Whole row note' });
    // A property that isn't on this row's database is refused.
    expect((await t.call(t.people.Ana.cookie, 'POST', `/api/pages/${row.id}/comments`, { body: 'x', blockId: 'prop:nope', quote: 'Nope' })).status).toBe(400);
    const list = (await t.call(t.people.Ana.cookie, 'GET', `/api/pages/${row.id}/comments`)).data;
    expect(list.threads.find((x: any) => x.blockId === 'prop:stage')).toMatchObject({ quote: 'Stage', removed: false });
    const d = (await t.call(t.people.Ana.cookie, 'GET', `/api/databases/${db.id}`)).data;
    expect(d.comments).toEqual({ [row.id]: { stage: { n: 1, first: r.data.threadId }, '': { n: 1, first: expect.any(String) } } });
    // Resolved threads aren't counted.
    await t.call(t.people.Ana.cookie, 'POST', `/api/pages/${row.id}/comments/${r.data.threadId}/resolve`, { resolved: true });
    expect((await t.call(t.people.Ana.cookie, 'GET', `/api/databases/${db.id}`)).data.comments[row.id].stage).toBeUndefined();
    await t.call(t.people.Ana.cookie, 'POST', `/api/pages/${row.id}/comments/${r.data.threadId}/resolve`, { resolved: false });
    // The property is deleted: the thread stays, marked as on something removed.
    await t.call(t.people.owner.cookie, 'PUT', `/api/databases/${db.id}/schema`, { schema: [schema[0]] });
    const after = (await t.call(t.people.Ana.cookie, 'GET', `/api/pages/${row.id}/comments`)).data;
    expect(after.threads.find((x: any) => x.blockId === 'prop:stage').removed).toBe(true);
  });
});

describe('following pages', () => {
  it('the maker and commenters follow a page; edits by others reach their inbox once until read', async () => {
    const t = await team(['Ana', 'Ben', 'Cy']);
    const page = (await t.call(t.people.Ana.cookie, 'POST', '/api/pages', { title: 'Budget', section: 'workspace' })).data;
    expect((await t.call(t.people.Ana.cookie, 'GET', `/api/pages/${page.id}/follow`)).data.following).toBe(true);
    expect((await t.call(t.people.Ben.cookie, 'GET', `/api/pages/${page.id}/follow`)).data.following).toBe(false);
    await t.call(t.people.Ben.cookie, 'POST', `/api/pages/${page.id}/comments`, { body: 'Looks good' });
    expect((await t.call(t.people.Ben.cookie, 'GET', `/api/pages/${page.id}/follow`)).data.following).toBe(true);

    // Cy edits: Ana (maker) and Ben (commenter) are told; Cy isn't told about her own edit.
    expect((await t.save('Cy', page.id, [para('Rent up 4%', 'b1')])).status).toBe(200);
    const ana = (await t.inbox('Ana')).filter((i) => i.kind === 'edit');
    expect(ana).toHaveLength(1);
    expect(ana[0]).toMatchObject({ pageId: page.id, actor: { name: 'Cy' }, snippet: 'Rent up 4%' });
    expect((await t.inbox('Ben')).filter((i) => i.kind === 'edit')).toHaveLength(1);
    expect((await t.inbox('Cy')).filter((i) => i.kind === 'edit')).toHaveLength(0);
    // More edits while it's unread update the same notice instead of adding more.
    await t.save('Cy', page.id, [para('Rent up 4%', 'b1'), para('Taxes flat', 'b2')]);
    const again = (await t.inbox('Ana')).filter((i) => i.kind === 'edit');
    expect(again).toHaveLength(1);
    expect(again[0].snippet).toBe('Taxes flat');
    // After reading it, the same person's next edits stay quiet for a while.
    await t.call(t.people.Ana.cookie, 'POST', '/api/inbox/read', { ids: [again[0].id] });
    await t.save('Cy', page.id, [para('Rent up 5%', 'b1'), para('Taxes flat', 'b2')]);
    expect((await t.inbox('Ana')).filter((i) => i.kind === 'edit' && !i.readAt)).toHaveLength(0);
    // ...but a different person's edit is news.
    await t.save('owner', page.id, [para('Rent up 5%', 'b1'), para('Taxes up', 'b2')]);
    expect((await t.inbox('Ana')).filter((i) => i.kind === 'edit' && !i.readAt)[0]).toMatchObject({ actor: { name: 'Olive Owner' } });

    // Ben stops following: no more notices, and commenting again doesn't follow it again.
    expect((await t.call(t.people.Ben.cookie, 'PUT', `/api/pages/${page.id}/follow`, { on: false })).data.following).toBe(false);
    await t.call(t.people.Ben.cookie, 'POST', '/api/inbox/read', { all: true });
    await t.call(t.people.Ben.cookie, 'POST', `/api/pages/${page.id}/comments`, { body: 'One more thing' });
    expect((await t.call(t.people.Ben.cookie, 'GET', `/api/pages/${page.id}/follow`)).data.following).toBe(false);
    await t.save('Cy', page.id, [para('Rent up 6%', 'b1')]);
    expect((await t.inbox('Ben')).filter((i) => i.kind === 'edit' && !i.readAt)).toHaveLength(0);
  });

  it('followers who lost access hear nothing; a viewer can follow', async () => {
    const t = await team(['Ana', 'Ben']);
    const page = (await t.call(t.people.Ana.cookie, 'POST', '/api/pages', { title: 'Secret', section: 'private' })).data;
    await t.call(t.people.Ana.cookie, 'PUT', `/api/pages/${page.id}/sharing`, { subject: `user:${t.people.Ben.id}`, role: 'view' });
    expect((await t.call(t.people.Ben.cookie, 'PUT', `/api/pages/${page.id}/follow`, { on: true })).status).toBe(200);
    await t.save('Ana', page.id, [para('v1', 'a')]);
    expect((await t.inbox('Ben')).filter((i) => i.kind === 'edit')).toHaveLength(1);
    await t.call(t.people.Ben.cookie, 'POST', '/api/inbox/read', { all: true });
    await t.call(t.people.Ana.cookie, 'PUT', `/api/pages/${page.id}/sharing`, { subject: `user:${t.people.Ben.id}`, role: null });
    await t.save('owner', page.id, [para('v2', 'a')]).catch(() => undefined);
    // Ben can't see the page any more, so nothing new and the old item is hidden.
    expect(await t.inbox('Ben')).toEqual([]);
  });
});

describe('email notices', () => {
  it('with email set up, each new inbox item is emailed (with a link), unless the person turned it off', async () => {
    const mails: string[] = [];
    const smtp = await fakeSmtp(mails);
    try {
      const t = await team(['Ana'], { smtpUrl: `smtp://127.0.0.1:${smtp.port}/?ignoreTLS=true`, publicUrl: 'https://notes.example.com/' });
      const s = (await t.call(t.people.Ana.cookie, 'GET', '/api/session')).data;
      expect(s.mailNotices).toBe(true);
      expect(s.me.emailNotify).toBe(true);
      const page = (await t.call(t.people.owner.cookie, 'POST', '/api/pages', { title: 'Q3 plan', section: 'workspace' })).data;
      await t.call(t.people.owner.cookie, 'POST', `/api/pages/${page.id}/comments`, { body: `Can you check this <@${t.people.Ana.id}>?` });
      const wait = async (n: number) => {
        for (let i = 0; i < 100 && mails.length < n; i++) await new Promise((r) => setTimeout(r, 20));
      };
      await wait(1);
      expect(mails).toHaveLength(1);
      const m = mails[0].replace(/=\r\n/g, '');
      expect(m).toMatch(/^To: ana@example\.com/m);
      expect(m).toContain(`https://notes.example.com/p/${page.id}`);
      expect(m).toContain('Olive Owner mentioned you in a comment on');
      // Turned off: no more emails, the inbox still gets it.
      expect((await t.call(t.people.Ana.cookie, 'PATCH', '/api/account', { emailNotify: false })).status).toBe(200);
      expect((await t.call(t.people.Ana.cookie, 'GET', '/api/session')).data.me.emailNotify).toBe(false);
      await t.call(t.people.owner.cookie, 'POST', `/api/pages/${page.id}/comments`, { body: `And this <@${t.people.Ana.id}>` });
      await new Promise((r) => setTimeout(r, 300));
      expect(mails).toHaveLength(1);
      expect((await t.inbox('Ana')).filter((i) => i.kind === 'comment_mention')).toHaveLength(2);
    } finally {
      smtp.close();
    }
  });

  it('without email set up nothing is sent and the setting isn’t offered', async () => {
    const t = await team(['Ana']);
    const s = (await t.call(t.people.Ana.cookie, 'GET', '/api/session')).data;
    expect(s.mailNotices).toBe(false);
  });
});
