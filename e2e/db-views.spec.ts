import { test, expect, type Locator, type Page } from '@playwright/test';
import { offlineCopy } from './offline-copy';

// List, Gallery, Timeline and Chart views of a database: what they show, what you can do in them,
// and that their settings survive a reload. Databases are created in the app; their columns and
// rows go in through the same API the app uses, so each test starts from realistic data quickly.

test.describe.configure({ mode: 'serial' });

const pad = (n: number) => String(n).padStart(2, '0');
/** Local date n days from today, as stored ("YYYY-MM-DD"). */
const day = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

type Seed = { title: string; props?: Record<string, unknown>; cover?: string };
const created: Record<string, string> = {};

async function seedDatabase(page: Page, title: string, cols: object[], rows: Seed[]) {
  await page.goto('/');
  await expect(page.locator('.side-new')).toBeVisible();
  await page.getByRole('button', { name: 'New database' }).click();
  await page.getByLabel('Page title').fill(title);
  await page.getByLabel('Page title').press('Tab');
  await expect(page.locator('.tree')).toContainText(title);
  const id = page.url().split('/p/')[1];
  const res = await page.request.put(`/api/databases/${id}/schema`, { data: { schema: [{ id: 'title', name: 'Name', type: 'title' }, ...cols] } });
  expect(res.ok()).toBeTruthy();
  for (const r of rows) {
    const p = await (await page.request.post('/api/pages', { data: { parentId: id, title: r.title, props: r.props ?? {} } })).json();
    if (r.cover) expect((await page.request.patch(`/api/pages/${p.id}`, { data: { cover: r.cover } })).ok()).toBeTruthy();
  }
  await page.reload();
  await expect(page.locator('.db')).toBeVisible();
  created[title] = id;
  return id;
}
const rowsOf = async (page: Page, id: string) => (await (await page.request.get(`/api/databases/${id}`)).json()).rows as { title: string; props: Record<string, any> }[];
const valueOf = async (page: Page, id: string, title: string, col: string) => (await rowsOf(page, id)).find((r) => r.title === title)?.props[col];

async function addView(page: Page, label: 'List' | 'Gallery' | 'Timeline' | 'Chart' | 'Map') {
  await page.getByRole('button', { name: '+ Add view' }).click();
  await page.getByRole('menuitem', { name: label, exact: true }).click();
  await expect(page.getByRole('tab', { name: label, exact: true })).toHaveAttribute('aria-selected', 'true');
}
async function settings(page: Page, fill: (m: Locator) => Promise<unknown>) {
  await page.getByRole('button', { name: 'View settings' }).click();
  await fill(page.locator('.modal'));
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('.modal')).toHaveCount(0);
}
/** Drag with the mouse, in small steps like a person, from a point to dx pixels to the right. */
async function dragBy(page: Page, x: number, y: number, dx: number) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y, { steps: 6 });
  await page.mouse.move(x + dx, y, { steps: 6 });
  await page.mouse.up();
}

