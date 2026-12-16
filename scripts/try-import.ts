import { openDb } from '../src/server/db.js';
import { Store } from '../src/server/store.js';
import { Files } from '../src/server/files.js';
import { extractNotionExport } from '../src/server/import/unzip.js';
import { importNotionFolder } from '../src/server/import/notion.js';
import fs from 'node:fs';
const [zip, dataDir] = process.argv.slice(2);
fs.rmSync(dataDir, { recursive: true, force: true });
const db = openDb(dataDir); const store = new Store(db); const files = new Files(db, dataDir);
const dir = await extractNotionExport(zip, dataDir + '/tmp-import');
const t = Date.now();
const rep = await importNotionFolder(store, files, dir);
console.log(JSON.stringify({ ...rep, warnings: rep.warnings.slice(0, 15), warningCount: rep.warnings.length, ms: Date.now() - t }, null, 1));
const tree = store.tree();
const top = tree.filter((p: any) => !p.parent_id);
const show = (id: string | null, d: number) => { for (const p of tree.filter((x: any) => x.parent_id === id).slice(0, 6)) { console.log('  '.repeat(d) + `${p.kind === 'database' ? '[DB] ' : ''}${p.title}`); if (d < 2) show(p.id, d + 1); } };
show(null, 0);
const dbp: any = tree.find((p: any) => p.kind === 'database');
if (dbp) { const d = store.database(dbp.id); console.log(d.page.schema, d.rows.length, d.rows[0]); }
