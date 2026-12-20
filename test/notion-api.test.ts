import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/server/db.js';
import { Store } from '../src/server/store.js';
import { Files } from '../src/server/files.js';
import { NotionApiImporter } from '../src/server/import/notion-api.js';
import { fakeNotion, LAUNCH_CREATED, LAUNCH_EDITED } from './fake-notion.js';
import { Computer } from '../src/shared/dbcore.js';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-napi-'));
  const db = openDb(dir);
  return { store: new Store(db), files: new Files(db, dir) };
}
const byTitle = (store: Store, title: string) => store.tree().find((t: { title: string }) => t.title === title) as { id: string; parent_id: string | null } | undefined;
const json = (x: unknown) => JSON.stringify(x);

describe('import from the Notion API (against a stand-in built from the SDK types)', async () => {
  const { store, files } = setup();
  const notion = fakeNotion();
  const imp = new NotionApiImporter(store, files, notion.token, { fetch: notion.fetch, retryDelayMs: 1 });
  const report = await imp.run();

  it('reports what it brought over', () => {
    expect(report.phase).toBe('done');
    expect(report).toMatchObject({ pages: 2, databases: 2, rows: 5, attachments: 3 });
    expect(notion.calls.filter((c) => c === 'POST /v1/search').length).toBeGreaterThan(1); // retried after the 429 and paginated
  });

  it('keeps the page tree, with databases and the shared-but-unlinked database under their page', () => {
    const wiki = byTitle(store, 'Team wiki')!;
    expect(wiki.parent_id).toBeNull();
    expect(byTitle(store, 'Onboarding')!.parent_id).toBe(wiki.id);
    expect(byTitle(store, 'Projects')!.parent_id).toBe(wiki.id);
    expect(byTitle(store, 'Tasks')!.parent_id).toBe(wiki.id);
    expect(byTitle(store, 'Old stuff')).toBeUndefined(); // trashed in Notion
    expect(store.get(wiki.id).icon).toBe('📚');
  });

  it('converts blocks, styles, links, mentions, tables, columns and files', () => {
    const wiki = store.get(byTitle(store, 'Team wiki')!.id);
    const c = wiki.content as any[];
    const types = c.map((b) => b.type);
    expect(types.slice(0, 6)).toEqual(['heading', 'paragraph', 'checkListItem', 'toggleListItem', 'callout', 'codeBlock']);
    expect(c[1].content).toContainEqual({ type: 'text', text: 'this first', styles: { bold: true } });
    expect(c[1].content).toContainEqual({ type: 'link', href: 'https://example.com', content: [{ type: 'text', text: 'our site', styles: {} }] });
    const mentions = c[1].content.filter((x: any) => x.type === 'mention');
    expect(mentions.map((m: any) => m.props.pageId)).toEqual([byTitle(store, 'Projects')!.id, byTitle(store, 'Onboarding')!.id]);
    expect(c[2].props.checked).toBe(true);
    expect(c[3].children[0].content[0].text).toBe('Tuesdays 2pm');
    expect(c[4].props).toEqual({ icon: '💡', tone: 'yellow' });
    expect(c[4].content[0].text).toBe('Ask in #help');
    expect(c[5].props.language).toBe('python');
    // Projects is inline in Notion (is_inline), so it shows inside the wiki page here too.
    expect(c.filter((b) => b.type === 'database').map((b) => b.props)).toEqual([{ dbId: byTitle(store, 'Projects')!.id, viewId: '' }]);
    const img = c.find((b) => b.type === 'image');
    expect(img.props.url).toMatch(/^\/files\/[0-9a-f-]+\/team\.png$/);
    expect(img.props.caption).toBe('The team');
    const table = c.find((b) => b.type === 'table');
    expect(table.content.headerRows).toBe(1);
    expect(table.content.rows[1].cells[1].content[0]).toMatchObject({ text: 'Dana', styles: { italic: true } });
    const row = c.find((b) => b.type === 'columns');
    expect(row.children.map((col: any) => [col.type, col.props.width])).toEqual([['column', 0.5], ['column', 0.5]]);
    expect(row.children[0].children[0].content[0].text).toBe('Left column');
    expect(row.children[1].children[0].content[0].text).toBe('Right column');
    // bookmarks stay cards; a YouTube video and a Figma embed play inside the page
    expect(c.find((b) => b.type === 'bookmark').props).toEqual({ url: 'https://notion.com/help', title: '', description: '', image: '', site: 'notion.com' });
    expect(c.filter((b) => b.type === 'embed').map((b) => [b.props.url, b.props.caption])).toEqual([
      ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', ''],
      ['https://www.figma.com/design/AbC123/Floor-plans', 'Floor plans'],
    ]);
    // a mention of a page that wasn't shared becomes a link back to Notion
    expect(json(c)).toContain('https://www.notion.so/99999999999999999999999999999999');
    expect(json(c)).toContain('A Notion form block');
    expect(report.warnings.join('\n')).toContain('form block');
    // the Onboarding child page stays where it was in the text, as a link
    expect(c.some((b) => b.content?.[0]?.type === 'mention' && b.content[0].props.title === 'Onboarding')).toBe(true);
    const onb = store.get(byTitle(store, 'Onboarding')!.id).content as any[];
    expect(onb[1].content[0]).toMatchObject({ type: 'mention', props: { pageId: byTitle(store, 'Team wiki')!.id, title: 'Team wiki' } });
    // equations stay math, block and inline
    expect(onb[2]).toMatchObject({ type: 'equation', props: { latex: 'NOI = EGI - OpEx' } });
    expect(onb[3].content[1]).toEqual({ type: 'math', props: { latex: '\\frac{NOI}{Price}' } });
    // a date mention stays a date (as written, in the writer's time); Notion's API doesn't say if it was a reminder
    expect(onb[3].content[2]).toMatchObject({ type: 'datemention', props: { date: '2026-12-24', time: '15:30', remind: false } });
    expect(onb[4].type).toBe('toc');
    // Heading 4 stays level 4 (it used to become a Heading 3).
    expect(onb.find((b) => b.content?.[0]?.text === 'Fine print')).toMatchObject({ type: 'heading', props: { level: 4 } });
  });

  it('keeps synced blocks synced: original and duplicate point at one shared content page', () => {
    const wiki = store.get(byTitle(store, 'Team wiki')!.id).content as any[];
    const onb = store.get(byTitle(store, 'Onboarding')!.id).content as any[];
    const a = wiki.find((b) => b.type === 'synced');
    const b = onb.find((x) => x.type === 'synced');
    expect(a.props.sourceId).toBeTruthy();
    expect(b.props.sourceId).toBe(a.props.sourceId);
    const src = store.get(a.props.sourceId);
    expect(src.kind).toBe('synced');
    expect(src.parent_id).toBeNull();
    expect((src.content as any[])[0].content[0].text).toBe('Rent is due on the 1st');
    expect(store.tree().some((t: { id: string }) => t.id === src.id)).toBe(false); // not in the sidebar
    // the duplicate whose original can't be seen leaves nothing behind but a warning
    expect(onb.filter((x) => x.type === 'synced')).toHaveLength(1);
    expect(report.warnings.join('\n')).toContain("synced block whose original this connection can't see");
  });

  it('keeps covers: links stay links, Notion-hosted pictures are downloaded', () => {
    expect(store.get(byTitle(store, 'Team wiki')!.id).cover).toBe('https://images.example.com/wiki.jpg');
    expect(store.get(byTitle(store, 'Onboarding')!.id).cover).toMatch(/^\/files\/[0-9a-f-]+\/cover$/);
  });

  it('turns databases into typed columns with relations to the other database', () => {
    const projects = store.get(byTitle(store, 'Projects')!.id);
    const cols = Object.fromEntries(projects.schema!.map((c) => [c.name, c]));
    // Was 'select' before Notion's status type was imported as our status type (with its groups).
    expect(cols.Status).toMatchObject({ type: 'status', options: ['Not started', 'In progress', 'In review', 'Done'] });
    expect(cols.Tags.type).toBe('multi_select');
    expect(cols.Due.type).toBe('date');
    expect(cols.Budget.type).toBe('number');
    expect(cols.Approved.type).toBe('checkbox');
    expect(cols.Link.type).toBe('url');
    expect(cols.Owner.type).toBe('person'); // was 'text' before people were imported as people
    expect(cols.Tasks).toMatchObject({ type: 'relation', relation: byTitle(store, 'Tasks')!.id });
    expect(projects.views!.map((v) => v.type)).toEqual(['table', 'board']);
    expect(projects.icon).toBe('📋');

    const rows = store.tree().filter((t: any) => t.parent_id === projects.id);
    const launch = store.get(rows.find((r: any) => r.title === 'Launch site')!.id);
    const v = (name: string) => launch.props![cols[name].id];
    expect(v('Status')).toBe('In progress');
    expect(v('Tags')).toEqual(['Web']);
    expect(v('Due')).toBe('2026-12-20');
    expect(v('Owner')).toEqual(['Dana', 'Sam']); // was the text 'Dana'; Sam is a user Notion sent by id only
    expect(v('Budget')).toBe(1200);
    expect(v('Approved')).toBe(true);
    expect(v('Score')).toBe('42');
    // Was the text 'brief.pdf' plus a file block in the page; files now live in the files column.
    expect(v('Brief')).toEqual([{ name: 'brief.pdf', url: expect.stringMatching(/^\/files\/[0-9a-f-]+\/brief\.pdf$/) }, { name: 'Spec', url: 'https://example.com/spec.pdf' }]);
    expect(v('Tasks')).toEqual([byTitle(store, 'Write copy')!.id, byTitle(store, 'Pick domain')!.id]);
    expect(launch.icon).toBe('🚀');
    const lc = launch.content as any[];
    expect(lc[0].content[0].text).toBe('Ship by Friday.');

    const hire = store.get(rows.find((r: any) => r.title === 'Hire designer')!.id);
    expect(hire.props![cols.Due.id]).toBe('2026-12-02T09:30');
    expect(hire.props![cols.Tasks.id]).toHaveLength(3); // fetched beyond what Notion sent inline
    expect(fs.readFileSync(files.get((v('Brief') as any)[0].url.split('/')[2])!.path, 'utf8')).toBe('bytes of brief.pdf');
  });

  it('into a workspace that already has notes, everything goes under one new page', async () => {
    const s2 = setup();
    s2.store.create({ title: 'My own page' });
    // The server's DOM shim for the editor can leave a global window behind (seen in the real
    // server); that must not trip the SDK's "running in a browser" guard.
    const g = globalThis as any;
    const had = 'window' in g;
    g.window ??= { document: {} };
    const n2 = fakeNotion();
    let r;
    try {
      r = await new NotionApiImporter(s2.store, s2.files, n2.token, { fetch: n2.fetch, retryDelayMs: 1 }).run();
    } finally {
      if (!had) delete g.window;
    }
    expect(r.phase).toBe('done');
    const root = s2.store.get(r.rootId!);
    expect(root.title).toMatch(/^Imported from Notion/);
    expect(root.parent_id).toBeNull();
    expect(byTitle(s2.store, 'Team wiki')!.parent_id).toBe(root.id);
  });

  it('a bad key fails with a plain message and changes nothing', async () => {
    const s2 = setup();
    const imp2 = new NotionApiImporter(s2.store, s2.files, 'ntn_wrongwrongwrongwrongwrong', { fetch: notion.fetch, retryDelayMs: 1 });
    await expect(imp2.run()).rejects.toThrow(/did not accept that API token/);
    expect(s2.store.tree()).toEqual([]);
  });
});

