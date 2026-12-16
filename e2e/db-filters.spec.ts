import { test, expect, type Page } from '@playwright/test';

// Database toolbar: filter builder (Or with a nested And group), chips, several sorts, grouping
// with collapsed groups, hidden columns and footer calculations. All kept per view after reload.

test.describe.configure({ mode: 'serial' });

const STATUS = {
  id: 'st',
  name: 'Status',
  type: 'status',
  options: ['Not started', 'Reading', 'Done'],
  groups: { 'Not started': 'todo', Reading: 'doing', Done: 'done' },
};
const BOOKS: [string, string, number, boolean, string[]][] = [
  ['The Overstory', 'Done', 502, true, ['Fiction', 'Nature']],
  ['Thinking, Fast and Slow', 'Done', 499, true, ['Psychology']],
  ['Atomic Habits', 'Reading', 320, false, ['Self-help']],
  ['Piranesi', 'Done', 272, true, ['Fiction']],
  ['The Power Broker', 'Not started', 1336, false, ['History']],
  ['Educated', 'Reading', 334, false, ['Memoir']],
];

let dbId = '';
const titles = (page: Page) => page.locator('.db-table tbody tr td:first-child input').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
const view = async (page: Page) => (await (await page.request.get(`/api/databases/${dbId}`)).json()).page.views[0];
const filterBtn = (page: Page) => page.locator('.db-tools').getByRole('button', { name: /^Filter/ });
const group = (page: Page, name: string) => page.locator(`.tg-body[data-group="${name}"]`);

test('reading list: set up through the API', async ({ page }) => {
  const created = await (await page.request.post('/api/pages', { data: { kind: 'database', title: 'Reading list' } })).json();
  dbId = created.id;
  const d = await (await page.request.get(`/api/databases/${dbId}`)).json();
  const title = d.page.schema.find((c: any) => c.type === 'title');
  const schema = [
    { ...title, name: 'Title' },
    STATUS,
    { id: 'pg', name: 'Pages', type: 'number' },
    { id: 'fin', name: 'Finished', type: 'checkbox' },
    { id: 'tags', name: 'Tags', type: 'multi_select', options: ['Fiction', 'Nature', 'Psychology', 'Self-help', 'History', 'Memoir'] },
  ];
  expect((await page.request.put(`/api/databases/${dbId}/schema`, { data: { schema } })).ok()).toBe(true);
  for (const [t, st, pg, fin, tags] of BOOKS) {
    const r = await page.request.post('/api/pages', { data: { parentId: dbId, title: t, props: { st, pg, fin, tags } } });
    expect(r.ok()).toBe(true);
  }
  await page.goto(`/p/${dbId}`);
  await expect(page.locator('.db-table tbody tr')).toHaveCount(6);
});

test('filter: Status in group In progress OR (Pages > 300 AND Finished); kept after reload, shown as chips', async ({ page }) => {
  await page.goto(`/p/${dbId}`);
  await expect(page.locator('.db-table tbody tr')).toHaveCount(6);
  await filterBtn(page).click();
  const panel = page.getByRole('region', { name: 'Filters' });
  await expect(panel).toContainText('No filters');

  await panel.getByRole('button', { name: '+ Add filter rule' }).click();
  await panel.getByLabel('Filter property').nth(0).selectOption({ label: 'Status' });
  await panel.getByLabel('Filter condition').nth(0).selectOption('group_is');
  await panel.getByLabel('Filter value').nth(0).selectOption({ label: 'In progress' });
  await expect(page.locator('.db-table tbody tr')).toHaveCount(2);

  await panel.getByRole('button', { name: '+ Add filter group' }).click();
  const nested = panel.locator('.fb-group.nested');
  await nested.getByLabel('Filter property').selectOption({ label: 'Pages' });
  await nested.getByLabel('Filter condition').selectOption('gt');
  await nested.getByLabel('Filter value').fill('300');
  await nested.getByRole('button', { name: '+ Add filter rule' }).click();
  await nested.getByLabel('Filter property').nth(1).selectOption({ label: 'Finished' });
  await expect(nested.getByLabel('Filter condition').nth(1)).toHaveValue('checked');
  // Still And at the top: nothing is both in progress and finished over 300 pages.
  await expect(page.locator('.db-table tbody tr')).toHaveCount(0);
  await panel.getByLabel('And or or', { exact: true }).selectOption('or');

  const want = ['Atomic Habits', 'Educated', 'The Overstory', 'Thinking, Fast and Slow'];
  await expect.poll(async () => (await titles(page)).sort()).toEqual(want);
  await expect(page.locator('.db-tools')).toContainText('4 of 6 rows');
  await expect(filterBtn(page)).toHaveText('Filter3');

  await panel.getByRole('button', { name: 'Close' }).click();
  const chips = page.locator('.fb-chips .fb-chip');
  await expect(chips).toHaveText(['Status is in group In progress', '(Pages > 300 and Finished is checked)']);
  await expect(page.locator('.fb-chips .fb-mode')).toHaveText(['or']);

  await expect.poll(async () => (await view(page)).where).toEqual({
    mode: 'or',
    rules: [
      { col: 'st', op: 'group_is', value: 'doing' },
      { mode: 'and', rules: [{ col: 'pg', op: 'gt', value: 300 }, { col: 'fin', op: 'checked' }] },
    ],
  });
  await page.reload();
  await expect(page.locator('.db-table tbody tr')).toHaveCount(4);
  expect((await titles(page)).sort()).toEqual(want);
  await expect(chips).toHaveText(['Status is in group In progress', '(Pages > 300 and Finished is checked)']);
  // Clicking a chip opens the builder with the saved rules.
  await chips.first().click();
  await expect(page.getByRole('region', { name: 'Filters' }).getByLabel('Filter value').nth(1)).toHaveValue('300');
});

