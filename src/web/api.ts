// Thin client for the server API, plus the crash-safe save queue.

import { uuid } from './uuid';
export type TreeItem = {
  id: string;
  parent_id: string | null;
  kind: 'page' | 'database';
  title: string;
  icon: string | null;
  position: number;
  favorite: number | null;
  updated_at: number;
  is_row: boolean;
  role?: Role;
  /** Top-level pages only: where they go in the sidebar once accounts are on. */
  section?: Section;
};
/** Where a top-level page sits in the sidebar: a teamspace's section is `team:<id>`. */
export type Section = 'workspace' | 'shared' | 'private' | `team:${string}`;
export type Teamspace = { id: string; name: string; icon: string | null; closed: boolean; members: number; myRole: 'owner' | 'member' | null; canManage: boolean };
export type TeamMember = { id: string; name: string; email: string | null; color: string; role: 'owner' | 'member' };
export type AccessRequest = { id: string; role: Role; message: string; createdAt: number; user: Person };
export type LinkSubject = 'wslink' | 'anylink';
export type Role = 'view' | 'comment' | 'edit' | 'full';
export type WsRole = 'owner' | 'admin' | 'member' | 'guest';
export type Workspace = { id: string; name: string; icon: string | null; role: WsRole };
export type Person = { id: string; name: string; email: string | null; color: string };
export type Member = Person & { role: WsRole; created_at: number };
export type Invite = { id: string; role: WsRole; page_id: string | null; page_role: Role | null; page_title: string | null; email: string | null; created_at: number; expires_at: number };
export type Sharing = {
  restricted: boolean;
  hasParent: boolean;
  workspace: { id: string; name: string };
  everyone: Role | null;
  everyoneInherited: { role: Role; from: { id: string; title: string } } | null;
  people: { user: Person; role: Role }[];
  inherited: { user: Person; role: Role; from: { id: string; title: string } }[];
  myRole: Role | null;
  accounts: boolean;
  teams: { team: { id: string; name: string; icon: string | null }; role: Role }[];
  teamsInherited: { team: { id: string; name: string; icon: string | null }; role: Role; from: { id: string; title: string } }[];
  /** "Anyone with the link" set on this page, or (inherited) on a page above it. */
  link: { subject: LinkSubject; role: Role } | null;
  linkInherited: { subject: LinkSubject; role: Role; from: { id: string; title: string } } | null;
  /** Open requests for access (only shown to people with full access). */
  requests: AccessRequest[];
  /** False for guests, who can't share with teamspaces or by link. */
  canShareWide: boolean;
};

/** The workspace this browser is looking at (sent with every request). */
export const currentWs = {
  get: () => localStorage.getItem('oyn:ws'),
  set: (id: string | null) => (id ? localStorage.setItem('oyn:ws', id) : localStorage.removeItem('oyn:ws')),
};
import type { Column, View, DbInfo, PageStyle } from '../shared/dbcore';
import type { Repeat } from '../shared/repeat';
export type { Repeat };
/** A database template (a page inside the database that new rows can start from). */
export type RowTemplate = { id: string; title: string; icon: string | null; isDefault: boolean; repeat: Repeat | null; nextAt: number | null };
export type { Column, View, DbInfo };
export type DbRowFull = { id: string; title: string; icon?: string | null; cover?: string | null; props: Record<string, any>; head_rev: number; position: number; created_at: number; updated_at: number; created_by?: string | null; edited_by?: string | null };
export type Page = {
  id: string;
  parent_id: string | null;
  kind: 'page' | 'database' | 'synced';
  title: string;
  icon: string | null;
  cover?: string | null;
  head_rev: number;
  content: any[];
  props: Record<string, any> | null;
  schema: Column[] | null;
  views?: View[] | null;
  template?: number;
  /** 1: Lock page is on: shown read-only until someone who can edit unlocks it */
  locked?: number;
  /** font, small text, full width (null: defaults) */
  style?: PageStyle | null;
  deleted_at?: number | null;
  created_by?: string | null;
  edited_by?: string | null;
  created_at: number;
  updated_at: number;
  gen?: string;
  /** Your access to this page: view, comment, edit or full. Missing on copies saved before accounts. */
  role?: 'view' | 'comment' | 'edit' | 'full';
};

