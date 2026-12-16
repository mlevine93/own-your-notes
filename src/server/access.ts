// People, workspaces and who can open which page. No Node-only imports, so the in-browser
// preview runs the same rules (it always acts as the one owner).
//
// The rules, in plain words:
// - Everyone belongs to workspaces as owner, admin, member or guest.
// - A page can be shared with a person ("user:<id>"), every member of its workspace ("workspace"),
//   or a teamspace ("team:<id>"). Sharing a page also shares every page inside it. The strongest grant wins.
// - Link sharing: "wslink" lets any member of the workspace who has the link open the page, and
//   "anylink" lets anyone signed in to this server open it. Link grants don't put the page in
//   anyone's sidebar or search; you need the link.
// - Owners and admins get full access to anything shared with the workspace.
// - Guests only see pages shared with them by name.
// - A top-level page nobody has shared (every page from before accounts existed, and new
//   imports) is visible only to the workspace's owners and admins.
import type { Store } from './store.js';
import { BadRequest, NotFound } from './store.js';

export type Role = 'view' | 'comment' | 'edit' | 'full';
export type WsRole = 'owner' | 'admin' | 'member' | 'guest';
export const ROLES: Role[] = ['view', 'comment', 'edit', 'full'];
export const WS_ROLES: WsRole[] = ['owner', 'admin', 'member', 'guest'];
const RANK: Record<string, number> = { view: 1, comment: 2, edit: 3, full: 4 };
export const atLeast = (have: Role | null | undefined, need: Role) => !!have && RANK[have] >= RANK[need];
const max = (a: Role | null, b: Role | null): Role | null => (!a ? b : !b ? a : RANK[a] >= RANK[b] ? a : b);

export class Forbidden extends Error {}
/** A link never gives full access. */
const linkRole = (r: Role): Role => (r === 'full' ? 'edit' : r);

export type User = {
  id: string;
  email: string | null;
  /** 0 = no emails about inbox items. */
  email_notify?: number;
  name: string;
  color: string | null;
  is_admin: number;
  created_at: number;
  disabled_at: number | null;
};
export type PublicUser = { id: string; name: string; email: string | null; color: string };
export type Section = 'workspace' | 'shared' | 'private' | `team:${string}`;
/** Who a page can be shared with, besides a person. */
export const LINK_SUBJECTS = ['wslink', 'anylink'] as const;

// Flat colors that keep white text readable (same palette as live cursors).
export const PEOPLE_COLORS = ['#006778', '#c2410c', '#157f3d', '#8a5a00', '#1d5fa8', '#6940a5', '#ad1a72', '#b42318'];
const colorFor = (id: string) => {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PEOPLE_COLORS[h % PEOPLE_COLORS.length];
};

