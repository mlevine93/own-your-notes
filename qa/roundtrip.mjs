// Full export, then restore it the way the export's READ ME says, into a new folder. Pages, trash,
// history, files and the Markdown copy must all come back the same.
import { server, api, port, tmpDir, sleep, report, ROOT } from './lib.mjs';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const R = report('roundtrip'), PORT = port(), A = api(PORT), base = `http://127.0.0.1:${PORT}`;
const src = tmpDir('rt-a'), dst = tmpDir('rt-b'), unzip = tmpDir('rt-unzip');
let srv = server(src, PORT); await srv.ready;
const fd = new FormData();
fd.append('file', new Blob([fs.readFileSync(path.join(ROOT, 'src/web/public/icons/maskable-512.png'))], { type: 'image/png' }), 'pic.png');
const up = await (await fetch(base + '/api/files', { method: 'POST', body: fd })).json();
const parent = (await A('POST', '/api/pages', { title: 'Parent ✨ / slash', content: [{ type: 'heading', props: { level: 1 }, content: [{ type: 'text', text: 'Hi', styles: {} }] }, { type: 'image', props: { url: up.url } }] })).b;
const child = (await A('POST', '/api/pages', { parentId: parent.id, title: 'Child', content: [{ type: 'checkListItem', props: { checked: true }, content: [{ type: 'text', text: 'done', styles: { bold: true } }] }] })).b;
const db = (await A('POST', '/api/pages', { kind: 'database', title: 'Tasks' })).b;
await A('PUT', `/api/databases/${db.id}/schema`, { schema: [{ id: 'title', name: 'Name', type: 'title' }, { id: 'n', name: 'Num', type: 'number' }] });
await A('POST', '/api/pages', { parentId: db.id, title: 'Row 1', props: { n: 5 } });
await A('PUT', `/api/pages/${child.id}`, { baseRev: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'v2', styles: {} }] }] });
await A('DELETE', `/api/pages/${child.id}`);
const snap = async () => ({ tree: (await A('GET', '/api/tree')).b, trash: (await A('GET', '/api/trash')).b, hist: (await A('GET', `/api/pages/${child.id}/history`)).b });
const before = await snap();
const zip = path.join(unzip, 'export.zip');
fs.writeFileSync(zip, Buffer.from(await (await fetch(base + '/api/export')).arrayBuffer()));
await srv.stop();
execFileSync('unzip', ['-q', zip, '-d', unzip], { env: { ...process.env, LC_ALL: 'C.UTF-8' } });
const ex = path.join(unzip, 'Own Your Notes export');
fs.mkdirSync(path.join(dst, 'files'), { recursive: true });
fs.copyFileSync(path.join(ex, 'notes.db'), path.join(dst, 'notes.db'));
for (const f of fs.readdirSync(path.join(ex, 'files'))) fs.copyFileSync(path.join(ex, 'files', f), path.join(dst, 'files', f));
srv = server(dst, PORT); await srv.ready;
const after = await snap();
const img = await fetch(base + up.url);
const norm = (x) => JSON.stringify([x.tree.map((t) => [t.id, t.title, t.parent_id]).sort(), x.trash.map((t) => t.id), x.hist.length]);
R.ok('export has notes.db, files, Markdown and a READ ME', ['notes.db', 'files', 'Markdown'].every((f) => fs.existsSync(path.join(ex, f))) && fs.readdirSync(ex).some((f) => /read ?me/i.test(f)), fs.readdirSync(ex).join(', '));
R.ok('pages, trash and history come back the same', norm(before) === norm(after));
R.ok('uploaded image comes back', img.status === 200 && (await img.arrayBuffer()).byteLength > 1000, 'HTTP ' + img.status);
await sleep(3000); // Markdown copy rebuilt in the new folder
let same = true;
try { execFileSync('diff', ['-r', path.join(ex, 'Markdown'), path.join(dst, 'markdown')]); } catch { same = false; }
R.ok('Markdown copy rebuilt identically after restore', same);
await srv.stop();
R.finish();
