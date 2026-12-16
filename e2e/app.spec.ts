import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const shots = process.env.SHOTS_DIR;
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: path.join(shots, name), fullPage: false });
};
const editor = (page: Page) => page.locator('.doc .bn-editor');
const waitSaved = (page: Page) => expect(page.locator('.save')).toHaveText('Saved', { timeout: 10_000 });

test.describe.configure({ mode: 'serial' });

test('write a page; it survives a reload and appears as a Markdown file', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Your notes/ })).toBeVisible();
  await shot(page, '01-empty-home.png');
  await page.getByRole('button', { name: 'New page' }).first().click();
  await page.getByLabel('Page title').fill('Deal pipeline');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Austin 240 units, call broker Tuesday');
  await page.keyboard.press('Enter');
  await page.keyboard.type('- Rent roll requested');
  await waitSaved(page);
  await page.reload();
  await expect(page.getByLabel('Page title')).toHaveValue('Deal pipeline');
  await expect(editor(page)).toContainText('Austin 240 units, call broker Tuesday');
  await expect(editor(page)).toContainText('Rent roll requested');
  await expect(page.locator('.tree')).toContainText('Deal pipeline');
  await expect
    .poll(() => {
      const f = path.resolve('.data-e2e/markdown/Deal pipeline.md');
      return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
    }, { timeout: 10_000 })
    .toContain('Austin 240 units');
  await shot(page, '02-page.png');
});

test('an edit made while the server is unreachable is kept and saved later', async ({ page }) => {
  await page.goto('/');
  await page.locator('.tree a', { hasText: 'Deal pipeline' }).click();
  await expect(editor(page)).toContainText('Austin');
  await page.route('**/api/pages/*', (r) => (r.request().method() === 'PUT' ? r.abort() : r.continue()));
  await editor(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Typed while offline');
  await expect(page.locator('.save')).toHaveText('Not saved yet', { timeout: 10_000 });
  await shot(page, '03-offline.png');
  // Simulate closing the tab before the network comes back.
  await page.unroute('**/api/pages/*');
  await page.goto('about:blank');
  await page.goto('/');
  await page.locator('.tree a', { hasText: 'Deal pipeline' }).click();
  await expect(editor(page)).toContainText('Typed while offline');
  await waitSaved(page);
  // Confirm the server has it, not just this browser.
  const id = page.url().split('/p/')[1];
  const res = await page.request.get(`/api/pages/${id}`);
  expect(JSON.stringify(await res.json())).toContain('Typed while offline');
});

test('two devices editing the same page: nothing is lost', async ({ browser }) => {
  const a = await browser.newPage();
  const b = await browser.newPage(); // separate context = separate device
  await a.goto('/');
  await a.locator('.tree a', { hasText: 'Deal pipeline' }).click();
  const url = a.url();
  const bCtx = await browser.newContext();
  const b2 = await bCtx.newPage();
  await b2.goto(url);
  await expect(editor(b2)).toContainText('Austin');
  await editor(a).click();
  await a.keyboard.press('Control+End');
  await a.keyboard.type(' LAPTOP-EDIT');
  await waitSaved(a);
  await editor(b2).click();
  await b2.keyboard.press('Control+End');
  await b2.keyboard.type(' PHONE-EDIT');
  await expect(b2.locator('.notice').first()).toContainText('changed somewhere else', { timeout: 10_000 });
  await shot(b2, '04-conflict.png');
  const id = url.split('/p/')[1];
  const hist = await (await a.request.get(`/api/pages/${id}/history`)).json();
  const conflict = hist.find((h: any) => h.source === 'conflict');
  expect(conflict).toBeTruthy();
  const rev = await (await a.request.get(`/api/pages/${id}/history/${conflict.id}`)).json();
  expect(JSON.stringify(rev.content)).toContain('PHONE-EDIT');
  const head = await (await a.request.get(`/api/pages/${id}`)).json();
  expect(JSON.stringify(head.content)).toContain('LAPTOP-EDIT');
  await b.close();
  await bCtx.close();
});

test('restore an older version from History', async ({ page }) => {
  await page.goto('/');
  await page.locator('.tree a', { hasText: 'Deal pipeline' }).click();
  await page.getByRole('button', { name: 'History' }).click();
  await expect(page.locator('.history-list li').first()).toBeVisible();
  const count = await page.locator('.history-list li').count();
  expect(count).toBeGreaterThanOrEqual(3);
  await page.locator('.history-list li button', { hasText: 'Created' }).click();
  await shot(page, '05-history.png');
  await page.getByRole('button', { name: 'Restore this version' }).click();
  await expect(page.locator('.history')).toHaveCount(0);
  await expect(editor(page)).not.toContainText('Austin');
  // and back again: the newer version is still there
  await page.getByRole('button', { name: 'History' }).click();
  await page.locator('.history-list li button', { hasText: 'Edited' }).first().click();
  await page.getByRole('button', { name: 'Restore this version' }).click();
  await expect(editor(page)).toContainText('Austin');
});

test('import a real Notion export and edit its database', async ({ page }) => {
  await page.goto('/import');
  await page.locator('input[type=file]').setInputFiles(path.resolve('test/fixtures/notion-markdown-export.zip'));
  await page.getByRole('button', { name: 'Import' }).click();
  await expect(page.locator('.report')).toContainText('8 pages', { timeout: 30_000 });
  await expect(page.locator('.report')).toContainText('1 databases with 270 rows');
  await shot(page, '06-import-done.png');
  await page.getByRole('button', { name: 'Open imported pages' }).click();
  await page.locator('.inside a', { hasText: 'Habit Tracker' }).click();
  await expect(page.locator('.db-table tbody tr')).toHaveCount(270);
  await expect(page.locator('.db-table thead')).toContainText('Practiced guitar');
  await page.getByLabel('Filter rows').fill('May 2, 2025');
  await expect(page.locator('.db-table tbody tr')).toHaveCount(1);
  await shot(page, '07-database.png');
  const box = page.locator('.db-table tbody tr').first().getByLabel('Meditated');
  await expect(box).not.toBeChecked();
  await box.check();
  await page.waitForTimeout(500);
  await page.reload();
  await page.getByLabel('Filter rows').fill('May 2, 2025');
  await expect(page.locator('.db-table tbody tr').first().getByLabel('Meditated')).toBeChecked();
});

test('search finds pages by their words', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.tree')).toContainText('Deal pipeline');
  await page.keyboard.press('Control+k');
  await page.getByPlaceholder('Search every page').fill('broker');
  await expect(page.locator('.results li').first()).toContainText('Deal pipeline');
  await shot(page, '08-search.png');
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Page title')).toHaveValue('Deal pipeline');
});