const newId = () => crypto.randomUUID();
/** A random secret for links, 32 bytes as base64url. */
export function secret(): string {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export const INVITE_DAYS = 7;

export class Access {
  constructor(private store: Store, private now: () => number = Date.now) {}
  private get db() {
    return this.store.db;
  }

  // ---------- people ----------

  /** Accounts are on once any person has a password. Until then the app runs as the one owner. */
  accountsOn(): boolean {
    return !!this.db.prepare('SELECT 1 FROM users WHERE password IS NOT NULL LIMIT 1').get();
  }
  user(id: string): User | undefined {
    return this.db.prepare('SELECT id, email, name, color, is_admin, created_at, disabled_at, email_notify FROM users WHERE id = ?').get(id) as User | undefined;
  }
  userByEmail(email: string): (User & { password: string | null }) | undefined {
    return this.db.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE').get(email.trim()) as any;
  }
  publicUser(u: User): PublicUser {
    return { id: u.id, name: u.name, email: u.email, color: u.color || colorFor(u.id) };
  }
  createUser(input: { name: string; email: string; passwordHash: string | null }): User {
    const email = checkEmail(input.email);
    const name = checkName(input.name);
    if (this.userByEmail(email)) throw new BadRequest('There is already an account with that email. Sign in instead.');
    const id = newId();
    this.db
      .prepare('INSERT INTO users (id, email, name, password, is_admin, created_at) VALUES (?, ?, ?, ?, 0, ?)')
      .run(id, email, name, input.passwordHash, this.now());
    return this.user(id)!;
  }
  /** The account linked to an outside sign-in (Google or another OpenID Connect provider). */
  userByIdentity(issuer: string, subject: string): User | undefined {
    const r = this.db.prepare('SELECT user_id FROM user_identities WHERE issuer = ? AND subject = ?').get(issuer, subject) as { user_id: string } | undefined;
    return r ? this.user(r.user_id) : undefined;
  }
  linkIdentity(userId: string, issuer: string, subject: string, email: string | null) {
    this.db.prepare('INSERT OR IGNORE INTO user_identities (issuer, subject, user_id, email, created_at) VALUES (?, ?, ?, ?, ?)').run(issuer, subject, userId, email, this.now());
  }
  /** The first workspace made on this server: where people from an allowed email domain join. */
  firstWorkspace(): string | null {
    return (this.db.prepare('SELECT id FROM workspaces ORDER BY created_at, id LIMIT 1').get() as { id: string } | undefined)?.id ?? null;
  }
  updateUser(id: string, p: { name?: string; email?: string; passwordHash?: string }) {
    if (p.name !== undefined) {
      this.db.prepare('UPDATE users SET name = ? WHERE id = ?').run(checkName(p.name), id);
      this.store.emit('changed'); // Person properties show this name in the Markdown copy too
    }
    if (p.email !== undefined) {
      const email = checkEmail(p.email);
      const other = this.userByEmail(email);
      if (other && other.id !== id) throw new BadRequest('Another account already uses that email.');
      this.db.prepare('UPDATE users SET email = ? WHERE id = ?').run(email, id);
    }
    if (p.passwordHash !== undefined) this.db.prepare('UPDATE users SET password = ? WHERE id = ?').run(p.passwordHash, id);
  }

  // ---------- workspaces ----------

  workspacesOf(userId: string): { id: string; name: string; icon: string | null; role: WsRole }[] {
    return this.db
      .prepare(
        `SELECT w.id, w.name, w.icon, m.role FROM members m JOIN workspaces w ON w.id = m.workspace_id
         WHERE m.user_id = ? ORDER BY w.created_at, w.name`,
      )
      .all(userId) as any;
  }
  workspace(id: string) {
    return this.db.prepare('SELECT * FROM workspaces WHERE id = ?').get(id) as { id: string; name: string; icon: string | null; created_at: number } | undefined;
  }
  memberRole(wsId: string, userId: string): WsRole | null {
    const r = this.db.prepare('SELECT role FROM members WHERE workspace_id = ? AND user_id = ?').get(wsId, userId) as { role: WsRole } | undefined;
    return r?.role ?? null;
  }
  /** Which workspace a request is about: the one asked for if the person belongs to it, else their first. */
  pickWorkspace(userId: string, asked?: string | null): string {
    if (asked && this.memberRole(asked, userId)) return asked;
    const first = this.workspacesOf(userId)[0];
    if (!first) throw new Forbidden('You are not in any workspace yet. Ask for an invite link.');
    return first.id;
  }
  createWorkspace(userId: string, name: string) {
    const id = newId();
    const t = this.now();
    this.db.transaction(() => {
      this.db.prepare('INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)').run(id, checkName(name, 'Workspace name'), t);
      this.db.prepare('INSERT INTO members (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)').run(id, userId, 'owner', t);
    })();
    return this.workspace(id)!;
  }
  renameWorkspace(id: string, name: string) {
    this.db.prepare('UPDATE workspaces SET name = ? WHERE id = ?').run(checkName(name, 'Workspace name'), id);
  }
  members(wsId: string) {
    return (
      this.db
        .prepare(
          `SELECT u.id, u.name, u.email, u.color, m.role, m.created_at FROM members m JOIN users u ON u.id = m.user_id
           WHERE m.workspace_id = ? AND u.disabled_at IS NULL ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'member' THEN 2 ELSE 3 END, u.name COLLATE NOCASE`,
        )
        .all(wsId) as any[]
    ).map((m) => ({ ...m, color: m.color || colorFor(m.id) }));
  }
  /** Change someone's workspace role. A workspace always keeps at least one owner. */
  setMemberRole(wsId: string, userId: string, role: WsRole | null) {
    if (role !== null && !WS_ROLES.includes(role)) throw new BadRequest('Role must be owner, admin, member or guest');
    const cur = this.memberRole(wsId, userId);
    if (!cur) throw new NotFound('That person is not in this workspace');
    if (cur === 'owner' && role !== 'owner') {
      const owners = (this.db.prepare("SELECT COUNT(*) n FROM members WHERE workspace_id = ? AND role = 'owner'").get(wsId) as { n: number }).n;
      if (owners <= 1) throw new BadRequest('A workspace needs at least one owner. Make someone else an owner first.');
    }
    this.db.transaction(() => {
      if (role === null) {
        this.db.prepare('DELETE FROM members WHERE workspace_id = ? AND user_id = ?').run(wsId, userId);
        // Their page shares in this workspace go with them.
        this.db
          .prepare(`DELETE FROM page_perms WHERE subject = ? AND page_id IN (SELECT id FROM pages WHERE workspace_id = ?)`)
          .run(`user:${userId}`, wsId);
      }
      // Guests and people who left aren't in teamspaces.
      if (role === null || role === 'guest') {
        this.db.prepare('DELETE FROM team_members WHERE user_id = ? AND team_id IN (SELECT id FROM teamspaces WHERE workspace_id = ?)').run(userId, wsId);
      }
      if (role !== null) {
        this.db.prepare('UPDATE members SET role = ? WHERE workspace_id = ? AND user_id = ?').run(role, wsId, userId);
      }
    })();
  }
  addMember(wsId: string, userId: string, role: WsRole) {
    const cur = this.memberRole(wsId, userId);
    // Joining never lowers someone: a member invited to one page stays a member.
    if (cur && (WS_ROLES.indexOf(cur) <= WS_ROLES.indexOf(role))) return;
    if (cur) this.db.prepare('UPDATE members SET role = ? WHERE workspace_id = ? AND user_id = ?').run(role, wsId, userId);
    else this.db.prepare('INSERT INTO members (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)').run(wsId, userId, role, this.now());
  }

  // ---------- page access ----------

  private perms(pageId: string): { subject: string; role: Role }[] {
    return this.db.prepare('SELECT subject, role FROM page_perms WHERE page_id = ?').all(pageId) as any;
  }

  /**
   * This person's access to a page, counting everything shared on the pages above it.
   * `links` false leaves out "anyone with the link" shares: use it when finding pages (search, lists, AI),
   * so a link-shared page only opens for people who were given the link.
   */
  role(userId: string, pageId: string, links = true): Role | null {
    const row = this.store.row(pageId);
    if (!row) return null;
    const ws = this.memberRole(row.workspace_id, userId);
    const teams = ws ? this.myTeams(userId, row.workspace_id) : new Set<string>();
    let best: Role | null = null;
    let anyFull = false;
    let cur: string | null = pageId;
    let guard = 0;
    while (cur && guard++ < 1000) {
      for (const p of this.perms(cur)) {
        if (p.role === 'full') anyFull = true;
        // People outside the workspace only get in through an "anyone with the link" share.
        if (!ws) best = links && p.subject === 'anylink' ? max(best, linkRole(p.role)) : best;
        else best = max(best, this.grantFor(p, userId, ws, teams, links));
      }
      const r = this.store.row(cur);
      // A restricted page ignores everything shared on the pages above it.
      if (r?.restricted) break;
      cur = (r?.parent_id ?? null) as string | null;
    }
    // Every page always has someone who can manage it: when nobody has full access (never shared, or
    // the people it was kept for left the workspace), the workspace owners and admins do.
    if (!anyFull && (ws === 'owner' || ws === 'admin')) return 'full';
    return best;
  }
  /** What one grant gives this person. Link grants count only when opening a page (`links`), not for the sidebar. */
  private grantFor(p: { subject: string; role: Role }, userId: string, ws: WsRole, teams: Set<string>, links = false): Role | null {
    const admin = ws === 'owner' || ws === 'admin';
    if (p.subject === `user:${userId}`) return p.role;
    if (p.subject === 'workspace' && ws !== 'guest') return admin ? 'full' : p.role;
    if (p.subject.startsWith('team:')) return admin ? 'full' : teams.has(p.subject.slice(5)) ? p.role : null;
    if (links && p.subject === 'wslink' && ws !== 'guest') return linkRole(p.role);
    if (links && p.subject === 'anylink') return linkRole(p.role);
    return null;
  }

  /** Throws unless the person has at least `need` on the page. Unknown and hidden pages look the same. */
  need(userId: string, pageId: string, need: Role): Role {
    const r = this.role(userId, pageId);
    if (!r) throw new NotFound('Page not found');
    if (!atLeast(r, need)) throw new Forbidden(NEED_TEXT[need]);
    return r;
  }

  /**
   * Roles for every page of a workspace this person can see, in one pass.
   * `section` says where a top-level page goes in the sidebar.
   */
  visible(userId: string, wsId: string): Map<string, { role: Role; section: Section | null }> {
    const out = new Map<string, { role: Role; section: Section | null }>();
    const ws = this.memberRole(wsId, userId);
    if (!ws) return out;
    const pages = this.db.prepare('SELECT id, parent_id, restricted FROM pages WHERE workspace_id = ?').all(wsId) as { id: string; parent_id: string | null; restricted: number }[];
    const restricted = new Set(pages.filter((p) => p.restricted).map((p) => p.id));
    const grants = new Map<string, { subject: string; role: Role }[]>();
    for (const g of this.db
      .prepare('SELECT g.page_id, g.subject, g.role FROM page_perms g JOIN pages p ON p.id = g.page_id WHERE p.workspace_id = ?')
      .all(wsId) as any[]) {
      if (!grants.has(g.page_id)) grants.set(g.page_id, []);
      grants.get(g.page_id)!.push(g);
    }
    const kids = new Map<string | null, string[]>();
    for (const p of pages) {
      const k = p.parent_id ?? null;
      if (!kids.has(k)) kids.set(k, []);
      kids.get(k)!.push(p.id);
    }
    const ids = new Set(pages.map((p) => p.id));
    const admin = ws === 'owner' || ws === 'admin';
    const teams = this.myTeams(userId, wsId);
    type Path = { role: Role | null; any: boolean; full: boolean; everyone: boolean; others: boolean; mine: boolean; team: string | null; section: Section | null };
    const walk = (id: string, up: Path) => {
      const gs = grants.get(id) ?? [];
      // A restricted page starts over: nothing from above counts.
      const here: Path = restricted.has(id) ? { role: null, any: false, full: false, everyone: false, others: false, mine: false, team: null, section: null } : { ...up };
      for (const g of gs) {
        if (LINK_SUBJECTS.includes(g.subject as never)) {
          if (g.role === 'full') here.full = true;
          continue; // link shares don't list a page; you open it from the link
        }
        here.role = max(here.role, this.grantFor(g, userId, ws, teams));
        here.any = true;
        if (g.role === 'full') here.full = true;
        if (g.subject === 'workspace') here.everyone = true;
        else if (g.subject === `user:${userId}`) here.mine = true;
        else if (g.subject.startsWith('team:')) here.team ??= g.subject.slice(5);
        else here.others = true;
      }
      const eff: Role | null = !here.full && admin ? 'full' : here.role;
      if (eff && here.section === null) {
        // The first page you can see on this path decides its sidebar section.
        here.section = !here.any
          ? 'private'
          : here.team && (teams.has(here.team) || admin)
            ? `team:${here.team}`
            : here.everyone && ws !== 'guest'
              ? 'workspace'
              : here.others || !here.mine
                ? 'shared'
                : 'private';
      }
      if (eff) out.set(id, { role: eff, section: here.section });
      for (const k of kids.get(id) ?? []) walk(k, here);
    };
    // Roots are top-level pages, plus pages whose parent lives in another workspace (shouldn't happen, but never hide data).
    for (const p of pages) if (!p.parent_id || !ids.has(p.parent_id)) walk(p.id, { role: null, any: false, full: false, everyone: false, others: false, mine: false, team: null, section: null });
    return out;
  }

  /** People and the workspace grant set directly on this page, plus what it gets from pages above. */
  sharing(pageId: string) {
    const row = this.store.row(pageId);
    if (!row) throw new NotFound('Page not found');
    const direct = this.perms(pageId);
    const inherited: { subject: string; role: Role; from: { id: string; title: string } }[] = [];
    let cur = row.restricted ? null : row.parent_id;
    while (cur) {
      const r = this.store.row(cur);
      if (!r) break;
      for (const p of this.perms(cur)) inherited.push({ ...p, from: { id: r.id, title: r.title } });
      cur = r.restricted ? null : r.parent_id;
    }
    const person = (subject: string) => {
      const u = subject.startsWith('user:') ? this.user(subject.slice(5)) : undefined;
      return u ? this.publicUser(u) : null;
    };
    const team = (subject: string) => {
      const t = this.teamspace(subject.slice(5));
      return t ? { id: t.id, name: t.name, icon: t.icon } : null;
    };
    return {
      restricted: !!row.restricted,
      hasParent: !!row.parent_id,
      workspace: { id: row.workspace_id, name: this.workspace(row.workspace_id)?.name ?? '' },
      everyone: direct.find((p) => p.subject === 'workspace')?.role ?? null,
      everyoneInherited: inherited.find((p) => p.subject === 'workspace') ?? null,
      people: direct.filter((p) => p.subject.startsWith('user:')).map((p) => ({ user: person(p.subject), role: p.role })).filter((p) => p.user),
      inherited: inherited.filter((p) => p.subject.startsWith('user:')).map((p) => ({ user: person(p.subject), role: p.role, from: p.from })).filter((p) => p.user),
      teams: direct.filter((p) => p.subject.startsWith('team:')).map((p) => ({ team: team(p.subject), role: p.role })).filter((p) => p.team),
      teamsInherited: inherited.filter((p) => p.subject.startsWith('team:')).map((p) => ({ team: team(p.subject), role: p.role, from: p.from })).filter((p) => p.team),
      // Link sharing set on this page, or the nearest one above it.
      link: direct.find((p) => LINK_SUBJECTS.includes(p.subject as never)) ?? null,
      linkInherited: inherited.find((p) => LINK_SUBJECTS.includes(p.subject as never)) ?? null,
    };
  }

  /** Set or remove one grant on a page. `subject` is 'workspace' or 'user:<id>'. */
  share(pageId: string, subject: string, role: Role | null) {
    const row = this.store.row(pageId);
    if (!row) throw new NotFound('Page not found');
    if (role !== null && !ROLES.includes(role)) throw new BadRequest('Access must be view, comment, edit or full');
    if (LINK_SUBJECTS.includes(subject as never)) {
      if (role === 'full') throw new BadRequest('A link can give view, comment or edit access');
      // One link setting per page: anyone-in-workspace or anyone-on-this-server.
      this.db.prepare(`DELETE FROM page_perms WHERE page_id = ? AND subject IN ('wslink', 'anylink') AND subject <> ?`).run(pageId, subject);
    } else if (subject.startsWith('team:')) {
      const t = this.teamspace(subject.slice(5));
      if (!t || t.workspace_id !== row.workspace_id) throw new BadRequest('Unknown teamspace');
    } else if (subject !== 'workspace') {
      const m = /^user:(.+)$/.exec(subject);
      if (!m || !this.user(m[1])) throw new BadRequest('Unknown person');
      // Sharing with someone outside the workspace makes them a guest of it.
      if (role) this.addMember(row.workspace_id, m[1], 'guest');
    }
    if (role === null) this.db.prepare('DELETE FROM page_perms WHERE page_id = ? AND subject = ?').run(pageId, subject);
    else
      this.db
        .prepare('INSERT INTO page_perms (page_id, subject, role, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(page_id, subject) DO UPDATE SET role = excluded.role')
        .run(pageId, subject, role, this.now());
  }

  /**
   * Restrict a page inside a shared page: from now on only the grants on this page (and below) apply.
   * The person doing it keeps full access, so nobody locks themselves out.
   */
  setRestricted(pageId: string, on: boolean, byUser: string) {
    const row = this.store.row(pageId);
    if (!row) throw new NotFound('Page not found');
    this.db.transaction(() => {
      if (on) this.share(pageId, `user:${byUser}`, 'full');
      this.db.prepare('UPDATE pages SET restricted = ? WHERE id = ?').run(on ? 1 : 0, pageId);
    })();
  }

  /** A new top-level page: shared with the workspace or a teamspace, or kept private to its creator. */
  placeNewPage(pageId: string, userId: string, section: 'workspace' | 'private' | `team:${string}`) {
    this.share(pageId, `user:${userId}`, 'full');
    if (section === 'workspace') this.share(pageId, 'workspace', 'edit');
    if (section.startsWith('team:')) this.share(pageId, section, 'edit');
  }

  // ---------- teamspaces ----------

  teamspace(id: string) {
    return this.db.prepare('SELECT * FROM teamspaces WHERE id = ?').get(id) as
      | { id: string; workspace_id: string; name: string; icon: string | null; closed: number; created_by: string | null; created_at: number }
      | undefined;
  }
  /** Ids of the teamspaces this person is in, in one workspace. */
  myTeams(userId: string, wsId: string): Set<string> {
    const rows = this.db
      .prepare('SELECT t.id FROM team_members m JOIN teamspaces t ON t.id = m.team_id WHERE m.user_id = ? AND t.workspace_id = ?')
      .all(userId, wsId) as { id: string }[];
    return new Set(rows.map((r) => r.id));
  }
  teamRole(teamId: string, userId: string): 'owner' | 'member' | null {
    return ((this.db.prepare('SELECT role FROM team_members WHERE team_id = ? AND user_id = ?').get(teamId, userId) as { role: 'owner' | 'member' } | undefined)?.role) ?? null;
  }
  /** Teamspaces this person can see in a workspace: open ones, and closed ones they're in (admins see all). */
  teamspaces(userId: string, wsId: string) {
    const ws = this.memberRole(wsId, userId);
    if (!ws || ws === 'guest') return [];
    const admin = ws === 'owner' || ws === 'admin';
    const rows = this.db
      .prepare(
        `SELECT t.*, (SELECT COUNT(*) FROM team_members m WHERE m.team_id = t.id) AS member_count,
                (SELECT role FROM team_members m WHERE m.team_id = t.id AND m.user_id = ?) AS my_role
         FROM teamspaces t WHERE t.workspace_id = ? ORDER BY t.created_at, t.name`,
      )
      .all(userId, wsId) as any[];
    return rows
      .filter((t) => !t.closed || t.my_role || admin)
      .map((t) => ({ id: t.id as string, name: t.name as string, icon: t.icon as string | null, closed: !!t.closed, members: t.member_count as number, myRole: (t.my_role ?? null) as 'owner' | 'member' | null, canManage: t.my_role === 'owner' || admin }));
  }
  createTeamspace(wsId: string, userId: string, input: { name: unknown; closed?: unknown }) {
    const ws = this.memberRole(wsId, userId);
    if (!ws || ws === 'guest') throw new Forbidden('Guests can’t make teamspaces.');
    const id = newId();
    const t = this.now();
    this.db.transaction(() => {
      this.db.prepare('INSERT INTO teamspaces (id, workspace_id, name, closed, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, wsId, checkName(input.name, 'Teamspace name'), input.closed ? 1 : 0, userId, t);
      this.db.prepare("INSERT INTO team_members (team_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)").run(id, userId, t);
    })();
    return this.teamspace(id)!;
  }
  private canManageTeam(teamId: string, userId: string) {
    const t = this.teamspace(teamId);
    if (!t) throw new NotFound('No such teamspace');
    const ws = this.memberRole(t.workspace_id, userId);
    if (!(ws === 'owner' || ws === 'admin' || this.teamRole(teamId, userId) === 'owner')) throw new Forbidden('Only the teamspace’s owners (or workspace admins) can change it.');
    return t;
  }
  updateTeamspace(teamId: string, userId: string, input: { name?: unknown; closed?: unknown; icon?: unknown }) {
    this.canManageTeam(teamId, userId);
    if (input.name !== undefined) this.db.prepare('UPDATE teamspaces SET name = ? WHERE id = ?').run(checkName(input.name, 'Teamspace name'), teamId);
    if (input.closed !== undefined) this.db.prepare('UPDATE teamspaces SET closed = ? WHERE id = ?').run(input.closed ? 1 : 0, teamId);
    if (input.icon !== undefined) this.db.prepare('UPDATE teamspaces SET icon = ? WHERE id = ?').run(typeof input.icon === 'string' && input.icon ? input.icon.slice(0, 16) : null, teamId);
    return this.teamspace(teamId)!;
  }
  teamMembers(teamId: string) {
    return (
      this.db
        .prepare(
          `SELECT u.id, u.name, u.email, u.color, m.role FROM team_members m JOIN users u ON u.id = m.user_id
           WHERE m.team_id = ? ORDER BY CASE m.role WHEN 'owner' THEN 0 ELSE 1 END, u.name COLLATE NOCASE`,
        )
        .all(teamId) as any[]
    ).map((m) => ({ ...m, color: m.color || colorFor(m.id) }));
  }
  /** Join an open teamspace yourself. */
  joinTeam(teamId: string, userId: string) {
    const t = this.teamspace(teamId);
    if (!t) throw new NotFound('No such teamspace');
    const ws = this.memberRole(t.workspace_id, userId);
    if (!ws || ws === 'guest') throw new Forbidden('Only workspace members can join teamspaces.');
    if (t.closed && ws !== 'owner' && ws !== 'admin') throw new Forbidden('This teamspace is closed. Ask one of its owners to add you.');
    this.db.prepare("INSERT OR IGNORE INTO team_members (team_id, user_id, role, created_at) VALUES (?, ?, 'member', ?)").run(teamId, userId, this.now());
  }
  /** Add, change or remove someone (`role` null). A teamspace with people in it keeps at least one owner. */
  setTeamMember(teamId: string, byUser: string, userId: string, role: 'owner' | 'member' | null) {
    const t = byUser === userId && role === null ? this.teamspace(teamId) : this.canManageTeam(teamId, byUser);
    if (!t) throw new NotFound('No such teamspace');
    if (role !== null && role !== 'owner' && role !== 'member') throw new BadRequest('Role must be owner or member');
    const ws = this.memberRole(t.workspace_id, userId);
    if (role && (!ws || ws === 'guest')) throw new BadRequest('Only members of the workspace (not guests) can be in a teamspace.');
    const cur = this.teamRole(teamId, userId);
    if (cur === 'owner' && role !== 'owner') {
      const owners = (this.db.prepare("SELECT COUNT(*) n FROM team_members WHERE team_id = ? AND role = 'owner'").get(teamId) as { n: number }).n;
      const others = (this.db.prepare('SELECT COUNT(*) n FROM team_members WHERE team_id = ? AND user_id <> ?').get(teamId, userId) as { n: number }).n;
      if (owners <= 1 && others > 0) throw new BadRequest('A teamspace needs an owner. Make someone else an owner first.');
    }
    if (role === null) this.db.prepare('DELETE FROM team_members WHERE team_id = ? AND user_id = ?').run(teamId, userId);
    else this.db.prepare('INSERT INTO team_members (team_id, user_id, role, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(team_id, user_id) DO UPDATE SET role = excluded.role').run(teamId, userId, role, this.now());
  }

  // ---------- asking for access ----------

  /** Ask for access to a page you can't open. Only people in the page's workspace can ask. */
  requestAccess(pageId: string, userId: string, role: unknown, message: unknown) {
    const row = this.store.row(pageId);
    if (!row || row.deleted_at || !this.memberRole(row.workspace_id, userId)) throw new NotFound('Page not found');
    const want: Role = role === 'comment' || role === 'edit' ? role : 'view';
    if (atLeast(this.role(userId, pageId), want)) throw new BadRequest('You already have that access.');
    const msg = typeof message === 'string' ? message.trim().slice(0, 500) : '';
    const id = newId();
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM access_requests WHERE page_id = ? AND user_id = ? AND decided_at IS NULL').run(pageId, userId);
      this.db.prepare('INSERT INTO access_requests (id, page_id, user_id, role, message, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, pageId, userId, want, msg, this.now());
    })();
    // Tell the people who can grant it.
    const managers = this.members(row.workspace_id).filter((m) => m.id !== userId && this.role(m.id, pageId) === 'full').map((m) => m.id as string);
    return { id, managers };
  }
  pendingRequest(pageId: string, userId: string) {
    return this.db.prepare('SELECT id, role, created_at FROM access_requests WHERE page_id = ? AND user_id = ? AND decided_at IS NULL').get(pageId, userId) as
      | { id: string; role: Role; created_at: number }
      | undefined;
  }
  accessRequests(pageId: string) {
    return (this.db.prepare('SELECT * FROM access_requests WHERE page_id = ? AND decided_at IS NULL ORDER BY created_at').all(pageId) as any[])
      .map((r) => ({ id: r.id as string, role: r.role as Role, message: r.message as string, createdAt: r.created_at as number, user: this.user(r.user_id) ? this.publicUser(this.user(r.user_id)!) : null }))
      .filter((r) => r.user);
  }
  /** Approve (with the access asked for, or another) or decline. */
  decideRequest(pageId: string, requestId: string, byUser: string, role: Role | null) {
    const r = this.db.prepare('SELECT * FROM access_requests WHERE id = ? AND page_id = ? AND decided_at IS NULL').get(requestId, pageId) as any;
    if (!r) throw new NotFound('That request was already handled');
    if (role !== null && !ROLES.includes(role)) throw new BadRequest('Access must be view, comment, edit or full');
    this.db.transaction(() => {
      if (role) this.share(pageId, `user:${r.user_id}`, role);
      this.db.prepare('UPDATE access_requests SET decided_at = ?, decided_by = ?, outcome = ? WHERE id = ?').run(this.now(), byUser, role ? 'approved' : 'declined', requestId);
    })();
    return { userId: r.user_id as string };
  }

  // ---------- invites (links; this app never sends email) ----------

  async createInvite(input: { workspaceId: string; role: WsRole; createdBy: string; pageId?: string | null; pageRole?: Role | null; email?: string | null }) {
    if (!['admin', 'member', 'guest'].includes(input.role)) throw new BadRequest('Invite as admin, member or guest');
    if (input.role === 'guest' && !input.pageId) throw new BadRequest('A guest invite is for one page');
    if (input.pageRole && !ROLES.includes(input.pageRole)) throw new BadRequest('Access must be view, comment, edit or full');
    const token = secret();
    const id = newId();
    const t = this.now();
    this.db
      .prepare(
        `INSERT INTO invites (id, token, workspace_id, role, page_id, page_role, email, created_by, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, await sha256(token), input.workspaceId, input.role, input.pageId ?? null, input.pageId ? input.pageRole ?? 'view' : null, input.email ? checkEmail(input.email) : null, input.createdBy, t, t + INVITE_DAYS * 86400_000);
    return { id, token, path: `/invite/${token}`, expires_at: t + INVITE_DAYS * 86400_000 };
  }
  async invite(token: string) {
    const r = this.db.prepare('SELECT * FROM invites WHERE token = ?').get(await sha256(token)) as any;
    if (!r) return null;
    return {
      ...r,
      usable: !r.used_at && r.expires_at > this.now(),
      workspace: this.workspace(r.workspace_id)?.name ?? '',
      page: r.page_id ? this.store.row(r.page_id)?.title ?? '' : null,
      inviter: r.created_by ? this.user(r.created_by)?.name ?? '' : '',
    };
  }
  invites(wsId: string) {
    return this.db
      .prepare(
        `SELECT i.id, i.role, i.page_id, i.page_role, i.email, i.created_at, i.expires_at, p.title AS page_title
         FROM invites i LEFT JOIN pages p ON p.id = i.page_id
         WHERE i.workspace_id = ? AND i.used_at IS NULL AND i.expires_at > ? ORDER BY i.created_at DESC`,
      )
      .all(wsId, this.now());
  }
  revokeInvite(wsId: string, id: string) {
    this.db.prepare('UPDATE invites SET expires_at = ? WHERE id = ? AND workspace_id = ?').run(this.now() - 1, id, wsId);
  }
  /** Use an invite: join the workspace (and the page, for page invites). One use per link. */
  async accept(token: string, userId: string) {
    const inv = await this.invite(token);
    if (!inv || !inv.usable) throw new BadRequest('This invite link has expired or was already used. Ask for a new one.');
    // A link made for one email works only for that email's account, so a forwarded or leaked link can't be used by someone else.
    const me = this.user(userId);
    if (inv.email && (me?.email ?? '').toLowerCase() !== String(inv.email).toLowerCase()) {
      throw new BadRequest(`This invite is for ${inv.email}. Sign in or join with that email address.`);
    }
    this.db.transaction(() => {
      this.addMember(inv.workspace_id, userId, inv.role);
      if (inv.page_id && this.store.row(inv.page_id)) {
        const cur = this.role(userId, inv.page_id);
        if (!atLeast(cur, inv.page_role)) this.share(inv.page_id, `user:${userId}`, inv.page_role);
      }
      this.db.prepare('UPDATE invites SET used_at = ?, used_by = ? WHERE id = ?').run(this.now(), userId, inv.id);
    })();
    return { workspaceId: inv.workspace_id as string, pageId: (inv.page_id as string | null) ?? null };
  }
}

const NEED_TEXT: Record<Role, string> = {
  view: 'You don’t have access to this page.',
  comment: 'You can only read this page.',
  edit: 'You can read and comment on this page, but not edit it.',
  full: 'Only people with full access can do that.',
};

export function checkEmail(v: unknown): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(s) || s.length > 254) throw new BadRequest('Enter a valid email address');
  return s;
}
export function checkName(v: unknown, what = 'Name'): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s || s.length > 80) throw new BadRequest(`${what} must be 1 to 80 characters`);
  return s;
}