test('list: rows grouped by status, add a row inside a group, opens a row, survives a reload', async ({ page }) => {
  const id = await seedDatabase(page, 'Reading list', [
    { id: 'status', name: 'Status', type: 'select', options: ['Want to read', 'Reading', 'Finished'] },
    { id: 'author', name: 'Author', type: 'text' },
    { id: 'pages', name: 'Pages', type: 'number' },
  ], [
    { title: 'Dune', props: { status: 'Reading', author: 'Frank Herbert', pages: 412 } },
    { title: 'Piranesi', props: { status: 'Finished', author: 'Susanna Clarke', pages: 272 } },
    { title: 'The Overstory', props: { status: 'Want to read', author: 'Richard Powers', pages: 502 } },
    { title: 'Middlemarch', props: { status: 'Finished', author: 'George Eliot', pages: 880 } },
  ]);
  await addView(page, 'List');
  // with no grouping it is one plain list
  await expect(page.locator('.list-row')).toHaveCount(4);
  await settings(page, (m) => m.getByLabel('Group by').selectOption('status'));
  await expect(page.locator('.list-group-head .pill')).toHaveText(['Want to read', 'Reading', 'Finished']);
  const group = (name: string) => page.locator('.list-group', { has: page.locator('.list-group-head .pill', { hasText: new RegExp(`^${name}$`) }) });
  await expect(group('Reading')).toContainText('Dune');
  await expect(group('Reading')).toContainText('Frank Herbert');
  await expect(group('Reading')).toContainText('412');
  await expect(group('Finished').locator('.list-row')).toHaveCount(2);

  await page.getByRole('button', { name: 'New row in Reading' }).click();
  await expect(group('Reading').locator('.list-row')).toHaveCount(2);
  await expect.poll(async () => (await rowsOf(page, id)).filter((r) => r.props.status === 'Reading').length).toBe(2);

  await page.reload();
  await expect(page.getByRole('tab', { name: 'List', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.list-group-head .pill')).toHaveText(['Want to read', 'Reading', 'Finished']);
  await expect(group('Reading').locator('.list-row')).toHaveCount(2);
  await page.getByRole('button', { name: 'View settings' }).click();
  await expect(page.getByLabel('Group by')).toHaveValue('status');
  await page.getByRole('button', { name: 'Cancel' }).click();

  await page.locator('.list-title', { hasText: 'Piranesi' }).click();
  await expect(page.getByLabel('Page title')).toHaveValue('Piranesi');
});

test('gallery: cards show the cover colour and properties; preview can be turned off; survives a reload', async ({ page }) => {
  const id = await seedDatabase(page, 'Recipes', [
    { id: 'cuisine', name: 'Cuisine', type: 'select', options: ['Middle Eastern', 'Thai', 'Italian'] },
    { id: 'minutes', name: 'Minutes', type: 'number' },
  ], [
    { title: 'Shakshuka', props: { cuisine: 'Middle Eastern', minutes: 25 }, cover: 'color:coral' },
    { title: 'Pad thai', props: { cuisine: 'Thai', minutes: 30 }, cover: 'color:teal' },
    { title: 'Ribollita', props: { cuisine: 'Italian', minutes: 90 } },
  ]);
  await addView(page, 'Gallery');
  await settings(page, (m) => m.getByLabel('Card preview').selectOption('cover'));
  const card = (name: string) => page.getByRole('article', { name, exact: true });
  await expect(card('Shakshuka').locator('.gal-img')).toHaveCSS('background-color', 'rgb(255, 120, 73)');
  await expect(card('Pad thai').locator('.gal-img')).toHaveCSS('background-color', 'rgb(0, 103, 120)');
  await expect(card('Shakshuka')).toContainText('Middle Eastern');
  await expect(card('Shakshuka')).toContainText('25');
  await expect(card('Ribollita').locator('.gal-img')).toHaveCount(1); // same height as the others, just empty

  await page.getByRole('button', { name: '+ New', exact: true }).click();
  await expect(page.locator('.gal-card')).toHaveCount(4);
  await expect.poll(async () => (await rowsOf(page, id)).length).toBe(4);

  await settings(page, (m) => m.getByLabel('Card preview').selectOption('none'));
  await expect(page.locator('.gal-img')).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('tab', { name: 'Gallery', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.gal-card')).toHaveCount(4);
  await expect(page.locator('.gal-img')).toHaveCount(0);
  await page.getByRole('button', { name: 'View settings' }).click();
  await expect(page.getByLabel('Card preview')).toHaveValue('none');
  await page.getByRole('button', { name: 'Cancel' }).click();

  await card('Pad thai').getByRole('link', { name: 'Pad thai' }).click();
  await expect(page.getByLabel('Page title')).toHaveValue('Pad thai');
});

test('timeline: drag a bar and its end, set dates in the dialog, place an undated row, zoom; all kept after reload', async ({ page }) => {
  const id = await seedDatabase(page, 'Launch plan', [
    { id: 'when', name: 'When', type: 'date' },
    { id: 'due', name: 'Due', type: 'date' },
    { id: 'owner', name: 'Owner', type: 'text' },
  ], [
    { title: 'Write brief', props: { when: `${day(2)}/${day(5)}`, owner: 'Sam' } },
    { title: 'Ship v1', props: { when: day(1), due: day(4), owner: 'Ana' } },
    { title: 'Book venue', props: { owner: 'Lee' } },
  ]);
  await addView(page, 'Timeline');
  await settings(page, async (m) => {
    await m.getByLabel('Start date').selectOption('when');
    await m.getByLabel('Zoom').selectOption('day');
  });
  await expect(page.getByRole('group', { name: 'Zoom' }).getByRole('button', { name: 'Day' })).toHaveAttribute('aria-pressed', 'true');
  const dayW = Number(await page.locator('.tl-track[data-day-width]').getAttribute('data-day-width'));
  expect(dayW).toBe(40);
  const bar = (name: string) => page.locator('.tl-bar', { hasText: name });
  await expect(bar('Write brief')).toHaveCount(1);
  await expect(page.getByLabel('No date')).toContainText('Book venue');
  // 4 days long, Today marker drawn
  expect((await bar('Write brief').boundingBox())!.width).toBeCloseTo(4 * dayW, 0);
  await expect(page.locator('.tl-today').first()).toBeAttached();

  // drag the bar 3 days later: it keeps its length
  let b = (await bar('Write brief').boundingBox())!;
  await dragBy(page, b.x + 20, b.y + b.height / 2, 3 * dayW);
  await expect.poll(() => valueOf(page, id, 'Write brief', 'when')).toBe(`${day(5)}/${day(8)}`);
  // drag its right edge 2 days further
  b = (await bar('Write brief').locator('[data-handle="end"]').boundingBox())!;
  await dragBy(page, b.x + b.width / 2, b.y + b.height / 2, 2 * dayW);
  await expect.poll(() => valueOf(page, id, 'Write brief', 'when')).toBe(`${day(5)}/${day(10)}`);
  expect((await bar('Write brief').boundingBox())!.width).toBeCloseTo(6 * dayW, 0);

  // a click without dragging opens the dates dialog (the phone way)
  await bar('Ship v1').click();
  const dlg = page.getByRole('dialog', { name: 'Dates for Ship v1' });
  await expect(dlg.getByLabel('Start')).toHaveValue(day(1));
  await dlg.getByLabel('End').fill(day(3));
  await dlg.getByRole('button', { name: 'Save' }).click();
  await expect(dlg).toHaveCount(0);
  await expect.poll(() => valueOf(page, id, 'Ship v1', 'when')).toBe(`${day(1)}/${day(3)}`);

  // an undated row gets today's date
  await page.getByRole('button', { name: 'Set Book venue to today' }).click();
  await expect(bar('Book venue')).toHaveCount(1);
  await expect(page.getByLabel('No date')).toHaveCount(0);
  await expect.poll(() => valueOf(page, id, 'Book venue', 'when')).toBe(day(0));

  // with an end date column, dragging the end writes there and leaves the start alone
  await settings(page, (m) => m.getByLabel('End date').selectOption('due'));
  expect((await bar('Ship v1').boundingBox())!.width).toBeCloseTo(4 * dayW, 0); // day 1 to Due (day 4)
  b = (await bar('Ship v1').locator('[data-handle="end"]').boundingBox())!;
  await dragBy(page, b.x + b.width / 2, b.y + b.height / 2, dayW);
  await expect.poll(() => valueOf(page, id, 'Ship v1', 'due')).toBe(day(5));
  expect(await valueOf(page, id, 'Ship v1', 'when')).toBe(`${day(1)}/${day(3)}`);

  // zoom out; Today still works
  await page.getByRole('group', { name: 'Zoom' }).getByRole('button', { name: 'Week' }).click();
  await expect(page.locator('.tl-track[data-day-width]')).toHaveAttribute('data-day-width', '16');
  await page.getByRole('button', { name: 'Today', exact: true }).click();
  await page.waitForTimeout(800);

  await page.reload();
  await expect(page.getByRole('tab', { name: 'Timeline', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('group', { name: 'Zoom' }).getByRole('button', { name: 'Week' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.tl-bar')).toHaveCount(3);
  await page.getByRole('button', { name: 'View settings' }).click();
  await expect(page.getByLabel('Start date')).toHaveValue('when');
  await expect(page.getByLabel('End date')).toHaveValue('due');
  await page.getByRole('button', { name: 'Cancel' }).click();

  // the Table view shows the moved dates
  await page.getByRole('tab', { name: 'Table', exact: true }).click();
  await expect
    .poll(() => page.locator('.db-table').evaluate((el) => [...el.querySelectorAll('input')].map((i) => (i as HTMLInputElement).value).join('|') + '|' + el.textContent))
    .toContain(day(10));
  const t = await page.locator('.db-table').evaluate((el) => [...el.querySelectorAll('input')].map((i) => (i as HTMLInputElement).value).join('|') + '|' + el.textContent);
  expect(t).toContain(day(5));
});

test('chart: sum of a number column by region, numbers in the accessible table, switch to donut, kept after reload', async ({ page }) => {
  await seedDatabase(page, 'Deals by region', [
    { id: 'region', name: 'Region', type: 'select', options: ['North', 'South', 'West'] },
    { id: 'amount', name: 'Amount', type: 'number' },
  ], [
    { title: 'Acme renewal', props: { region: 'North', amount: 1200 } },
    { title: 'Bolt pilot', props: { region: 'South', amount: 800 } },
    { title: 'Crux add-on', props: { region: 'North', amount: 300 } },
    { title: 'Dyno expansion', props: { region: 'West', amount: 500 } },
  ]);
  await addView(page, 'Chart');
  await settings(page, async (m) => {
    await m.getByLabel('Chart type').selectOption('bar');
    await m.getByLabel('X axis').selectOption('region');
    await m.getByLabel('Y axis').selectOption('sum');
    await m.getByLabel('Number column').selectOption('amount');
  });
  const table = page.locator('.chart table');
  const cells = () => table.locator('tbody tr').evaluateAll((trs) => trs.map((tr) => [...tr.children].map((c) => c.textContent)));
  await expect.poll(cells).toEqual([['North', '1500'], ['South', '800'], ['West', '500']]);
  await expect(table.locator('caption')).toHaveText('Sum of Amount by Region');
  await expect(page.locator('.chart svg rect.bar')).toHaveCount(3);
  await expect(page.locator('.chart svg rect.bar title').first()).toHaveText('North: 1500');

  await page.getByRole('group', { name: 'Chart type' }).getByRole('button', { name: 'Donut' }).click();
  await expect(page.getByRole('group', { name: 'Chart type' }).getByRole('button', { name: 'Donut' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.chart svg path.slice')).toHaveCount(3);
  await expect(page.locator('.chart svg path.slice title').first()).toHaveText('North: 1500 (54%)');
  await page.waitForTimeout(500);

  await page.reload();
  await expect(page.getByRole('tab', { name: 'Chart', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.chart svg path.slice')).toHaveCount(3);
  await expect.poll(cells).toEqual([['North', '1500'], ['South', '800'], ['West', '500']]);
  await page.getByRole('button', { name: 'View settings' }).click();
  const modal = page.locator('.modal');
  await expect(modal.getByLabel('Chart type')).toHaveValue('donut');
  await expect(modal.getByLabel('Y axis')).toHaveValue('sum');
  await expect(modal.getByLabel('Number column')).toHaveValue('amount');
  // average, as horizontal bars
  await modal.getByLabel('Chart type').selectOption('hbar');
  await modal.getByLabel('Y axis').selectOption('average');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(cells).toEqual([['North', '750'], ['South', '800'], ['West', '500']]);
  await expect(page.locator('.chart svg rect.bar')).toHaveCount(3);
  await expect(page.locator('.chart table caption')).toHaveText('Average of Amount by Region');
});

test('phone: each new view fits a 390px screen without sideways page scrolling', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  const views: [string, string, string][] = [
    ['Reading list', 'List', '.list-view'],
    ['Recipes', 'Gallery', '.gallery'],
    ['Launch plan', 'Timeline', '.tl'],
    ['Deals by region', 'Chart', '.chart'],
  ];
  for (const [db, tab, sel] of views) {
    expect(created[db], `database ${db} from an earlier test`).toBeTruthy();
    await page.goto(`/p/${created[db]}`);
    await page.getByRole('tab', { name: tab, exact: true }).click();
    await expect(page.locator(sel)).toBeVisible();
    await page.waitForTimeout(200);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `${tab} view`).toBeLessThanOrEqual(0);
    if (tab === 'Timeline') {
      // tapping a bar opens the dates dialog
      const bar = page.locator('.tl-bar', { hasText: 'Book venue' });
      await bar.scrollIntoViewIfNeeded();
      await bar.tap();
      await expect(page.getByRole('dialog', { name: 'Dates for Book venue' })).toBeVisible();
      await page.getByRole('button', { name: 'Cancel' }).click();
    }
  }
  await ctx.close();
});

test('phone: a board card moves to another column with its "Move to" picker', async ({ page: desk, browser }) => {
  const id = await seedDatabase(desk, 'Errands', [{ id: 'stage', name: 'Stage', type: 'select', options: ['To do', 'Doing', 'Done'] }], [
    { title: 'Post office', props: { stage: 'To do' } },
    { title: 'Groceries', props: { stage: 'Doing' } },
  ]);
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto(`/p/${id}`);
  await expect(page.locator('.db')).toBeVisible();
  await page.getByRole('button', { name: '+ Add view' }).click();
  await page.getByRole('menuitem', { name: 'Board', exact: true }).click();
  const lane = (name: string) => page.locator('.board section.lane', { has: page.locator('header', { hasText: name }) });
  await expect(lane('To do')).toContainText('Post office');
  // Drag and drop doesn't work with a finger, so each card has a picker instead.
  const picker = page.getByLabel('Move Post office to');
  await expect(picker).toBeVisible();
  await picker.selectOption({ label: 'Done' });
  await expect(lane('Done')).toContainText('Post office');
  await expect(lane('To do')).not.toContainText('Post office');
  await expect.poll(() => valueOf(page, id, 'Post office', 'stage')).toBe('Done');
  await page.reload();
  await expect(lane('Done')).toContainText('Post office');
  await ctx.close();
});

test('a big database draws 100 rows at a time; totals still count every row; a new row always shows', async ({ page }) => {
  const rows: Seed[] = Array.from({ length: 230 }, (_, i) => ({ title: `Part ${String(i).padStart(3, '0')}`, props: { qty: 1 } }));
  await seedDatabase(page, 'Parts', [{ id: 'qty', name: 'Qty', type: 'number' }], rows);
  const body = page.locator('.db-table tbody tr:not(.tg-more)');
  await expect(body).toHaveCount(100);
  await page.getByRole('combobox', { name: 'Calculate Qty' }).selectOption('sum');
  await expect(page.locator('.tf-cell.set')).toContainText('230');
  await page.getByRole('button', { name: 'Load 100 more' }).click();
  await expect(body).toHaveCount(200);
  await page.getByRole('button', { name: 'Load 30 more' }).click();
  await expect(body).toHaveCount(230);
  await expect(page.getByRole('button', { name: /^Load \d+ more/ })).toHaveCount(0);
  // After a reload only the first 100 show again; a row added now still appears at once.
  await page.reload();
  await expect(body).toHaveCount(100);
  await page.getByRole('button', { name: 'New row' }).click();
  await expect(body).toHaveCount(101);
  await expect(page.getByRole('button', { name: 'Load 100 more' })).toContainText('101 of 231');
  // Other views page their rows the same way.
  await addView(page, 'List');
  await expect(page.locator('.list-row')).toHaveCount(101);
  await page.getByRole('button', { name: 'Load 100 more' }).click();
  await expect(page.locator('.list-row')).toHaveCount(201);
});

// GitHub's slow machine, 2026-12-29: "+ Add view" could be pressed before the database had arrived. The new
// view had no date column, and saving it replaced every view the database already had.
test('adding a view while the database is still loading keeps the views it already has', async ({ page }) => {
  const id = await seedDatabase(page, 'Slow start', [{ id: 'on', name: 'On', type: 'date' }], [{ title: 'Inspection', props: { on: day(0) } }]);
  await addView(page, 'List');
  const views = async () => ((await (await page.request.get(`/api/databases/${id}`)).json()).page.views as { name: string }[]).map((v) => v.name);
  await expect.poll(views).toEqual(['Table', 'List']);
  await page.route(`**/api/databases/${id}`, async (r) => {
    await new Promise((ok) => setTimeout(ok, 1500));
    await r.continue();
  });
  await page.reload();
  await expect(page.locator('.db')).toContainText('Loading');
  await page.getByRole('button', { name: '+ Add view' }).click();
  await page.getByRole('menuitem', { name: 'Calendar', exact: true }).click();
  await expect(page.locator('.cal-item', { hasText: 'Inspection' })).toBeVisible();
  await expect.poll(views).toEqual(['Table', 'List', 'Calendar']);
});

test('phone: tap a calendar entry to move it to another day, or open it', async ({ page: desk, browser }) => {
  const id = await seedDatabase(desk, 'Visits', [{ id: 'on', name: 'On', type: 'date' }], [{ title: 'Dentist', props: { on: `${day(0)}T09:30` } }]);
  await desk.getByRole('button', { name: '+ Add view' }).click();
  await desk.getByRole('menuitem', { name: 'Calendar', exact: true }).click();
  await expect(desk.locator('.cal-item', { hasText: 'Dentist' })).toBeVisible();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto(`/p/${id}`);
  await page.getByRole('tab', { name: 'Calendar', exact: true }).click();
  await page.locator('.cal-item', { hasText: 'Dentist' }).tap();
  const dlg = page.getByRole('dialog', { name: 'Move Dentist' });
  await expect(dlg).toBeVisible();
  await dlg.locator('input[type=date]').fill(day(2));
  await dlg.getByRole('button', { name: 'Move' }).click();
  await expect(page.locator(`.cal-day[data-day="${day(2)}"]`)).toContainText('Dentist');
  // The time of day is kept.
  await expect.poll(() => valueOf(page, id, 'Dentist', 'on')).toBe(`${day(2)}T09:30`);
  await page.locator('.cal-item', { hasText: 'Dentist' }).tap();
  await page.getByRole('dialog', { name: 'Move Dentist' }).getByRole('link', { name: 'Open page' }).tap();
  await expect(page.getByLabel('Page title')).toHaveValue('Dentist');
  await ctx.close();
});

test('offline: a database opens from this device’s copy, and changed values are sent when the connection is back', async ({ page, context }) => {
  const id = await seedDatabase(page, 'Site visits', [{ id: 'done', name: 'Done', type: 'checkbox' }, { id: 'note', name: 'Note', type: 'text' }], [{ title: 'Elm St', props: { note: 'roof' } }, { title: 'Oak Ave' }]);
  // Opening it keeps a copy on this device.
  const kept = async () => (await offlineCopy(page, 'meta', 'db:' + id))?.value?.rows?.length ?? 0;
  await expect.poll(kept, { timeout: 20_000 }).toBe(2);
  // Someone else changes the note while this device is still online: it must survive this device's offline edit.
  const rows = await (await page.request.get(`/api/databases/${id}`)).json();
  const elm = rows.rows.find((r: { title: string }) => r.title === 'Elm St');
  await page.goto('/');
  await expect(page.locator('.side-new')).toBeVisible();
  await context.setOffline(true);
  await page.locator('ul.tree[role=tree] a', { hasText: 'Site visits' }).click();
  await expect(page.locator('.db-offline')).toContainText('copy saved on this device');
  await expect(page.locator('.db tbody tr')).toHaveCount(2);
  await page.locator('.db tbody tr').first().getByRole('checkbox', { name: 'Done' }).check();
  await expect.poll(() => page.evaluate((k) => localStorage.getItem(k), `oyn:rowq:${elm.id}`)).toContain('"done":true');
  expect(await page.request.patch(`/api/pages/${elm.id}`, { data: { props: { note: 'roof and gutters' } } }).then((r) => r.ok())).toBeTruthy();
  await context.setOffline(false);
  await expect.poll(() => valueOf(page, id, 'Elm St', 'done'), { timeout: 15_000 }).toBe(true);
  expect(await valueOf(page, id, 'Elm St', 'note')).toBe('roof and gutters');
  await expect.poll(() => page.evaluate((k) => localStorage.getItem(k), `oyn:rowq:${elm.id}`)).toBeNull();
  // The database's own notice goes once the server answers (the page's notice stays until dismissed, as for any page).
  await expect(page.locator('.db-offline')).toHaveCount(0);
});

test('offline: a row added with no connection is made on the server once the connection is back', async ({ page, context }) => {
  const id = await seedDatabase(page, 'Field log', [{ id: 'unit', name: 'Unit', type: 'text' }], [{ title: 'Roof check', props: { unit: '1' } }]);
  const kept = async () => (await offlineCopy(page, 'meta', 'db:' + id))?.value?.rows?.length ?? 0;
  await expect.poll(kept, { timeout: 20_000 }).toBe(1);
  await page.goto('/');
  await expect(page.locator('.side-new')).toBeVisible();
  await context.setOffline(true);
  await page.locator('ul.tree[role=tree] a', { hasText: 'Field log' }).click();
  await expect(page.locator('.db-offline')).toBeVisible();
  await page.getByRole('button', { name: 'New row' }).click();
  await expect(page.locator('.db tbody tr')).toHaveCount(2);
  const title = page.locator('.db tbody tr').last().locator('input').first();
  await title.fill('Leak at unit 4');
  await title.press('Enter');
  const waiting = () => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('oyn:rowadd:') || k.startsWith('oyn:rowq:')).length);
  await expect.poll(waiting).toBeGreaterThan(0);
  await context.setOffline(false);
  await expect.poll(async () => (await rowsOf(page, id)).map((r) => r.title).sort(), { timeout: 15_000 }).toEqual(['Leak at unit 4', 'Roof check']);
  await expect.poll(waiting).toBe(0);
  await page.reload();
  await expect(page.locator('.db tbody tr')).toHaveCount(2);
});

test('map: rows with a map point are pins; put a row on the map with a click, drag a pin to move it', async ({ page }) => {
  // The map tiles come from OpenStreetMap; here a blank tile stands in, so the test needs no internet.
  const tiles: string[] = [];
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/akVjS0AAAAASUVORK5CYII=', 'base64');
  await page.route('https://tile.openstreetmap.org/**', (r) => { tiles.push(r.request().url()); return r.fulfill({ contentType: 'image/png', body: png }); });
  const id = await seedDatabase(page, 'Properties', [{ id: 'loc', name: 'Location', type: 'place' }], [
    { title: 'Elm Street fourplex', props: { loc: { address: '12 Elm St, Austin, TX', lat: 30.2672, lon: -97.7431 } } },
    { title: 'Oak Court duplex', props: { loc: { address: '4 Oak Ct, Austin, TX', lat: 30.2849, lon: -97.7341 } } },
    { title: 'Pine lot', props: { loc: { address: 'Pine Rd, Austin, TX' } } },
    { title: 'No address yet' },
  ]);
  await addView(page, 'Map');
  const map = page.getByRole('region', { name: 'Map of Location' });
  await expect(map).toHaveAttribute('data-pins', '2');
  await expect(map.getByRole('button', { name: 'Elm Street fourplex' })).toBeVisible();
  await expect(map.getByRole('button', { name: 'Oak Court duplex' })).toBeVisible();
  // OpenStreetMap's credit is always on the map, and tiles were asked for.
  await expect(map.locator('.leaflet-control-attribution')).toHaveText('© OpenStreetMap contributors');
  expect(tiles.length).toBeGreaterThan(0);
  expect(tiles.every((u) => /^https:\/\/tile\.openstreetmap\.org\/\d+\/\d+\/\d+\.png$/.test(u))).toBeTruthy();

  // A pin opens a card with the row and its address; the link opens the row.
  await map.getByRole('button', { name: 'Elm Street fourplex' }).click();
  await expect(map.locator('.map-pop')).toContainText('12 Elm St, Austin, TX');

  // Rows without a point are listed; "Put on map" then a click on the map gives the row its point.
  const list = page.getByRole('region', { name: 'Not on the map' });
  await expect(list).toContainText('Not on the map (2)');
  await list.getByRole('button', { name: 'Put Pine lot on the map' }).click();
  await expect(page.locator('.map-picking')).toContainText('Click the map where “Pine lot” is.');
  await map.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  const b = (await map.boundingBox())!;
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await expect(map).toHaveAttribute('data-pins', '3');
  await expect(list).toContainText('Not on the map (1)');
  await expect.poll(async () => {
    const v = await valueOf(page, id, 'Pine lot', 'loc');
    return [v?.address, typeof v?.lat, typeof v?.lon];
  }).toEqual(['Pine Rd, Austin, TX', 'number', 'number']);

  // Dragging a pin moves it.
  const before = await valueOf(page, id, 'Oak Court duplex', 'loc');
  await map.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  const pin = (await map.getByRole('button', { name: 'Oak Court duplex' }).boundingBox())!;
  await page.mouse.move(pin.x + pin.width / 2, pin.y + pin.height / 2);
  await page.mouse.down();
  await page.mouse.move(pin.x + pin.width / 2 + 40, pin.y + pin.height / 2 + 30, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await valueOf(page, id, 'Oak Court duplex', 'loc'))?.lon).not.toBe(before.lon);
  expect((await valueOf(page, id, 'Oak Court duplex', 'loc')).address).toBe('4 Oak Ct, Austin, TX');

  // The view and its pins survive a reload; opening a pin's row works.
  await page.reload();
  await expect(page.getByRole('tab', { name: 'Map', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Map', exact: true }).click();
  await expect(map).toHaveAttribute('data-pins', '3');
  await map.getByRole('button', { name: 'Elm Street fourplex' }).click();
  await map.locator('.map-pop').getByRole('link', { name: 'Elm Street fourplex' }).click();
  await expect(page.getByLabel('Page title')).toHaveValue('Elm Street fourplex');
});