export type PersonInfo = { id: string; name: string; color: string };
/** Open comments on a database's rows: row id → property id ('' = the row page) → count and first thread. */
export type CellComments = Record<string, Record<string, { n: number; first: string }>>;
export type Reaction = { emoji: string; users: string[] };
export type CommentItem = { id: string; authorId: string; body: string; createdAt: number; editedAt: number | null; reactions?: Reaction[] };
export type Thread = {
  id: string;
  blockId: string | null;
  quote: string | null;
  createdBy: string;
  createdAt: number;
  resolvedAt: number | null;
  resolvedBy: string | null;
  removed: boolean;
  comments: CommentItem[];
};
export type ThreadList = { threads: Thread[]; people: Record<string, PersonInfo>; me: string; role: 'view' | 'comment' | 'edit' | 'full' };
export type InboxItem = {
  id: string;
  kind: 'mention' | 'comment_mention' | 'reply' | 'access_request' | 'access_granted' | 'assigned' | 'button' | 'edit' | 'reminder' | 'automation';
  pageId: string;
  pageTitle: string;
  pageIcon: string | null;
  threadId: string | null;
  commentId: string | null;
  actor: PersonInfo | null;
  snippet: string;
  createdAt: number;
  readAt: number | null;
};

export type PublishStatus =
  | { published: false }
  | {
      published: true;
      slug: string;
      url: string;
      subpages: boolean;
      indexable: boolean;
      published_at: number;
      /** Its own domain, if connected. txtName/txtValue: the DNS record that proves it's yours (hosted). */
      domain?: { name: string; verified: boolean; txtName: string; txtValue: string } | null;
      /** After a DNS check that didn't find the record yet. */
      check?: string;
    };
export type Scope = 'read' | 'write';
export type PersonalToken = { id: string; name: string; hint: string; scopes: Scope[]; created_at: number; last_used_at: number | null; expires_at: number | null };
export type ConnectedApp = { id: string; name: string; client_id: string; scopes: Scope[]; created_at: number; last_used_at: number | null };
export type Connections = { personal: PersonalToken[]; apps: ConnectedApp[]; baseUrl: string; mcpUrl: string; publicUrlSet: boolean };

export class ApiError extends Error {
  constructor(public status: number, message: string, public body?: any) {
    super(message);
  }
}

async function req<T>(method: string, url: string, body?: unknown, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: {
      ...(body !== undefined && !(body instanceof Blob) && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
      ...(currentWs.get() ? { 'X-Workspace': currentWs.get()! } : {}),
    },
    body: body === undefined ? undefined : body instanceof Blob || body instanceof FormData ? body : JSON.stringify(body),
    credentials: 'same-origin',
    ...init,
  });
  const text = await res.text();
  const data = text ? (() => { try { return JSON.parse(text); } catch { return text; } })() : null;
  if (!res.ok) throw new ApiError(res.status, (data && data.error) || res.statusText, data);
  return data as T;
}

/** `me` arrives with user accounts; without them it is missing and each device names itself (presence.ts). */
export type Session = {
  needsPassword: boolean;
  signedIn: boolean;
  accounts?: boolean;
  isAdmin?: boolean;
  mailResets?: boolean;
  /** The server emails inbox notices (email set up and a public address). */
  mailNotices?: boolean;
  /** Sign-in with Google or another provider, when the server has it set up. */
  oidc?: { name: string } | null;
  me?: { id: string; name: string; color: string; email?: string | null; isAdmin?: boolean; hasPassword?: boolean; emailNotify?: boolean } | null;
  workspaces?: Workspace[];
  /** map view tiles (null = no background map) */
  map?: { tiles: string | null; attribution: string };
};

export type Automation = AutomationInput & { id: string; dbId: string; createdBy: string; nextAt: number | null; runs: { at: number; ok: boolean; pageId: string | null; detail: string }[] };
export type { AutomationInput, AutoAction, AutoTrigger } from '../shared/automation';
import type { AutomationInput } from '../shared/automation';
import type { FormInput } from '../shared/form';
export type { FormInput, FormQuestion } from '../shared/form';
export type DbForm = FormInput & { id: string; dbId: string; token: string; responses: number };

