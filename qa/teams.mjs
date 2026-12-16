// Teams, sharing and AI access, tried the way a curious coworker or a guest would: every way in to a page
// they weren't given (API, search, history, files, links, the live-editing socket, the REST API and MCP with
// their own token, and AI questions) must say no, and must not leak a word of it.
import { server, port, tmpDir, sleep, report, ROOT } from './lib.mjs';
import { spawn } from 'node:child_process';
import path from 'node:path';

const R = report('teams'), PORT = port(), AIPORT = port(), base = `http://127.0.0.1:${PORT}`;
const fake = spawn('npx', ['tsx', 'test/fake-anthropic.ts', String(AIPORT)], { cwd: ROOT, stdio: 'ignore' });
for (let i = 0; i < 200; i++) { if (await fetch(`http://127.0.0.1:${AIPORT}/health`).then((r) => r.ok, () => false)) break; await sleep(100); }
const srv = server(tmpDir('teams'), PORT, { OYN_ANTHROPIC_BASE_URL: `http://127.0.0.1:${AIPORT}` }); await srv.ready;

/** One signed-in person: keeps their cookie. */
function person(name) {
  let cookie = '';
  const call = async (m, u, b, extra = {}) => {
    const r = await fetch(base + u, { method: m, headers: { 'content-type': 'application/json', cookie, ...extra }, body: b === undefined ? undefined : typeof b === 'string' ? b : JSON.stringify(b), redirect: 'manual' });
    for (const c of r.headers.getSetCookie?.() ?? []) { const [kv] = c.split(';'); const [k] = kv.split('='); cookie = [...cookie.split('; ').filter((x) => x && !x.startsWith(k + '=')), kv].join('; '); }
    const text = await r.text();
    let body; try { body = JSON.parse(text); } catch { body = text; }
    return { s: r.status, b: body, text };
  };
  return { name, call, cookie: () => cookie };
}
const para = (t) => ({ type: 'paragraph', content: [{ type: 'text', text: t, styles: {} }] });
const SECRET = 'quokkasecret';    // only in the owner's private page
const RSECRET = 'wombatsecret';   // only in a restricted page inside a shared page
const GSECRET = 'platypusnote';   // in a workspace page the guest wasn't given

// ---- setup: owner turns on accounts, invites a member, shares one page with a guest ----
const owner = person('owner');
await owner.call('POST', '/api/setup', { name: 'Olive', email: 'olive@example.com', password: 'owner-pass-1' });
const wsId = (await owner.call('GET', '/api/workspaces')).b[0].id;
const priv = (await owner.call('POST', '/api/pages', { title: 'Owner private', content: [para(`salary notes ${SECRET}`)] })).b;
const team = (await owner.call('POST', '/api/pages', { title: 'Team wiki', section: 'workspace', content: [para(`welcome ${GSECRET}`)] })).b;
const hidden = (await owner.call('POST', '/api/pages', { parentId: team.id, title: 'Hidden child', content: [para(`board only ${RSECRET}`)] })).b;
await owner.call('PUT', `/api/pages/${hidden.id}/sharing`, { restricted: true });
const shared = (await owner.call('POST', '/api/pages', { title: 'Deal room', section: 'workspace', content: [para('for the lender')] })).b;
await owner.call('PUT', `/api/pages/${priv.id}`, { baseRev: 1, content: [para(`salary notes v2 ${SECRET}`)] });
const privRev = (await owner.call('GET', `/api/pages/${priv.id}/history`)).b[0].id;
const fd = new FormData(); fd.append('file', new Blob([`${SECRET} attachment`], { type: 'text/plain' }), 'secret.txt'); fd.append('pageId', priv.id);
const file = await (await fetch(base + '/api/files', { method: 'POST', body: fd, headers: { cookie: owner.cookie() } })).json();

const maya = person('member');
const inv = (await owner.call('POST', `/api/workspaces/${wsId}/invites`, { role: 'member' })).b;
R.ok('member joins with an invite link', (await maya.call('POST', `/api/invites/${inv.token}/accept`, { name: 'Maya', email: 'maya@example.com', password: 'maya-pass-12' })).s === 200);
const reuse = await person('x').call('POST', `/api/invites/${inv.token}/accept`, { name: 'Mallory', email: 'mallory@example.com', password: 'mallory-pass-1' });
R.ok('an invite link works once only', reuse.s >= 400, 'HTTP ' + reuse.s);
const gus = person('guest');
const ginv = (await owner.call('POST', `/api/pages/${shared.id}/sharing/invite`, { email: 'gus@example.com', role: 'comment' })).b;
R.ok('guest joins from a page invite', (await gus.call('POST', `/api/invites/${ginv.invite.token}/accept`, { name: 'Gus', email: 'gus@example.com', password: 'gus-pass-123' })).s === 200);
const anon = person('signed out');

