// Teamspaces, link sharing and asking for access, checked through the HTTP API.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server/app.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-teams-'));
const cookieOf = (res: Response) => /oyn_s=([^;]+)/.exec(res.headers.get('set-cookie') ?? '')?.[1] ?? '';

/** Owner turns on accounts, then the named people join the default workspace as members. */
async function team(names: string[]) {
  const made = createApp({ dataDir: tmp() });
  const call = async (cookie: string | null, method: string, url: string, body?: unknown) => {
    const res = await made.app.request(url, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: `oyn_s=${cookie}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => null);
    return { status: res.status, data: data as any, res };
  };
  const setup = await call(null, 'POST', '/api/setup', { name: 'Olive Owner', email: 'olive@example.com', password: 'owner-password-1' });
  expect(setup.status).toBe(200);
  const people: Record<string, { id: string; cookie: string }> = { owner: { id: '', cookie: cookieOf(setup.res) } };
  people.owner.id = (await call(people.owner.cookie, 'GET', '/api/session')).data.me.id;
  for (const n of names) {
    const inv = await call(people.owner.cookie, 'POST', '/api/workspaces/default/invites', { role: 'member' });
    const acc = await call(null, 'POST', `/api/invites/${inv.data.token}/accept`, { name: n, email: `${n.toLowerCase()}@example.com`, password: 'member-password-1' });
    expect(acc.status).toBe(200);
    const cookie = cookieOf(acc.res);
    people[n] = { id: (await call(cookie, 'GET', '/api/session')).data.me.id, cookie };
  }
  const tree = async (who: string) => (await call(people[who].cookie, 'GET', '/api/tree')).data as { id: string; section?: string }[];
  return { made, call, people, tree };
}

describe('teamspaces', () => {
  it('pages made in a teamspace are shared with its members only, in their own sidebar section', async () => {
    const { call, people, tree } = await team(['Ana', 'Ben']);
    const made = await call(people.Ana.cookie, 'POST', '/api/teamspaces', { name: 'Acquisitions' });
    expect(made.status).toBe(201);
    expect(made.data).toMatchObject({ name: 'Acquisitions', closed: false, members: 1, myRole: 'owner', canManage: true });
    const tid = made.data.id as string;

    // Only members can add pages to it.
    expect((await call(people.Ben.cookie, 'POST', '/api/pages', { title: 'x', section: `team:${tid}` })).status).toBe(403);
    const page = await call(people.Ana.cookie, 'POST', '/api/pages', { title: 'Deal memo', section: `team:${tid}` });
    expect(page.status).toBe(201);
    expect((await tree('Ana')).find((t) => t.id === page.data.id)?.section).toBe(`team:${tid}`);
    expect((await tree('Ben')).some((t) => t.id === page.data.id)).toBe(false);
    expect((await call(people.Ben.cookie, 'GET', `/api/pages/${page.data.id}`)).status).toBe(404);

    // Ben joins the open teamspace: now he can edit it and sees it in the teamspace's section.
    expect((await call(people.Ben.cookie, 'POST', `/api/teamspaces/${tid}/join`)).status).toBe(200);
    expect((await tree('Ben')).find((t) => t.id === page.data.id)?.section).toBe(`team:${tid}`);
    expect((await call(people.Ben.cookie, 'GET', `/api/pages/${page.data.id}`)).data.role).toBe('edit');
    // Workspace admins (the owner here) can open it and see it under the teamspace too, without joining.
    expect((await tree('owner')).find((t) => t.id === page.data.id)?.section).toBe(`team:${tid}`);

    // Ben leaves: the page goes away for him again.
    expect((await call(people.Ben.cookie, 'PUT', `/api/teamspaces/${tid}/members/${people.Ben.id}`, { role: null })).status).toBe(200);
    expect((await call(people.Ben.cookie, 'GET', `/api/pages/${page.data.id}`)).status).toBe(404);
  });

  it('closed teamspaces are hidden from non-members and only owners or admins add people', async () => {
    const { call, people } = await team(['Ana', 'Ben', 'Cy']);
    const t = (await call(people.Ana.cookie, 'POST', '/api/teamspaces', { name: 'Board', closed: true })).data;
    expect((await call(people.Ben.cookie, 'GET', '/api/teamspaces')).data.some((x: any) => x.id === t.id)).toBe(false);
    expect((await call(people.Ben.cookie, 'POST', `/api/teamspaces/${t.id}/join`)).status).toBe(404);
    // The workspace owner sees it and can join.
    expect((await call(people.owner.cookie, 'GET', '/api/teamspaces')).data.find((x: any) => x.id === t.id)?.canManage).toBe(true);
    // Ana (team owner) adds Ben; Ben (a plain member) can't add Cy.
    expect((await call(people.Ana.cookie, 'PUT', `/api/teamspaces/${t.id}/members/${people.Ben.id}`, { role: 'member' })).status).toBe(200);
    expect((await call(people.Ben.cookie, 'PUT', `/api/teamspaces/${t.id}/members/${people.Cy.id}`, { role: 'member' })).status).toBe(403);
    // The last owner can't step down while others are in it.
    const down = await call(people.Ana.cookie, 'PUT', `/api/teamspaces/${t.id}/members/${people.Ana.id}`, { role: 'member' });
    expect(down.status).toBe(400);
    expect(down.data.error).toMatch(/needs an owner/);
    // Rename and open it up.
    expect((await call(people.Ben.cookie, 'PATCH', `/api/teamspaces/${t.id}`, { name: 'Nope' })).status).toBe(403);
    const opened = await call(people.Ana.cookie, 'PATCH', `/api/teamspaces/${t.id}`, { name: 'Board room', closed: false });
    expect(opened.data).toMatchObject({ name: 'Board room', closed: false, members: 2 });
    expect((await call(people.Cy.cookie, 'POST', `/api/teamspaces/${t.id}/join`)).status).toBe(200);
  });

  it('guests can’t be in teamspaces, and demoting a member to guest takes them out', async () => {
    const { call, people } = await team(['Ana', 'Ben']);
    const t = (await call(people.Ana.cookie, 'POST', '/api/teamspaces', { name: 'Ops' })).data;
    const page = (await call(people.Ana.cookie, 'POST', '/api/pages', { title: 'Runbook', section: `team:${t.id}` })).data;
    await call(people.Ben.cookie, 'POST', `/api/teamspaces/${t.id}/join`);
    expect((await call(people.Ben.cookie, 'GET', `/api/pages/${page.id}`)).status).toBe(200);
    expect((await call(people.owner.cookie, 'PATCH', `/api/workspaces/default/members/${people.Ben.id}`, { role: 'guest' })).status).toBe(200);
    expect((await call(people.Ben.cookie, 'GET', `/api/pages/${page.id}`)).status).toBe(404);
    expect((await call(people.Ben.cookie, 'GET', '/api/teamspaces')).data).toEqual([]);
    expect((await call(people.Ben.cookie, 'POST', `/api/teamspaces/${t.id}/join`)).status).toBe(404);
    expect((await call(people.Ana.cookie, 'GET', `/api/teamspaces/${t.id}/members`)).data.map((m: any) => m.id)).toEqual([people.Ana.id]);
    expect((await call(people.Ben.cookie, 'POST', '/api/teamspaces', { name: 'Mine' })).status).toBe(403);
  });

  it('any page can be shared with a teamspace from the Share menu', async () => {
    const { call, people } = await team(['Ana', 'Ben']);
    const t = (await call(people.Ana.cookie, 'POST', '/api/teamspaces', { name: 'Design' })).data;
    await call(people.Ben.cookie, 'POST', `/api/teamspaces/${t.id}/join`);
    const page = (await call(people.Ana.cookie, 'POST', '/api/pages', { title: 'Private draft', section: 'private' })).data;
    const child = (await call(people.Ana.cookie, 'POST', '/api/pages', { title: 'Inside', parentId: page.id })).data;
    expect((await call(people.Ben.cookie, 'GET', `/api/pages/${child.id}`)).status).toBe(404);
    const s = await call(people.Ana.cookie, 'PUT', `/api/pages/${page.id}/sharing`, { subject: `team:${t.id}`, role: 'comment' });
    expect(s.data.teams).toEqual([{ team: { id: t.id, name: 'Design', icon: null }, role: 'comment' }]);
    expect((await call(people.Ben.cookie, 'GET', `/api/pages/${child.id}`)).data.role).toBe('comment');
    const inner = await call(people.Ana.cookie, 'GET', `/api/pages/${child.id}/sharing`);
    expect(inner.data.teamsInherited[0]).toMatchObject({ team: { name: 'Design' }, role: 'comment', from: { id: page.id } });
    expect((await call(people.Ana.cookie, 'PUT', `/api/pages/${page.id}/sharing`, { subject: 'team:nope', role: 'view' })).status).toBe(400);
  });
});

describe('share links', () => {
  it('"anyone in the workspace with the link" opens the page but doesn’t list it in their sidebar', async () => {
    const { call, people, tree } = await team(['Ana', 'Ben']);
    const page = (await call(people.Ana.cookie, 'POST', '/api/pages', { title: 'Offsite plan', section: 'private' })).data;
    expect((await call(people.Ben.cookie, 'GET', `/api/pages/${page.id}`)).status).toBe(404);
    const s = await call(people.Ana.cookie, 'PUT', `/api/pages/${page.id}/sharing`, { subject: 'wslink', role: 'view' });
    expect(s.data.link).toEqual({ subject: 'wslink', role: 'view' });
    const got = await call(people.Ben.cookie, 'GET', `/api/pages/${page.id}`);
    expect(got.status).toBe(200);
    expect(got.data.role).toBe('view');
    expect((await tree('Ben')).some((t) => t.id === page.id)).toBe(false);
    // View only: Ben can't change it.
    expect((await call(people.Ben.cookie, 'PATCH', `/api/pages/${page.id}`, { title: 'Hacked' })).status).toBe(403);
    // A link never gives full access.
    expect((await call(people.Ana.cookie, 'PUT', `/api/pages/${page.id}/sharing`, { subject: 'wslink', role: 'full' })).status).toBe(400);
    // Turning the link off closes it again.
    await call(people.Ana.cookie, 'PUT', `/api/pages/${page.id}/sharing`, { subject: 'wslink', role: null });
    expect((await call(people.Ben.cookie, 'GET', `/api/pages/${page.id}`)).status).toBe(404);
  });

  it('"anyone on this server with the link" also works for people outside the workspace; only one link setting per page', async () => {
    const { call, people } = await team(['Ana']);
    // Zed has an account but is only in his own workspace.
    const inv = await call(people.owner.cookie, 'POST', '/api/workspaces/default/invites', { role: 'member' });
    const acc = await call(null, 'POST', `/api/invites/${inv.data.token}/accept`, { name: 'Zed', email: 'zed@example.com', password: 'member-password-1' });
    const zed = cookieOf(acc.res);
    const zedId = (await call(zed, 'GET', '/api/session')).data.me.id;
    await call(people.owner.cookie, 'DELETE', `/api/workspaces/default/members/${zedId}`);
    const page = (await call(people.Ana.cookie, 'POST', '/api/pages', { title: 'Public-ish', section: 'private' })).data;
    await call(people.Ana.cookie, 'PUT', `/api/pages/${page.id}/sharing`, { subject: 'wslink', role: 'edit' });
    expect((await call(zed, 'GET', `/api/pages/${page.id}`)).status).toBe(404);
    const s = await call(people.Ana.cookie, 'PUT', `/api/pages/${page.id}/sharing`, { subject: 'anylink', role: 'comment' });
    expect(s.data.link).toEqual({ subject: 'anylink', role: 'comment' });
    expect((await call(zed, 'GET', `/api/pages/${page.id}`)).data.role).toBe('comment');
    // Not signed in: still nothing.
    expect((await call(null, 'GET', `/api/pages/${page.id}`)).status).toBe(401);
    // Zed can't ask for more: he isn't in the workspace, so he doesn't learn who runs it.
    expect((await call(zed, 'GET', `/api/access/${page.id}`)).status).toBe(404);
  });

  it('guests can’t turn on link sharing or share with a teamspace', async () => {
    const { call, people } = await team(['Ana']);
    const page = (await call(people.owner.cookie, 'POST', '/api/pages', { title: 'Shared with guest', section: 'private' })).data;
    await call(people.owner.cookie, 'PUT', `/api/pages/${page.id}/sharing`, { subject: `user:${people.Ana.id}`, role: 'full' });
    await call(people.owner.cookie, 'PATCH', `/api/workspaces/default/members/${people.Ana.id}`, { role: 'guest' });
    const s = await call(people.Ana.cookie, 'GET', `/api/pages/${page.id}/sharing`);
    expect(s.data.canShareWide).toBe(false);
    expect((await call(people.Ana.cookie, 'PUT', `/api/pages/${page.id}/sharing`, { subject: 'anylink', role: 'view' })).status).toBe(403);
  });
});

describe('asking for access', () => {
  it('a member asks, the page’s managers get an inbox item, and approving gives the access asked for', async () => {
    const { call, people } = await team(['Ana', 'Ben']);
    const page = (await call(people.Ana.cookie, 'POST', '/api/pages', { title: 'Comp plan', section: 'private' })).data;
    const info = await call(people.Ben.cookie, 'GET', `/api/access/${page.id}`);
    expect(info.data).toEqual({ role: null, workspaceId: 'default', pending: null });
    // Not a page that exists: 404, same as a page in another workspace.
    expect((await call(people.Ben.cookie, 'GET', '/api/access/nope')).status).toBe(404);

    expect((await call(people.Ben.cookie, 'POST', `/api/access/${page.id}`, { role: 'edit', message: 'Need to update Q3 numbers' })).status).toBe(201);
    expect((await call(people.Ben.cookie, 'GET', `/api/access/${page.id}`)).data.pending.role).toBe('edit');
    const inbox = await call(people.Ana.cookie, 'GET', '/api/inbox');
    expect(inbox.data.items[0]).toMatchObject({ kind: 'access_request', pageId: page.id, snippet: 'Need to update Q3 numbers', actor: { name: 'Ben' } });
    // The workspace owner can't open Ana's private page, so isn't asked.
    expect((await call(people.owner.cookie, 'GET', '/api/inbox')).data.items.some((i: any) => i.kind === 'access_request')).toBe(false);

    const s = await call(people.Ana.cookie, 'GET', `/api/pages/${page.id}/sharing`);
    expect(s.data.requests).toHaveLength(1);
    expect(s.data.requests[0]).toMatchObject({ role: 'edit', message: 'Need to update Q3 numbers', user: { name: 'Ben' } });
    // Ben can't approve his own request.
    expect((await call(people.Ben.cookie, 'POST', `/api/pages/${page.id}/sharing/requests/${s.data.requests[0].id}`, { role: 'full' })).status).toBe(404);

    const ok = await call(people.Ana.cookie, 'POST', `/api/pages/${page.id}/sharing/requests/${s.data.requests[0].id}`, { role: 'edit' });
    expect(ok.status).toBe(200);
    expect(ok.data.requests).toEqual([]);
    expect(ok.data.people.find((p: any) => p.user.id === people.Ben.id)?.role).toBe('edit');
    expect((await call(people.Ben.cookie, 'GET', `/api/pages/${page.id}`)).data.role).toBe('edit');
    expect((await call(people.Ben.cookie, 'GET', '/api/inbox')).data.items[0]).toMatchObject({ kind: 'access_granted', pageId: page.id, actor: { name: 'Ana' } });
    // Handled requests can't be decided twice.
    expect((await call(people.Ana.cookie, 'POST', `/api/pages/${page.id}/sharing/requests/${s.data.requests[0].id}`, { role: 'view' })).status).toBe(404);
  });

  it('declining gives nothing; asking again replaces the earlier request; you can’t ask for what you have', async () => {
    const { call, people } = await team(['Ana', 'Ben']);
    const page = (await call(people.Ana.cookie, 'POST', '/api/pages', { title: 'Salaries', section: 'private' })).data;
    await call(people.Ben.cookie, 'POST', `/api/access/${page.id}`, { role: 'view' });
    await call(people.Ben.cookie, 'POST', `/api/access/${page.id}`, { role: 'comment' });
    let s = await call(people.Ana.cookie, 'GET', `/api/pages/${page.id}/sharing`);
    expect(s.data.requests.map((r: any) => r.role)).toEqual(['comment']);
    s = await call(people.Ana.cookie, 'POST', `/api/pages/${page.id}/sharing/requests/${s.data.requests[0].id}`, { role: null });
    expect(s.data.requests).toEqual([]);
    expect((await call(people.Ben.cookie, 'GET', `/api/pages/${page.id}`)).status).toBe(404);
    expect((await call(people.Ben.cookie, 'GET', '/api/inbox')).data.items).toEqual([]);
    // A link gives view: asking for view now is refused, asking for edit is fine.
    await call(people.Ana.cookie, 'PUT', `/api/pages/${page.id}/sharing`, { subject: 'wslink', role: 'view' });
    expect((await call(people.Ben.cookie, 'POST', `/api/access/${page.id}`, { role: 'view' })).status).toBe(400);
    expect((await call(people.Ben.cookie, 'POST', `/api/access/${page.id}`, { role: 'edit' })).status).toBe(201);
  });
});
