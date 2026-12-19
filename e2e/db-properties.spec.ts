// Every database property type, end to end: number formats, formula (with live preview and errors),
// status, person, email, files (upload and link), dates with an end and a time, created time, a
// two-way relation with a rollup, the Markdown mirror CSV, and editing a row on its own page.
import { test, expect, type Page, type Locator } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const DATA = `.data-e2e-${process.env.OYN_E2E_PORT || process.env.E2E_PORT || 3917}`;

test.describe.configure({ mode: 'serial' });

const newDatabase = async (page: Page, title: string) => {
  await page.goto('/');
  await expect(page.locator('.side-new')).toBeVisible();
  await page.getByRole('button', { name: 'New database' }).click();
  await page.getByLabel('Page title').fill(title);
  await page.getByLabel('Page title').press('Tab');
  await expect(page.locator('.tree')).toContainText(title);
  // These tests build their own columns from a bare table, so drop the starter Status and Date.
  const plainId = page.url().split('/p/')[1];
  expect((await page.request.put(`/api/databases/${plainId}/schema`, { data: { schema: [{ id: 'title', name: 'Name', type: 'title' }] } })).ok()).toBeTruthy();
  await page.reload();
  await expect(page.locator('.db-table thead')).not.toContainText('Status');
  return page.url().split('/p/')[1];
};
const addColumn = async (page: Page, name: string, type: string, extra?: (p: Page) => Promise<unknown>) => {
  await page.getByRole('button', { name: 'Add column' }).click();
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByLabel('Type').selectOption(type);
  if (extra) await extra(page);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.db-table thead')).toContainText(name);
};
const getDb = async (page: Page, id: string) => (await page.request.get('/api/databases/' + id)).json();
const colId = (d: any, name: string) => d.page.schema.find((c: any) => c.name === name).id;
const rowOf = (d: any, title: string) => d.rows.find((r: any) => r.title === title);
const rows = (page: Page) => page.locator('.db-table tbody tr');
const ro = (scope: Page | Locator, col: string) => scope.locator(`.cell.ro[data-col="${col}"]`);

const newRow = async (page: Page, title: string) => {
  const n = await rows(page).count();
  await page.getByRole('button', { name: 'New row' }).click();
  await expect(rows(page)).toHaveCount(n + 1);
  const row = rows(page).last();
  await row.locator('input').first().fill(title);
  await row.locator('input').first().press('Enter');
  return row;
};

let sheetId = '';
let clientsId = '';