describe('Notion API: every database property type', async () => {
  const { store, files } = setup();
  const notion = fakeNotion();
  const report = await new NotionApiImporter(store, files, notion.token, { fetch: notion.fetch, retryDelayMs: 1 }).run();
  const projects = store.get(byTitle(store, 'Projects')!.id);
  const tasks = store.get(byTitle(store, 'Tasks')!.id);
  const cols = Object.fromEntries(projects.schema!.map((c) => [c.name, c]));
  const tcols = Object.fromEntries(tasks.schema!.map((c) => [c.name, c]));
  const rowId = (t: string) => byTitle(store, t)!.id;
  const props = (t: string) => store.get(rowId(t)).props!;
  const comp = new Computer(store.dbBundle(projects.id));
  const computed = (t: string, col: string) => comp.value(rowId(t), cols[col]);
  const warnings = report.warnings.join('\n');

  it('status keeps its options and Notion\'s groups', () => {
    expect(cols.Status.groups).toEqual({ 'Not started': 'todo', 'In progress': 'doing', 'In review': 'doing', Done: 'done' });
    expect(props('Launch site')[cols.Status.id]).toBe('In progress');
    expect(projects.views!.find((v) => v.type === 'board')!.groupBy).toBe(cols.Status.id);
  });

  it('people become person columns; created by becomes a Created by column with Notion\'s names', () => {
    expect(cols.Owner.type).toBe('person');
    expect(cols.Creator.type).toBe('created_by');
    expect(props('Launch site')[cols.Owner.id]).toEqual(['Dana', 'Sam']);
    // Nobody here has Sam's email, so the row keeps Notion's name (asked for with GET /v1/users/{id}).
    expect(props('Hire designer')[cols.Creator.id]).toEqual(['Sam']);
    // A user Notion won't name keeps a recognisable label, and the report says why.
    expect(props('Hire designer')[cols.Owner.id]).toEqual(['Notion user cccccccc']);
    expect(warnings).toMatch(/didn't share some people's names/);
  });

  it('email, phone, url, unique id and number formats', () => {
    expect(cols.Contact.type).toBe('email');
    expect(cols.Phone.type).toBe('phone');
    expect(props('Launch site')[cols.Contact.id]).toBe('dana@example.com');
    expect(props('Launch site')[cols.Phone.id]).toBe('+1 555 0100');
    // Unique IDs keep Notion's prefix and numbers; new rows continue after the highest.
    expect(cols.Ref.type).toBe('unique_id');
    expect(cols.Ref.prefix).toBe('PRJ');
    expect(props('Launch site')[cols.Ref.id]).toBe(1);
    expect(cols.Budget.format).toBe('dollar');
    expect(cols.Fee.format).toBeUndefined();
    expect(props('Launch site')[cols.Fee.id]).toBe(15);
    expect(warnings).toMatch(/"Fee" in "Projects" uses Notion's canadian dollar number format/);
  });

  it('date ranges keep start and end', () => {
    expect(props('Launch site')[cols.Window.id]).toBe('2026-12-20T09:00/2026-12-22T17:30');
    expect(props('Hire designer')[cols.Window.id]).toBeNull();
  });

  it('files: Notion-hosted files are downloaded, links stay links', () => {
    const f = props('Launch site')[cols.Brief.id] as any[];
    expect(f[0].url).toMatch(/^\/files\//);
    expect(fs.readFileSync(files.get(f[0].url.split('/')[2])!.path, 'utf8')).toBe('bytes of brief.pdf');
    expect(f[1]).toEqual({ name: 'Spec', url: 'https://example.com/spec.pdf' });
    expect(props('Hire designer')[cols.Brief.id]).toBeNull();
  });

  it('created and edited time come from Notion, as the pages\' own times', () => {
    expect(cols.Created.type).toBe('created_time');
    expect(cols.Edited.type).toBe('edited_time');
    const launch = store.get(rowId('Launch site'));
    expect(launch.created_at).toBe(Date.parse(LAUNCH_CREATED));
    expect(launch.updated_at).toBe(Date.parse(LAUNCH_EDITED));
    const local = (iso: string) => {
      const d = new Date(iso);
      const p = (n: number) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
    };
    expect(computed('Launch site', 'Created')).toBe(local(LAUNCH_CREATED));
    expect(computed('Launch site', 'Edited')).toBe(local(LAUNCH_EDITED));
  });

  it('relations are two-way when Notion\'s are, without extra versions', () => {
    expect(cols.Tasks).toMatchObject({ type: 'relation', relation: tasks.id, backCol: tcols.Project.id });
    expect(tcols.Project).toMatchObject({ type: 'relation', relation: projects.id, backCol: cols.Tasks.id });
    expect(props('Review')[tcols.Project.id]).toEqual([rowId('Hire designer')]);
    expect(props('Write copy')[tcols.Project.id]).toEqual([rowId('Launch site'), rowId('Hire designer')]);
    // Both sides came in agreeing, so keeping them in step changed nothing.
    for (const t of ['Write copy', 'Pick domain', 'Review', 'Launch site', 'Hire designer']) expect(store.history(rowId(t))).toHaveLength(1);
  });

  it('a relation to a database that wasn\'t shared keeps its links as text', () => {
    expect(cols.Inspo.type).toBe('text');
    expect(props('Launch site')[cols.Inspo.id]).toBe('https://www.notion.so/99999999999999999999999999999999');
    expect(warnings).toMatch(/"Inspo" relation in "Projects" points at a database that wasn't shared/);
  });

  it('formulas: converted, property tokens turned into prop("Name"), checked against Notion', () => {
    expect(cols.Score).toMatchObject({ type: 'formula', formula: '42' });
    expect(cols.Double).toMatchObject({ type: 'formula', formula: 'prop("Budget") * 2' });
    expect(computed('Launch site', 'Double')).toBe(2400);
    expect(computed('Hire designer', 'Double')).toBe(600);
    // Notion's own results are kept with the row too.
    expect(props('Launch site')[cols.Double.id]).toBe('2400');
  });

  it('a formula that can\'t be converted keeps Notion\'s results and says why', () => {
    expect(cols.Short.type).toBe('text');
    expect(cols.Short.formula).toBeUndefined();
    expect(props('Launch site')[cols.Short.id]).toBe('Launch');
    expect(props('Hire designer')[cols.Short.id]).toBe('Hire');
    expect(warnings).toContain('Formula "Short" in "Projects" was imported as Notion\'s results (text), because its formula couldn\'t be converted (Unknown function "splice"). Notion\'s formula was: prop("Tags").splice(0, 1).join(", ")');
  });

  it('a formula that would show other values than Notion keeps Notion\'s values (as numbers)', () => {
    expect(cols.Drift.type).toBe('number');
    expect(props('Launch site')[cols.Drift.id]).toBe(7);
    expect(warnings).toMatch(/Formula "Drift" in "Projects" was imported as Notion's results \(numbers\), because it gives a different result here than in Notion \(on "Launch site": Notion "7", here "1201"\)/);
  });

  it('rollups: relation, property and function mapped, and checked against Notion', () => {
    expect(cols['Task count']).toMatchObject({ type: 'rollup', rollup: { rel: cols.Tasks.id, target: 'title', fn: 'count' } });
    expect(cols.Estimate).toMatchObject({ type: 'rollup', rollup: { rel: cols.Tasks.id, target: tcols.Estimate.id, fn: 'sum' } });
    expect(cols['Task names'].rollup!.fn).toBe('show_original');
    expect(computed('Launch site', 'Task count')).toBe(2);
    expect(computed('Hire designer', 'Estimate')).toBe(6);
    expect(computed('Hire designer', 'Task names')).toEqual(['Write copy', 'Pick domain', 'Review']);
  });

  it('a rollup with a calculation we don\'t have keeps what Notion sent, with a warning', () => {
    expect(cols['Per group'].type).toBe('text');
    expect(warnings).toMatch(/Rollup "Per group" in "Projects" was imported as Notion's results \(text\), because Notion's "count per group" calculation isn't available here/);
  });

  it('the report lists what every column became', () => {
    const p = report.columns.find((d) => d.database === 'Projects')!;
    const by = Object.fromEntries(p.columns.map((c) => [c.name, c]));
    expect(by.Status).toMatchObject({ notion: 'status', type: 'status' });
    expect(by.Owner).toMatchObject({ notion: 'people', type: 'person' });
    expect(by.Phone).toMatchObject({ notion: 'phone_number', type: 'phone' });
    expect(by.Double).toMatchObject({ notion: 'formula', type: 'formula', note: "matches Notion's results on all 2 rows" });
    expect(by.Short).toMatchObject({ notion: 'formula', type: 'text' });
    expect(by.Short.note).toMatch(/couldn't be converted/);
    expect(by.Fee.note).toMatch(/canadian dollar/);
    expect(report.columns.find((d) => d.database === 'Tasks')!.columns.map((c) => [c.name, c.type])).toEqual([
      ['Name', 'title'],
      ['Estimate', 'number'],
      ['Project', 'relation'],
    ]);
  });

  it('every column the store accepts as valid', async () => {
    const { validateColumn } = await import('../src/shared/dbcore.js');
    for (const c of [...projects.schema!, ...tasks.schema!]) expect(validateColumn(c)).toBeNull();
  });
});

describe('Notion API: columns that only partly survive', async () => {
  const { store, files } = setup();
  const notion = fakeNotion();
  const ds = notion.ws.dataSources.get('33333333333333333333333333330000')! as any;
  const prop = (id: string, name: string, type: string, cfg: object) => ({ id, name, type, description: null, [type]: cfg });
  ds.properties.Ghost = prop('gh', 'Ghost', 'formula', { expression: 'prop("Nope") + 1' });
  ds.properties['Bad token'] = prop('bt', 'Bad token', 'formula', { expression: '{{notion:block_property:zzz:0:0}} + 1' });
  ds.properties['Inspo count'] = prop('ic', 'Inspo count', 'rollup', { function: 'count', relation_property_name: 'Inspo', relation_property_id: 'insp', rollup_property_name: 'Name', rollup_property_id: 'title' });
  ds.properties.Status.status.groups = ds.properties.Status.status.groups.map((g: any, i: number) => ({ ...g, name: ['Backlog', 'Doing', 'Shipped'][i] }));
  for (const [i, row] of notion.ws.projectRows.entries()) {
    const p = row.properties as any;
    p.Ghost = { id: 'gh', type: 'formula', formula: { type: 'number', number: 10 + i } };
    p['Bad token'] = { id: 'bt', type: 'formula', formula: { type: 'boolean', boolean: i === 0 } };
    p['Inspo count'] = { id: 'ic', type: 'rollup', rollup: { type: 'number', number: i === 0 ? 1 : 0, function: 'count' } };
  }
  const report = await new NotionApiImporter(store, files, notion.token, { fetch: notion.fetch, retryDelayMs: 1 }).run();
  const projects = store.get(byTitle(store, 'Projects')!.id);
  const cols = Object.fromEntries(projects.schema!.map((c) => [c.name, c]));
  const props = (t: string) => store.get(byTitle(store, t)!.id).props!;
  const warnings = report.warnings.join('\n');

  it('a formula using a property that is not there keeps its values', () => {
    expect(cols.Ghost.type).toBe('number');
    expect([props('Launch site')[cols.Ghost.id], props('Hire designer')[cols.Ghost.id]]).toEqual([10, 11]);
    expect(warnings).toMatch(/Formula "Ghost" .* because it uses "Nope", which wasn't imported/);
  });

  it('a property token that matches no property keeps the values (as checkboxes)', () => {
    expect(cols['Bad token'].type).toBe('checkbox');
    expect([props('Launch site')[cols['Bad token'].id], props('Hire designer')[cols['Bad token'].id]]).toEqual([true, false]);
    expect(warnings).toMatch(/Formula "Bad token" .* refers to a property that couldn't be identified/);
  });

  it('a rollup over a relation that became text keeps its values', () => {
    expect(cols['Inspo count'].type).toBe('number');
    expect(props('Launch site')[cols['Inspo count'].id]).toBe(1);
    expect(warnings).toMatch(/Rollup "Inspo count" .* its relation "Inspo" wasn't imported as a relation/);
  });

  it('status groups with other names are matched by position', () => {
    expect(cols.Status.groups).toEqual({ 'Not started': 'todo', 'In progress': 'doing', 'In review': 'doing', Done: 'done' });
  });
});

describe('Notion API: verification and place properties', async () => {
  const { store, files } = setup();
  const notion = fakeNotion();
  const ds = notion.ws.dataSources.get('33333333333333333333333333330000')! as any;
  ds.properties.Checked = { id: 'vf', name: 'Checked', type: 'verification', description: null, verification: {} };
  ds.properties.Office = { id: 'pl', name: 'Office', type: 'place', description: null, place: {} };
  const [launch, hire] = notion.ws.projectRows.map((r) => r.properties as any);
  launch.Checked = { id: 'vf', type: 'verification', verification: { state: 'verified', verified_by: { object: 'user', id: 'u-dana', type: 'person', person: { email: 'dana@example.com' }, name: 'Dana' }, date: { start: '2026-12-01T10:00:00.000Z', end: '2026-12-08T10:00:00.000Z', time_zone: null } } };
  hire.Checked = { id: 'vf', type: 'verification', verification: { state: 'unverified', verified_by: null, date: null } };
  launch.Office = { id: 'pl', type: 'place', place: { name: 'Ferry Building', address: '1 Ferry Building, San Francisco, CA', lat: 37.7955, lon: -122.3937, google_place_id: 'x' } };
  hire.Office = { id: 'pl', type: 'place', place: null };
  await new NotionApiImporter(store, files, notion.token, { fetch: notion.fetch, retryDelayMs: 1 }).run();
  const projects = store.get(byTitle(store, 'Projects')!.id);
  const cols = Object.fromEntries(projects.schema!.map((c) => [c.name, c]));
  const props = (t: string) => store.get(byTitle(store, t)!.id).props!;

  it('verification keeps who verified it and the dates; unverified rows are empty', async () => {
    const { validateColumn, verificationState } = await import('../src/shared/dbcore.js');
    expect(cols.Checked.type).toBe('verification');
    expect(validateColumn(cols.Checked)).toBeNull();
    expect(props('Launch site')[cols.Checked.id]).toEqual({ by: 'Dana', at: '2026-12-01', until: '2026-12-08' });
    expect(verificationState(props('Launch site')[cols.Checked.id], new Date('2026-12-16T12:00:00'))).toBe('Expired');
    expect(props('Hire designer')[cols.Checked.id]).toBeNull();
  });

  it('place keeps the name, address and map point', () => {
    expect(cols.Office.type).toBe('place');
    expect(props('Launch site')[cols.Office.id]).toEqual({ address: 'Ferry Building, 1 Ferry Building, San Francisco, CA', lat: 37.7955, lon: -122.3937 });
    expect(props('Hire designer')[cols.Office.id]).toBeNull();
  });
});

describe('Notion comments from the API', () => {
  it('brings open page comments over as threads, by the matching account or under the Notion name', async () => {
    const { store, files } = setup();
    store.db.prepare("INSERT INTO users (id, email, name, created_at) VALUES ('u-dana', 'dana@example.com', 'Dana here', 1)").run();
    const notion = fakeNotion();
    const report = await new NotionApiImporter(store, files, notion.token, { fetch: notion.fetch, retryDelayMs: 1 }).run();
    expect(report.comments).toBe(3);
    const wiki = byTitle(store, 'Team wiki')!;
    const threads = store.db.prepare('SELECT * FROM comment_threads WHERE page_id = ?').all(wiki.id) as any[];
    expect(threads).toHaveLength(1);
    expect(threads[0]).toMatchObject({ block_id: null, created_by: 'u-dana', created_at: Date.parse('2026-11-02T09:00:00.000Z') });
    const cs = store.db.prepare('SELECT author_id, body FROM comments WHERE thread_id = ? ORDER BY created_at').all(threads[0].id);
    expect(cs).toEqual([
      { author_id: 'u-dana', body: 'Can we add the holiday calendar?' },
      { author_id: 'notion:Sam', body: 'Added it, see the Holidays section.' },
    ]);
    const launch = store.db.prepare("SELECT id FROM pages WHERE title = 'Launch site'").get() as { id: string };
    const row = store.db.prepare('SELECT c.author_id, c.body FROM comments c JOIN comment_threads t ON t.id = c.thread_id WHERE t.page_id = ?').all(launch.id);
    expect(row).toEqual([{ author_id: 'notion:Ghost Writer', body: 'Is the ship date firm?' }]);
    expect(JSON.stringify(store.db.prepare('SELECT body FROM comments').all())).not.toContain('On a block');
  });

  it("without Notion's comment capability: warns once, imports everything else", async () => {
    const { store, files } = setup();
    const notion = fakeNotion(undefined, undefined, { noCommentAccess: true });
    const report = await new NotionApiImporter(store, files, notion.token, { fetch: notion.fetch, retryDelayMs: 1 }).run();
    expect(report).toMatchObject({ phase: 'done', pages: 2, rows: 5 });
    expect(report.warnings.filter((w) => /comments/.test(w))).toHaveLength(1);
    expect(notion.calls.filter((c) => c.endsWith('/v1/comments'))).toHaveLength(1);
  });
});
