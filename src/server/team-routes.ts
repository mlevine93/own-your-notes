// Workspaces, members, invite links and page sharing. No Node-only imports.
import type { Context, Hono } from 'hono';
import { Access, Forbidden, ROLES, type Role, type WsRole } from './access.js';
import { BadRequest, NotFound, type Store } from './store.js';
import { askedWorkspace } from './routes.js';

export function teamRoutes(app: Hono, store: Store, me: (c: Context) => string) {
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

  // ----- invite links (copied and sent by you; the app sends no email) -----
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
    return c.json(await access.createInvite({ workspaceId: id, role, createdBy: me(c), email: b.email || null }), 201);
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
  app.get('/api/pages/:id/sharing', (c) => {
    const id = c.req.param('id');
    return c.json({ ...access.sharing(id), myRole: access.role(me(c), id), accounts: access.accountsOn() });
  });
  app.put('/api/pages/:id/sharing', async (c) => {
    const id = c.req.param('id');
    const b: any = await c.req.json().catch(() => ({}));
    if (typeof b.restricted === 'boolean') {
      access.setRestricted(id, b.restricted, me(c));
      return c.json({ ...access.sharing(id), myRole: access.role(me(c), id), accounts: access.accountsOn() });
    }
    const role: Role | null = b.role === null ? null : (b.role as Role);
    if (role !== null && !ROLES.includes(role)) throw new BadRequest('Access must be view, comment, edit or full');
    const subject = String(b.subject ?? '');
    const row = store.row(id)!;
    if (subject !== 'workspace') {
      const uid = subject.replace(/^user:/, '');
      // Share by name only with people already in this workspace; anyone else gets an invite link.
      if (!access.memberRole(row.workspace_id, uid)) throw new BadRequest('That person is not in this workspace. Invite them by email instead.');
      if (uid === me(c) && role !== 'full' && access.role(me(c), id) === 'full') {
        // Lowering your own access could lock everyone out of sharing it; keep it unless someone else has full.
        const others = access.sharing(id).people.filter((p) => p.user!.id !== uid && p.role === 'full');
        if (!others.length) throw new BadRequest('You’re the only person with full access here. Give someone else full access first.');
      }
    } else if (access.memberRole(row.workspace_id, me(c)) === 'guest') {
      throw new Forbidden('Guests can’t share with the whole workspace.');
    }
    access.share(id, subject === 'workspace' ? 'workspace' : `user:${subject.replace(/^user:/, '')}`, role);
    return c.json({ ...access.sharing(id), myRole: access.role(me(c), id), accounts: access.accountsOn() });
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
    return c.json({ shared: false, invite: inv, note: wsMine === 'guest' ? 'guest' : undefined }, 201);
  });
}