export const api = {
  session: () => req<Session>('GET', '/api/session'),
  buttonNotify: (rowId: string, button: string, action: number) => req<{ told: number }>('POST', `/api/pages/${rowId}/notify`, { button, action }),
  login: (password: string, email?: string) => req('POST', '/api/login', email !== undefined ? { email, password } : { password }),
  logout: () => req('POST', '/api/logout'),
  setup: (b: { name: string; email: string; password: string }) => req('POST', '/api/setup', b),
  account: (b: { name?: string; email?: string; password?: string; currentPassword?: string; emailNotify?: boolean }) => req<Person>('PATCH', '/api/account', b),
  inviteInfo: (token: string) =>
    req<{ usable: boolean; workspace: string; role: WsRole; page: string | null; pageRole: Role | null; inviter: string; email: string | null; signedIn: boolean; me: Person | null; oidc: string | null }>('GET', `/api/invites/${encodeURIComponent(token)}`),
  acceptInvite: (token: string, b: { name?: string; email?: string; password?: string } = {}) =>
    req<{ workspaceId: string; pageId: string | null }>('POST', `/api/invites/${encodeURIComponent(token)}/accept`, b),
  workspaces: () => req<Workspace[]>('GET', '/api/workspaces'),
  createWorkspace: (name: string) => req<Workspace>('POST', '/api/workspaces', { name }),
  renameWorkspace: (id: string, name: string) => req('PATCH', `/api/workspaces/${id}`, { name }),
  members: (ws: string) => req<Member[]>('GET', `/api/workspaces/${ws}/members`),
  setMemberRole: (ws: string, user: string, role: WsRole) => req('PATCH', `/api/workspaces/${ws}/members/${user}`, { role }),
  removeMember: (ws: string, user: string) => req('DELETE', `/api/workspaces/${ws}/members/${user}`),
  invites: (ws: string) => req<Invite[]>('GET', `/api/workspaces/${ws}/invites`),
  createInvite: (ws: string, b: { role: 'member' | 'admin'; email?: string }) => req<{ id: string; token: string; path: string; expires_at: number; emailed?: boolean; emailError?: string }>('POST', `/api/workspaces/${ws}/invites`, b),
  revokeInvite: (ws: string, id: string) => req('DELETE', `/api/workspaces/${ws}/invites/${id}`),
  setRestricted: (id: string, restricted: boolean) => req<Sharing>('PUT', `/api/pages/${id}/sharing`, { restricted }),
  resetLink: (userId: string) => req<{ path: string; expires_at: number }>('POST', `/api/users/${userId}/reset-link`),
  forgot: (email: string) => req<{ mail: boolean }>('POST', '/api/password/forgot', { email }),
  resetInfo: (token: string) => req<{ usable: boolean; email?: string; name?: string }>('GET', `/api/password/reset/${encodeURIComponent(token)}`),
  resetPassword: (token: string, password: string) => req('POST', `/api/password/reset/${encodeURIComponent(token)}`, { password }),
  sharing: (id: string) => req<Sharing>('GET', `/api/pages/${id}/sharing`),
  share: (id: string, subject: string, role: Role | null) => req<Sharing>('PUT', `/api/pages/${id}/sharing`, { subject, role }),
  shareByEmail: (id: string, email: string, role: Role) =>
    req<{ shared: true; user: Person } | { shared: false; invite: { path: string; expires_at: number }; emailed?: boolean; emailError?: string }>('POST', `/api/pages/${id}/sharing/invite`, { email, role }),
  decideRequest: (id: string, requestId: string, role: Role | null) => req<Sharing>('POST', `/api/pages/${id}/sharing/requests/${requestId}`, { role }),
  /** For a page you can't open: may you ask for access, and have you already? (404 if not.) */
  accessInfo: (id: string) => req<{ role: Role | null; workspaceId: string; pending: { role: Role; at: number } | null }>('GET', `/api/access/${id}`),
  requestAccess: (id: string, role: Role, message: string) => req('POST', `/api/access/${id}`, { role, message }),
  teamspaces: () => req<Teamspace[]>('GET', '/api/teamspaces'),
  createTeamspace: (name: string, closed: boolean) => req<Teamspace>('POST', '/api/teamspaces', { name, closed }),
  updateTeamspace: (id: string, b: { name?: string; closed?: boolean; icon?: string | null }) => req<Teamspace>('PATCH', `/api/teamspaces/${id}`, b),
  teamMembers: (id: string) => req<TeamMember[]>('GET', `/api/teamspaces/${id}/members`),
  joinTeam: (id: string) => req('POST', `/api/teamspaces/${id}/join`),
  setTeamMember: (id: string, user: string, role: 'owner' | 'member' | null) => req<TeamMember[]>('PUT', `/api/teamspaces/${id}/members/${user}`, { role }),
  tree: () => req<TreeItem[]>('GET', '/api/tree'),
  page: (id: string) => req<Page>('GET', `/api/pages/${id}`),
  /** The page without opening its live document (for the offline copy). */
  /** The page with the very latest live edits included. */
  pageFresh: (id: string) => req<Page>('GET', `/api/pages/${id}?fresh=1`),
  pageCopy: (id: string) => req<Page>('GET', `/api/pages/${id}?copy=1`),
  backlinks: (id: string) => req<{ id: string; title: string; kind: string }[]>('GET', `/api/pages/${id}/backlinks`),
  create: (b: { id?: string; section?: 'workspace' | 'private' | `team:${string}`; parentId?: string | null; title?: string; kind?: 'page' | 'database' | 'synced'; props?: any; template?: boolean; starter?: boolean; templateId?: string; blank?: boolean }) => req<Page>('POST', '/api/pages', b),
  save: (id: string, b: { baseRev: number; title?: string; content?: any[]; props?: any; clientId: string }, keepalive = false) =>
    req<{ ok: true; rev: number }>('PUT', `/api/pages/${id}`, b, { keepalive }),
  patch: (id: string, b: { title?: string; props?: any; icon?: string | null; cover?: string | null }, keepalive = false) =>
    req<{ ok: true; rev: number }>('PATCH', `/api/pages/${id}`, { ...b, clientId }, { keepalive }),
  move: (id: string, parentId: string | null, position?: number) => req('POST', `/api/pages/${id}/move`, { parentId, position }),
  /** Put a page under parentId, just above `before` (null = at the end). */
  place: (id: string, parentId: string | null, before: string | null) => req('POST', `/api/pages/${id}/move`, { parentId, before }),
  duplicate: (id: string, opts: { asTemplate?: boolean; parentId?: string | null } = {}) => req<Page>('POST', `/api/pages/${id}/duplicate`, opts),
  linkPreview: (url: string) => req<{ url: string; title: string; description: string; image: string; site: string }>('POST', '/api/link-preview', { url }),
  synced: () => req<{ id: string; preview: string; updated_at: number; usedIn: { id: string; title: string }[] }[]>('GET', '/api/synced'),
  templates: () => req<{ id: string; title: string; icon: string | null; updated_at: number }[]>('GET', '/api/templates'),
  applyTemplate: (id: string, templateId: string) => req('POST', `/api/pages/${id}/apply-template`, { templateId }),
  publishStatus: (id: string) => req<PublishStatus>('GET', `/api/pages/${id}/publish`),
  publish: (id: string, o: { subpages?: boolean; indexable?: boolean }) => req<PublishStatus>('POST', `/api/pages/${id}/publish`, o),
  unpublish: (id: string) => req<PublishStatus>('DELETE', `/api/pages/${id}/publish`),
  setDomain: (id: string, domain: string) => req<PublishStatus>('PUT', `/api/pages/${id}/publish/domain`, { domain }),
  checkDomain: (id: string) => req<PublishStatus>('POST', `/api/pages/${id}/publish/domain/check`),
  removeDomain: (id: string) => req<PublishStatus>('DELETE', `/api/pages/${id}/publish/domain`),
  favorite: (id: string, on: boolean) => req('POST', `/api/pages/${id}/favorite`, { on }),
  setStyle: (id: string, style: PageStyle | null) => req<{ style: PageStyle | null }>('PUT', `/api/pages/${id}/style`, { style }),
  lock: (id: string, locked: boolean) => req<{ locked: boolean }>('PUT', `/api/pages/${id}/lock`, { locked }),
  trash: (id: string) => req('DELETE', `/api/pages/${id}`),
  restore: (id: string) => req('POST', `/api/pages/${id}/restore`),
  history: (id: string) => req<any[]>('GET', `/api/pages/${id}/history`),
  revision: (id: string, rev: number) => req<any>('GET', `/api/pages/${id}/history/${rev}`),
  checkpoint: (id: string) => req<{ ok: true }>('POST', `/api/pages/${id}/checkpoint`),
  restoreRevision: (id: string, rev: number) => req<{ rev: number }>('POST', `/api/pages/${id}/history/${rev}/restore`),
  trashList: () => req<any[]>('GET', '/api/trash'),
  emptyTrash: (ids?: string[]) => req<{ deleted: number }>('POST', '/api/trash/empty', { confirm: 'DELETE', ids }),
  search: (q: string) => req<{ id: string; title: string; kind: string; snippet: string }[]>('GET', `/api/search?q=${encodeURIComponent(q)}`),
  dbStamp: (id: string) => req<{ stamp: string }>('GET', `/api/databases/${id}/stamp`),
  database: (id: string, template?: string) => req<{ page: Page; rows: DbRowFull[]; related: DbInfo[]; comments?: CellComments }>('GET', `/api/databases/${id}${template ? `?template=${encodeURIComponent(template)}` : ''}`),
  forms: (dbId: string) => req<DbForm[]>('GET', `/api/databases/${dbId}/forms`),
  addForm: (dbId: string, f: FormInput) => req<DbForm>('POST', `/api/databases/${dbId}/forms`, f),
  saveForm: (dbId: string, id: string, f: FormInput) => req<DbForm>('PUT', `/api/databases/${dbId}/forms/${id}`, f),
  newFormLink: (dbId: string, id: string) => req<DbForm>('POST', `/api/databases/${dbId}/forms/${id}/new-link`),
  deleteForm: (dbId: string, id: string) => req('DELETE', `/api/databases/${dbId}/forms/${id}`),
  automations: (dbId: string) => req<Automation[]>('GET', `/api/databases/${dbId}/automations`),
  addAutomation: (dbId: string, a: AutomationInput) => req<Automation>('POST', `/api/databases/${dbId}/automations`, a),
  saveAutomation: (dbId: string, id: string, a: AutomationInput) => req<Automation>('PUT', `/api/databases/${dbId}/automations/${id}`, a),
  deleteAutomation: (dbId: string, id: string) => req('DELETE', `/api/databases/${dbId}/automations/${id}`),
  runAutomation: (dbId: string, id: string, rowId?: string) => req<Automation>('POST', `/api/databases/${dbId}/automations/${id}/run`, { rowId }),
  rowTemplates: (dbId: string) => req<RowTemplate[]>('GET', `/api/databases/${dbId}/templates`),
  addRowTemplate: (dbId: string, title = '') => req<Page>('POST', `/api/databases/${dbId}/templates`, { title }),
  setDefaultTemplate: (dbId: string, templateId: string | null) => req<RowTemplate[]>('PUT', `/api/databases/${dbId}/templates/default`, { templateId }),
  setTemplateRepeat: (dbId: string, templateId: string, repeat: Repeat | null) => req<RowTemplate[]>('PUT', `/api/databases/${dbId}/templates/${templateId}/repeat`, { repeat }),
  setSchema: (id: string, schema: Column[]) => req('PUT', `/api/databases/${id}/schema`, { schema }),
  setViews: (id: string, views: View[], keepalive = false) => req('PUT', `/api/databases/${id}/views`, { views }, { keepalive }),
  status: () => req<any>('GET', '/api/status'),
  snapshot: () => req<{ name: string }>('POST', '/api/snapshots'),
  importNotion: (file: File) => req<any>('POST', '/api/import/notion', file),
  importNotionApi: (token: string) => req<any>('POST', '/api/import/notion-api', { token }),
  importNotionApiStatus: () => req<any>('GET', '/api/import/notion-api'),
  people: () => req<(PersonInfo & { email: string | null; role: string })[]>('GET', '/api/people'),
  comments: (pageId: string) => req<ThreadList>('GET', `/api/pages/${pageId}/comments`),
  addThread: (pageId: string, b: { body: string; blockId?: string; quote?: string }) =>
    req<{ threadId: string; commentId: string }>('POST', `/api/pages/${pageId}/comments`, b),
  reply: (pageId: string, threadId: string, body: string) => req<{ threadId: string; commentId: string }>('POST', `/api/pages/${pageId}/comments/${threadId}/replies`, { body }),
  editComment: (pageId: string, threadId: string, commentId: string, body: string) => req('PATCH', `/api/pages/${pageId}/comments/${threadId}/${commentId}`, { body }),
  deleteComment: (pageId: string, threadId: string, commentId: string) => req('DELETE', `/api/pages/${pageId}/comments/${threadId}/${commentId}`),
  react: (pageId: string, threadId: string, commentId: string, emoji: string, on: boolean) => req('PUT', `/api/pages/${pageId}/comments/${threadId}/${commentId}/reactions`, { emoji, on }),
  following: (pageId: string) => req<{ following: boolean }>('GET', `/api/pages/${pageId}/follow`),
  follow: (pageId: string, on: boolean) => req<{ following: boolean }>('PUT', `/api/pages/${pageId}/follow`, { on }),
  resolveThread: (pageId: string, threadId: string, resolved: boolean) => req('POST', `/api/pages/${pageId}/comments/${threadId}/resolve`, { resolved }),
  inbox: () => req<{ unread: number; items: InboxItem[] }>('GET', '/api/inbox'),
  inboxRead: (b: { ids?: string[]; all?: boolean; read?: boolean }) => req('POST', '/api/inbox/read', b),
  tokens: () => req<Connections>('GET', '/api/tokens'),
  createToken: (b: { name: string; scopes: Scope[]; expiresInDays?: number }) => req<{ token: string; id: string; name: string; scopes: Scope[] }>('POST', '/api/tokens', b),
  revokeToken: (id: string) => req<{ ok: true }>('DELETE', `/api/tokens/${encodeURIComponent(id)}`),
  upload: async (file: File, pageId?: string) => {
    const fd = new FormData();
    fd.append('file', file);
    if (pageId) fd.append('pageId', pageId);
    return req<{ id: string; url: string }>('POST', '/api/files', fd);
  },
};

