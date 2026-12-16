// Database column types from Notion's exports (Markdown & CSV, HTML).
// The real exports in test/fixtures have one database with checkboxes and dates only, and the HTML
// export has no database at all, so these small exports are HAND-MADE. File and folder naming
// copies the real fixtures ("Title <32 hex id>.md", BOM-prefixed CSV). The cell markup
// (.selected-value, .user, .checkbox-on/off, <time>) is taken from class names in the stylesheet
// of the real HTML export; the exact way Notion puts them in database cells, how it writes
// relation cells and date ranges was not checked against a real export.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/server/db.js';
import { Store } from '../src/server/store.js';
import { Files } from '../src/server/files.js';
import { importNotionFolder, parseNotionDateOrRange, convertValue } from '../src/server/import/notion.js';
import { blocksToText } from '../src/server/convert.js';

const PROJ = '1a2b3c4d5e6f708192a3b4c5d6e7f801';
const TASKS = '1a2b3c4d5e6f708192a3b4c5d6e7f802';
const LAUNCH = '1a2b3c4d5e6f708192a3b4c5d6e7f803';
const HIRE = '1a2b3c4d5e6f708192a3b4c5d6e7f804';
const COPY = '1a2b3c4d5e6f708192a3b4c5d6e7f805';
const DOMAIN = '1a2b3c4d5e6f708192a3b4c5d6e7f806';
const STRAY = '1a2b3c4d5e6f708192a3b4c5d6e7f807';

function write(root: string, files: Record<string, string>) {
  for (const [rel, body] of Object.entries(files)) {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
  }
}

async function importDir(files: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-exp-'));
  const db = openDb(dir);
  const store = new Store(db);
  const src = path.join(dir, 'src');
  write(src, files);
  const report = await importNotionFolder(store, new Files(db, dir), src);
  const byTitle = (t: string) => (store.tree() as any[]).find((p) => p.title === t)!;
  return { store, report, byTitle };
}

const enc = (s: string) => s.replace(/ /g, '%20');

