// Live editing: every open page is a Yjs document shared over a WebSocket (Hocuspocus).
// Edits from all devices merge as they type. Every few seconds the merged state is saved
// as a normal revision through Store.save, so history, search and the Markdown mirror
// keep working exactly as before.
import { Hocuspocus } from '@hocuspocus/server';
import { WebSocketServer } from 'ws';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { randomUUID } from 'node:crypto';
import * as Y from 'yjs';
import { serverEditor } from './editor.js';
import type { Store } from './store.js';
import type { Block } from './convert.js';

export const FRAGMENT = 'document-store';

const ed = serverEditor;

const stripIds = (x: unknown): unknown =>
  Array.isArray(x) ? x.map(stripIds) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).filter(([k]) => k !== 'id').map(([k, v]) => [k, stripIds(v)])) : x;
/** Same content? `live` comes from a Y.Doc; `stored` may lack ids or default props, so normalize it the same way. */
const same = (live: unknown, stored: unknown) => {
  const norm = ed().yDocToBlocks(ed().blocksToYDoc(stored as never, FRAGMENT), FRAGMENT);
  return JSON.stringify(stripIds(live)) === JSON.stringify(stripIds(norm));
};

export class Collab {
  hocuspocus: Hocuspocus;
  private wss = new WebSocketServer({ noServer: true });
  private lastUser = new Map<string, string>();
  private told = new Map<string, boolean>();

  /**
   * `who` names the signed-in person for a WebSocket's cookies (true = the one owner, for tests).
   * `role` says what they may do on a page: no role = can't open it; view or comment = read-only.
   */
  constructor(
    private store: Store,
    private who: (cookieHeader: string | undefined) => string | null | boolean,
    debounceMs = 1500,
    private role: (userId: string, pageId: string) => string | null = () => 'full',
    /** Called after the live document was saved as a new version (used for @-mention notifications). */
    private onSaved?: (pageId: string, userId: string | null, before: Block[], after: Block[]) => void,
  ) {
    this.hocuspocus = new Hocuspocus({
      debounce: debounceMs,
      maxDebounce: 10_000,
      quiet: true,
      // Sign-in is checked at the WebSocket upgrade (same cookie as the rest of the app);
      // access to each page is checked here, when the browser asks for that page.
      onConnect: async ({ documentName, context, connectionConfig }) => {
        const r = this.role((context as any)?.userId ?? 'owner', documentName);
        if (!r) throw new Error('No access to this page');
        if (r === 'view' || r === 'comment') connectionConfig.readOnly = true;
      },
      onLoadDocument: async ({ documentName, document }) => {
        const row = this.store.row(documentName);
        if (!row || row.deleted_at) throw new Error('Page not found');
        this.load(documentName, document);
        return document;
      },
      // Who typed last on each page, so a saved @-mention names the person who wrote it.
      onChange: async ({ documentName, context }) => {
        const u = (context as any)?.userId;
        if (u) this.lastUser.set(documentName, u);
      },
      onStoreDocument: async ({ documentName, document, lastContext }) => {
        this.persist(documentName, document, (lastContext as any)?.clientId);
      },
    });
  }

  /** The generation id browsers use to name their offline copy. */
  gen(pageId: string): string {
    const r = this.store.db.prepare('SELECT gen FROM ydocs WHERE page_id = ?').get(pageId) as { gen: string } | undefined;
    if (r) return r.gen;
    // Create the shared document now so every browser starts from the same one.
    const doc = new Y.Doc();
    this.load(pageId, doc);
    return (this.store.db.prepare('SELECT gen FROM ydocs WHERE page_id = ?').get(pageId) as { gen: string }).gen;
  }

  /** Fill `doc` from storage. If the page changed outside live editing, bring the doc up to date in place. */
  private load(pageId: string, doc: Y.Doc) {
    const page = this.store.get(pageId);
    const row = this.store.db.prepare('SELECT * FROM ydocs WHERE page_id = ?').get(pageId) as any;
    const frag = doc.getXmlFragment(FRAGMENT);
    if (row) {
      Y.applyUpdate(doc, new Uint8Array(row.state));
      if (row.rev !== page.head_rev) {
        const current = ed().yDocToBlocks(doc, FRAGMENT);
        if (!same(current, page.content)) doc.transact(() => ed().blocksToYXmlFragment(page.content as never, frag), 'server');
      }
      this.saveState(pageId, doc, page.head_rev, row.gen);
    } else {
      if (page.content.length) doc.transact(() => ed().blocksToYXmlFragment(page.content as never, frag), 'server');
      this.saveState(pageId, doc, page.head_rev, randomUUID());
    }
  }

