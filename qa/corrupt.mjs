// A damaged or missing database must never start as an empty app: the server refuses with restore
// steps, and the backups and Markdown copy are left untouched.
import { server, api, para, port, tmpDir, sleep, report } from './lib.mjs';
import fs from 'node:fs';
import path from 'node:path';

const R = report('corrupt'), PORT = port();
const seed = tmpDir('corrupt-seed');
{
  const srv = server(seed, PORT); await srv.ready; const A = api(PORT);
  for (let i = 0; i < 300; i++) await A('POST', '/api/pages', { title: 'page ' + i, content: [para('hello '.repeat(200) + i)] });
  await A('POST', '/api/snapshots');
  await sleep(2500); // Markdown copy
  await srv.stop();
}
const size = fs.statSync(path.join(seed, 'notes.db')).size;
const cases = {
  'damaged middle': (d) => { const fd = fs.openSync(d + '/notes.db', 'r+'); fs.writeSync(fd, Buffer.alloc(4096, 0x41), 0, 4096, Math.floor(size / 2 / 4096) * 4096); fs.closeSync(fd); },
  'garbage header': (d) => { const fd = fs.openSync(d + '/notes.db', 'r+'); fs.writeSync(fd, Buffer.from('garbage!garbage!'), 0, 16, 0); fs.closeSync(fd); },
  'cut short': (d) => fs.truncateSync(d + '/notes.db', Math.floor(size / 3)),
  'zero bytes': (d) => fs.truncateSync(d + '/notes.db', 0),
  'missing': (d) => fs.rmSync(d + '/notes.db'),
};
const count = (d, sub) => fs.readdirSync(path.join(d, sub), { recursive: true }).length;
for (const [name, damage] of Object.entries(cases)) {
  const d = tmpDir('corrupt');
  fs.cpSync(seed, d, { recursive: true });
  damage(d);
  const before = [count(d, 'backups'), count(d, 'markdown')];
  const srv = server(d, PORT);
  const started = await srv.ready.then(() => true, () => false);
  await srv.stop('SIGKILL');
  const log = srv.log();
  const after = [count(d, 'backups'), count(d, 'markdown')];
  R.ok(`${name}: refused to start`, !started, started ? 'server started' : 'exit ' + srv.exitCode_);
  R.ok(`${name}: message says how to restore`, /backups/i.test(log) && /notes-/.test(log), log.trim().split('\n')[0]?.slice(0, 160));
  R.ok(`${name}: backups and Markdown copy untouched`, before.join() === after.join(), `${before} -> ${after}`);
}
// Fresh folder still starts empty.
{
  const srv = server(tmpDir('corrupt-fresh'), PORT);
  R.ok('a brand-new empty folder still starts', await srv.ready.then(() => true, () => false));
  await srv.stop();
}
R.finish();