test('several sorts: add, change, move up; order is exact and kept after reload', async ({ page }) => {
  await page.goto(`/p/${dbId}`);
  await expect(page.locator('.db-table tbody tr')).toHaveCount(4);
  await page.locator('.db-tools').getByRole('button', { name: /^Sort/ }).click();
  const panel = page.getByRole('region', { name: 'Sorts' });
  await panel.getByRole('button', { name: '+ Add sort' }).click();
  await panel.getByLabel('Sort 1 property').selectOption({ label: 'Pages' });
  await panel.getByLabel('Sort 1 direction').selectOption({ label: 'Descending' });
  await expect.poll(() => titles(page)).toEqual(['The Overstory', 'Thinking, Fast and Slow', 'Educated', 'Atomic Habits']);
  await panel.getByRole('button', { name: '+ Add sort' }).click();
  await panel.getByLabel('Sort 2 property').selectOption({ label: 'Status' });
  await expect(panel.getByLabel('Sort 2 direction')).toHaveValue('1');
  await panel.getByRole('button', { name: 'Move sort 2 up' }).click();
  await expect(panel.getByLabel('Sort 1 property')).toHaveValue('st');
  // Status in option order (Not started, Reading, Done), then most pages first.
  await expect.poll(() => titles(page)).toEqual(['Educated', 'Atomic Habits', 'The Overstory', 'Thinking, Fast and Slow']);
  await expect.poll(async () => (await view(page)).sorts).toEqual([{ col: 'st', dir: 1 }, { col: 'pg', dir: -1 }]);
  await page.reload();
  await expect(page.locator('.db-table tbody tr')).toHaveCount(4);
  expect(await titles(page)).toEqual(['Educated', 'Atomic Habits', 'The Overstory', 'Thinking, Fast and Slow']);
  await expect(page.locator('.db-table thead')).toContainText('Status ↑1');
  await expect(page.locator('.db-table thead')).toContainText('Pages ↓2');

  // Remove the filters again from the builder.
  await filterBtn(page).click();
  const f = page.getByRole('region', { name: 'Filters' });
  await f.getByRole('button', { name: 'Remove group' }).click();
  await f.getByRole('button', { name: 'Remove filter rule' }).click();
  await expect(page.locator('.db-table tbody tr')).toHaveCount(6);
  await expect.poll(async () => (await view(page)).where ?? null).toBeNull();
  await f.getByRole('button', { name: 'Close' }).click();
  await expect(page.locator('.fb-chips')).toHaveCount(0);
});

