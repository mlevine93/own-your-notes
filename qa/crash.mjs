// Kill -9 the server 12 times while 6 writers create, rename and edit pages. Every write the
// server said OK to must still be there after each restart, and the database must be intact.
import { server, api, para, port, tmpDir, sleep, report, Database } from './lib.mjs';
import path from 'node:path';

const R = report('crash'), PORT = port(), DATA = tmpDir('crash'), A = api(PORT);
const ROUNDS = Number(process.env.QA_CRASH_ROUNDS) || 12;
const acked = new Map(); // id -> { title, text }
// A write the server applied but whose answer was cut off by the kill counts as fine too: the page may
// hold the acknowledged state or the one after it, never anything older.
const next = new Map();
const missing = async () => {
  let lost = 0;
  for (const [id, want] of acked) {
    const r = await A('GET', `/api/pages/${id}`);
    const has = (w) => w && r.s === 200 && r.b.title === w.title && JSON.stringify(r.b.content).includes(w.text);
    if (!has(want) && !has(next.get(id))) {
      lost++;
      if (lost <= 3) console.error('missing', id, JSON.stringify(want), r.s, r.b?.title, JSON.stringify(r.b?.content ?? r.b).slice(0, 120));
    }
  }
  return lost;
};
let total = 0, lostDuring = 0;
for (let round = 0; round < ROUNDS; round++) {
  const srv = server(DATA, PORT); await srv.ready;
  lostDuring += await missing();
  let stop = false;
  const workers = [...Array(6)].map(async (_, w) => {
    while (!stop) {
      try {
        const n = total++;
        const c = await A('POST', '/api/pages', { title: `p${n}`, content: [para(`body ${n}`)] });
        if (c.s !== 201) continue;
        acked.set(c.b.id, { title: `p${n}`, text: `body ${n}` });
        next.set(c.b.id, { title: `p${n}-renamed`, text: `body ${n}` });
        const pr = await A('PATCH', `/api/pages/${c.b.id}`, { title: `p${n}-renamed`, clientId: 'w' + w });
        if (pr.s === 200) acked.set(c.b.id, { title: `p${n}-renamed`, text: `body ${n}` });
        next.set(c.b.id, { title: `p${n}-renamed`, text: `edited ${n}` });
        const put = await A('PUT', `/api/pages/${c.b.id}`, { baseRev: pr.b?.rev ?? 1, content: [para(`edited ${n}`)], clientId: 'w' + w });
        if (put.s === 200) acked.set(c.b.id, { title: `p${n}-renamed`, text: `edited ${n}` });
        next.delete(c.b.id);
      } catch { /* the server was killed mid-request: not acknowledged */ }
    }
  });
  await sleep(300 + Math.random() * 1500);
  await srv.stop('SIGKILL');
  stop = true;
  await Promise.all(workers);
}
const srv = server(DATA, PORT); await srv.ready;
const lost = await missing();
await srv.stop();
const db = new (Database())(path.join(DATA, 'notes.db'), { readonly: true });
const integ = db.pragma('integrity_check', { simple: true });
db.close();
R.ok(`${ROUNDS} kill -9 rounds: no acknowledged write lost`, lost === 0 && lostDuring === 0, `${acked.size} writes acknowledged, ${lost} missing at the end, ${lostDuring} missing between rounds`);
R.ok('database intact after the crashes', integ === 'ok', integ);
R.finish();