export const clientId: string = (() => {
  let id = localStorage.getItem('oyn:client');
  if (!id) {
    id = uuid();
    localStorage.setItem('oyn:client', id);
  }
  return id;
})();

// ---------- crash-safe saving ----------
// Every edit is written to this browser's storage before it is sent, and removed
// only after the server confirms. If the tab crashes or the network drops, the edit
// is sent again next time the page opens.

export type Pending = { pageId: string; baseRev: number; title?: string; content?: any[]; props?: any; at: number };
const PKEY = 'oyn:pending:';

export const pending = {
  get(pageId: string): Pending | null {
    const s = localStorage.getItem(PKEY + pageId);
    return s ? JSON.parse(s) : null;
  },
  set(p: Pending) {
    try {
      localStorage.setItem(PKEY + p.pageId, JSON.stringify(p));
    } catch {
      // storage full: the save still goes to the server, we just lose the local copy
    }
  },
  clear(pageId: string, at: number) {
    const cur = pending.get(pageId);
    if (cur && cur.at === at) localStorage.removeItem(PKEY + pageId);
  },
  all(): Pending[] {
    const out: Pending[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)!;
      if (k.startsWith(PKEY)) out.push(JSON.parse(localStorage.getItem(k)!));
    }
    return out;
  },
};

