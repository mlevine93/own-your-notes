// Workspaces, members, invite links and page sharing. No Node-only imports.
import type { Context, Hono } from 'hono';
import { Access, Forbidden, LINK_SUBJECTS, ROLES, type Role, type WsRole } from './access.js';
import { BadRequest, NotFound, type Store } from './store.js';
import { askedWorkspace } from './routes.js';
import { recordInbox } from './comments.js';

export type InviteMail = { email: string; path: string; by: string; workspace: string; pageTitle: string | null };
export type TeamHooks = {
  /** Emails an invite (Node side, only when the server can send email). */
  invited?: (inv: InviteMail) => Promise<{ emailed: boolean; error?: string }>;
};

export function teamRoutes(app: Hono, store: Store, me: (c: Context) => string, hooks: TeamHooks = {}) {
  const access = new Access(store);
  const wsRole = (c: Context, wsId: string) => {
    const r = access.memberRole(wsId, me(c));
    if (!r) throw new NotFound('Workspace not found');
    return r;
  };
  const admin = (c: Context, wsId: string) => {
    const r = wsRole(c, wsId);
    if (r !== 'owner' && r !== 'admin') throw new Forbidden('Only workspace owners and admins can do that.');
    return r;
  };
  /** Emails the invite when it names an email and the server can send; the answer says what happened. */
  const mailInvite = async (inv: { path: string }, email: unknown, by: string, wsId: string, pageId?: string) => {
    if (!hooks.invited || typeof email !== 'string' || !email.trim()) return {};
    const r = await hooks.invited({ email: email.trim(), path: inv.path, by, workspace: access.workspace(wsId)?.name ?? '', pageTitle: pageId ? store.row(pageId)?.title ?? '' : null });
    return { emailed: r.emailed, ...(r.error ? { emailError: r.error } : {}) };
  };
  const needAccounts = () => {
    if (!access.accountsOn()) throw new BadRequest('Turn on accounts first (Settings, People): people need a way to sign in.');
  };

  // ----- workspaces -----
  app.get('/api/workspaces', (c) => c.json(access.workspacesOf(me(c))));
  app.post('/api/workspaces', async (c) => {
    const b: any = await c.req.json().catch(() => ({}));
    const userId = me(c);
    if (!access.workspacesOf(userId).some((w) => w.role !== 'guest')) throw new Forbidden('Guests can’t create workspaces.');
    return c.json(access.createWorkspace(userId, b.name), 201);
  });
  app.patch('/api/workspaces/:ws', async (c) => {
    const id = c.req.param('ws');
    admin(c, id);
    const b: any = await c.req.json().catch(() => ({}));
    access.renameWorkspace(id, b.name);
    return c.json(access.workspace(id));
  });

  // ----- members -----
  app.get('/api/workspaces/:ws/members', (c) => {
    const id = c.req.param('ws');
    if (wsRole(c, id) === 'guest') throw new Forbidden('Guests can’t see the member list.');
    return c.json(access.members(id));
  });
  app.patch('/api/workspaces/:ws/members/:user', async (c) => {
    const id = c.req.param('ws');
    const mine = admin(c, id);
    const b: any = await c.req.json().catch(() => ({}));
    const role = b.role as WsRole;
    const theirs = access.memberRole(id, c.req.param('user'));
    // Only owners can make owners or change an owner.
    if (mine !== 'owner' && (role === 'owner' || theirs === 'owner')) throw new Forbidden('Only owners can change who owns the workspace.');
    access.setMemberRole(id, c.req.param('user'), role);
    return c.json({ ok: true });
  });
  app.delete('/api/workspaces/:ws/members/:user', (c) => {
    const id = c.req.param('ws');
    const target = c.req.param('user');
    if (target !== me(c)) {
      const mine = admin(c, id);
      if (mine !== 'owner' && access.memberRole(id, target) === 'owner') throw new Forbidden('Only owners can remove an owner.');
    } else wsRole(c, id);
    access.setMemberRole(id, target, null);
    return c.json({ ok: true });
  });

  // ----- invite links (emailed when the server can send email; otherwise copied and sent by you) -----
  app.get('/api/workspaces/:ws/invites', (c) => {
    admin(c, c.req.param('ws'));
    return c.json(access.invites(c.req.param('ws')));
  });
  app.post('/api/workspaces/:ws/invites', async (c) => {
    const id = c.req.param('ws');
    const mine = admin(c, id);
    needAccounts();
    const b: any = await c.req.json().catch(() => ({}));
    const role = b.role === 'admin' ? 'admin' : 'member';
    if (role === 'admin' && mine !== 'owner' && mine !== 'admin') throw new Forbidden('Only owners and admins can invite admins.');
    const inv = await access.createInvite({ workspaceId: id, role, createdBy: me(c), email: b.email || null });
    return c.json({ ...inv, ...(await mailInvite(inv, b.email, me(c), id)) }, 201);
  });
  app.delete('/api/workspaces/:ws/invites/:id', (c) => {
    admin(c, c.req.param('ws'));
    access.revokeInvite(c.req.param('ws'), c.req.param('id'));
    return c.json({ ok: true });
  });

  // ----- people you can share with or mention -----
  app.get('/api/people', (c) => {
    const wsId = access.pickWorkspace(me(c), askedWorkspace(c));
    const role = wsRole(c, wsId);
    const all = access.members(wsId).map((m) => ({ id: m.id, name: m.name, email: role === 'guest' ? null : m.email, color: m.color, role: m.role }));
    return c.json(all);
  });

  // ----- sharing one page (the access check is in pageRoutes: reading needs view, changing needs full) -----
  const sharingOf = (c: Context, id: string) => {
    const myRole = access.role(me(c), id);
    const ws = store.row(id)?.workspace_id;
    // Guests share with named people only: not with teamspaces or by link.
    const wide = !!ws && !!access.memberRole(ws, me(c)) && access.memberRole(ws, me(c)) !== 'guest';
    return { ...access.sharing(id), myRole, accounts: access.accountsOn(), canShareWide: wide, requests: myRole === 'full' ? access.accessRequests(id) : [] };
  };
  app.get('/api/pages/:id/sharing', (c) => c.json(sharingOf(c, c.req.param('id'))));
  app.put('/api/pages/:id/sharing', async (c) => {
    const id = c.req.param('id');
    const b: any = await c.req.json().catch(() => ({}));
    if (typeof b.restricted === 'boolean') {
      access.setRestricted(id, b.restricted, me(c));
      return c.json(sharingOf(c, id));
    }
    const role: Role | null = b.role === null ? null : (b.role as Role);
    if (role !== null && !ROLES.includes(role)) throw new BadRequest('Access must be view, comment, edit or full');
    const subject = String(b.subject ?? '');
    const row = store.row(id)!;
    const guest = access.memberRole(row.workspace_id, me(c)) === 'guest';
    if (LINK_SUBJECTS.includes(subject as never) || subject.startsWith('team:')) {
      if (guest) throw new Forbidden('Guests can’t share with the whole workspace.');
      access.share(id, subject, role);
      return c.json(sharingOf(c, id));
    }
    if (subject !== 'workspace') {
      const uid = subject.replace(/^user:/, '');
      // Share by name only with people already in this workspace; anyone else gets an invite link.
      if (!access.memberRole(row.workspace_id, uid)) throw new BadRequest('That person is not in this workspace. Invite them by email instead.');
      if (uid === me(c) && role !== 'full' && access.role(me(c), id) === 'full') {
        // Lowering your own access could lock everyone out of sharing it; keep it unless someone else has full.
        const others = access.sharing(id).people.filter((p) => p.user!.id !== uid && p.role === 'full');
        if (!others.length) throw new BadRequest('You’re the only person with full access here. Give someone else full access first.');
      }
    } else if (guest) {
      throw new Forbidden('Guests can’t share with the whole workspace.');
    }
    access.share(id, subject === 'workspace' ? 'workspace' : `user:${subject.replace(/^user:/, '')}`, role);
    return c.json(sharingOf(c, id));
  });

  // ----- asking for access -----
  const inbox = (userId: string, kind: string, pageId: string, actorId: string, snippet: string) =>
    recordInbox(store.db, Date.now(), userId, { kind, pageId, actorId, snippet: snippet.slice(0, 200) });
  /** Opening a page you can't see: can you ask for access (and did you already)? Only people in its workspace learn it exists. */
  app.get('/api/access/:pageId', (c) => {
    const id = c.req.param('pageId');
    const row = store.row(id);
    const u = me(c);
    if (!access.accountsOn() || !row || row.deleted_at || !access.memberRole(row.workspace_id, u)) throw new NotFound('Page not found');
    const pending = access.pendingRequest(id, u);
    return c.json({ role: access.role(u, id), workspaceId: row.workspace_id, pending: pending ? { role: pending.role, at: pending.created_at } : null });
  });
  app.post('/api/access/:pageId', async (c) => {
    const id = c.req.param('pageId');
    needAccounts();
    const b: any = await c.req.json().catch(() => ({}));
    const r = access.requestAccess(id, me(c), b.role, b.message);
    const msg = typeof b.message === 'string' ? b.message.trim() : '';
    for (const m of r.managers) inbox(m, 'access_request', id, me(c), msg);
    return c.json({ ok: true }, 201);
  });
  app.post('/api/pages/:id/sharing/requests/:rid', async (c) => {
    const id = c.req.param('id');
    const b: any = await c.req.json().catch(() => ({}));
    const role: Role | null = b.role === null || b.role === undefined ? null : (b.role as Role);
    const r = access.decideRequest(id, c.req.param('rid'), me(c), role);
    if (role) inbox(r.userId, 'access_granted', id, me(c), '');
    return c.json(sharingOf(c, id));
  });

  // ----- teamspaces -----
  const curWs = (c: Context) => access.pickWorkspace(me(c), askedWorkspace(c));
  app.get('/api/teamspaces', (c) => c.json(access.teamspaces(me(c), curWs(c))));
  app.post('/api/teamspaces', async (c) => {
    const b: any = await c.req.json().catch(() => ({}));
    const t = access.createTeamspace(curWs(c), me(c), b);
    return c.json(access.teamspaces(me(c), t.workspace_id).find((x) => x.id === t.id), 201);
  });
  const visibleTeam = (c: Context, id: string) => {
    const t = access.teamspace(id);
    if (!t || !access.teamspaces(me(c), t.workspace_id).some((x) => x.id === id)) throw new NotFound('No such teamspace');
    return t;
  };
  app.patch('/api/teamspaces/:id', async (c) => {
    const id = c.req.param('id');
    visibleTeam(c, id);
    const b: any = await c.req.json().catch(() => ({}));
    const t = access.updateTeamspace(id, me(c), b);
    return c.json(access.teamspaces(me(c), t.workspace_id).find((x) => x.id === id));
  });
  app.get('/api/teamspaces/:id/members', (c) => {
    visibleTeam(c, c.req.param('id'));
    return c.json(access.teamMembers(c.req.param('id')));
  });
  app.post('/api/teamspaces/:id/join', (c) => {
    visibleTeam(c, c.req.param('id'));
    access.joinTeam(c.req.param('id'), me(c));
    return c.json({ ok: true });
  });
  app.put('/api/teamspaces/:id/members/:user', async (c) => {
    visibleTeam(c, c.req.param('id'));
    const b: any = await c.req.json().catch(() => ({}));
    access.setTeamMember(c.req.param('id'), me(c), c.req.param('user'), b.role ?? null);
    return c.json(access.teamMembers(c.req.param('id')));
  });
  /** Share with an email: people who already have an account get access now; others get a guest invite link. */
  app.post('/api/pages/:id/sharing/invite', async (c) => {
    const id = c.req.param('id');
    needAccounts();
    const b: any = await c.req.json().catch(() => ({}));
    const role: Role = ROLES.includes(b.role) ? b.role : 'view';
    const row = store.row(id)!;
    const existing = typeof b.email === 'string' ? access.userByEmail(b.email) : undefined;
    if (existing && !existing.disabled_at) {
      access.share(id, `user:${existing.id}`, role);
      return c.json({ shared: true, user: access.publicUser(existing) });
    }
    const wsMine = access.memberRole(row.workspace_id, me(c));
    const inv = await access.createInvite({ workspaceId: row.workspace_id, role: 'guest', createdBy: me(c), pageId: id, pageRole: role, email: b.email });
    return c.json({ shared: false, invite: inv, note: wsMine === 'guest' ? 'guest' : undefined, ...(await mailInvite(inv, b.email, me(c), row.workspace_id, id)) }, 201);
  });
}