test('group by status with counts; collapse one, kept after reload; footer and per-group calculations', async ({ page }) => {
  await page.goto(`/p/${dbId}`);
  await expect(page.locator('.db-table tbody tr')).toHaveCount(6);
  await page.getByLabel('Group by').selectOption({ label: 'Status' });
  await expect(page.locator('.tg-head')).toHaveText(['▾Not started1', '▾Reading2', '▾Done3']);
  await expect(group(page, 'Reading').locator('td:first-child input')).toHaveCount(2);
  expect(await group(page, 'Done').locator('td:first-child input').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value)))
    .toEqual(['The Overstory', 'Thinking, Fast and Slow', 'Piranesi']);

  const doneToggle = group(page, 'Done').locator('.tg-toggle');
  await doneToggle.click();
  await expect(doneToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(group(page, 'Done').locator('td:first-child input')).toHaveCount(0);

  // Footer calculations over all shown rows.
  await page.getByLabel('Calculate Pages').selectOption({ label: 'Sum' });
  await page.getByLabel('Calculate Finished').selectOption({ label: 'Percent checked' });
  const foot = (name: string) => page.locator('tfoot td', { has: page.getByLabel(`Calculate ${name}`) }).locator('.tf-val');
  await expect(foot('Pages')).toHaveText('Sum 3263');
  await expect(foot('Finished')).toHaveText('Percent checked 50%');
  // Per group: Reading = 320 + 334, nobody finished.
  await expect(group(page, 'Reading').locator('.tg-calc')).toContainText('Sum 654');
  await expect(group(page, 'Reading').locator('.tg-calc')).toContainText('Percent checked 0%');
  await expect(group(page, 'Not started').locator('.tg-calc')).toContainText('Sum 1336');
  await expect(group(page, 'Done').locator('.tg-calc')).toHaveCount(0); // collapsed

  await expect.poll(async () => {
    const v = await view(page);
    return { groupBy: v.groupBy, collapsed: v.collapsed, calcs: v.calcs };
  }).toEqual({ groupBy: 'st', collapsed: ['Done'], calcs: { pg: 'sum', fin: 'percent_checked' } });
  await page.reload();
  await expect(page.locator('.tg-head')).toHaveText(['▾Not started1', '▾Reading2', '▸Done3']);
  await expect(group(page, 'Done').locator('td:first-child input')).toHaveCount(0);
  await expect(foot('Pages')).toHaveText('Sum 3263');
  await expect(foot('Finished')).toHaveText('Percent checked 50%');

  // "+ New" in a group makes a row with that group's value.
  await page.getByRole('button', { name: 'New row in Reading', exact: true }).click();
  await expect(group(page, 'Reading').locator('.tg-count')).toHaveText('3');
  await expect.poll(async () => (await (await page.request.get(`/api/databases/${dbId}`)).json()).rows.filter((r: any) => r.props.st === 'Reading').length).toBe(3);
  await expect(foot('Pages')).toHaveText('Sum 3263');

  // Choosing None in the footer removes the calculation.
  await page.getByLabel('Calculate Finished').selectOption({ label: 'None' });
  await expect(foot('Finished')).toHaveText('Calculate');
  await expect.poll(async () => (await view(page)).calcs).toEqual({ pg: 'sum' });

  // Back to no grouping: one plain list again.
  await page.getByLabel('Group by').selectOption({ label: 'None' });
  await expect(page.locator('.tg-head')).toHaveCount(0);
  await expect(page.locator('.db-table tbody tr')).toHaveCount(7);
});

test('properties: hide a column (title cannot be hidden), kept after reload', async ({ page }) => {
  await page.goto(`/p/${dbId}`);
  await expect(page.locator('.db-table thead')).toContainText('Tags');
  await page.locator('.db-tools').getByRole('button', { name: 'Properties' }).click();
  const panel = page.getByRole('region', { name: 'Properties' });
  await expect(panel.getByLabel('Title')).toBeDisabled();
  await expect(panel.getByLabel('Title')).toBeChecked();
  await panel.getByLabel('Tags').uncheck();
  await expect(page.locator('.db-table thead')).not.toContainText('Tags');
  await expect(page.locator('.db-table thead th')).toHaveCount(4);
  await expect.poll(async () => (await view(page)).hidden).toEqual(['tags']);
  await page.reload();
  await expect(page.locator('.db-table tbody tr').first()).toBeVisible();
  await expect(page.locator('.db-table thead th')).toHaveCount(4);
  await expect(page.locator('.db-table thead')).not.toContainText('Tags');
  await page.locator('.db-tools').getByRole('button', { name: 'Properties' }).click();
  await page.getByRole('region', { name: 'Properties' }).getByRole('button', { name: 'Show all' }).click();
  await expect(page.locator('.db-table thead th')).toHaveCount(5);
  await page.getByRole('region', { name: 'Properties' }).getByLabel('Tags').uncheck();
  await expect(page.locator('.db-table thead th')).toHaveCount(4);
});

test('phone 390px: toolbar, panels and grouped table cause no sideways page scroll', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto(`/p/${dbId}`);
  await expect(page.locator('.db-table tbody tr').first()).toBeVisible();
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(await overflow()).toBeLessThanOrEqual(0);
  await page.getByLabel('Group by').selectOption({ label: 'Status' });
  await expect(page.locator('.tg-head')).toHaveCount(3);
  expect(await overflow()).toBeLessThanOrEqual(0);
  await filterBtn(page).click();
  const panel = page.getByRole('region', { name: 'Filters' });
  await panel.getByRole('button', { name: '+ Add filter rule' }).click();
  await panel.getByRole('button', { name: '+ Add filter group' }).click();
  await panel.getByLabel('Filter property').nth(1).selectOption({ label: 'Pages' });
  await expect(panel.getByLabel('Filter value').nth(1)).toBeVisible();
  expect(await overflow()).toBeLessThanOrEqual(0);
  await page.locator('.db-tools').getByRole('button', { name: /^Sort/ }).click();
  await expect(page.getByRole('region', { name: 'Sorts' })).toBeVisible();
  expect(await overflow()).toBeLessThanOrEqual(0);
  await page.locator('.db-tools').getByRole('button', { name: 'Properties' }).click();
  await expect(page.getByRole('region', { name: 'Properties' })).toBeVisible();
  expect(await overflow()).toBeLessThanOrEqual(0);
  await ctx.close();
});
