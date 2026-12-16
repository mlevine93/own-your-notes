// A stand-in for api.notion.com, so the API importer can be tested without a real workspace.
// Every object is typed with the official SDK's response types (@notionhq/client), so the
// shapes here match what Notion documents. It is not the real service: real-workspace testing
// still needs a Notion integration key.
import type {
  BlockObjectResponse,
  PageObjectResponse,
  DataSourceObjectResponse,
  DatabaseObjectResponse,
  RichTextItemResponse,
} from '@notionhq/client';

type Common = 'parent' | 'object' | 'id' | 'created_time' | 'created_by' | 'last_edited_time' | 'last_edited_by' | 'has_children' | 'in_trash' | 'archived';
type DOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type BlockBody = DOmit<BlockObjectResponse, Common>;
type PropValue = PageObjectResponse['properties'][string];
type PropConfig = DataSourceObjectResponse['properties'][string];

export const ID = {
  wiki: '11111111111111111111111111111111',
  onboarding: '22222222222222222222222222222222',
  projectsDb: '33333333333333333333333333333333',
  projectsDs: '33333333333333333333333333330000',
  tasksDb: '44444444444444444444444444444444',
  tasksDs: '44444444444444444444444444440000',
  launch: '55555555555555555555555555555555',
  hire: '66666666666666666666666666666666',
  copy: '77777777777777777777777777777771',
  domain: '77777777777777777777777777777772',
  review: '77777777777777777777777777777773',
  trashed: '88888888888888888888888888888888',
  secret: '99999999999999999999999999999999', // mentioned but never shared
};
const dash = (id: string) => `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`;
const user = { object: 'user' as const, id: dash('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa') };
const T0 = '2026-11-01T10:00:00.000Z';

export function rt(text: string, o: { bold?: boolean; italic?: boolean; code?: boolean; color?: string; link?: string } = {}): RichTextItemResponse {
  return {
    type: 'text',
    text: { content: text, link: o.link ? { url: o.link } : null },
    annotations: { bold: !!o.bold, italic: !!o.italic, strikethrough: false, underline: false, code: !!o.code, color: (o.color ?? 'default') as never },
    plain_text: text,
    href: o.link ?? null,
  };
}
function pageMention(id: string, title: string): RichTextItemResponse {
  return {
    type: 'mention',
    mention: { type: 'page', page: { id: dash(id) } },
    annotations: { bold: false, italic: false, strikethrough: false, underline: false, code: false, color: 'default' },
    plain_text: title,
    href: `https://www.notion.so/${id}`,
  };
}