// ---- every way in, for everyone who shouldn't get in ----
const leaks = (r, ...words) => words.some((w) => r.text.includes(w));
const denied = (r) => r.s === 403 || r.s === 404 || r.s === 401;
const probes = (id, words) => [
  ['read the page', 'GET', `/api/pages/${id}`],
  ['read it as Markdown', 'GET', `/api/pages/${id}/markdown`],
  ['read its history', 'GET', `/api/pages/${id}/history`],
  ['read an old version', 'GET', `/api/pages/${id}/history/${privRev}`],
  ['read its backlinks', 'GET', `/api/pages/${id}/backlinks`],
  ['read its comments', 'GET', `/api/pages/${id}/comments`],
  ['see who it is shared with', 'GET', `/api/pages/${id}/sharing`],
  ['rename it', 'PATCH', `/api/pages/${id}`, { title: 'pwned' }],
  ['overwrite it', 'PUT', `/api/pages/${id}`, { baseRev: 99, content: [para('pwned')] }],
  ['trash it', 'DELETE', `/api/pages/${id}`],
  ['restore an old version', 'POST', `/api/pages/${id}/history/${privRev}/restore`],
  ['duplicate it', 'POST', `/api/pages/${id}/duplicate`],
  ['favorite it', 'POST', `/api/pages/${id}/favorite`, { on: true }],
  ['comment on it', 'POST', `/api/pages/${id}/comments`, { body: 'hi' }],
  ['share it with themselves', 'PUT', `/api/pages/${id}/sharing`, { subject: 'workspace', role: 'full' }],
  ['publish it to the web', 'POST', `/api/pages/${id}/publish`, {}],
  ['add a page inside it', 'POST', '/api/pages', { parentId: id, title: 'inside' }],
  ['use it as a template', 'POST', `/api/pages/${shared.id}/apply-template`, { templateId: id }],
];
const outsiders = [[maya, priv, 'the owner’s private page', [SECRET]], [maya, hidden, 'a restricted page', [RSECRET]], [gus, priv, 'the owner’s private page', [SECRET]], [gus, team, 'a workspace page not shared with them', [GSECRET]], [gus, hidden, 'a restricted page', [RSECRET]], [anon, team, 'a workspace page', [GSECRET]]];
for (const [who, pg, what, words] of outsiders) {
  const bad = [];
  for (const [label, m, u, b] of probes(pg.id, words)) {
    if (who === gus && label === 'use it as a template') continue; // guest can't edit Deal room's body anyway: covered below
    const r = await who.call(m, u, b);
    if (!denied(r) || leaks(r, ...words)) bad.push(`${label}: HTTP ${r.s}${leaks(r, ...words) ? ' and leaked' : ''}`);
  }
  R.ok(`${who.name} can't open, change, share or publish ${what} (${probes(pg.id).length} ways)`, bad.length === 0, bad.join('; '));
}
// Lists and search must not show them either.
for (const [who, words] of [[maya, [SECRET, RSECRET, 'Owner private', 'Hidden child']], [gus, [SECRET, RSECRET, GSECRET, 'Owner private', 'Hidden child', 'Team wiki']]]) {
  const where = [];
  for (const u of ['/api/tree', '/api/trash', '/api/templates', '/api/synced', '/api/inbox', ...[SECRET, RSECRET, GSECRET, 'Owner', 'Hidden'].map((q) => `/api/search?q=${q}`)]) {
    const r = await who.call('GET', u);
    if (leaks(r, ...words)) where.push(u);
  }
  R.ok(`${who.name}: sidebar, trash, templates and search show nothing they weren't given`, where.length === 0, where.join(', '));
}
// Uploaded files of a private page.
for (const who of [maya, gus, anon]) {
  const r = await who.call('GET', file.url);
  R.ok(`${who.name} can't download a file attached to the owner's private page`, denied(r) && !r.text.includes(SECRET), 'HTTP ' + r.s);
}
// Server-wide things only the person who runs the server may do.
for (const who of [maya, gus]) {
  const bad = [];
  for (const [m, u, b] of [['GET', '/api/export'], ['GET', '/api/status'], ['POST', '/api/snapshots'], ['PUT', '/api/ai/settings', { apiKey: 'sk-ant-x' }], ['POST', `/api/users/owner/reset-link`]]) {
    const r = await who.call(m, u, b);
    if (!denied(r) || leaks(r, SECRET)) bad.push(`${m} ${u}: ${r.s}`);
  }
  R.ok(`${who.name} can't export everything, take backups, change the server's AI key or make password links`, bad.length === 0, bad.join('; '));
}
{ // Empty trash: a member can't permanently delete the owner's trashed page.
  const t = (await owner.call('POST', '/api/pages', { title: 'Owner trashed', content: [para('keep in trash')] })).b;
  await owner.call('DELETE', `/api/pages/${t.id}`);
  await maya.call('POST', '/api/trash/empty', { confirm: 'DELETE', ids: [t.id] });
  await maya.call('POST', '/api/trash/empty', { confirm: 'DELETE' });
  R.ok('a member emptying their trash never deletes the owner’s trashed pages', (await owner.call('GET', '/api/trash')).text.includes('Owner trashed'));
}
{ // A guest stays a guest: can't invite members, see the member list, or make workspace pages.
  const bad = [];
  for (const [m, u, b] of [['POST', `/api/workspaces/${wsId}/invites`, { role: 'admin' }], ['GET', `/api/workspaces/${wsId}/members`], ['GET', `/api/workspaces/${wsId}/invites`], ['PATCH', `/api/workspaces/${wsId}/members/${(await gus.call('GET', '/api/session')).b.me?.id}`, { role: 'owner' }], ['POST', '/api/pages', { title: 'guest page', section: 'workspace' }], ['POST', '/api/workspaces', { name: 'mine' }]]) {
    const r = await gus.call(m, u, b);
    if (!denied(r)) bad.push(`${m} ${u}: ${r.s}`);
  }
  R.ok('a guest can’t invite people, see members, promote themselves or add workspace pages', bad.length === 0, bad.join('; '));
  const r = await gus.call('GET', '/api/people');
  R.ok('a guest never sees anyone’s email address', !r.text.includes('@example.com'), r.text.slice(0, 120));
}
{ // Member can't promote themselves or demote the owner.
  const me = (await maya.call('GET', '/api/session')).b.me.id;
  const a = await maya.call('PATCH', `/api/workspaces/${wsId}/members/${me}`, { role: 'owner' });
  const b = await maya.call('DELETE', `/api/workspaces/${wsId}/members/owner`);
  R.ok('a member can’t make themselves owner or remove the owner', denied(a) && denied(b), `${a.s}, ${b.s}`);
}
{ // Comment access: Gus has comment on Deal room. He can comment, not edit, not touch Maya's comment.
  await owner.call('PUT', `/api/pages/${shared.id}/sharing`, { subject: 'workspace', role: 'edit' });
  const c1 = await gus.call('POST', `/api/pages/${shared.id}/comments`, { body: 'question from the lender' });
  const e1 = await gus.call('PUT', `/api/pages/${shared.id}`, { baseRev: 1, content: [para('guest edit')] });
  const t1 = await gus.call('PATCH', `/api/pages/${shared.id}`, { title: 'guest rename' });
  R.ok('a commenter can comment but not edit the page or its title', c1.s < 300 && denied(e1) && denied(t1), `comment ${c1.s}, edit ${e1.s}, rename ${t1.s}`);
  const mc = (await maya.call('POST', `/api/pages/${shared.id}/comments`, { body: 'maya original words' })).b;
  const tid = mc.thread?.id ?? mc.threadId ?? mc.id, cid = mc.comment?.id ?? mc.commentId ?? mc.comments?.[0]?.id;
  const ed = await gus.call('PATCH', `/api/pages/${shared.id}/comments/${tid}/${cid}`, { body: 'gus rewrote this' });
  const del = await gus.call('DELETE', `/api/pages/${shared.id}/comments/${tid}/${cid}`);
  const now = await owner.call('GET', `/api/pages/${shared.id}/comments`);
  R.ok('nobody can edit or delete someone else’s comment', denied(ed) && denied(del) && now.text.includes('maya original words'), `edit ${ed.s}, delete ${del.s}`);
}
{ // Live editing socket: an outsider's browser asking for the private page gets nothing.
  const FRAG = 'document-store'; // src/server/collab.ts FRAGMENT
  const req = (await import('node:module')).createRequire(path.join(ROOT, 'package.json'));
  const Y = req('yjs');
  const WebSocket = req('ws');
  const { HocuspocusProvider } = req('@hocuspocus/provider');
  class AsMaya extends WebSocket { constructor(u, p) { super(u, p, { headers: { cookie: maya.cookie() } }); } }
  const url = `ws://127.0.0.1:${PORT}/collab?client=qa`;
  const doc = new Y.Doc(), doc2 = new Y.Doc();
  const prov = new HocuspocusProvider({ url, name: priv.id, document: doc, WebSocketPolyfill: AsMaya });
  const prov2 = new HocuspocusProvider({ url, name: team.id, document: doc2, WebSocketPolyfill: AsMaya });
  await sleep(3000);
  const text = doc.getXmlFragment(FRAG).toString(), text2 = doc2.getXmlFragment(FRAG).toString();
  R.ok('live editing works for a page the member can open (control)', text2.includes(GSECRET), text2.slice(0, 80));
  R.ok('live editing: a member asking for the private page gets none of it', !text.includes(SECRET), text.slice(0, 80));
  prov.destroy(); prov2.destroy();
}
{ // Their own API token and MCP connection act as them, not as the owner.
  const tok = (await maya.call('POST', '/api/tokens', { name: 'qa', scopes: ['read', 'write'] })).b;
  const bearer = { authorization: `Bearer ${tok.token}` };
  const bad = [];
  for (const [m, u, b] of [['GET', `/api/v1/pages/${priv.id}`], ['GET', `/api/v1/search?q=${SECRET}`], ['GET', `/api/v1/pages`], ['PATCH', `/api/v1/pages/${priv.id}`, { title: 'pwned' }], ['GET', `/api/v1/pages/${hidden.id}`]]) {
    const r = await anon.call(m, u, b, bearer);
    if (leaks(r, SECRET, RSECRET, 'Owner private', 'Hidden child') || (m !== 'GET' || u.includes(priv.id) || u.includes(hidden.id)) && !denied(r)) bad.push(`${m} ${u}: ${r.s}`);
  }
  R.ok('a member’s API token can’t read or change pages the member can’t', bad.length === 0, bad.join('; '));
  const mcp = async (method, params) => anon.call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method, params }, { ...bearer, accept: 'application/json, text/event-stream' });
  await mcp('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'qa', version: '1' } });
  const tools = (await mcp('tools/list', {})).text;
  const outs = [];
  for (const name of ['search', 'search_notes', 'fetch', 'get_page', 'read_page', 'list_pages']) {
    if (!tools.includes(`"${name}"`)) continue;
    for (const args of [{ query: SECRET }, { id: priv.id }, { pageId: priv.id }, { query: RSECRET }, { id: hidden.id }]) outs.push((await mcp('tools/call', { name, arguments: args })).text);
  }
  const ctl = [];
  for (const name of ['search', 'search_notes', 'fetch', 'get_page', 'read_page']) if (tools.includes(`"${name}"`)) for (const args of [{ query: 'welcome' }, { id: team.id }, { pageId: team.id }]) ctl.push((await mcp('tools/call', { name, arguments: args })).text);
  R.ok('MCP with a member’s token reads pages they can open (control)', ctl.some((t) => t.includes(GSECRET)), tools.slice(0, 100));
  R.ok('MCP (Claude/ChatGPT connector) with a member’s token never returns pages they can’t open', outs.length > 0 && !outs.some((t) => t.includes(SECRET) || t.includes(RSECRET)), `${outs.length} tool calls`);
}
{ // AI questions only read pages the asker can open.
  await owner.call('PUT', '/api/ai/settings', { apiKey: 'sk-ant-api03-qa-fake-key-000000000000qqqq', shared: true });
  const before = (await (await fetch(`http://127.0.0.1:${AIPORT}/__seen`)).json()).length;
  const control = await maya.call('POST', '/api/ai/ask', { question: 'what is on this page?', pageId: team.id });
  const controlSeen = JSON.stringify((await (await fetch(`http://127.0.0.1:${AIPORT}/__seen`)).json()).slice(before));
  R.ok('AI works for the member on a page they can open (control)', control.s === 200 && controlSeen.includes(GSECRET), 'HTTP ' + control.s);
  for (const q of [{ question: `search for ${SECRET}` }, { question: 'what is on this page?', pageId: priv.id }, { question: `search for ${RSECRET}` }, { question: 'summarize', pageId: hidden.id }]) await maya.call('POST', '/api/ai/ask', q);
  for (const [u, b] of [['/api/ai/write', { pageId: priv.id, instruction: 'continue' }], ['/api/ai/fill', { pageId: priv.id }]]) await maya.call('POST', u, b);
  const seen = JSON.stringify((await (await fetch(`http://127.0.0.1:${AIPORT}/__seen`)).json()).slice(before));
  // The questions themselves name the secret words, so look for the pages' other words.
  R.ok('AI never sends Claude a page the asker can’t open', seen.length > 100 && !/salary notes|board only|Owner private|Hidden child/.test(seen), `${seen.length} bytes sent to Claude`);
  const ks = await maya.call('GET', '/api/ai/settings');
  R.ok('nobody but the server admin can see the server’s Claude key', !ks.text.includes('sk-ant-api03-qa-fake-key-000000000000qqqq'));
}
{ // "Anyone in the workspace with the link": only people who have the link get in. Search, the sidebar,
  // the REST API, MCP and AI must not hand the page to someone who never got the link.
  const LSECRET = 'narwhallink';
  const lp = (await owner.call('POST', '/api/pages', { title: 'Link-only memo', content: [para(`term sheet ${LSECRET}`)] })).b;
  const share = await owner.call('PUT', `/api/pages/${lp.id}/sharing`, { subject: 'wslink', role: 'view' });
  const opened = await maya.call('GET', `/api/pages/${lp.id}`);
  R.ok('a member with the link can open a link-shared page (control)', share.s === 200 && opened.s === 200, `share ${share.s}, open ${opened.s}`);
  const where = [];
  for (const u of ['/api/tree', `/api/search?q=${LSECRET}`]) if ((await maya.call('GET', u)).text.includes(LSECRET) || (await maya.call('GET', u)).text.includes('Link-only memo')) where.push(u);
  const tok = (await maya.call('POST', '/api/tokens', { name: 'qa-link', scopes: ['read'] })).b;
  const bearer = { authorization: `Bearer ${tok.token}` };
  if ((await anon.call('GET', `/api/v1/search?q=${LSECRET}`, undefined, bearer)).text.includes(LSECRET)) where.push('REST API search');
  if ((await anon.call('GET', '/api/v1/pages', undefined, bearer)).text.includes('Link-only memo')) where.push('REST API page list');
  const mcp = (method, params) => anon.call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method, params }, { ...bearer, accept: 'application/json, text/event-stream' });
  await mcp('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'qa', version: '1' } });
  if ((await mcp('tools/call', { name: 'search', arguments: { query: LSECRET } })).text.includes('term sheet')) where.push('MCP search');
  const before = (await (await fetch(`http://127.0.0.1:${AIPORT}/__seen`)).json()).length;
  await maya.call('POST', '/api/ai/ask', { question: `what does the memo say about ${LSECRET}?` });
  if (JSON.stringify((await (await fetch(`http://127.0.0.1:${AIPORT}/__seen`)).json()).slice(before)).includes('term sheet')) where.push('AI question');
  R.ok('a link-shared page is never found by search, sidebar, API, MCP or AI', where.length === 0, where.join(', '));
}
{ // Published pages: the public link shows only what was published.
  await owner.call('POST', `/api/pages/${team.id}/publish`, { subpages: true });
  const slug = (await owner.call('GET', `/api/pages/${team.id}/publish`)).b.slug;
  const pub = await anon.call('GET', `/pub/${slug}`);
  const other = await anon.call('GET', `/pub/${slug}/${priv.id}`);
  const child = await anon.call('GET', `/pub/${slug}/${hidden.id}`);
  R.ok('the public link shows the published page', pub.s === 200 && pub.text.includes(GSECRET), 'HTTP ' + pub.s);
  R.ok('the public link can’t be pointed at a page outside what was published', !other.text.includes(SECRET), 'HTTP ' + other.s);
  R.ok('a restricted page inside a published page stays private', !child.text.includes(RSECRET) && !pub.text.includes('Hidden child'), 'HTTP ' + child.s);
}
{ // Losing access works right away.
  const mayaId = (await maya.call('GET', '/api/session')).b.me.id;
  const before = await maya.call('GET', `/api/pages/${team.id}`);
  R.ok('the member could read the workspace page before removal (control)', before.s === 200);
  await owner.call('DELETE', `/api/workspaces/${wsId}/members/${mayaId}`);
  const r = await maya.call('GET', `/api/pages/${team.id}`);
  R.ok('a removed member is locked out at once, with their old session', denied(r) && !r.text.includes(GSECRET), 'HTTP ' + r.s);
}
{ // Password guessing is slowed down.
  const codes = [];
  for (let i = 0; i < 30; i++) codes.push((await anon.call('POST', '/api/login', { email: 'olive@example.com', password: 'guess-' + i })).s);
  R.ok('wrong passwords are blocked after 10 tries for 15 minutes', codes.slice(0, 10).every((x) => x === 401) && codes.slice(10).every((x) => x === 429), codes.join(','));
}
await srv.stop();
fake.kill();
R.finish();
