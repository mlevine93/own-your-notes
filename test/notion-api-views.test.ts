// Import from Notion's API of a workspace shaped like a real personal HQ (see fake-notion-hq.ts):
// a dashboard of linked views, databases kept on another page, saved views, formulas and rollups of formulas.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/server/db.js';
import { Store } from '../src/server/store.js';
import { Files } from '../src/server/files.js';
import { NotionApiImporter } from '../src/server/import/notion-api.js';
import { convertView } from '../src/server/import/notion-views.js';
import { fakeNotionHq, HQ, LONG_TEXT } from './fake-notion-hq.js';
import { Computer, applyView, type Column } from '../src/shared/dbcore.js';

async function importHq(opts: { noViews?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-hq-'));
  const db = openDb(dir);
  const store = new Store(db);
  const notion = fakeNotionHq(undefined, opts);
  const report = await new NotionApiImporter(store, new Files(db, dir), notion.token, { fetch: notion.fetch, retryDelayMs: 1 }).run();
  const byTitle = (t: string, kind?: string) => store.tree().find((x: { title: string; kind: string }) => x.title === t && (!kind || x.kind === kind)) as { id: string; parent_id: string | null };
  return { store, report, byTitle, warnings: report.warnings.join('\n') };
}

describe('Notion API import: dashboard of linked views, saved views, rollups of formulas', async () => {
  const { store, report, byTitle, warnings } = await importHq();
  const projects = store.get(byTitle('Projects', 'database').id);
  const tasks = store.get(byTitle('Tasks', 'database').id);
  const col = (s: Column[] | null | undefined, name: string) => s!.find((c) => c.name === name)!;

  it('linked views on the dashboard show their database, on the view they had in Notion', () => {
    const home = store.get(byTitle('HQ').id).content as any[];
    const blocks = home.filter((b) => b.type === 'database');
    expect(blocks.map((b) => b.props)).toEqual([
      { dbId: tasks.id, viewId: `notion-${HQ.vNeeds}` },
      { dbId: projects.id, viewId: `notion-${HQ.vBoard}` },
    ]);
    // they sit where they were, under their headings
    const at = (i: number) => home[i]?.content?.[0]?.text;
    expect(at(home.indexOf(blocks[0]) - 1)).toBe('Needs you');
    expect(report.linkedViews).toBe(2);
  });

  it('the databases stay where they live in Notion, not on the dashboard', () => {
    const system = byTitle('System Databases');
    expect(byTitle('Projects', 'database').parent_id).toBe(system.id);
    expect(byTitle('Tasks', 'database').parent_id).toBe(system.id);
    expect(store.tree().filter((t: { kind: string; is_row?: number }) => t.kind === 'database').length).toBe(2); // no copies made for the linked views
  });

  it("a linked view of a database the connection can't see stays a note, and the report says what to share", () => {
    expect(JSON.stringify(store.get(byTitle('HQ').id).content)).toContain('Linked view of a database: View of Elsewhere (not imported)');
    expect(warnings).toMatch(/"View of Elsewhere", a linked view of a database this connection can't see\. Share the original database/);
  });

  it("brings over each database's saved views: names, layouts, sorts, grouping, calendar date", () => {
    expect(projects.views!.map((v) => [v.name, v.type])).toEqual([['All projects', 'table'], ['By workstream', 'board'], ['Active by status', 'board']]);
    expect(projects.views![0].sorts).toEqual([{ col: col(projects.schema, 'Updated').id, dir: -1 }]);
    expect(projects.views![1].groupBy).toBe(col(projects.schema, 'Area').id);
    expect(tasks.views!.map((v) => v.name)).toEqual(['Default view', 'Due dates', 'Needs you']);
    expect(tasks.views![1]).toMatchObject({ type: 'calendar', dateCol: col(tasks.schema, 'Due').id });
    expect(tasks.views![0].where).toEqual({ mode: 'and', rules: [{ col: col(tasks.schema, 'Due').id, op: 'within', value: 'past_week' }] });
    expect(warnings).toContain('View "Quick add" of "Tasks": form views aren\'t available here, so it was left out.');
  });

  it('the dashboard view keeps its nested filter, sorts and hidden properties, and shows the same rows', () => {
    const needs = tasks.views!.find((v) => v.name === 'Needs you')!;
    expect(needs.sorts).toEqual([{ col: col(tasks.schema, 'Priority').id, dir: 1 }, { col: col(tasks.schema, 'Due').id, dir: 1 }]);
    expect(needs.hidden).toEqual(['Status', 'Open', 'Open Due', 'Created'].map((n) => col(tasks.schema, n).id));
    const bundle = store.dbBundle(tasks.id);
    const rows = applyView(bundle.find((d) => d.id === tasks.id)!, new Computer(bundle), needs, new Date('2026-12-17T12:00:00'));
    // Approval and still open: yes. Action: no. Decision but Done: no.
    expect(rows.map((r) => r.title)).toEqual(['Approve the budget']);
  });

  it('rollups of formulas (earliest open due date, count of open tasks) compute what Notion showed', () => {
    const bundle = store.dbBundle(projects.id);
    const comp = new Computer(bundle);
    const row = (t: string) => byTitle(t).id;
    expect(comp.value(row('Alpha launch'), col(projects.schema, 'Open Tasks'))).toBe(2);
    expect(String(comp.value(row('Alpha launch'), col(projects.schema, 'Next Due')))).toContain('2026-12-18');
    expect(comp.value(row('Beta research'), col(projects.schema, 'Open Tasks'))).toBe(0);
    expect(col(projects.schema, 'Open Tasks').type).toBe('rollup'); // still live, not frozen values
    expect(warnings).not.toMatch(/imported as Notion's results/);
  });

  it('keeps long text and non-web links whole', () => {
    const p = store.get(byTitle('Alpha launch').id).props!;
    expect(p[col(projects.schema, 'Next Action').id]).toBe(LONG_TEXT);
    expect(p[col(projects.schema, 'Vault Note').id]).toBe('obsidian://open?vault=Vault&file=Alpha');
  });
});

describe('Notion API import when Notion shares no saved views', async () => {
  const { store, byTitle, warnings } = await importHq({ noViews: true });
  it('every database gets a plain table, linked views stay notes, and the report says so once', () => {
    expect(store.get(byTitle('Tasks', 'database').id).views).toEqual([{ id: 'table', name: 'Table', type: 'table' }]);
    expect(JSON.stringify(store.get(byTitle('HQ').id).content)).toContain('Linked view of a database: View of Tasks (not imported)');
    expect(warnings.match(/didn't share databases' saved views/g)?.length).toBe(1);
  });
});

describe('Notion view filters', () => {
  const schema: Column[] = [
    { id: 'c1', name: 'Name', type: 'title' },
    { id: 'c2', name: 'Type', type: 'select' },
    { id: 'c3', name: 'Owner', type: 'person' },
    { id: 'c4', name: 'Done', type: 'checkbox' },
    { id: 'c5', name: 'Score', type: 'formula' },
  ];
  const find = (r?: string | null) => schema.find((c) => c.name === r);

  it("drop a whole \"or\" group when one of its conditions can't come over, so no rows are hidden", () => {
    const { view, lost } = convertView({ id: 'v', name: 'Mine', type: 'table', filter: { and: [
      { or: [{ property: 'Type', select: { equals: 'A' } }, { property: 'Owner', people: { contains: 'user-id' } }] },
      { property: 'Done', checkbox: { equals: false } },
    ] } }, find, schema);
    expect(view!.where).toEqual({ mode: 'and', rules: [{ col: 'c4', op: 'unchecked' }] });
    expect(lost.join()).toContain('a filter on Owner');
  });

  it('drop the whole filter when the top level is an "or" that lost a condition', () => {
    const { view, lost } = convertView({ id: 'v', name: 'X', type: 'table', filter: { or: [{ property: 'Type', select: { equals: 'A' } }, { property: 'Owner', people: { contains: 'u' } }] } }, find, schema);
    expect(view!.where).toBeUndefined();
    expect(lost).toContain('its filter (shown unfiltered)');
  });

  it('read formula filters by their result type', () => {
    const { view } = convertView({ id: 'v', name: 'X', type: 'table', filter: { property: 'Score', formula: { number: { greater_than: 3 } } } }, find, schema);
    expect(view!.where).toEqual({ mode: 'and', rules: [{ col: 'c5', op: 'gt', value: 3 }] });
  });

  it('turn layouts that need a property they lack into tables, and say so', () => {
    expect(convertView({ id: 'v', name: 'Board', type: 'board', configuration: {} }, find, schema).view).toMatchObject({ type: 'board', groupBy: 'c2' });
    const cal = convertView({ id: 'v', name: 'Cal', type: 'calendar', configuration: {} }, find, schema);
    expect(cal.view!.type).toBe('table');
    expect(cal.lost.join()).toContain('calendar layout');
  });
});
