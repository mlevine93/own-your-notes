// HTTP API + static web app.
import { Hono, type Context } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import yazl from 'yazl';
import { openDb } from './db.js';
import { Store, NotFound, BadRequest, type Column } from './store.js';
import { Files } from './files.js';
import { Mirror, Snapshots } from './mirror.js';
import { extractNotionExport } from './import/unzip.js';
import { importNotionFolder, type ImportReport } from './import/notion.js';
import { layout, pageMarkdown, databaseCsv } from './render.js';
import { Collab } from './collab.js';

export type AppOptions = {
  dataDir: string;
  webDir?: string;
  password?: string;
  mirrorDelayMs?: number;
  snapshotEveryMs?: number;
  collabDebounceMs?: number;
};

export function createApp(opts: AppOptions) {
  const db = openDb(opts.dataDir);
  const store = new Store(db);
  const files = new Files(db, opts.dataDir);
  const mirror = new Mirror(store, files, opts.dataDir, opts.mirrorDelayMs ?? 1500);
  const snapshots = new Snapshots(store, opts.dataDir, 14, opts.snapshotEveryMs ?? 24 * 3600 * 1000);
  const importsDir = path.join(opts.dataDir, 'imports');
  fs.mkdirSync(importsDir, { recursive: true });

  // Signing key for login cookies, created once per data folder.
  const keyFile = path.join(opts.dataDir, 'secret.key');
  if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, randomUUID() + randomUUID(), { mode: 0o600 });
  const secret = fs.readFileSync(keyFile, 'utf8');
  const sign = (v: string) => v + '.' + createHmac('sha256', secret).update(v).digest('base64url');
  const verify = (s?: string) => {
    if (!s) return false;
    const i = s.lastIndexOf('.');
    const good = Buffer.from(sign(s.slice(0, i)));
    const got = Buffer.from(s);
    return good.length === got.length && timingSafeEqual(good, got);
  };

  const collab = new Collab(
    store,
    (cookieHeader) => {
      if (!opts.password) return true;
      const m = (cookieHeader ?? '').match(/(?:^|;\s*)oyn=([^;]+)/);
      return !!m && verify(decodeURIComponent(m[1]));
    },
    opts.collabDebounceMs ?? 1500,
  );

  const app = new Hono();

  app.onError((err, c) => {
    if (err instanceof NotFound) return c.json({ error: err.message }, 404);
    if (err instanceof BadRequest) return c.json({ error: err.message }, 400);
    console.error(err);
    return c.json({ error: 'Something went wrong on the server. Your notes were not changed.' }, 500);
  });

  // ----- auth (only when a password is configured) -----
  app.get('/api/session', (c) => c.json({ needsPassword: !!opts.password, signedIn: !opts.password || verify(getCookie(c, 'oyn')) }));
  app.post('/api/login', async (c) => {
    const { password }: any = await c.req.json().catch(() => ({ password: "" }));
    if (!opts.password) return c.json({ ok: true });
    const a = Buffer.from(String(password ?? ''));
    const b = Buffer.from(opts.password);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return c.json({ error: 'Wrong password' }, 401);
    setCookie(c, 'oyn', sign(`u:${Date.now()}`), { httpOnly: true, sameSite: 'Lax', path: '/', maxAge: 60 * 60 * 24 * 90 });
    return c.json({ ok: true });
  });
  app.post('/api/logout', (c) => {
    deleteCookie(c, 'oyn', { path: '/' });
    return c.json({ ok: true });
  });
  const guard = async (c: Context, next: () => Promise<void>) => {
    if (opts.password && !verify(getCookie(c, 'oyn'))) return c.json({ error: 'Sign in first' }, 401);
    await next();
  };
  app.use('/api/*', async (c, next) => {
    if (c.req.path === '/api/session' || c.req.path === '/api/login' || c.req.path === '/api/health') return next();
    return guard(c, next) as never;
  });
  app.use('/files/*', guard as never);

  app.get('/api/health', (c) => c.json({ ok: true }));

  // ----- pages -----
  app.get('/api/tree', (c) => c.json(store.tree()));
  app.post('/api/pages', async (c) => {
    const b: any = await c.req.json();
    const page = store.create({
      parentId: b.parentId ?? null,
      title: typeof b.title === 'string' ? b.title : '',
      kind: b.kind === 'database' ? 'database' : 'page',
      props: b.props ?? null,
      content: Array.isArray(b.content) ? b.content : [],
    });
    return c.json(page, 201);
  });
  app.get('/api/pages/:id', (c) => {
    const page = store.get(c.req.param('id'));
    return c.json({ ...page, gen: collab.gen(page.id) });
  });
  // Title, icon and database values. Last write wins; every write is still a version in History.
  app.patch('/api/pages/:id', async (c) => {
    const b: any = await c.req.json();
    const id = c.req.param('id');
    const row = store.row(id);
    if (!row) throw new NotFound('Page not found');
    const r = store.save(id, {
      baseRev: row.head_rev,
      ...(typeof b.title === 'string' ? { title: b.title } : {}),
      ...(b.icon !== undefined ? { icon: b.icon } : {}),
      ...(b.props && typeof b.props === 'object' ? { props: { ...(row.props ? JSON.parse(row.props) : {}), ...b.props } } : {}),
      clientId: typeof b.clientId === 'string' ? `meta:${b.clientId}` : undefined,
    });
    return c.json(r);
  });
  app.put('/api/pages/:id', async (c) => {
    const b: any = await c.req.json();
    if (typeof b.baseRev !== 'number') throw new BadRequest('baseRev is required');
    if (b.content !== undefined && !Array.isArray(b.content)) throw new BadRequest('content must be a list of blocks');
    const r = store.save(c.req.param('id'), b);
    if (r.ok) await collab.refresh(c.req.param('id'));
    return c.json(r, r.ok ? 200 : 409);
  });
  app.post('/api/pages/:id/move', async (c) => {
    const b: any = await c.req.json();
    store.move(c.req.param('id'), b.parentId ?? null, typeof b.position === 'number' ? b.position : undefined);
    return c.json({ ok: true });
  });
  app.delete('/api/pages/:id', (c) => {
    store.trash(c.req.param('id'));
    return c.json({ ok: true });
  });
  app.post('/api/pages/:id/restore', (c) => {
    store.restore(c.req.param('id'));
    return c.json({ ok: true });
  });
  app.get('/api/pages/:id/history', (c) => c.json(store.history(c.req.param('id'))));
  app.get('/api/pages/:id/history/:rev', (c) => c.json(store.revision(c.req.param('id'), Number(c.req.param('rev')))));
  app.post('/api/pages/:id/history/:rev/restore', async (c) => {
    const r = store.restoreRevision(c.req.param('id'), Number(c.req.param('rev')));
    await collab.refresh(c.req.param('id'));
    return c.json(r);
  });
  app.get('/api/pages/:id/markdown', async (c) => {
    const id = c.req.param('id');
    const paths = layout(store);
    const md = await pageMarkdown(store, id, paths, (fid, name) => `/files/${fid}/${encodeURIComponent(name)}`);
    return c.text(md);
  });

  app.get('/api/trash', (c) => c.json(store.trashList()));
  app.post('/api/trash/empty', async (c) => {
    const b: any = await c.req.json().catch(() => ({}));
    if (b.confirm !== 'DELETE') throw new BadRequest('Type DELETE to confirm');
    snapshots.take(); // one last safety copy before the only hard delete in the app
    return c.json({ deleted: store.emptyTrash(Array.isArray(b.ids) ? b.ids : undefined) });
  });

  app.get('/api/search', (c) => c.json(store.search(c.req.query('q') ?? '')));

  // ----- databases -----
  app.get('/api/databases/:id', (c) => c.json(store.database(c.req.param('id'))));
  app.put('/api/databases/:id/schema', async (c) => {
    const b: any = await c.req.json();
    store.setSchema(c.req.param('id'), b.schema as Column[]);
    return c.json({ ok: true });
  });
  app.put('/api/databases/:id/views', async (c) => {
    const b: any = await c.req.json();
    store.setViews(c.req.param('id'), b.views);
    return c.json({ ok: true });
  });
  app.get('/api/databases/:id/csv', (c) => {
    c.header('Content-Disposition', `attachment; filename="database.csv"`);
    return c.body(databaseCsv(store, c.req.param('id')), 200, { 'Content-Type': 'text/csv; charset=utf-8' });
  });

  // ----- files -----
  app.post('/api/files', async (c) => {
    const form = await c.req.formData();
    const f = form.get('file');
    if (!(f instanceof File)) throw new BadRequest('No file');
    if (f.size > 200 * 1024 * 1024) throw new BadRequest('Files up to 200 MB for now');
    const row = files.put(Buffer.from(await f.arrayBuffer()), f.name || 'file', (form.get('pageId') as string) || null, f.type || undefined);
    return c.json({ id: row.id, url: Files.url(row) });
  });
  app.get('/files/:id/:name', (c) => {
    const f = files.get(c.req.param('id'));
    if (!f || !fs.existsSync(f.path)) return c.text('Not found', 404);
    const stream = Readable.toWeb(fs.createReadStream(f.path)) as ReadableStream;
    const safeInline = /^(image\/(png|jpeg|gif|webp)|video\/|audio\/|application\/pdf)/.test(f.mime);
    return c.body(stream, 200, {
      'Content-Type': safeInline ? f.mime : 'application/octet-stream',
      'Content-Length': String(f.size),
      'Content-Disposition': `${safeInline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      'Cache-Control': 'private, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    });
  });

  // ----- import -----
  let importing = false;
  app.post('/api/import/notion', async (c) => {
    if (importing) return c.json({ error: 'An import is already running' }, 409);
    importing = true;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const zipPath = path.join(importsDir, `notion-${stamp}.zip`);
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-import-'));
    try {
      if (!c.req.raw.body) throw new BadRequest('Send the Notion export .zip as the request body');
      await pipeline(Readable.fromWeb(c.req.raw.body as never), fs.createWriteStream(zipPath));
      if (fs.statSync(zipPath).size === 0) throw new BadRequest('The upload was empty');
      snapshots.take(); // safety copy before a large change
      let report: ImportReport;
      try {
        await extractNotionExport(zipPath, work);
      } catch (e) {
        throw new BadRequest(`That file could not be opened as a zip: ${(e as Error).message}`);
      }
      report = await importNotionFolder(store, files, work);
      return c.json(report);
    } finally {
      importing = false;
      fs.rmSync(work, { recursive: true, force: true });
    }
  });

  // ----- export & safety status -----
  app.get('/api/export', async (c) => {
    await mirror.sync();
    const zip = new yazl.ZipFile();
    const addDir = (abs: string, rel: string) => {
      for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
        const a = path.join(abs, e.name);
        const r = `${rel}/${e.name}`;
        if (e.isDirectory()) addDir(a, r);
        else if (!e.name.endsWith('.tmp')) zip.addFile(a, r);
      }
    };
    addDir(mirror.dir, 'Own Your Notes export/Markdown');
    // Raw database copy so the export can be restored exactly.
    const snap = path.join(os.tmpdir(), `oyn-export-${randomUUID()}.db`);
    db.prepare('VACUUM INTO ?').run(snap);
    zip.addFile(snap, 'Own Your Notes export/notes.db');
    for (const f of files.all()) if (fs.existsSync(f.path)) zip.addFile(f.path, `Own Your Notes export/files/${f.sha256}`);
    zip.addBuffer(
      Buffer.from(
        'This folder is a full copy of your notes.\n\n' +
          '- Markdown/ has every page as a .md file and every database as a .csv file. Open them in any text editor.\n' +
          '- notes.db is the complete database (pages, every saved version, trash). Put it in a data folder to restore.\n' +
          '- files/ has your attachments, named by their SHA-256 hash.\n',
      ),
      'Own Your Notes export/READ ME.txt',
    );
    zip.end();
    zip.outputStream.on('end', () => fs.rmSync(snap, { force: true }));
    const day = new Date().toISOString().slice(0, 10);
    return c.body(Readable.toWeb(zip.outputStream as Readable) as ReadableStream, 200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="own-your-notes-${day}.zip"`,
    });
  });

  app.get('/api/status', (c) =>
    c.json({
      ...store.stats(),
      mirror: { dir: mirror.dir, lastRun: mirror.lastRun },
      snapshots: { dir: snapshots.dir, list: snapshots.list() },
      dataDir: path.resolve(opts.dataDir),
    }),
  );
  app.post('/api/snapshots', (c) => c.json({ name: snapshots.take() }));

  // ----- web app -----
  if (opts.webDir && fs.existsSync(opts.webDir)) {
    const webRoot = path.resolve(opts.webDir);
    const types: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
    app.get('*', (c) => {
      const rel = decodeURIComponent(c.req.path);
      let file = path.resolve(webRoot, '.' + rel);
      if (!file.startsWith(webRoot) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(webRoot, 'index.html');
      const ext = path.extname(file);
      return c.body(fs.readFileSync(file), 200, {
        'Content-Type': types[ext] ?? 'application/octet-stream',
        'Cache-Control': rel.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      });
    });
  }

  const close = async () => {
    await collab.flushAll();
    await collab.hocuspocus.destroy().catch(() => undefined);
    snapshots.stop();
    db.close();
  };
  return { app, store, files, mirror, snapshots, db, collab, close };
}