export function makeWorkspace(fileBase: string) {
  const blocks = new Map<string, BlockObjectResponse[]>();
  let n = 0;
  const blk = (parent: string, body: BlockBody, kids?: BlockBody[], id?: string): BlockObjectResponse => {
    const bid = id ?? `b${String(++n).padStart(31, '0')}`;
    const b = {
      object: 'block', id: dash(bid), parent: { type: 'page_id', page_id: dash(parent) }, created_time: T0, last_edited_time: T0,
      created_by: user, last_edited_by: user, has_children: !!kids?.length, in_trash: false, archived: false, ...body,
    } as BlockObjectResponse;
    if (!blocks.has(parent)) blocks.set(parent, []);
    blocks.get(parent)!.push(b);
    if (kids) for (const k of kids) blk(bid, k);
    if (kids && !kids.length) blocks.set(bid, []);
    return b;
  };
  const para = (...t: RichTextItemResponse[]): BlockBody => ({ type: 'paragraph', paragraph: { rich_text: t, color: 'default', icon: null } });
  const file = (name: string) => `${fileBase}/secure/${name}?X-Amz-Expires=3600`;

  // ---- Team wiki (top-level page) ----
  blk(ID.wiki, { type: 'heading_1', heading_1: { rich_text: [rt('Welcome')], color: 'default', is_toggleable: false } });
  blk(ID.wiki, para(rt('Read '), rt('this first', { bold: true }), rt(' and see '), rt('our site', { link: 'https://example.com' }), rt(', the '), pageMention(ID.projectsDb, 'Projects'), rt(' board and '), rt('the onboarding page', { link: `https://www.notion.so/Onboarding-${ID.onboarding}` }), rt('.')));
  blk(ID.wiki, { type: 'to_do', to_do: { rich_text: [rt('Set up laptop')], checked: true, color: 'default' } });
  blk(ID.wiki, { type: 'toggle', toggle: { rich_text: [rt('Office hours')], color: 'default' } }, [para(rt('Tuesdays 2pm'))]);
  blk(ID.wiki, { type: 'callout', callout: { rich_text: [rt('Ask in #help')], color: 'yellow_background', icon: { type: 'emoji', emoji: '💡' } } });
  blk(ID.wiki, { type: 'code', code: { rich_text: [rt('print("hi")')], language: 'python', caption: [] } });
  blk(ID.wiki, { type: 'image', image: { type: 'file', file: { url: file('team.png'), expiry_time: T0 }, caption: [rt('The team')] } });
  blk(ID.wiki, { type: 'table', table: { table_width: 2, has_column_header: true, has_row_header: false } }, [
    { type: 'table_row', table_row: { cells: [[rt('Tool')], [rt('Owner')]] } },
    { type: 'table_row', table_row: { cells: [[rt('Slack')], [rt('Dana', { italic: true })]] } },
  ]);
  const cols = blk(ID.wiki, { type: 'column_list', column_list: {} }, []);
  const colA = blk(cols.id.replace(/-/g, ''), { type: 'column', column: { width_ratio: 0.5 } }, []);
  const colB = blk(cols.id.replace(/-/g, ''), { type: 'column', column: { width_ratio: 0.5 } }, []);
  cols.has_children = colA.has_children = colB.has_children = true;
  blk(colA.id.replace(/-/g, ''), para(rt('Left column')));
  blk(colB.id.replace(/-/g, ''), para(rt('Right column'), pageMention(ID.secret, 'Private notes')));
  blk(ID.wiki, { type: 'child_page', child_page: { title: 'Onboarding' } }, undefined, ID.onboarding);
  blk(ID.wiki, { type: 'child_database', child_database: { title: 'Projects' } }, undefined, ID.projectsDb);
  blk(ID.wiki, { type: 'bookmark', bookmark: { url: 'https://notion.com/help', caption: [] } });
  blk(ID.wiki, { type: 'unsupported', unsupported: { block_type: 'form' } } as never);
  // A synced block: the original lives here, a duplicate on Onboarding points at it.
  const syncedOriginal = blk(ID.wiki, { type: 'synced_block', synced_block: { synced_from: null } }, [para(rt('Rent is due on the 1st'))]);

  // ---- Onboarding (child page) ----
  blk(ID.onboarding, para(rt('Day one: meet the team.')));
  blk(ID.onboarding, { type: 'link_to_page', link_to_page: { type: 'page_id', page_id: dash(ID.wiki) } });
  blk(ID.onboarding, { type: 'equation', equation: { expression: 'NOI = EGI - OpEx' } });
  blk(ID.onboarding, para(rt('Cap rate is '), {
    type: 'equation',
    equation: { expression: '\\frac{NOI}{Price}' },
    annotations: { bold: false, italic: false, strikethrough: false, underline: false, code: false, color: 'default' },
    plain_text: '\\frac{NOI}{Price}',
    href: null,
  }));
  blk(ID.onboarding, { type: 'table_of_contents', table_of_contents: { color: 'default' } });
  // Notion returns the original's content as a duplicate's children.
  blk(ID.onboarding, { type: 'synced_block', synced_block: { synced_from: { type: 'block_id', block_id: syncedOriginal.id } } }, [para(rt('Rent is due on the 1st'))]);
  // A duplicate whose original this connection can't see: no children come back.
  blk(ID.onboarding, { type: 'synced_block', synced_block: { synced_from: { type: 'block_id', block_id: dash('dddddddddddddddddddddddddddddddd') } } });

  // ---- row bodies ----
  blk(ID.launch, para(rt('Ship by Friday.')));

  const page = (id: string, parent: PageObjectResponse['parent'], title: string, props: Record<string, PropValue> = {}, extra: Partial<PageObjectResponse> = {}): PageObjectResponse => ({
    object: 'page', id: dash(id), created_time: T0, last_edited_time: T0, in_trash: false, archived: false, is_archived: false, is_locked: false,
    url: `https://www.notion.so/${id}`, public_url: null, parent, icon: null, cover: null, created_by: user, last_edited_by: user,
    properties: { Name: { id: 'title', type: 'title', title: [rt(title)] }, ...props },
    ...extra,
  });
  const inDs = (ds: string) => ({ type: 'data_source_id' as const, data_source_id: dash(ds), database_id: dash(ds === ID.projectsDs ? ID.projectsDb : ID.tasksDb) });

  const pages = new Map<string, PageObjectResponse>();
  for (const p of [
    page(ID.wiki, { type: 'workspace', workspace: true }, 'Team wiki', {}, { icon: { type: 'emoji', emoji: '📚' }, cover: { type: 'external', external: { url: 'https://images.example.com/wiki.jpg' } } }),
    page(ID.onboarding, { type: 'page_id', page_id: dash(ID.wiki) }, 'Onboarding', {}, { cover: { type: 'file', file: { url: file('cover.png'), expiry_time: T0 } } }),
    page(ID.trashed, { type: 'workspace', workspace: true }, 'Old stuff', {}, { in_trash: true }),
  ])
    pages.set(p.id.replace(/-/g, ''), p);

  // has_more isn't in the SDK's type, but Notion documents it: "In a page response, has_more: true
  // means the relation has more than 25 page references." (developers.notion.com/reference/page-property-values)
  const rel = (ids: string[], has_more = false): PropValue => ({ id: 'rel1', type: 'relation', relation: ids.map((i) => ({ id: dash(i) })), has_more }) as PropValue;
  const status = (name: string): PropValue => ({ id: 'st', type: 'status', status: { id: name, name, color: 'blue' } });
  const projectRows = [
    page(ID.launch, inDs(ID.projectsDs), 'Launch site', {
      Status: status('In progress'),
      Tags: { id: 'tg', type: 'multi_select', multi_select: [{ id: 'w', name: 'Web', color: 'red' }] },
      Due: { id: 'du', type: 'date', date: { start: '2026-12-20', end: null, time_zone: null } },
      Owner: { id: 'ow', type: 'people', people: [{ object: 'user', id: user.id, name: 'Dana', avatar_url: null, type: 'person', person: {} } as never] },
      Budget: { id: 'bu', type: 'number', number: 1200 },
      Approved: { id: 'ap', type: 'checkbox', checkbox: true },
      Link: { id: 'li', type: 'url', url: 'https://example.com/launch' },
      Tasks: rel([ID.copy, ID.domain]),
      Brief: { id: 'br', type: 'files', files: [{ type: 'file', name: 'brief.pdf', file: { url: file('brief.pdf'), expiry_time: T0 } }] },
      Score: { id: 'sc', type: 'formula', formula: { type: 'number', number: 42 } },
    }, { icon: { type: 'emoji', emoji: '🚀' } }),
    page(ID.hire, inDs(ID.projectsDs), 'Hire designer', {
      Status: status('Done'),
      Tags: { id: 'tg', type: 'multi_select', multi_select: [] },
      Due: { id: 'du', type: 'date', date: { start: '2026-12-02T09:30:00.000-05:00', end: null, time_zone: null } },
      Owner: { id: 'ow', type: 'people', people: [] },
      Budget: { id: 'bu', type: 'number', number: null },
      Approved: { id: 'ap', type: 'checkbox', checkbox: false },
      Link: { id: 'li', type: 'url', url: null },
      Tasks: rel([], true), // Notion says "more than we sent": the importer must ask for the full list
      Brief: { id: 'br', type: 'files', files: [] },
      Score: { id: 'sc', type: 'formula', formula: { type: 'number', number: null } },
    }),
  ];
  const taskRows = [
    page(ID.copy, inDs(ID.tasksDs), 'Write copy'),
    page(ID.domain, inDs(ID.tasksDs), 'Pick domain'),
    page(ID.review, inDs(ID.tasksDs), 'Review'),
  ];
  for (const p of [...projectRows, ...taskRows]) pages.set(p.id.replace(/-/g, ''), p);

  const ds = (id: string, dbId: string, title: string, properties: Record<string, PropConfig>, parentPage: string): DataSourceObjectResponse => ({
    object: 'data_source', id: dash(id), title: [rt(title)], description: [], parent: { type: 'database_id', database_id: dash(dbId) },
    database_parent: { type: 'page_id', page_id: dash(parentPage) }, is_inline: true, database_type: null, in_trash: false, archived: false,
    created_time: T0, last_edited_time: T0, created_by: user, last_edited_by: user, properties, icon: null, cover: null, url: `https://www.notion.so/${dbId}`, public_url: null,
  });
  const cfg = <K extends PropConfig['type']>(id: string, name: string, type: K, extra: object = {}) => ({ id, name, type, description: null, [type]: {}, ...extra }) as unknown as PropConfig;
  const dataSources = new Map<string, DataSourceObjectResponse>([
    [ID.projectsDs, ds(ID.projectsDs, ID.projectsDb, 'Projects', {
      Name: cfg('title', 'Name', 'title'),
      Status: cfg('st', 'Status', 'status', { status: { options: [{ id: 'a', name: 'Not started', color: 'default', description: null }, { id: 'b', name: 'In progress', color: 'blue', description: null }, { id: 'c', name: 'Done', color: 'green', description: null }], groups: [] } }),
      Tags: cfg('tg', 'Tags', 'multi_select', { multi_select: { options: [{ id: 'w', name: 'Web', color: 'red', description: null }, { id: 'h', name: 'Hiring', color: 'blue', description: null }] } }),
      Due: cfg('du', 'Due', 'date'),
      Owner: cfg('ow', 'Owner', 'people'),
      Budget: cfg('bu', 'Budget', 'number', { number: { format: 'dollar' } }),
      Approved: cfg('ap', 'Approved', 'checkbox'),
      Link: cfg('li', 'Link', 'url'),
      Tasks: cfg('rel1', 'Tasks', 'relation', { relation: { database_id: dash(ID.tasksDb), data_source_id: dash(ID.tasksDs), type: 'single_property', single_property: {} } }),
      Brief: cfg('br', 'Brief', 'files'),
      Score: cfg('sc', 'Score', 'formula', { formula: { expression: '42' } }),
    }, ID.wiki)],
    [ID.tasksDs, ds(ID.tasksDs, ID.tasksDb, 'Tasks', { Name: cfg('title', 'Name', 'title') }, ID.wiki)],
  ]);
  const databases = new Map<string, DatabaseObjectResponse>(
    [[ID.projectsDb, ID.projectsDs, 'Projects'], [ID.tasksDb, ID.tasksDs, 'Tasks']].map(([db, s, title]) => [db, {
      object: 'database', id: dash(db), title: [rt(title)], description: [], parent: { type: 'page_id', page_id: dash(ID.wiki) }, is_inline: true,
      database_type: null, in_trash: false, archived: false, is_locked: false, show_data_source_title: false, created_time: T0, last_edited_time: T0,
      data_sources: [{ id: dash(s), name: title }], icon: title === 'Projects' ? { type: 'emoji', emoji: '📋' } : null, cover: null, url: `https://www.notion.so/${db}`, public_url: null,
    } as DatabaseObjectResponse]),
  );

  return { blocks, pages, dataSources, databases, projectRows, taskRows };
}

