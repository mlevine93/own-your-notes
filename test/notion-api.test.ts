import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/server/db.js';
import { Store } from '../src/server/store.js';
import { Files } from '../src/server/files.js';
import { NotionApiImporter } from '../src/server/import/notion-api.js';
import { fakeNotion } from './fake-notion.js';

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
    expect(onb[4].type).toBe('toc');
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
    expect(cols.Status).toMatchObject({ type: 'select', options: ['Not started', 'In progress', 'Done'] });
    expect(cols.Tags.type).toBe('multi_select');
    expect(cols.Due.type).toBe('date');
    expect(cols.Budget.type).toBe('number');
    expect(cols.Approved.type).toBe('checkbox');
    expect(cols.Link.type).toBe('url');
    expect(cols.Owner.type).toBe('text');
    expect(cols.Tasks).toMatchObject({ type: 'relation', relation: byTitle(store, 'Tasks')!.id });
    expect(projects.views!.map((v) => v.type)).toEqual(['table', 'board']);
    expect(projects.icon).toBe('📋');

    const rows = store.tree().filter((t: any) => t.parent_id === projects.id);
    const launch = store.get(rows.find((r: any) => r.title === 'Launch site')!.id);
    const v = (name: string) => launch.props![cols[name].id];
    expect(v('Status')).toBe('In progress');
    expect(v('Tags')).toEqual(['Web']);
    expect(v('Due')).toBe('2026-12-20');
    expect(v('Owner')).toBe('Dana');
    expect(v('Budget')).toBe(1200);
    expect(v('Approved')).toBe(true);
    expect(v('Score')).toBe('42');
    expect(v('Brief')).toBe('brief.pdf');
    expect(v('Tasks')).toEqual([byTitle(store, 'Write copy')!.id, byTitle(store, 'Pick domain')!.id]);
    expect(launch.icon).toBe('🚀');
    const lc = launch.content as any[];
    expect(lc[0]).toMatchObject({ type: 'file', props: { name: 'brief.pdf' } });
    expect(lc[0].props.url).toMatch(/^\/files\//);
    expect(lc[1].content[0].text).toBe('Ship by Friday.');

    const hire = store.get(rows.find((r: any) => r.title === 'Hire designer')!.id);
    expect(hire.props![cols.Due.id]).toBe('2026-12-02T09:30');
    expect(hire.props![cols.Tasks.id]).toHaveLength(3); // fetched beyond what Notion sent inline
    expect(fs.readFileSync(files.get(launch.content[0] && (lc[0].props.url.split('/')[2]))!.path, 'utf8')).toBe('bytes of brief.pdf');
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