export type SaveState = 'saved' | 'saving' | 'local' | 'offline' | 'conflict' | 'error';

/** Saves a page title (or other small fields). Kept in browser storage until the server confirms. */
const metaSavers = new Map<string, MetaSaver>();
/** Send any title, icon or cover change still waiting, e.g. before copying a page. */
export const flushMeta = () => Promise.all([...metaSavers.values()].map((m) => m.flush()));

export class MetaSaver {
  private timer: number | null = null;
  private latest: { title?: string; icon?: string | null; cover?: string | null } | null = null;
  constructor(public pageId: string, private onSaved: () => void, private onFail: () => void) {
    metaSavers.set(pageId, this);
    const left = localStorage.getItem('oyn:meta:' + pageId);
    if (left) {
      this.latest = JSON.parse(left);
      void this.flush();
    }
  }
  change(p: { title?: string; icon?: string | null; cover?: string | null }) {
    this.latest = { ...this.latest, ...p };
    try { localStorage.setItem('oyn:meta:' + this.pageId, JSON.stringify(this.latest)); } catch { /* full */ }
    if (this.timer) clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.flush(), 500);
  }
  async flush(keepalive = false) {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    const p = this.latest;
    if (!p) return;
    this.latest = null;
    try {
      await api.patch(this.pageId, p, keepalive);
      if (!this.latest) localStorage.removeItem('oyn:meta:' + this.pageId);
      this.onSaved();
    } catch {
      this.latest = { ...p, ...(this.latest ?? {}) };
      this.onFail();
      this.timer = window.setTimeout(() => void this.flush(), 3000);
    }
  }
}
