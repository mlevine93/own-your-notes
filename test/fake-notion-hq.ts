// A stand-in Notion workspace shaped like a real personal "HQ" setup, built from what a real
// workspace looked like through Notion's connector (structure only; every name and value here is
// made up). What it has that the older stand-in (fake-notion.ts) doesn't:
// - a dashboard page whose tables are *linked views* of databases kept on another page, each with
//   its own filters, sorts and hidden properties (databases.retrieve can't open a linked view)
// - saved views on the databases themselves (GET /v1/views, added to Notion's API in 2026)
// - select-based status, formulas built with ifs(), rollups of formulas (earliest date, count checked)
// - a long text property and a non-web link (obsidian://)
// Shapes follow @notionhq/client 5.x types and developers.notion.com; the real service may differ.
import { rt } from './fake-notion.js';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export const HQ = {
  home: 'a0000000000000000000000000000001',
  system: 'a0000000000000000000000000000002',
  projectsDb: 'a0000000000000000000000000000010',
  projectsDs: 'a0000000000000000000000000000011',
  tasksDb: 'a0000000000000000000000000000020',
  tasksDs: 'a0000000000000000000000000000021',
  linkedTasks: 'a0000000000000000000000000000030', // linked view block on the dashboard
  linkedProjects: 'a0000000000000000000000000000031',
  linkedGone: 'a0000000000000000000000000000032', // linked view of a database the connection can't see
  goneDs: 'a0000000000000000000000000000033',
  alpha: 'a0000000000000000000000000000101',
  beta: 'a0000000000000000000000000000102',
  t1: 'a0000000000000000000000000000201',
  t2: 'a0000000000000000000000000000202',
  t3: 'a0000000000000000000000000000203',
  vNeeds: 'a0000000000000000000000000000301',
  vBoard: 'a0000000000000000000000000000302',
  vAll: 'a0000000000000000000000000000303',
  vByStream: 'a0000000000000000000000000000304',
  vTasks: 'a0000000000000000000000000000305',
  vCal: 'a0000000000000000000000000000306',
  vGone: 'a0000000000000000000000000000307',
  vForm: 'a0000000000000000000000000000308',
};
export const LONG_TEXT = 'Next step: '.padEnd(1300, 'x') + ' end.';
const dash = (id: string) => `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`;
const k = (s: string) => s.replace(/-/g, '');
const user = { object: 'user', id: dash('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa') };
const T0 = '2026-10-01T10:00:00.000Z';

