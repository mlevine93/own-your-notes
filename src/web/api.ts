// Thin client for the server API, plus the crash-safe save queue.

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
};
export type Column = { id: string; name: string; type: 'title' | 'text' | 'number' | 'checkbox' | 'date' | 'select' | 'multi_select' | 'url' | 'relation'; options?: string[]; relation?: string };
export type View = { id: string; name: string; type: 'table' | 'board' | 'calendar'; groupBy?: string; dateCol?: string; sort?: { col: string; dir: 1 | -1 } | null; filter?: string };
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
  created_at: number;
  updated_at: number;
  gen?: string;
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
    headers: body !== undefined && !(body instanceof Blob) && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {},
    body: body === undefined ? undefined : body instanceof Blob || body instanceof FormData ? body : JSON.stringify(body),
    credentials: 'same-origin',
    ...init,
  });
  const text = await res.text();
  const data = text ? (() => { try { return JSON.parse(text); } catch { return text; } })() : null;
  if (!res.ok) throw new ApiError(res.status, (data && data.error) || res.statusText, data);
  return data as T;
}

export const api = {
  session: () => req<{ needsPassword: boolean; signedIn: boolean }>('GET', '/api/session'),
  login: (password: string) => req('POST', '/api/login', { password }),
  tree: () => req<TreeItem[]>('GET', '/api/tree'),
  page: (id: string) => req<Page>('GET', `/api/pages/${id}`),
  /** The page without opening its live document (for the offline copy). */
  /** The page with the very latest live edits included. */
  pageFresh: (id: string) => req<Page>('GET', `/api/pages/${id}?fresh=1`),
  pageCopy: (id: string) => req<Page>('GET', `/api/pages/${id}?copy=1`),
  backlinks: (id: string) => req<{ id: string; title: string; kind: string }[]>('GET', `/api/pages/${id}/backlinks`),
  create: (b: { parentId?: string | null; title?: string; kind?: 'page' | 'database' | 'synced'; props?: any; template?: boolean }) => req<Page>('POST', '/api/pages', b),
  save: (id: string, b: { baseRev: number; title?: string; content?: any[]; props?: any; clientId: string }, keepalive = false) =>
    req<{ ok: true; rev: number }>('PUT', `/api/pages/${id}`, b, { keepalive }),
  patch: (id: string, b: { title?: string; props?: any; icon?: string | null; cover?: string | null }, keepalive = false) =>
    req<{ ok: true; rev: number }>('PATCH', `/api/pages/${id}`, { ...b, clientId }, { keepalive }),
  move: (id: string, parentId: string | null, position?: number) => req('POST', `/api/pages/${id}/move`, { parentId, position }),
  /** Put a page under parentId, just above `before` (null = at the end). */
  place: (id: string, parentId: string | null, before: string | null) => req('POST', `/api/pages/${id}/move`, { parentId, before }),
  duplicate: (id: string, opts: { asTemplate?: boolean; parentId?: string | null } = {}) => req<Page>('POST', `/api/pages/${id}/duplicate`, opts),
  synced: () => req<{ id: string; preview: string; updated_at: number; usedIn: { id: string; title: string }[] }[]>('GET', '/api/synced'),
  templates: () => req<{ id: string; title: string; icon: string | null; updated_at: number }[]>('GET', '/api/templates'),
  applyTemplate: (id: string, templateId: string) => req('POST', `/api/pages/${id}/apply-template`, { templateId }),
  favorite: (id: string, on: boolean) => req('POST', `/api/pages/${id}/favorite`, { on }),
  trash: (id: string) => req('DELETE', `/api/pages/${id}`),
  restore: (id: string) => req('POST', `/api/pages/${id}/restore`),
  history: (id: string) => req<any[]>('GET', `/api/pages/${id}/history`),
  revision: (id: string, rev: number) => req<any>('GET', `/api/pages/${id}/history/${rev}`),
  restoreRevision: (id: string, rev: number) => req<{ rev: number }>('POST', `/api/pages/${id}/history/${rev}/restore`),
  trashList: () => req<any[]>('GET', '/api/trash'),
  emptyTrash: (ids?: string[]) => req<{ deleted: number }>('POST', '/api/trash/empty', { confirm: 'DELETE', ids }),
  search: (q: string) => req<{ id: string; title: string; kind: string; snippet: string }[]>('GET', `/api/search?q=${encodeURIComponent(q)}`),
  database: (id: string) => req<{ page: Page; rows: { id: string; title: string; props: Record<string, any>; head_rev: number; position: number; updated_at: number }[] }>('GET', `/api/databases/${id}`),
  setSchema: (id: string, schema: Column[]) => req('PUT', `/api/databases/${id}/schema`, { schema }),
  setViews: (id: string, views: View[]) => req('PUT', `/api/databases/${id}/views`, { views }),
  status: () => req<any>('GET', '/api/status'),
  snapshot: () => req<{ name: string }>('POST', '/api/snapshots'),
  importNotion: (file: File) => req<any>('POST', '/api/import/notion', file),
  importNotionApi: (token: string) => req<any>('POST', '/api/import/notion-api', { token }),
  importNotionApiStatus: () => req<any>('GET', '/api/import/notion-api'),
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
    id = crypto.randomUUID();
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