test('trash and restore', async ({ page }) => {
  await page.goto('/');
  await page.locator('.tree a', { hasText: 'Deal pipeline' }).click();
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Move to trash' }).click();
  await expect(page.locator('.tree')).not.toContainText('Deal pipeline');
  await page.goto('/trash');
  await page.locator('.card.row', { hasText: 'Deal pipeline' }).getByRole('button', { name: 'Restore' }).click();
  await expect(page.locator('.tree')).toContainText('Deal pipeline');
});

test('backups page and full export download', async ({ page }) => {
  await page.goto('/safety');
  await page.getByRole('button', { name: 'Take a snapshot now' }).click();
  await expect(page.getByText(/snapshots, newest/)).toBeVisible();
  await shot(page, '09-backups.png');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download everything' }).click()]);
  const file = await dl.path();
  expect(fs.statSync(file!).size).toBeGreaterThan(10_000);
});

test('phone layout has no sideways scrolling', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto('/');
  await page.getByRole('button', { name: 'Open pages' }).click();
  await page.locator('.tree a', { hasText: 'Deal pipeline' }).click();
  await expect(editor(page)).toContainText('Austin');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await page.waitForTimeout(400); // let the drawer finish closing
  await shot(page, '10-phone.png');
  await page.getByRole('button', { name: 'Open pages' }).click();
  await page.waitForTimeout(400);
  await shot(page, '11-phone-menu.png');
  await ctx.close();
});

test('slash command creates a page inside and links to it', async ({ page }) => {
  await page.goto('/');
  await page.locator('.tree a', { hasText: 'Deal pipeline' }).click();
  await expect(editor(page)).toContainText('Austin');
  await editor(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/page ins');
  await page.getByText('Page inside', { exact: true }).click();
  await expect(page.getByLabel('Page title')).toHaveValue('Untitled');
  await page.getByLabel('Page title').fill('Rent comps');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Comp set A');
  await waitSaved(page);
  await expect(page.locator('.crumbs')).toContainText('Deal pipeline');
  await page.locator('.crumbs a', { hasText: 'Deal pipeline' }).click();
  await expect(page.locator('.inside')).toContainText('Rent comps');
  // the inserted link opens the child page
  await editor(page).locator('a[href^="/p/"]').first().click();
  await expect(page.getByLabel('Page title')).toHaveValue('Rent comps');
});

test('database: add a number column, fill it, sort by it', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.side-new')).toBeVisible();
  await page.getByRole('button', { name: 'New database' }).click();
  await page.getByLabel('Page title').fill('Deals');
  await page.getByRole('button', { name: 'Add column' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Units');
  await page.getByLabel('Type').selectOption('number');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.db-table thead')).toContainText('Units');
  let n = 0;
  for (const [name, units] of [['Oak Ridge', '120'], ['Pine Court', '340'], ['Elm Flats', '88']]) {
    await page.getByRole('button', { name: 'New row' }).click();
    await expect(page.locator('.db-table tbody tr')).toHaveCount(++n);
    const row = page.locator('.db-table tbody tr').last();
    await row.locator('input').first().fill(name);
    await row.locator('input').first().press('Enter');
    await row.locator('input[type=number]').fill(units);
    await row.locator('input[type=number]').press('Enter');
  }
  await page.waitForTimeout(600);
  if (process.env.DEBUG_DB) console.log(JSON.stringify((await (await page.request.get('/api/databases/' + page.url().split('/p/')[1])).json()).rows.map((r: any) => [r.title, r.props, r.head_rev])));
  await page.reload();
  await expect(page.locator('.db-table tbody tr')).toHaveCount(3);
  await page.locator('.th-btn', { hasText: 'Units' }).click();
  const titles = await page.locator('.db-table tbody tr td:first-child input').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  const units = await page.locator('.db-table tbody tr input[type=number]').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  expect({ titles, units }).toEqual({ titles: ['Elm Flats', 'Oak Ridge', 'Pine Court'], units: ['88', '120', '340'] });
  await shot(page, '12-new-database.png');
});

test('drag a page onto another to move it inside', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.side-new')).toBeVisible();
  await page.getByRole('button', { name: 'New page' }).first().click();
  await page.getByLabel('Page title').fill('Loose note');
  await waitSaved(page);
  await page.getByLabel('Page title').blur();
  const src = page.locator('.tree .node', { hasText: 'Loose note' });
  const dst = page.locator('.tree .node', { hasText: 'Deal pipeline' }).first();
  await src.dragTo(dst);
  await expect(page.locator('.crumbs')).toContainText('Deal pipeline', { timeout: 5000 });
});