export function fakeNotionHq(token = 'ntn_hqhqhqhqhqhqhqhqhqhqhq', opts: { noViews?: boolean } = {}) {
  const blocks = new Map<string, Any[]>();
  let n = 0;
  const blk = (parent: string, body: Any, id?: string) => {
    const bid = id ?? `b${String(++n).padStart(31, '0')}`;
    const b = { object: 'block', id: dash(bid), parent: { type: 'page_id', page_id: dash(parent) }, created_time: T0, last_edited_time: T0, created_by: user, last_edited_by: user, has_children: false, in_trash: false, archived: false, ...body };
    if (!blocks.has(parent)) blocks.set(parent, []);
    blocks.get(parent)!.push(b);
    return b;
  };
  const para = (t: string) => ({ type: 'paragraph', paragraph: { rich_text: [rt(t)], color: 'default' } });

  // ---- dashboard ----
  blk(HQ.home, { type: 'callout', callout: { rich_text: [rt('Start here.', { bold: true })], color: 'gray_background', icon: { type: 'emoji', emoji: '🧭' } } });
  blk(HQ.home, { type: 'heading_2', heading_2: { rich_text: [rt('Routine')], color: 'default', is_toggleable: false } });
  blk(HQ.home, { type: 'numbered_list_item', numbered_list_item: { rich_text: [rt('Write things down.')], color: 'default' } });
  blk(HQ.home, { type: 'to_do', to_do: { rich_text: [rt('Tidy up on Fridays')], checked: false, color: 'default' } });
  blk(HQ.home, { type: 'divider', divider: {} });
  blk(HQ.home, { type: 'heading_2', heading_2: { rich_text: [rt('Needs you')], color: 'default', is_toggleable: false } });
  blk(HQ.home, { type: 'child_database', child_database: { title: 'View of Tasks' } }, HQ.linkedTasks);
  blk(HQ.home, { type: 'heading_2', heading_2: { rich_text: [rt('Projects')], color: 'default', is_toggleable: false } });
  blk(HQ.home, { type: 'child_database', child_database: { title: 'View of Projects' } }, HQ.linkedProjects);
  blk(HQ.home, { type: 'child_database', child_database: { title: 'View of Elsewhere' } }, HQ.linkedGone);
  blk(HQ.home, { type: 'child_page', child_page: { title: 'System Databases' } }, HQ.system);
  // ---- where the databases really live ----
  blk(HQ.system, para('Where the databases live.'));
  blk(HQ.system, { type: 'child_database', child_database: { title: 'Projects' } }, HQ.projectsDb);
  blk(HQ.system, { type: 'child_database', child_database: { title: 'Tasks' } }, HQ.tasksDb);
  for (const r of [HQ.alpha, HQ.beta, HQ.t1, HQ.t2, HQ.t3]) blk(r, para('Row notes.'));

  const page = (id: string, parent: Any, title: string, props: Any = {}, titleProp = 'Name') => ({
    object: 'page', id: dash(id), created_time: T0, last_edited_time: T0, in_trash: false, archived: false, is_locked: false,
    url: `https://www.notion.so/${id}`, public_url: null, parent, icon: null, cover: null, created_by: user, last_edited_by: user,
    properties: { [titleProp]: { id: 'title', type: 'title', title: [rt(title)] }, ...props },
  });
  const inDs = (ds: string, db: string) => ({ type: 'data_source_id', data_source_id: dash(ds), database_id: dash(db) });
  const sel = (id: string, name: string | null) => ({ id, type: 'select', select: name ? { id: name, name, color: 'gray' } : null });
  const rel = (id: string, ids: string[]) => ({ id, type: 'relation', relation: ids.map((i) => ({ id: dash(i) })), has_more: false });
  const date = (id: string, d: string | null) => ({ id, type: 'date', date: d ? { start: d, end: null, time_zone: null } : null });

  const pages = new Map<string, Any>();
  pages.set(HQ.home, { ...page(HQ.home, { type: 'workspace', workspace: true }, 'HQ', {}, 'title'), icon: { type: 'emoji', emoji: '🧭' } });
  pages.set(HQ.system, page(HQ.system, { type: 'page_id', page_id: dash(HQ.home) }, 'System Databases', {}, 'title'));

  // Tasks: select Status, formulas Open (checkbox) and Open Due (date via ifs)
  const task = (id: string, t: string, status: string, type: string, prio: string, due: string | null, project: string) =>
    page(id, inDs(HQ.tasksDs, HQ.tasksDb), t, {
      Status: sel('tst', status), Type: sel('tty', type), Priority: sel('tpr', prio), Due: date('tdu', due), Project: rel('tpj', [project]),
      Open: { id: 'top', type: 'formula', formula: { type: 'boolean', boolean: status !== 'Done' } },
      'Open Due': { id: 'tod', type: 'formula', formula: { type: 'date', date: status !== 'Done' && due ? { start: due, end: null, time_zone: null } : null } },
      Created: { id: 'tct', type: 'created_time', created_time: T0 },
    }, 'Task');
  const taskRows = [
    task(HQ.t1, 'Approve the budget', 'To Do', 'Approval', 'P1', '2026-12-18', HQ.alpha),
    task(HQ.t2, 'Write the outline', 'Doing', 'Action', 'P2', '2026-12-20', HQ.alpha),
    task(HQ.t3, 'Pick a vendor', 'Done', 'Decision', 'P1', '2026-12-01', HQ.beta),
  ];
  const project = (id: string, t: string, status: string, stream: string, tasks: string[], nextDue: string | null, open: number, extra: Any = {}) =>
    page(id, inDs(HQ.projectsDs, HQ.projectsDb), t, {
      Status: sel('pst', status), Area: sel('pws', stream), Tasks: rel('ptk', tasks),
      'Next Action': { id: 'pna', type: 'rich_text', rich_text: [rt(extra.next ?? 'Call back.')] },
      'Vault Note': { id: 'pvn', type: 'url', url: extra.vault ?? null },
      'Next Due': { id: 'pnd', type: 'rollup', rollup: { type: 'date', date: nextDue ? { start: nextDue, end: null, time_zone: null } : null, function: 'earliest_date' } },
      'Open Tasks': { id: 'pot', type: 'rollup', rollup: { type: 'number', number: open, function: 'checked' } },
      Updated: { id: 'pup', type: 'last_edited_time', last_edited_time: T0 },
    });
  const projectRows = [
    project(HQ.alpha, 'Alpha launch', 'Active', 'Work', [HQ.t1, HQ.t2], '2026-12-18', 2, { next: LONG_TEXT, vault: 'obsidian://open?vault=Vault&file=Alpha' }),
    project(HQ.beta, 'Beta research', 'Parked', 'Home', [HQ.t3], null, 0),
  ];
  for (const p of [...taskRows, ...projectRows]) pages.set(k(p.id), p);

  const opt = (names: string[]) => ({ options: names.map((x) => ({ id: x, name: x, color: 'gray', description: null })) });
  const cfg = (id: string, name: string, type: string, extra: Any = {}) => ({ id, name, type, description: null, [type]: {}, ...extra });
  const tok = (pid: string) => `{{notion:block_property:${pid}:00000000-0000-0000-0000-000000000000:aaaaaaaa}}`;
  const ds = (id: string, db: string, title: string, properties: Any) => ({
    object: 'data_source', id: dash(id), title: [rt(title)], description: [], parent: { type: 'database_id', database_id: dash(db) },
    database_parent: { type: 'page_id', page_id: dash(HQ.system) }, is_inline: false, database_type: null, in_trash: false, archived: false,
    created_time: T0, last_edited_time: T0, created_by: user, last_edited_by: user, properties, icon: null, cover: null, url: `https://www.notion.so/${db}`, public_url: null,
  });
  const dataSources = new Map<string, Any>([
    [HQ.tasksDs, ds(HQ.tasksDs, HQ.tasksDb, 'Tasks', {
      Task: cfg('title', 'Task', 'title'),
      Status: cfg('tst', 'Status', 'select', { select: opt(['To Do', 'Doing', 'Waiting', 'Done']) }),
      Type: cfg('tty', 'Type', 'select', { select: opt(['Action', 'Decision', 'Approval', 'Payment']) }),
      Priority: cfg('tpr', 'Priority', 'select', { select: opt(['P1', 'P2', 'P3']) }),
      Due: cfg('tdu', 'Due', 'date'),
      Project: cfg('tpj', 'Project', 'relation', { relation: { database_id: dash(HQ.projectsDb), data_source_id: dash(HQ.projectsDs), type: 'dual_property', dual_property: { synced_property_id: 'ptk', synced_property_name: 'Tasks' } } }),
      Open: cfg('top', 'Open', 'formula', { formula: { expression: `${tok('tst')} != "Done"` } }),
      'Open Due': cfg('tod', 'Open Due', 'formula', { formula: { expression: `ifs(${tok('tst')} != "Done", ${tok('tdu')})` } }),
      Created: cfg('tct', 'Created', 'created_time'),
    })],
    [HQ.projectsDs, ds(HQ.projectsDs, HQ.projectsDb, 'Projects', {
      Name: cfg('title', 'Name', 'title'),
      Status: cfg('pst', 'Status', 'select', { select: opt(['Active', 'Blocked', 'Waiting', 'Parked', 'Done']) }),
      Area: cfg('pws', 'Area', 'select', { select: opt(['Work', 'Home', 'Hobby']) }),
      Tasks: cfg('ptk', 'Tasks', 'relation', { relation: { database_id: dash(HQ.tasksDb), data_source_id: dash(HQ.tasksDs), type: 'dual_property', dual_property: { synced_property_id: 'tpj', synced_property_name: 'Project' } } }),
      'Next Action': cfg('pna', 'Next Action', 'rich_text'),
      'Vault Note': cfg('pvn', 'Vault Note', 'url'),
      'Next Due': cfg('pnd', 'Next Due', 'rollup', { rollup: { function: 'earliest_date', relation_property_name: 'Tasks', relation_property_id: 'ptk', rollup_property_name: 'Open Due', rollup_property_id: 'tod' } }),
      'Open Tasks': cfg('pot', 'Open Tasks', 'rollup', { rollup: { function: 'checked', relation_property_name: 'Tasks', relation_property_id: 'ptk', rollup_property_name: 'Open', rollup_property_id: 'top' } }),
      Updated: cfg('pup', 'Updated', 'last_edited_time'),
    })],
  ]);
  const database = (id: string, s: string, title: string) => ({
    object: 'database', id: dash(id), title: [rt(title)], description: [], parent: { type: 'page_id', page_id: dash(HQ.system) }, is_inline: false,
    in_trash: false, archived: false, is_locked: false, created_time: T0, last_edited_time: T0, data_sources: [{ id: dash(s), name: title }], icon: null, cover: null, url: `https://www.notion.so/${id}`, public_url: null,
  });
  const databases = new Map<string, Any>([[HQ.projectsDb, database(HQ.projectsDb, HQ.projectsDs, 'Projects')], [HQ.tasksDb, database(HQ.tasksDb, HQ.tasksDs, 'Tasks')]]);

  // ---- saved views (GET /v1/views?database_id=, GET /v1/views/{id}) ----
  const view = (id: string, parentDb: string, dsId: string | null, name: string, type: string, rest: Any = {}) => ({
    object: 'view', id: dash(id), parent: { type: 'database_id', database_id: dash(parentDb) }, name, type, data_source_id: dsId ? dash(dsId) : null,
    filter: null, sorts: [], quick_filters: null, configuration: null, created_time: T0, last_edited_time: T0, url: `https://www.notion.so/${parentDb}?v=${id}`, ...rest,
  });
  const views = new Map<string, Any>([
    // On the dashboard: Type is Decision/Approval/Payment AND Status isn't Done; P1 first, then by date.
    [HQ.vNeeds, view(HQ.vNeeds, HQ.linkedTasks, HQ.tasksDs, 'Needs you', 'table', {
      filter: { and: [
        { or: [{ property: 'Type', select: { equals: 'Decision' } }, { property: 'Type', select: { equals: 'Approval' } }, { property: 'Type', select: { equals: 'Payment' } }] },
        { and: [{ property: 'tst', select: { does_not_equal: 'Done' } }] },
      ] },
      sorts: [{ property: 'Priority', direction: 'ascending' }, { property: 'Due', direction: 'ascending' }],
      configuration: { type: 'table', properties: [
        { property_id: 'title', visible: true }, { property_id: 'tty', visible: true }, { property_id: 'tpr', visible: true }, { property_id: 'tdu', visible: true },
        { property_id: 'tpj', visible: true }, { property_id: 'tst', visible: false }, { property_id: 'top', visible: false }, { property_id: 'tod', visible: false }, { property_id: 'tct', visible: false },
      ] },
    })],
    [HQ.vBoard, view(HQ.vBoard, HQ.linkedProjects, HQ.projectsDs, 'Active by status', 'board', {
      filter: { property: 'Status', select: { does_not_equal: 'Done' } },
      configuration: { type: 'board', group_by: { type: 'select', property_id: 'pst', sort: { type: 'manual' } } },
    })],
    [HQ.vGone, view(HQ.vGone, HQ.linkedGone, HQ.goneDs, 'Elsewhere', 'table')],
    [HQ.vAll, view(HQ.vAll, HQ.projectsDb, HQ.projectsDs, 'All projects', 'table', { sorts: [{ timestamp: 'last_edited_time', direction: 'descending' }] })],
    [HQ.vByStream, view(HQ.vByStream, HQ.projectsDb, HQ.projectsDs, 'By workstream', 'board', {
      configuration: { type: 'board', group_by: { type: 'select', property_id: 'pws', sort: { type: 'manual' } } },
    })],
    [HQ.vTasks, view(HQ.vTasks, HQ.tasksDb, HQ.tasksDs, 'Default view', 'table', { filter: { property: 'Due', date: { past_week: {} } } })],
    [HQ.vCal, view(HQ.vCal, HQ.tasksDb, HQ.tasksDs, 'Due dates', 'calendar', { configuration: { type: 'calendar', date_property_id: 'tdu' } })],
    [HQ.vForm, view(HQ.vForm, HQ.tasksDb, HQ.tasksDs, 'Quick add', 'form')],
  ]);

  const calls: string[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const list = (items: unknown[]) => json({ object: 'list', results: items, has_more: false, next_cursor: null });
  const notFound = () => json({ object: 'error', status: 404, code: 'object_not_found', message: 'Could not find it.' }, 404);

  async function handle(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
    calls.push(`${req.method} ${url.pathname}${url.search}`);
    if (req.headers.get('authorization') !== `Bearer ${token}`) return json({ object: 'error', status: 401, code: 'unauthorized', message: 'API token is invalid.' }, 401);
    const p = url.pathname.replace(/^\/v1\//, '').split('/');
    if (p[0] === 'users' && p[1] === 'me') return json({ object: 'user', id: user.id, type: 'bot', bot: {}, name: 'import' });
    if (p[0] === 'users') return notFound();
    if (p[0] === 'comments') return list([]);
    if (p[0] === 'search') return list([pages.get(HQ.home), pages.get(HQ.system), ...dataSources.values()]);
    if (p[0] === 'blocks' && p[2] === 'children') return list(blocks.get(k(p[1])) ?? []);
    if (p[0] === 'pages') return pages.has(k(p[1])) ? json(pages.get(k(p[1]))) : notFound();
    // Notion: "the API does not support retrieving linked databases" (Retrieve a database)
    if (p[0] === 'databases') return databases.has(k(p[1])) ? json(databases.get(k(p[1]))) : notFound();
    if (p[0] === 'data_sources' && p[2] === 'query') {
      const rows = k(p[1]) === HQ.projectsDs ? projectRows : k(p[1]) === HQ.tasksDs ? taskRows : null;
      return rows ? list(rows) : notFound();
    }
    if (p[0] === 'data_sources') return dataSources.has(k(p[1])) ? json(dataSources.get(k(p[1]))) : notFound();
    if (p[0] === 'views') {
      if (opts.noViews) return json({ object: 'error', status: 400, code: 'invalid_request_url', message: 'Invalid request URL.' }, 400);
      if (p[1]) return views.has(k(p[1])) ? json(views.get(k(p[1]))) : notFound();
      const db = k(url.searchParams.get('database_id') ?? '');
      const dsq = k(url.searchParams.get('data_source_id') ?? '');
      const found = [...views.values()].filter((v) => (db && k(v.parent.database_id) === db) || (dsq && v.data_source_id && k(v.data_source_id) === dsq));
      return list(found.map((v) => ({ object: 'view', id: v.id })));
    }
    return notFound();
  }
  return { fetch: handle as typeof fetch, calls, token };
}
