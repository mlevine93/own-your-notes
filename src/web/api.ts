// Thin client for the server API, plus the crash-safe save queue.

export type TreeItem = {
  id: string;
  parent_id: string | null;
  kind: 'page' | 'database';
  title: string;
  icon: string | null;
  position: number;
  updated_at: number;
  is_row: boolean;
};
export type Column = { id: string; name: string; type: 'title' | 'text' | 'number' | 'checkbox' | 'date' | 'select' | 'multi_select' | 'url'; options?: string[] };
export type Page = {
  id: string;
  parent_id: string | null;
  kind: 'page' | 'database';
  title: string;
  icon: string | null;
  head_rev: number;
  content: any[];
  props: Record<string, any> | null;
  schema: Column[] | null;
  created_at: number;
  updated_at: number;
};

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
  create: (b: { parentId?: string | null; title?: string; kind?: 'page' | 'database'; props?: any }) => req<Page>('POST', '/api/pages', b),
  save: (id: string, b: { baseRev: number; title?: string; content?: any[]; props?: any; clientId: string }, keepalive = false) =>
    req<{ ok: true; rev: number }>('PUT', `/api/pages/${id}`, b, { keepalive }),
  move: (id: string, parentId: string | null, position?: number) => req('POST', `/api/pages/${id}/move`, { parentId, position }),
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
  status: () => req<any>('GET', '/api/status'),
  snapshot: () => req<{ name: string }>('POST', '/api/snapshots'),
  importNotion: (file: File) => req<any>('POST', '/api/import/notion', file),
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

export type SaveState = 'saved' | 'saving' | 'offline' | 'conflict' | 'error';

/** One saver per open page. Sends at most one request at a time, always the newest state. */
export class Saver {
  baseRev: number;
  state: SaveState = 'saved';
  private timer: number | null = null;
  private inflight: Promise<void> | null = null;
  private latest: Pending | null = null;
  private retryMs = 1000;
  onState: (s: SaveState, info?: string) => void = () => {};
  onRev: (rev: number) => void = () => {};

  constructor(public pageId: string, baseRev: number) {
    this.baseRev = baseRev;
  }

  private set(s: SaveState, info?: string) {
    this.state = s;
    this.onState(s, info);
  }

  /** Record a change. It is on disk in the browser immediately and sent shortly after. */
  change(patch: { title?: string; content?: any[]; props?: any }) {
    const prev = this.latest ?? pending.get(this.pageId);
    this.latest = { ...(prev && prev.baseRev === this.baseRev ? prev : {}), ...patch, pageId: this.pageId, baseRev: this.baseRev, at: Date.now() };
    pending.set(this.latest);
    if (this.state !== 'conflict') this.set('saving');
    if (this.timer) clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.flush(), 700);
  }

  get dirty() {
    return !!this.latest || !!this.inflight;
  }

  async flush(keepalive = false): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.inflight) {
      await this.inflight;
      if (this.latest) return this.flush(keepalive);
      return;
    }
    const p = this.latest;
    if (!p) return;
    this.latest = null;
    this.inflight = (async () => {
      try {
        const r = await api.save(this.pageId, { baseRev: this.baseRev, title: p.title, content: p.content, props: p.props, clientId }, keepalive);
        this.baseRev = r.rev;
        this.onRev(r.rev);
        pending.clear(this.pageId, p.at);
        // newer edits made while this one was in flight carry the old baseRev; fix it up
        if (this.latest) {
          this.latest.baseRev = r.rev;
          pending.set(this.latest);
        }
        this.retryMs = 1000;
        if (!this.latest) this.set('saved');
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          pending.clear(this.pageId, p.at);
          this.set('conflict', 'This page was changed somewhere else. Your version is kept in History.');
          return;
        }
        if (e instanceof ApiError && e.status === 404) {
          this.set('error', 'This page no longer exists. Your last edit is kept in this browser.');
          return;
        }
        // Network or server trouble: keep the edit and try again.
        if (!this.latest) this.latest = p;
        this.set('offline', 'Not saved to the server yet. Kept in this browser and retrying.');
        const wait = this.retryMs;
        this.retryMs = Math.min(this.retryMs * 2, 30000);
        this.timer = window.setTimeout(() => void this.flush(), wait);
      } finally {
        this.inflight = null;
      }
    })();
    await this.inflight;
    if (this.latest && this.state !== 'offline' && this.state !== 'conflict') return this.flush(keepalive);
  }
}
