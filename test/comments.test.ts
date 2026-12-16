import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as Y from 'yjs';
import { createApp } from '../src/server/app.js';
import { openDb } from '../src/server/db.js';
import { Store } from '../src/server/store.js';
import { Comments, anchorPresent, bodyMentions } from '../src/server/comments.js';
import { mentionedPeople } from '../src/shared/mention.js';
import { layout, pageMarkdown } from '../src/server/render.js';
import { blocksToText } from '../src/server/text.js';
import { serverEditor } from '../src/server/editor.js';
import { Collab, FRAGMENT } from '../src/server/collab.js';
import { Publisher } from '../src/server/publish.js';
import { PublicPages } from '../src/server/publish-html.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-comments-'));
const para = (...content: unknown[]) => ({ id: `b${Math.random().toString(36).slice(2, 8)}`, type: 'paragraph', props: {}, content, children: [] });
const text = (t: string) => ({ type: 'text', text: t, styles: {} });
const person = (userId: string, name: string) => ({ type: 'person', props: { userId, name } });

type App = ReturnType<typeof createApp>;
const cookieOf = (res: Response) => /oyn_s=([^;]+)/.exec(res.headers.get('set-cookie') ?? '')![1];

/** A server with accounts on: the owner plus people who joined through invite links. */
async function team(names: string[]) {
  const made = createApp({ dataDir: tmp() });
  const { app } = made;
  const call = async (cookie: string | null, method: string, url: string, body?: unknown) => {
    const res = await app.request(url, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: `oyn_s=${cookie}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => null);
    return { status: res.status, data: data as any, res };
  };
  const setup = await call(null, 'POST', '/api/setup', { name: 'Olive Owner', email: 'olive@example.com', password: 'owner-password-1' });
  expect(setup.status).toBe(200);
  const owner = cookieOf(setup.res);
  const people: Record<string, { id: string; cookie: string }> = { owner: { id: 'owner', cookie: owner } };
  for (const n of names) {
    const inv = await call(owner, 'POST', '/api/workspaces/default/invites', { role: 'member' });
    expect(inv.status).toBe(201);
    const acc = await call(null, 'POST', `/api/invites/${inv.data.token}/accept`, { name: n, email: `${n.toLowerCase()}@example.com`, password: 'member-password-1' });
    expect(acc.status).toBe(200);
    const cookie = cookieOf(acc.res);
    const s = await call(cookie, 'GET', '/api/session');
    people[n] = { id: s.data.me.id, cookie };
  }
  return { made, call, people };
}

describe('comments: who can do what', () => {
  let t: Awaited<ReturnType<typeof team>>;
  let pageId: string;
  const as = (who: string) => t.people[who].cookie;
  beforeAll(async () => {
    t = await team(['Vera', 'Cody', 'Eddie', 'Nobody']);
    const page = await t.call(as('owner'), 'POST', '/api/pages', { title: 'Plan', content: [para(text('Ship the beta on Friday'))] });
    pageId = page.data.id;
    for (const [who, role] of [['Vera', 'view'], ['Cody', 'comment'], ['Eddie', 'edit']] as const) {
      const r = await t.call(as('owner'), 'PUT', `/api/pages/${pageId}/sharing`, { subject: `user:${t.people[who].id}`, role });
      expect(r.status).toBe(200);
    }
  });
  afterAll(() => t.made.close());

  it('a viewer can read comments but not post; a commenter can post and reply', async () => {
    expect((await t.call(as('Vera'), 'GET', `/api/pages/${pageId}/comments`)).status).toBe(200);
    expect((await t.call(as('Vera'), 'POST', `/api/pages/${pageId}/comments`, { body: 'hi' })).status).toBe(403);
    const made = await t.call(as('Cody'), 'POST', `/api/pages/${pageId}/comments`, { body: 'Friday is tight', blockId: 'x', quote: 'Friday' });
    expect(made.status).toBe(201);
    const reply = await t.call(as('Eddie'), 'POST', `/api/pages/${pageId}/comments/${made.data.threadId}/replies`, { body: 'Agreed' });
    expect(reply.status).toBe(201);
    expect((await t.call(as('Vera'), 'POST', `/api/pages/${pageId}/comments/${made.data.threadId}/replies`, { body: 'me too' })).status).toBe(403);
    const list = await t.call(as('Vera'), 'GET', `/api/pages/${pageId}/comments`);
    expect(list.data.role).toBe('view');
    const th = list.data.threads.find((x: any) => x.id === made.data.threadId);
    expect(th.comments.map((c: any) => c.body)).toEqual(['Friday is tight', 'Agreed']);
    expect(list.data.people[t.people.Cody.id].name).toBe('Cody');
  });

  it('someone without access to the page can’t read its comments', async () => {
    expect((await t.call(as('Nobody'), 'GET', `/api/pages/${pageId}/comments`)).status).toBe(404);
    expect((await t.call(as('Nobody'), 'POST', `/api/pages/${pageId}/comments`, { body: 'x' })).status).toBe(404);
  });

  it('only the author edits or deletes a comment; deleting is soft', async () => {
    const made = await t.call(as('Cody'), 'POST', `/api/pages/${pageId}/comments`, { body: 'first draft' });
    const url = `/api/pages/${pageId}/comments/${made.data.threadId}/${made.data.commentId}`;
    expect((await t.call(as('Eddie'), 'PATCH', url, { body: 'hijacked' })).status).toBe(403);
    expect((await t.call(as('owner'), 'DELETE', url)).status).toBe(403);
    expect((await t.call(as('Cody'), 'PATCH', url, { body: 'second draft' })).status).toBe(200);
    let th = (await t.call(as('Cody'), 'GET', `/api/pages/${pageId}/comments`)).data.threads.find((x: any) => x.id === made.data.threadId);
    expect(th.comments[0].body).toBe('second draft');
    expect(th.comments[0].editedAt).toBeTypeOf('number');
    const del = await t.call(as('Cody'), 'DELETE', url);
    expect(del.status).toBe(200);
    expect(del.data.threadGone).toBe(true);
    th = (await t.call(as('Cody'), 'GET', `/api/pages/${pageId}/comments`)).data.threads.find((x: any) => x.id === made.data.threadId);
    expect(th).toBeUndefined();
    // Still in the database, only marked deleted.
    const row: any = t.made.db.prepare('SELECT body, deleted_at FROM comments WHERE id = ?').get(made.data.commentId);
    expect(row.body).toBe('second draft');
    expect(row.deleted_at).toBeTypeOf('number');
    expect((await t.call(as('Cody'), 'PATCH', url, { body: 'again' })).status).toBe(404);
  });

  it('the thread’s author or an editor can resolve and reopen; other commenters can’t', async () => {
    const mine = await t.call(as('Cody'), 'POST', `/api/pages/${pageId}/comments`, { body: 'Cody’s thread' });
    const theirs = await t.call(as('Eddie'), 'POST', `/api/pages/${pageId}/comments`, { body: 'Eddie’s thread' });
    const res = (who: string, id: string, resolved: boolean) => t.call(as(who), 'POST', `/api/pages/${pageId}/comments/${id}/resolve`, { resolved });
    expect((await res('Cody', theirs.data.threadId, true)).status).toBe(403);
    expect((await res('Vera', mine.data.threadId, true)).status).toBe(403);
    expect((await res('Cody', mine.data.threadId, true)).status).toBe(200);
    expect((await res('Eddie', mine.data.threadId, false)).status).toBe(200);
    expect((await res('Eddie', theirs.data.threadId, true)).status).toBe(200);
    const list = (await t.call(as('Vera'), 'GET', `/api/pages/${pageId}/comments`)).data.threads;
    expect(list.find((x: any) => x.id === mine.data.threadId).resolvedAt).toBeNull();
    expect(list.find((x: any) => x.id === theirs.data.threadId).resolvedBy).toBe(t.people.Eddie.id);
  });

  it('rejects empty comments', async () => {
    expect((await t.call(as('Cody'), 'POST', `/api/pages/${pageId}/comments`, { body: '   ' })).status).toBe(400);
  });
});

describe('inbox', () => {
  let t: Awaited<ReturnType<typeof team>>;
  let pageId: string;
  const as = (who: string) => t.people[who].cookie;
  const inbox = async (who: string) => (await t.call(as(who), 'GET', '/api/inbox')).data;
  beforeAll(async () => {
    t = await team(['Ann', 'Ben', 'Stranger']);
    const page = await t.call(as('owner'), 'POST', '/api/pages', { title: 'Roadmap', content: [] });
    pageId = page.data.id;
    for (const who of ['Ann', 'Ben']) await t.call(as('owner'), 'PUT', `/api/pages/${pageId}/sharing`, { subject: `user:${t.people[who].id}`, role: 'edit' });
  });
  afterAll(() => t.made.close());

  it('an @-mention in a page tells that person once, even when the page is saved again', async () => {
    const ann = t.people.Ann.id;
    const content = [para(text('Ask '), person(ann, 'Ann'), text(' about pricing'))];
    let head = (await t.call(as('owner'), 'GET', `/api/pages/${pageId}`)).data.head_rev;
    let r = await t.call(as('owner'), 'PUT', `/api/pages/${pageId}`, { baseRev: head, content, clientId: 'laptop' });
    expect(r.status).toBe(200);
    let box = await inbox('Ann');
    expect(box.unread).toBe(1);
    expect(box.items[0]).toMatchObject({ kind: 'mention', pageId, pageTitle: 'Roadmap', snippet: 'Ask @Ann about pricing' });
    expect(box.items[0].actor.name).toBe('Olive Owner');
    // Saving again (more words, same mention) doesn't notify again, even after reading it.
    await t.call(as('Ann'), 'POST', '/api/inbox/read', { ids: [box.items[0].id] });
    r = await t.call(as('owner'), 'PUT', `/api/pages/${pageId}`, { baseRev: r.data.rev, content: [...content, para(text('More words'))], clientId: 'laptop' });
    expect(r.status).toBe(200);
    box = await inbox('Ann');
    expect(box.items).toHaveLength(1);
    expect(box.unread).toBe(0);
    // Mentioning yourself is not news.
    head = r.data.rev;
    r = await t.call(as('owner'), 'PUT', `/api/pages/${pageId}`, { baseRev: head, content: [...content, para(person('owner', 'Olive'))], clientId: 'laptop' });
    expect((await inbox('owner')).items).toHaveLength(0);
  });

  it('people who can’t open the page are not told', async () => {
    const stranger = t.people.Stranger.id;
    const head = (await t.call(as('owner'), 'GET', `/api/pages/${pageId}`)).data.head_rev;
    await t.call(as('owner'), 'PUT', `/api/pages/${pageId}`, { baseRev: head, content: [para(text('cc '), person(stranger, 'Stranger'))], clientId: 'laptop' });
    const c = await t.call(as('Ann'), 'POST', `/api/pages/${pageId}/comments`, { body: `What do you think <@${stranger}>?` });
    expect(c.status).toBe(201);
    expect((await inbox('Stranger')).items).toHaveLength(0);
  });

  it('a mention in a comment and a reply in your thread land in the inbox; opening the page reads them', async () => {
    const ben = t.people.Ben.id;
    const started = await t.call(as('Ann'), 'POST', `/api/pages/${pageId}/comments`, { body: `<@${ben}> can you check the numbers?`, blockId: 'b1', quote: 'numbers' });
    let box = await inbox('Ben');
    const m = box.items.find((i: any) => i.kind === 'comment_mention');
    expect(m).toMatchObject({ threadId: started.data.threadId, snippet: '@Ben can you check the numbers?' });
    expect(m.actor.name).toBe('Ann');
    // Ben replies: Ann (who started it) hears about it, Ben doesn't hear about himself.
    await t.call(as('Ben'), 'POST', `/api/pages/${pageId}/comments/${started.data.threadId}/replies`, { body: 'Done, they add up' });
    const annBox = await inbox('Ann');
    expect(annBox.items.find((i: any) => i.kind === 'reply')).toMatchObject({ snippet: 'Done, they add up', threadId: started.data.threadId });
    expect((await inbox('Ben')).items.filter((i: any) => i.kind === 'reply')).toHaveLength(0);
    // Owner replies: both Ann and Ben are part of the thread now.
    await t.call(as('owner'), 'POST', `/api/pages/${pageId}/comments/${started.data.threadId}/replies`, { body: 'Thanks both' });
    expect((await inbox('Ben')).items.filter((i: any) => i.kind === 'reply')).toHaveLength(1);
    expect((await inbox('Ann')).items.filter((i: any) => i.kind === 'reply')).toHaveLength(2);
    // Mark everything read.
    await t.call(as('Ben'), 'POST', '/api/inbox/read', { all: true });
    box = await inbox('Ben');
    expect(box.unread).toBe(0);
    // Losing access to the page hides its items.
    await t.call(as('owner'), 'PUT', `/api/pages/${pageId}/sharing`, { subject: `user:${ben}`, role: null });
    expect((await inbox('Ben')).items).toHaveLength(0);
  });

  it('editing a comment to add a mention tells only the newly mentioned person', async () => {
    const ann = t.people.Ann.id;
    const before = (await inbox('Ann')).items.length;
    const c = await t.call(as('owner'), 'POST', `/api/pages/${pageId}/comments`, { body: 'note to self' });
    await t.call(as('owner'), 'PATCH', `/api/pages/${pageId}/comments/${c.data.threadId}/${c.data.commentId}`, { body: `note for <@${ann}>` });
    await t.call(as('owner'), 'PATCH', `/api/pages/${pageId}/comments/${c.data.threadId}/${c.data.commentId}`, { body: `note for <@${ann}>, updated` });
    expect((await inbox('Ann')).items.length).toBe(before + 1);
  });
});

describe('comments without accounts (one owner)', () => {
  it('work as the owner, and survive edits; a thread on deleted text is marked as removed', async () => {
    const made = createApp({ dataDir: tmp() });
    const { app } = made;
    const j = (method: string, url: string, body?: unknown) =>
      app.request(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const b1 = para(text('Budget is 40k'));
    const b2 = para(text('Hire two people'));
    const page = await (await j('POST', '/api/pages', { title: 'Notes', content: [b1, b2] })).json();
    const t1 = await (await j('POST', `/api/pages/${page.id}/comments`, { body: 'Too low?', blockId: b1.id, quote: '40k' })).json();
    await j('POST', `/api/pages/${page.id}/comments`, { body: 'Who?', blockId: b2.id, quote: 'two people' });
    await j('POST', `/api/pages/${page.id}/comments`, { body: 'Looks good overall' });
    // Edit the page: rewrite block 1, delete block 2.
    const res = await j('PUT', `/api/pages/${page.id}`, { baseRev: page.head_rev, content: [{ ...b1, content: [text('Budget is 40k for Q1')] }], clientId: 'x' });
    expect(res.status).toBe(200);
    const list = await (await j('GET', `/api/pages/${page.id}/comments`)).json();
    expect(list.me).toBe('owner');
    expect(list.threads.map((x: any) => [x.quote, x.removed])).toEqual([['40k', false], ['two people', true], [null, false]]);
    expect(list.threads[0].id).toBe(t1.threadId);
    await made.close();
  });
});

describe('person mentions in pages', () => {
  it('Markdown and search show @Name, with the person’s current name', async () => {
    const store = new Store(openDb(tmp()));
    store.db.prepare("UPDATE users SET name = 'Olive Renamed' WHERE id = 'owner'").run();
    const p = store.create({ title: 'Mentions', content: [para(text('Thanks '), person('owner', 'Olive'), text('!'))] as never });
    const md = await pageMarkdown(store, p.id, layout(store), () => '');
    expect(md).toContain('Thanks @Olive Renamed!');
    expect(blocksToText(store.get(p.id).content)).toContain('Thanks @Olive!');
  });

  it('a published page shows @Name as plain text', async () => {
    const store = new Store(openDb(tmp()));
    const p = store.create({ title: 'Public', content: [para(text('Ask '), person('owner', 'Olive'))] as never });
    const slug = new Publisher(store).publish(p.id);
    const r = await new PublicPages(store).render(slug);
    expect(r.html).toContain('Ask @Olive');
    expect(r.html).not.toContain('data-person');
  });

  it('the server editor keeps person mentions through the live document', () => {
    const blocks = [para(text('Hi '), person('u1', 'Ann'))];
    const doc = serverEditor().blocksToYDoc(blocks as never, FRAGMENT) as Y.Doc;
    const back = serverEditor().yDocToBlocks(doc, FRAGMENT) as any[];
    expect(back[0].content[1]).toEqual({ type: 'person', props: { userId: 'u1', name: 'Ann' } });
    expect([...mentionedPeople(back)]).toEqual(['u1']);
  });

  it('helpers: mentions in comment bodies, and whether a quote is still there', () => {
    expect([...bodyMentions('hi <@abc-1> and <@owner>, not <@ bad>')]).toEqual(['abc-1', 'owner']);
    const blocks = [{ id: 'a', type: 'paragraph', content: [text('Hello '), person('u', 'Ann'), text(' there')], children: [{ id: 'c', type: 'paragraph', content: [text('child')], children: [] }] }];
    expect(anchorPresent(blocks, 'a', 'Hello @Ann')).toBe(true);
    expect(anchorPresent(blocks, 'c', 'child')).toBe(true);
    expect(anchorPresent(blocks, 'a', 'Goodbye')).toBe(false);
    expect(anchorPresent(blocks, 'zz', 'Hello')).toBe(false);
  });

  it('pageSaved tells a person once while unread, and never the person who wrote it', () => {
    const store = new Store(openDb(tmp()));
    const c = new Comments(store);
    const p = store.create({ title: 'X' });
    expect(c.pageSaved(p.id, null, [], [para(person('owner', 'Owner'))])).toEqual(['owner']);
    expect(c.pageSaved(p.id, null, [], [para(person('owner', 'Owner'))])).toEqual([]); // still unread
    expect(c.pageSaved(p.id, 'owner', [], [para(person('owner', 'Owner'))])).toEqual([]); // yourself
  });

  it('a live-editing save reports the content before and after, so new mentions are found', () => {
    const store = new Store(openDb(tmp()));
    const seen: [string, string | null, number, number][] = [];
    const collab = new Collab(store, () => true, 1500, () => 'full', (id, user, before, after) => seen.push([id, user, mentionedPeople(before).size, mentionedPeople(after).size]));
    const p = store.create({ title: 'Live', content: [para(text('one'))] as never });
    collab.gen(p.id);
    const row: any = store.db.prepare('SELECT state FROM ydocs WHERE page_id = ?').get(p.id);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, new Uint8Array(row.state));
    doc.transact(() => serverEditor().blocksToYXmlFragment([para(text('one '), person('owner', 'Owner'))] as never, doc.getXmlFragment(FRAGMENT)));
    collab.persist(p.id, doc, 'x');
    collab.persist(p.id, doc, 'x'); // nothing changed: no second report
    expect(seen).toEqual([[p.id, null, 0, 1]]);
  });
});