/** Serves the fake workspace. Paginates with page_size like Notion, and answers the first search with a 429 once. */
export function fakeNotion(fileBase = 'https://files.fake-notion.test', token = 'ntn_testtesttesttesttesttest') {
  const ws = makeWorkspace(fileBase);
  const calls: string[] = [];
  let limited = false;
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  const list = (items: unknown[], url: URL, body?: Record<string, unknown>) => {
    const size = Number(url.searchParams.get('page_size') ?? body?.page_size ?? 100);
    const start = Number(url.searchParams.get('start_cursor') ?? body?.start_cursor ?? 0);
    const page = items.slice(start, start + Math.min(size, 2)); // tiny pages, to exercise pagination
    const more = start + page.length < items.length;
    return json({ object: 'list', results: page, has_more: more, next_cursor: more ? String(start + page.length) : null });
  };
  const k = (s: string) => s.replace(/-/g, '');

  async function handle(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
    calls.push(`${req.method} ${url.pathname}`);
    if (url.pathname.startsWith('/secure/')) {
      const name = url.pathname.slice('/secure/'.length);
      return new Response(`bytes of ${name}`, { headers: { 'content-type': name.endsWith('.png') ? 'image/png' : 'application/pdf' } });
    }
    if (req.headers.get('authorization') !== `Bearer ${token}`)
      return json({ object: 'error', status: 401, code: 'unauthorized', message: 'API token is invalid.' }, 401);
    if (req.headers.get('notion-version') !== '2025-09-03') return json({ object: 'error', status: 400, code: 'missing_version', message: 'bad version' }, 400);
    const body = req.method === 'POST' ? ((await req.json().catch(() => ({}))) as Record<string, unknown>) : undefined;
    const p = url.pathname.replace(/^\/v1\//, '').split('/');
    const notFound = () => json({ object: 'error', status: 404, code: 'object_not_found', message: 'Could not find it.' }, 404);

    if (p[0] === 'users' && p[1] === 'me') return json({ object: 'user', id: user.id, type: 'bot', bot: {}, name: 'Own Your Notes import' });
    if (p[0] === 'search') {
      if (!limited) {
        limited = true;
        return json({ object: 'error', status: 429, code: 'rate_limited', message: 'Slow down' }, 429, { 'retry-after': '0' });
      }
      const all = [...ws.pages.values(), ...ws.dataSources.values()];
      return list(all, url, body);
    }
    if (p[0] === 'blocks' && p[2] === 'children') return list(ws.blocks.get(k(p[1])) ?? [], url);
    if (p[0] === 'pages' && p[2] === 'properties') {
      if (k(p[1]) === ID.hire && p[3] === 'rel1') {
        const items = [ID.copy, ID.domain, ID.review].map((id) => ({ object: 'property_item', id: 'rel1', type: 'relation', relation: { id: dash(id) } }));
        return list(items, url);
      }
      return notFound();
    }
    if (p[0] === 'pages') return ws.pages.has(k(p[1])) ? json(ws.pages.get(k(p[1]))) : notFound();
    if (p[0] === 'databases') return ws.databases.has(k(p[1])) ? json(ws.databases.get(k(p[1]))) : notFound();
    if (p[0] === 'data_sources' && p[2] === 'query') {
      const rows = k(p[1]) === ID.projectsDs ? ws.projectRows : k(p[1]) === ID.tasksDs ? ws.taskRows : null;
      return rows ? list(rows, url, body) : notFound();
    }
    if (p[0] === 'data_sources') return ws.dataSources.has(k(p[1])) ? json(ws.dataSources.get(k(p[1]))) : notFound();
    return notFound();
  }
  return { fetch: handle as typeof fetch, calls, ws, token };
}