describe('Markdown & CSV export (hand-made)', async () => {
  const taskLink = (t: string, id: string) => `${t} (${enc(`Tasks ${TASKS}/${t} ${id}.md`)})`;
  const { store, report, byTitle } = await importDir({
    [`Projects ${PROJ}.csv`]:
      '﻿Name,Due,Tasks,Notes\n' +
      `Launch site,"December 4, 2024 → December 6, 2024","${taskLink('Write copy', COPY)}, ${taskLink('Pick domain', DOMAIN)}",Big (really)\n` +
      `Hire designer,"May 2, 2025 8:45 AM → 10:00 AM",${taskLink('Pick domain', DOMAIN)},\n`,
    [`Projects ${PROJ}/Launch site ${LAUNCH}.md`]: `# Launch site\n\nDue: December 4, 2024 → December 6, 2024\nTasks: ${taskLink('Write copy', COPY)}\n\nShip by Friday.\n`,
    [`Projects ${PROJ}/Hire designer ${HIRE}.md`]: `# Hire designer\n\nDue: May 2, 2025 8:45 AM → 10:00 AM\n\nFind someone.\n`,
    // In the folder but not in the CSV: its property lines are used, and an unmatched relation is kept as text.
    [`Projects ${PROJ}/Stray ${STRAY}.md`]: `# Stray\n\nTasks: Somewhere else (Other%20abc.md)\n\nLeft over.\n`,
    [`Tasks ${TASKS}.csv`]: '﻿Name,Estimate\nWrite copy,3\nPick domain,1\n',
    [`Tasks ${TASKS}/Write copy ${COPY}.md`]: '# Write copy\n\nEstimate: 3\n',
    [`Tasks ${TASKS}/Pick domain ${DOMAIN}.md`]: '# Pick domain\n\nEstimate: 1\n',
  });
  const projects = store.get(byTitle('Projects').id);
  const cols = Object.fromEntries(projects.schema!.map((c) => [c.name, c]));
  const props = (t: string) => store.get(byTitle(t).id).props!;

  it('dates with → become ranges', () => {
    expect(cols.Due.type).toBe('date');
    expect(props('Launch site')[cols.Due.id]).toBe('2024-12-04/2024-12-06');
    expect(props('Hire designer')[cols.Due.id]).toBe('2025-05-02T08:45/2025-05-02T10:00');
  });

  it('cells that link to rows of an imported database become a relation', () => {
    expect(cols.Tasks).toMatchObject({ type: 'relation', relation: byTitle('Tasks').id });
    expect(props('Launch site')[cols.Tasks.id]).toEqual([byTitle('Write copy').id, byTitle('Pick domain').id]);
    expect(props('Hire designer')[cols.Tasks.id]).toEqual([byTitle('Pick domain').id]);
    expect(cols.Notes.type).toBe('text');
    expect(props('Launch site')[cols.Notes.id]).toBe('Big (really)');
  });

  it("a relation value that can't be matched stays in the page as text", () => {
    const stray = store.get(byTitle('Stray').id);
    expect(stray.props![cols.Tasks.id]).toBeNull();
    expect(blocksToText(stray.content)).toContain('Tasks: Somewhere else (Other%20abc.md)');
    expect(blocksToText(stray.content)).toContain('Left over.');
    expect(report.warnings.join('\n')).toMatch(/"Stray": couldn't match "Tasks"/);
  });

  it('the report says what each column became, and that formulas came in as values', () => {
    const p = report.columns.find((d) => d.database === 'Projects')!;
    expect(p.columns.map((c) => [c.name, c.type])).toEqual([
      ['Name', 'title'],
      ['Due', 'date'],
      ['Tasks', 'relation'],
      ['Notes', 'text'],
    ]);
    expect(report.warnings.join('\n')).toMatch(/formulas and rollups came in as their values .*Notion's export doesn't include formulas/);
  });
});

describe('HTML export (hand-made)', async () => {
  const row = (title: string) => `<html><body><article><header><h1 class="page-title">${title}</h1></header><div class="page-body"><p>${title} body</p></div></article></body></html>`;
  const a = (rel: string, t: string) => `<a href="${enc(rel)}">${t}</a>`;
  const { store, byTitle } = await importDir({
    [`Projects ${PROJ}.html`]: `<html><body><article><header><h1 class="page-title">Projects</h1></header><div class="page-body">
<table class="collection-content"><thead><tr><th>Name</th><th>Tags</th><th>Kind</th><th>Approved</th><th>Owner</th><th>Tasks</th><th>When</th><th>Notes</th></tr></thead><tbody>
<tr><td class="cell-title">${a(`Projects ${PROJ}/Launch site ${LAUNCH}.html`, 'Launch site')}</td>
<td><span class="selected-value select-value-color-red">Web</span><span class="selected-value select-value-color-blue">Hiring</span></td>
<td><span class="selected-value select-value-color-gray">Big</span></td>
<td><div class="checkbox checkbox-on"></div></td>
<td><span class="user">Dana</span><span class="user">Sam</span></td>
<td>${a(`Tasks ${TASKS}/Write copy ${COPY}.html`, 'Write copy')}${a(`Tasks ${TASKS}/Pick domain ${DOMAIN}.html`, 'Pick domain')}</td>
<td><time>December 4, 2024 → December 6, 2024</time></td><td>See ${a('https://example.com', 'site')}</td></tr>
<tr><td class="cell-title">${a(`Projects ${PROJ}/Hire designer ${HIRE}.html`, 'Hire designer')}</td>
<td><span class="selected-value select-value-color-red">Web</span></td><td></td>
<td><div class="checkbox checkbox-off"></div></td><td></td><td></td><td></td><td></td></tr>
</tbody></table></div></article></body></html>`,
    [`Projects ${PROJ}/Launch site ${LAUNCH}.html`]: row('Launch site'),
    [`Projects ${PROJ}/Hire designer ${HIRE}.html`]: row('Hire designer'),
    [`Tasks ${TASKS}.html`]: `<html><body><article><header><h1 class="page-title">Tasks</h1></header><div class="page-body"><table class="collection-content"><thead><tr><th>Name</th></tr></thead><tbody>
<tr><td class="cell-title">${a(`Tasks ${TASKS}/Write copy ${COPY}.html`, 'Write copy')}</td></tr>
<tr><td class="cell-title">${a(`Tasks ${TASKS}/Pick domain ${DOMAIN}.html`, 'Pick domain')}</td></tr></tbody></table></div></article></body></html>`,
    [`Tasks ${TASKS}/Write copy ${COPY}.html`]: row('Write copy'),
    [`Tasks ${TASKS}/Pick domain ${DOMAIN}.html`]: row('Pick domain'),
  });
  const projects = store.get(byTitle('Projects').id);
  const cols = Object.fromEntries(projects.schema!.map((c) => [c.name, c]));
  const props = (t: string) => store.get(byTitle(t).id).props!;

  it('options, people and checkboxes are read from the cell markup', () => {
    expect(cols.Tags).toMatchObject({ type: 'multi_select', options: ['Web', 'Hiring'] });
    expect(props('Launch site')[cols.Tags.id]).toEqual(['Web', 'Hiring']);
    expect(props('Hire designer')[cols.Tags.id]).toEqual(['Web']);
    expect(cols.Kind).toMatchObject({ type: 'select', options: ['Big'] });
    expect(props('Launch site')[cols.Kind.id]).toBe('Big');
    expect(cols.Approved.type).toBe('checkbox');
    expect(props('Launch site')[cols.Approved.id]).toBe(true);
    expect(props('Hire designer')[cols.Approved.id]).toBe(false);
    expect(cols.Owner.type).toBe('person');
    expect(props('Launch site')[cols.Owner.id]).toEqual(['Dana', 'Sam']);
  });

  it('links to rows of another database become a relation; other links stay text', () => {
    expect(cols.Tasks).toMatchObject({ type: 'relation', relation: byTitle('Tasks').id });
    expect(props('Launch site')[cols.Tasks.id]).toEqual([byTitle('Write copy').id, byTitle('Pick domain').id]);
    expect(props('Hire designer')[cols.Tasks.id]).toBeNull();
    expect(cols.Notes.type).toBe('text');
    expect(props('Launch site')[cols.Notes.id]).toBe('See site');
  });

  it('date ranges', () => {
    expect(cols.When.type).toBe('date');
    expect(props('Launch site')[cols.When.id]).toBe('2024-12-04/2024-12-06');
  });
});

describe('export helpers', () => {
  it('parses date ranges and leaves anything else alone', () => {
    expect(parseNotionDateOrRange('December 4, 2024')).toBe('2024-12-04');
    expect(parseNotionDateOrRange('December 4, 2024 8:45 AM → December 6, 2024 9:00 PM')).toBe('2024-12-04T08:45/2024-12-06T21:00');
    expect(parseNotionDateOrRange('May 2, 2025 12:05 PM → 1:30 PM')).toBe('2025-05-02T12:05/2025-05-02T13:30');
    expect(parseNotionDateOrRange('December 4, 2024 → later')).toBeNull();
    expect(parseNotionDateOrRange('a → b → c')).toBeNull();
    expect(convertValue('date', 'not a date')).toBe('not a date'); // never dropped
  });
});