  private saveState(pageId: string, doc: Y.Doc, rev: number, gen?: string) {
    const state = Buffer.from(Y.encodeStateAsUpdate(doc));
    if (gen) {
      this.store.db
        .prepare('INSERT INTO ydocs (page_id, gen, state, rev, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(page_id) DO UPDATE SET state = excluded.state, rev = excluded.rev, updated_at = excluded.updated_at')
        .run(pageId, gen, state, rev, Date.now());
    } else {
      this.store.db.prepare('UPDATE ydocs SET state = ?, rev = ?, updated_at = ? WHERE page_id = ?').run(state, rev, Date.now(), pageId);
    }
  }

  /** Save the merged document as a revision (only when its content actually changed). */
  persist(pageId: string, doc: Y.Doc, clientId?: string) {
    const row = this.store.row(pageId);
    if (!row) return;
    const blocks = ed().yDocToBlocks(doc, FRAGMENT) as Block[];
    let rev = row.head_rev;
    const before = this.store.get(pageId).content;
    if (!same(blocks, before)) {
      const r = this.store.save(pageId, { baseRev: row.head_rev, content: blocks, clientId: `live:${clientId ?? 'unknown'}`, userId: this.lastUser.get(pageId) ?? null });
      if (r.ok) {
        rev = r.rev;
        try {
          this.onSaved?.(pageId, this.lastUser.get(pageId) ?? null, before, blocks);
        } catch (e) {
          console.error('Could not record mentions:', e); // the words are saved; never fail the save over this
        }
      }
    }
    this.saveState(pageId, doc, rev);
  }

  /** Write one open document to storage now, so a copy or download has the latest words. */
  flush(pageId: string) {
    const loaded = this.hocuspocus.documents.get(pageId);
    if (loaded) this.persist(pageId, loaded);
  }

  /** After a change made outside live editing (restore, import, old clients), update open documents. */
  async refresh(pageId: string) {
    const loaded = this.hocuspocus.documents.get(pageId);
    if (!loaded) return; // brought up to date next time it opens
    const page = this.store.get(pageId);
    const current = ed().yDocToBlocks(loaded, FRAGMENT);
    if (!same(current, page.content)) {
      loaded.transact(() => ed().blocksToYXmlFragment(page.content as never, loaded.getXmlFragment(FRAGMENT)), 'server');
    }
    this.saveState(pageId, loaded, page.head_rev);
  }

  attach(server: Server) {
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => this.upgrade(req, socket, head));
  }

  /** Live connections right now (the hosted server closes a customer's notes only when this is 0). */
  connections() {
    let n = 0;
    for (const [, doc] of this.hocuspocus.documents) n += doc.connections.size;
    return n;
  }

  /** Takes a WebSocket upgrade for /collab; ignores any other path. */
  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname !== '/collab') return;
      const who = this.who(req.headers.cookie);
      const userId = who === true ? 'owner' : who || null;
      if (!userId) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
        const request = new Request(`http://localhost${req.url}`, { headers });
        const conn = this.hocuspocus.handleConnection(ws as never, request, { clientId: url.searchParams.get('client') ?? undefined, userId });
        ws.on('message', (data: Buffer | ArrayBuffer | Buffer[]) => {
          const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
          conn.handleMessage(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
        });
        ws.on('close', (code: number, reason: Buffer) => conn.handleClose({ code, reason: reason.toString() }));
        ws.on('pong', () => conn.touch());
        ws.on('error', () => undefined);
      });
  }

  /**
   * After sharing changes: people who lost access are disconnected, people who can now only read
   * become read-only, and both are told so their page reloads with the new access.
   */
  recheck() {
    for (const [name, doc] of this.hocuspocus.documents) {
      for (const conn of [...doc.connections.keys()]) {
        const userId = ((conn as any).context?.userId as string | undefined) ?? 'owner';
        const r = this.role(userId, name);
        const readOnly = r === 'view' || r === 'comment';
        if (!r) {
          conn.sendStateless('access-changed');
          conn.close();
        } else if (conn.readOnly !== readOnly) {
          conn.readOnly = readOnly;
          conn.sendStateless('access-changed');
        }
      }
    }
  }

  /**
   * A page that is open somewhere went to the trash (or came back): tell those editors, so nobody keeps
   * typing into a trashed page without knowing. Their words are still saved as versions either way.
   */
  trashState() {
    for (const [name, doc] of this.hocuspocus.documents) {
      const trashed = !!this.store.row(name)?.deleted_at;
      if ((this.told.get(name) ?? false) === trashed) continue;
      this.told.set(name, trashed);
      for (const conn of doc.connections.keys()) conn.sendStateless(trashed ? 'trashed' : 'restored');
    }
  }

  /** Write every open document to storage now (used on shutdown). */
  async flushAll() {
    for (const [name, doc] of this.hocuspocus.documents) this.persist(name, doc);
  }
}