test('every property type: fill values, formula updates live, survives a reload', async ({ page }) => {
  sheetId = await newDatabase(page, 'Timesheet');
  await addColumn(page, 'Hours', 'number', (p) => p.getByLabel('Number format').selectOption('number'));
  await addColumn(page, 'Rate', 'number', (p) => p.getByLabel('Number format').selectOption('dollar'));

  const r1 = await newRow(page, 'Design review');
  await r1.getByLabel('Hours', { exact: true }).fill('3');
  await r1.getByLabel('Hours', { exact: true }).press('Enter');
  // A formatted number shows its format until clicked.
  await r1.getByRole('button', { name: /^Rate:/ }).click();
  await r1.getByLabel('Rate', { exact: true }).fill('150');
  await r1.getByLabel('Rate', { exact: true }).press('Enter');
  await expect(r1.getByRole('button', { name: 'Rate: $150.00' })).toHaveText('$150.00');

  // Formula: errors show while typing, property names insert prop("…"), preview uses the first row.
  await page.getByRole('button', { name: 'Add column' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Cost');
  await page.getByLabel('Type').selectOption('formula');
  const box = page.getByLabel('Formula', { exact: true });
  await box.fill('prop("Hours") *');
  await expect(page.locator('.formula-error')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save' })).toBeDisabled();
  await box.fill('prop("Hourz")');
  await expect(page.locator('.formula-error')).toHaveText('No property named "Hourz"');
  await box.fill('');
  const props = page.getByRole('group', { name: 'Insert a property' });
  await props.getByRole('button', { name: 'Hours', exact: true }).click();
  await box.focus();
  await page.keyboard.press('End');
  await page.keyboard.type(' * ');
  await props.getByRole('button', { name: 'Rate', exact: true }).click();
  await expect(box).toHaveValue('prop("Hours") * prop("Rate")');
  await page.getByLabel('Number format').selectOption('dollar');
  await expect(page.locator('.formula-preview')).toContainText('Design review');
  await expect(page.locator('.formula-preview')).toContainText('$450.00');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.db-table thead')).toContainText('Cost');
  await expect(ro(r1, 'Cost')).toHaveText('$450.00');

  // Live: changing Hours changes Cost without a reload.
  await r1.getByLabel('Hours', { exact: true }).fill('4');
  await r1.getByLabel('Hours', { exact: true }).press('Enter');
  await expect(ro(r1, 'Cost')).toHaveText('$600.00');

  await addColumn(page, 'Due', 'date');
  await addColumn(page, 'Status', 'status', (p) => p.getByLabel('In progress options').fill('In progress\nBlocked'));
  await addColumn(page, 'Owner', 'person');
  await addColumn(page, 'Email', 'email');
  await addColumn(page, 'Docs', 'files');
  await addColumn(page, 'Created', 'created_time');

  // Date with an end date, then with a time.
  await r1.getByRole('button', { name: /^Due:/ }).click();
  let dlg = page.getByRole('dialog', { name: 'Due' });
  await dlg.getByLabel('Date', { exact: true }).fill('2026-12-20');
  await dlg.getByLabel('End date').check();
  await dlg.getByLabel('End', { exact: true }).fill('2026-12-22');
  await dlg.getByRole('button', { name: 'Done' }).click();
  await expect(r1.getByRole('button', { name: /^Due:/ })).toHaveText('2026-12-20 → 2026-12-22');
  await r1.getByRole('button', { name: /^Due:/ }).click();
  dlg = page.getByRole('dialog', { name: 'Due' });
  await dlg.getByLabel('Include time').check();
  await dlg.getByLabel('Start', { exact: true }).fill('2026-12-20T09:30');
  await dlg.getByRole('button', { name: 'Done' }).click();
  await expect(r1.getByRole('button', { name: /^Due:/ })).toHaveText('2026-12-20 09:30 → 2026-12-22 00:00');

  // Status: grouped picker, coloured by group.
  await r1.getByRole('button', { name: /^Status:/ }).click();
  dlg = page.getByRole('dialog', { name: 'Status' });
  await expect(dlg.getByRole('group', { name: 'In progress' }).getByRole('button')).toHaveText(['In progress', 'Blocked']);
  await expect(dlg.getByRole('group', { name: 'Complete' }).getByRole('button')).toHaveText(['Done']);
  await dlg.getByRole('button', { name: 'In progress', exact: true }).click();
  await expect(r1.locator('.pill.status-doing')).toHaveText('In progress');

  // Person.
  await r1.getByRole('button', { name: /^Owner:/ }).click();
  dlg = page.getByRole('dialog', { name: 'Owner' });
  await dlg.getByLabel('Find or add a person').fill('Ana Ruiz');
  await dlg.getByLabel('Find or add a person').press('Enter');
  await expect(dlg.getByLabel('Ana Ruiz')).toBeChecked();
  await dlg.getByRole('button', { name: 'Done' }).click();
  await expect(r1.locator('.person-pill')).toContainText('Ana Ruiz');

  // Email becomes a mailto link.
  await r1.getByLabel('Email', { exact: true }).fill('ana@example.com');
  await r1.getByLabel('Email', { exact: true }).press('Enter');
  await expect(r1.getByRole('link', { name: 'Email' })).toHaveAttribute('href', 'mailto:ana@example.com');

  // Files: upload one, add a link, remove the link.
  await r1.getByRole('button', { name: 'Edit Docs' }).click();
  dlg = page.getByRole('dialog', { name: 'Docs' });
  await dlg.getByLabel('Upload a file').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('timesheet notes') });
  await expect(dlg.getByRole('link', { name: 'notes.txt' })).toBeVisible();
  await dlg.getByLabel('Paste a link').fill('notaurl');
  await dlg.getByRole('button', { name: 'Add link' }).click();
  await expect(dlg.getByRole('alert')).toContainText('https://');
  await dlg.getByLabel('Paste a link').fill('https://example.com/docs/spec.pdf');
  await dlg.getByRole('button', { name: 'Add link' }).click();
  await expect(dlg.getByRole('link', { name: 'spec.pdf' })).toHaveAttribute('href', 'https://example.com/docs/spec.pdf');
  await dlg.getByRole('button', { name: 'Remove spec.pdf' }).click();
  await expect(dlg.getByRole('link', { name: 'spec.pdf' })).toHaveCount(0);
  await dlg.getByRole('button', { name: 'Done' }).click();
  await expect(r1.locator('.file-link')).toHaveText(['notes.txt']);
  const href = await r1.locator('.file-link').getAttribute('href');
  expect(await (await page.request.get(href!)).text()).toBe('timesheet notes');

  await expect(ro(r1, 'Created')).toHaveText(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);

  // Second row: the person picker suggests names already used in the column.
  const r2 = await newRow(page, 'Copy edits');
  await r2.getByLabel('Hours', { exact: true }).fill('2');
  await r2.getByLabel('Hours', { exact: true }).press('Enter');
  await r2.getByRole('button', { name: /^Rate:/ }).click();
  await r2.getByLabel('Rate', { exact: true }).fill('80');
  await r2.getByLabel('Rate', { exact: true }).press('Enter');
  await expect(ro(r2, 'Cost')).toHaveText('$160.00');
  await r2.getByRole('button', { name: /^Owner:/ }).click();
  dlg = page.getByRole('dialog', { name: 'Owner' });
  await dlg.getByLabel('Ana Ruiz').check();
  await dlg.getByRole('button', { name: 'Done' }).click();
  await expect(r2.locator('.person-pill')).toContainText('Ana Ruiz');

  await expect
    .poll(async () => {
      const d = await getDb(page, sheetId);
      const r = rowOf(d, 'Copy edits');
      return r?.props[colId(d, 'Owner')];
    }, { timeout: 10_000 })
    .toEqual(['Ana Ruiz']);
  const d = await getDb(page, sheetId);
  const p1 = rowOf(d, 'Design review').props;
  expect(p1[colId(d, 'Hours')]).toBe(4);
  expect(p1[colId(d, 'Rate')]).toBe(150);
  expect(p1[colId(d, 'Due')]).toBe('2026-12-20T09:30/2026-12-22T00:00');
  expect(p1[colId(d, 'Status')]).toBe('In progress');
  expect(p1[colId(d, 'Email')]).toBe('ana@example.com');
  expect(p1[colId(d, 'Docs')]).toEqual([{ name: 'notes.txt', url: href }]);
  expect(colId(d, 'Cost') in p1).toBe(false); // computed, never stored

  await page.reload();
  const a = rows(page).first();
  await expect(ro(a, 'Cost')).toHaveText('$600.00');
  await expect(a.getByRole('button', { name: /^Rate:/ })).toHaveText('$150.00');
  await expect(a.locator('.pill.status-doing')).toHaveText('In progress');
  await expect(a.locator('.file-link')).toHaveText(['notes.txt']);
  await expect(a.getByRole('button', { name: /^Due:/ })).toHaveText('2026-12-20 09:30 → 2026-12-22 00:00');
});

test('two-way relation and a rollup of the formula; the other side shows the back link; the CSV has computed values', async ({ page }) => {
  clientsId = await newDatabase(page, 'Clients');
  await addColumn(page, 'Timesheets', 'relation', async (p) => {
    await p.getByLabel('Link to rows of').selectOption({ label: 'Timesheet' });
    await p.getByLabel('Also show on Timesheet').check();
  });
  await page.reload();
  await expect(page.locator('.db-table thead')).toContainText('Timesheets');
  await addColumn(page, 'Billed', 'rollup', async (p) => {
    await p.getByLabel('Relation', { exact: true }).selectOption({ label: 'Timesheets' });
    await p.getByLabel('Property', { exact: true }).selectOption({ label: 'Cost' });
    await p.getByLabel('Calculate', { exact: true }).selectOption({ label: 'Sum' });
    await p.getByLabel('Number format').selectOption('dollar');
  });

  const row = await newRow(page, 'Acme');
  await row.getByRole('button', { name: 'Edit Timesheets' }).click();
  const dlg = page.getByRole('dialog', { name: 'Timesheets' });
  await dlg.getByLabel('Design review').check();
  await dlg.getByLabel('Copy edits').check();
  await dlg.getByRole('button', { name: 'Done' }).click();
  await expect(row.locator('.link-pill')).toHaveText(['Design review', 'Copy edits']);
  await expect(ro(row, 'Billed')).toHaveText('$760.00');

  await expect.poll(async () => {
    const d = await getDb(page, sheetId);
    const back = colId(d, 'Related to Clients');
    return d.rows.map((r: any) => (r.props[back] ?? []).length);
  }, { timeout: 10_000 }).toEqual([1, 1]);

  await page.reload();
  await expect(ro(rows(page).first(), 'Billed')).toHaveText('$760.00');

  // The other database shows the back link.
  await page.goto('/p/' + sheetId);
  await expect(page.locator('.db-table thead')).toContainText('Related to Clients');
  await expect(rows(page).first().locator('.link-pill')).toHaveText('Acme');
  await expect(rows(page).nth(1).locator('.link-pill')).toHaveText('Acme');

  // The Markdown mirror's CSV files have the computed values.
  const read = (f: string) => {
    const p = path.resolve(DATA, 'markdown', f);
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
  };
  await expect.poll(() => read('Clients.csv'), { timeout: 15_000 }).toContain('Acme,"Design review, Copy edits",$760.00');
  await expect.poll(() => read('Timesheet.csv'), { timeout: 15_000 }).toContain(
    'Design review,4,$150.00,$600.00,2026-12-20 09:30 → 2026-12-22 00:00,In progress,Ana Ruiz,ana@example.com,notes.txt,',
  );
  expect(read('Timesheet.csv')).toMatch(/Copy edits,2,\$80\.00,\$160\.00,,,Ana Ruiz,,,\d{4}-\d{2}-\d{2} \d{2}:\d{2},Acme/);
  expect(read('Timesheet.csv').split(/\r?\n/)[0]).toBe('﻿Name,Hours,Rate,Cost,Due,Status,Owner,Email,Docs,Created,Related to Clients');
});

test('a row page shows its properties and edits a status there', async ({ page }) => {
  await page.goto('/p/' + sheetId);
  await rows(page).first().getByRole('link', { name: 'Open' }).click();
  await expect(page.getByLabel('Page title')).toHaveValue('Design review');
  const props = page.getByRole('region', { name: 'Properties' });
  await expect(ro(props, 'Cost')).toHaveText('$600.00');
  await expect(props.locator('.link-pill')).toHaveText('Acme');
  await props.getByRole('button', { name: /^Status:/ }).click();
  await page.getByRole('dialog', { name: 'Status' }).getByRole('button', { name: 'Done', exact: true }).click();
  await expect(props.locator('.pill.status-done')).toHaveText('Done');
  const rowId = page.url().split('/p/')[1];
  await expect.poll(async () => {
    const d = await getDb(page, sheetId);
    return d.rows.find((r: any) => r.id === rowId).props[colId(d, 'Status')];
  }, { timeout: 10_000 }).toBe('Done');
  await page.reload();
  await expect(page.getByRole('region', { name: 'Properties' }).locator('.pill.status-done')).toHaveText('Done');
  await page.goto('/p/' + sheetId);
  await expect(rows(page).first().locator('.pill.status-done')).toHaveText('Done');
});

test('renaming a select option renames it in the rows that use it', async ({ page }) => {
  const id = await newDatabase(page, 'Chores');
  await addColumn(page, 'Priority', 'select', (p) => p.getByLabel('Options, one per line').fill('High\nLow'));
  const d0 = await getDb(page, id);
  const pri = colId(d0, 'Priority');
  // Rows made through the API so the test is about the rename, not the cell editor.
  for (const [title, v] of [['Dishes', 'High'], ['Dust', 'Low']]) {
    const r = await page.request.post('/api/pages', { data: { parentId: id, title, props: { [pri]: v } } });
    expect(r.ok()).toBeTruthy();
  }
  await page.reload();
  await expect(rows(page)).toHaveCount(2);
  await page.getByRole('button', { name: 'Edit column Priority' }).click();
  await page.getByLabel('Options, one per line').fill('Urgent\nLow');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.modal')).toHaveCount(0);
  await expect.poll(async () => rowOf(await getDb(page, id), 'Dishes').props[pri]).toBe('Urgent');
  const d = await getDb(page, id);
  expect(rowOf(d, 'Dishes').props[pri]).toBe('Urgent');
  expect(rowOf(d, 'Dust').props[pri]).toBe('Low');
  expect(d.page.schema.find((c: any) => c.id === pri).options).toEqual(['Urgent', 'Low']);
  await page.reload();
  // Select cells show the value as a tag; clicking one opens a box with the options as suggestions.
  const shown = page.locator('.db-table tbody .sel-show .pill');
  await expect(shown).toHaveCount(2);
  expect((await shown.allTextContents()).sort()).toEqual(['Low', 'Urgent']);
  await page.getByRole('button', { name: 'Priority: Low' }).click();
  const box = page.locator(`.db-table tbody input[list="opts-${pri}"]`);
  await expect(box).toBeFocused();
  await box.fill('Urgent');
  await box.press('Enter');
  await expect.poll(async () => rowOf(await getDb(page, id), 'Dust').props[pri]).toBe('Urgent');
  await expect(page.locator('.db-table tbody .sel-show .pill')).toHaveText(['Urgent', 'Urgent']);
});

test('a Person property offers the workspace’s people and links their account', async ({ page }) => {
  const id = await newDatabase(page, 'Crew');
  await addColumn(page, 'Lead', 'person');
  const people = await (await page.request.get('/api/people')).json();
  expect(people.length).toBeGreaterThan(0);
  const me = people[0];
  const r = await newRow(page, 'Fence');
  await r.getByRole('button', { name: /^Lead:/ }).click();
  const dlg = page.getByRole('dialog', { name: 'Lead' });
  // An account is listed without "(name only)"; tick it.
  const acct = dlg.locator('label', { hasText: me.name }).filter({ hasNotText: 'name only' });
  await expect(acct).toHaveCount(1);
  await acct.locator('input').check();
  // A typed name with no account stays a plain name.
  await dlg.getByLabel('Find or add a person').fill('Pat Kim');
  await dlg.getByLabel('Find or add a person').press('Enter');
  await dlg.getByRole('button', { name: 'Done' }).click();
  // Each pill is the person's initial, then their name.
  await expect(r.locator('.person-pill')).toHaveText([new RegExp(`${me.name}$`), /Pat Kim$/]);
  await expect.poll(async () => {
    const d = await getDb(page, id);
    return rowOf(d, 'Fence')?.props[colId(d, 'Lead')];
  }).toEqual([`user:${me.id}`, 'Pat Kim']);
  // Typing an account's exact name links the account too.
  const r2 = await newRow(page, 'Gate');
  await r2.getByRole('button', { name: /^Lead:/ }).click();
  const dlg2 = page.getByRole('dialog', { name: 'Lead' });
  await dlg2.getByLabel('Find or add a person').fill(me.name);
  await dlg2.getByLabel('Find or add a person').press('Enter');
  await dlg2.getByRole('button', { name: 'Done' }).click();
  await expect.poll(async () => {
    const d = await getDb(page, id);
    return rowOf(d, 'Gate')?.props[colId(d, 'Lead')];
  }).toEqual([`user:${me.id}`]);
  await page.reload();
  await expect(rows(page).first().locator('.person-pill').first()).toHaveText(new RegExp(`${me.name}$`));
});

test('"Me" filter on a Person property shows the rows you are on', async ({ page }) => {
  const people = await (await page.request.get('/api/people')).json();
  const me = people[0];
  const id = await newDatabase(page, 'Shifts');
  await addColumn(page, 'Who', 'person');
  const d0 = await getDb(page, id);
  const who = colId(d0, 'Who');
  for (const [title, v] of [['Mon', [`user:${me.id}`]], ['Tue', ['Pat Kim']], ['Wed', [`user:${me.id}`, 'Pat Kim']]] as const) {
    expect((await page.request.post('/api/pages', { data: { parentId: id, title, props: { [who]: v } } })).ok()).toBeTruthy();
  }
  await page.reload();
  await expect(rows(page)).toHaveCount(3);
  await page.getByRole('button', { name: /^Filter/ }).click();
  const panel = page.getByRole('region', { name: 'Filters' });
  await panel.getByRole('button', { name: '+ Add filter rule' }).click();
  await panel.getByLabel('Filter property').selectOption({ label: 'Who' });
  await panel.getByLabel('Filter condition').selectOption('contains');
  await panel.getByLabel('Filter person').selectOption('Me');
  await expect(rows(page)).toHaveCount(2);
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(page.locator('.fb-chips .fb-chip')).toHaveText(['Who contains Me']);
  await page.reload();
  await expect(rows(page)).toHaveCount(2);
});

test('ID, Created by, Last edited by, and a button that marks a row done', async ({ page }) => {
  const id = await newDatabase(page, 'Punch list');
  await addColumn(page, 'Done', 'checkbox');
  await addColumn(page, 'Finished', 'date');
  await addColumn(page, 'Owner', 'person');
  await newRow(page, 'Fix door');
  await newRow(page, 'Patch wall');
  await addColumn(page, 'Ref', 'unique_id', (p) => p.getByLabel('Prefix').fill('PL'));
  await addColumn(page, 'Made by', 'created_by');
  await addColumn(page, 'Changed by', 'edited_by');
  // Rows that were already there are numbered oldest first; a new row gets the next number.
  await expect(ro(rows(page).nth(0), 'Ref')).toHaveText('PL-1');
  await expect(ro(rows(page).nth(1), 'Ref')).toHaveText('PL-2');
  await newRow(page, 'Paint trim');
  await expect(ro(rows(page).nth(2), 'Ref')).toHaveText('PL-3');
  // Before accounts are turned on, everyone using the server is its owner.
  await expect(ro(rows(page).nth(2), 'Made by')).toHaveText('Owner');
  await expect(ro(rows(page).nth(2), 'Changed by')).toHaveText('Owner');

  // A button: set up what it does, then one click sets every value.
  await addColumn(page, 'Finish', 'button', async (p) => {
    await p.getByLabel('Button text').fill('Mark done');
    const first = p.getByRole('group', { name: 'Action 1' });
    await first.getByLabel('Property to set').selectOption({ label: 'Done' });
    await expect(first.getByLabel('Value for Done')).toHaveValue('true');
    await p.getByRole('button', { name: '+ Add action' }).click();
    await p.getByRole('group', { name: 'Action 2' }).getByLabel('Property to set').selectOption({ label: 'Finished' });
    await expect(p.getByRole('group', { name: 'Action 2' }).getByLabel('Value for Finished')).toHaveValue('@now');
    await p.getByRole('button', { name: '+ Add action' }).click();
    await p.getByRole('group', { name: 'Action 3' }).getByLabel('Property to set').selectOption({ label: 'Owner' });
  });
  await rows(page).nth(1).getByRole('button', { name: 'Mark done' }).click();
  await expect(rows(page).nth(1).getByRole('checkbox', { name: 'Done' })).toBeChecked();
  await expect
    .poll(async () => {
      const d = await getDb(page, id);
      const r = rowOf(d, 'Patch wall');
      return [r.props[colId(d, 'Done')], /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(r.props[colId(d, 'Finished')] ?? ''), r.props[colId(d, 'Owner')]];
    })
    .toEqual([true, true, ['user:owner']]);
  await expect(rows(page).nth(0).getByRole('checkbox', { name: 'Done' })).not.toBeChecked();
  // The ID can't be typed over, and stays after a reload.
  await page.reload();
  await expect(ro(rows(page).nth(1), 'Ref')).toHaveText('PL-2');
  await expect(rows(page).nth(1).getByRole('checkbox', { name: 'Done' })).toBeChecked();
});

test('Verification, Place, and a button that adds a row and opens a page after asking', async ({ page }) => {
  const id = await newDatabase(page, 'Team wiki');
  await addColumn(page, 'Checked', 'verification');
  await addColumn(page, 'Office', 'place');
  await newRow(page, 'Onboarding');
  const row = rows(page).nth(0);

  // Verify for a week: the cell says so, and the end date is stored.
  await row.getByRole('button', { name: 'Checked: not verified' }).click();
  const dialog = page.getByRole('dialog', { name: 'Checked' });
  await dialog.getByLabel('Verify for').selectOption({ label: '1 week' });
  await dialog.getByRole('button', { name: 'Verify', exact: true }).click();
  await expect(row.getByRole('button', { name: /^Checked: Verified/ })).toBeVisible();
  const inAWeek = new Date(Date.now() + 7 * 86400_000);
  const day = `${inAWeek.getFullYear()}-${String(inAWeek.getMonth() + 1).padStart(2, '0')}-${String(inAWeek.getDate()).padStart(2, '0')}`;
  await expect(row.getByRole('button', { name: /^Checked: Verified/ })).toContainText(`until ${day}`);
  await expect.poll(async () => { const d = await getDb(page, id); return rowOf(d, 'Onboarding').props[colId(d, 'Checked')]?.until; }).toBe(day);

  // An address, with a map link.
  await row.getByLabel('Office', { exact: true }).fill('1 Ferry Building, San Francisco');
  await row.getByLabel('Office', { exact: true }).press('Enter');
  await expect(row.getByRole('link', { name: 'Map' })).toHaveAttribute('href', 'https://www.openstreetmap.org/search?query=1%20Ferry%20Building%2C%20San%20Francisco');
  await expect.poll(async () => { const d = await getDb(page, id); return rowOf(d, 'Onboarding').props[colId(d, 'Office')]; }).toEqual({ address: '1 Ferry Building, San Francisco' });

  // Both survive a reload; then the verification can be taken off.
  await page.reload();
  await expect(rows(page).nth(0).getByRole('button', { name: /^Checked: Verified/ })).toBeVisible();
  await expect(rows(page).nth(0).getByLabel('Office', { exact: true })).toHaveValue('1 Ferry Building, San Francisco');
  await rows(page).nth(0).getByRole('button', { name: /^Checked: Verified/ }).click();
  await page.getByRole('dialog', { name: 'Checked' }).getByRole('button', { name: 'Remove verification' }).click();
  await expect(rows(page).nth(0).getByRole('button', { name: 'Checked: not verified' })).toBeVisible();
  await expect.poll(async () => { const d = await getDb(page, id); return rowOf(d, 'Onboarding').props[colId(d, 'Checked')] ?? null; }).toBeNull();

  // A button that adds a follow-up row here, then opens this row's page, after asking.
  await addColumn(page, 'Next', 'button', async (p) => {
    await p.getByLabel('Button text').fill('Plan follow-up');
    const first = p.getByRole('group', { name: 'Action 1' });
    await first.getByLabel('What to do').selectOption('add_row');
    await first.getByLabel('Title of the new row').fill('Follow-up call');
    await p.getByRole('button', { name: '+ Add action' }).click();
    const second = p.getByRole('group', { name: 'Action 2' });
    await second.getByLabel('What to do').selectOption('open');
    await expect(second.getByLabel('Link to open')).toHaveValue('');
    await p.getByLabel('Ask before running').check();
    await p.getByLabel('Question').fill('Add a follow-up call?');
  });
  // Cancel does nothing.
  await rows(page).nth(0).getByRole('button', { name: 'Plan follow-up' }).click();
  const ask = page.getByRole('alertdialog');
  await expect(ask).toContainText('Add a follow-up call?');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(rows(page)).toHaveCount(1);
  // Continue adds the row and opens the page.
  const onboarding = rowOf(await getDb(page, id), 'Onboarding').id;
  await rows(page).nth(0).getByRole('button', { name: 'Plan follow-up' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${onboarding}$`));
  await expect.poll(async () => (await getDb(page, id)).rows.map((r: any) => r.title).sort()).toEqual(['Follow-up call', 'Onboarding']);
});

test('a button that adds a row shows the new row right away', async ({ page }) => {
  await newDatabase(page, 'Visits');
  await newRow(page, 'Clinic');
  await addColumn(page, 'Again', 'button', async (p) => {
    await p.getByLabel('Button text').fill('Book again');
    const first = p.getByRole('group', { name: 'Action 1' });
    await first.getByLabel('What to do').selectOption('add_row');
    await first.getByLabel('Title of the new row').fill('Next visit');
  });
  await rows(page).nth(0).getByRole('button', { name: 'Book again' }).click();
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).nth(1).locator('input').first()).toHaveValue('Next visit');
});

test('a new number column shows thousands separators', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.side-new')).toBeVisible();
  await page.getByRole('button', { name: 'New database' }).click();
  await page.getByLabel('Page title').fill('Prices');
  await page.getByRole('button', { name: 'Add column' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Price');
  await page.getByLabel('Type').selectOption('number');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.db-table thead')).toContainText('Price');
  await page.getByRole('button', { name: 'New row' }).click();
  const row = page.locator('.db-table tbody tr').last();
  await row.locator('input').first().fill('Maple Court');
  await row.locator('input').first().press('Enter');
  await row.getByRole('button', { name: /^Price:/ }).click();
  await row.getByLabel('Price', { exact: true }).fill('18500000');
  await row.getByLabel('Price', { exact: true }).press('Enter');
  await expect(row.getByRole('button', { name: 'Price: 18,500,000' })).toHaveText('18,500,000');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Price: 18,500,000' })).toBeVisible();
});

test('date cell: opens under the cell on a wide screen, Today fills it in one click', async ({ page }) => {
  await newDatabase(page, 'Due dates');
  await addColumn(page, 'Due', 'date');
  const row = await newRow(page, 'Send the memo');
  const cell = row.getByRole('button', { name: /^Due:/ });
  await cell.click();
  const dlg = page.getByRole('dialog', { name: 'Due' });
  const c = (await cell.boundingBox())!;
  const d = (await dlg.boundingBox())!;
  // Right below the cell, not a pop-up in the middle of the screen.
  expect(d.y).toBeGreaterThanOrEqual(c.y + c.height);
  expect(d.y).toBeLessThan(c.y + c.height + 20);
  // Lined up with the cell (moved left only as far as it takes to stay on screen).
  expect(d.x).toBeLessThanOrEqual(c.x + 1);
  expect(d.x + d.width).toBeGreaterThan(c.x);
  expect(d.x + d.width).toBeLessThanOrEqual((page.viewportSize()?.width ?? 0) - 8 + 1);
  await dlg.getByRole('button', { name: 'Today' }).click();
  await expect(dlg).toBeHidden();
  const today = await page.evaluate(() => {
    const t = new Date();
    return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
  });
  await expect(cell).toHaveText(today);
  await page.reload();
  await expect(rows(page).first().getByRole('button', { name: /^Due:/ })).toHaveText(today);
  // Escape closes it without changing anything.
  await rows(page).first().getByRole('button', { name: /^Due:/ }).click();
  await page.getByRole('dialog', { name: 'Due' }).getByLabel('Date', { exact: true }).press('Escape');
  await expect(page.getByRole('dialog', { name: 'Due' })).toBeHidden();
  await expect(rows(page).first().getByRole('button', { name: /^Due:/ })).toHaveText(today);
});
