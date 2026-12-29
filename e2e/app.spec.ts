import { createHash } from 'node:crypto';
import { test, expect, type Page, type Locator } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { offlineCount } from './offline-copy';

// Each checkout's browser tests use their own data folder (see playwright.config.ts).
const DATA = `.data-e2e-${process.env.OYN_E2E_PORT || process.env.E2E_PORT || 3917}`;

const shots = process.env.SHOTS_DIR;
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: path.join(shots, name), fullPage: false });
};
// The page's own editor, not the one inside a synced block.
const editor = (page: Page) => page.locator('.doc .bn-editor:not(.synced .bn-editor)');
const waitSaved = (page: Page) => expect(page.locator('.save')).toHaveText('Saved', { timeout: 10_000 });

test.describe.configure({ mode: 'serial' });

/** Settings in the sidebar folds away; open it (if it isn't already) to reach People, AI settings, theme... */
const openSettings = async (page: Page) => {
  const b = page.getByRole('button', { name: 'Settings', exact: true });
  if ((await b.getAttribute('aria-expanded')) !== 'true') await b.click();
};

test('write a page; it survives a reload and appears as a Markdown file', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Write a page, or bring your Notion over' })).toBeVisible();
  await shot(page, '01-empty-home.png');
  await page.getByRole('button', { name: 'New page' }).first().click();
  await page.getByLabel('Page title').fill('Deal pipeline');
  await expect(editor(page)).toBeVisible();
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
      const f = path.resolve(DATA, 'markdown/Deal pipeline.md');
      return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
    }, { timeout: 10_000 })
    .toContain('Austin 240 units');
  await shot(page, '02-page.png');
});

test('an edit made while offline is kept on the device and synced later', async ({ page, context }) => {
  await page.goto('/');
  await page.locator('.tree a', { hasText: 'Deal pipeline' }).click();
  await expect(editor(page)).toContainText('Austin');
  await waitSaved(page);
  await context.setOffline(true);
  await editor(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Typed while offline');
  // The badge only says this after the browser has written the edit to IndexedDB.
  await expect(page.locator('.save')).toHaveText('Saved on this device', { timeout: 15_000 });
  await shot(page, '03-offline.png');
  // Close the tab while still offline, then come back online and reopen.
  await page.close();
  await context.setOffline(false);
  const again = await context.newPage();
  await again.goto('/');
  await again.locator('.tree a', { hasText: 'Deal pipeline' }).click();
  await expect(editor(again)).toContainText('Typed while offline');
  await waitSaved(again);
  // The server has it, not just this browser.
  const id = again.url().split('/p/')[1];
  await expect.poll(async () => JSON.stringify(await (await again.request.get(`/api/pages/${id}`)).json()), { timeout: 15_000 }).toContain('Typed while offline');
});

test('two devices editing the same page see each other live and both edits are kept', async ({ browser }) => {
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext(); // separate storage = separate device
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();
  await a.goto('/');
  await a.locator('.tree a', { hasText: 'Deal pipeline' }).click();
  await expect(editor(a)).toContainText('Austin');
  await b.goto(a.url());
  await expect(editor(b)).toContainText('Austin');
  await editor(a).click();
  await a.keyboard.press('Control+End');
  await a.keyboard.press('Enter');
  await a.keyboard.type('LAPTOP-EDIT');
  await editor(b).click();
  await b.keyboard.press('Control+Home');
  await b.keyboard.type('PHONE-EDIT ');
  await expect(editor(a)).toContainText('PHONE-EDIT', { timeout: 10_000 });
  await expect(editor(b)).toContainText('LAPTOP-EDIT', { timeout: 10_000 });
  await shot(b, '04-live.png');
  const id = a.url().split('/p/')[1];
  await expect
    .poll(async () => JSON.stringify(await (await a.request.get(`/api/pages/${id}`)).json()), { timeout: 15_000 })
    .toMatch(/PHONE-EDIT[\s\S]*LAPTOP-EDIT/);
  await ctxA.close();
  await ctxB.close();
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

test('coming back to a page keeps what it said before as its own version, even within 10 minutes', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New page' }).first().click();
  await page.getByLabel('Page title').fill('Come back later');
  await expect(editor(page)).toBeVisible();
  await page.keyboard.press('Enter');
  await page.keyboard.type('First draft words');
  await waitSaved(page);
  const id = page.url().split('/p/')[1];
  const bodies = async () => {
    const list = (await (await page.request.get(`/api/pages/${id}/history`)).json()) as { id: number }[];
    const out: string[] = [];
    for (const r of list) out.push(JSON.stringify((await (await page.request.get(`/api/pages/${id}/history/${r.id}`)).json()).content));
    return out;
  };
  await expect.poll(async () => (await bodies()).some((b) => b.includes('First draft words')), { timeout: 10_000 }).toBe(true);
  // Close the page and open it again a moment later (same device, well inside the 10-minute fold).
  await page.goto('/');
  await page.locator('.tree a', { hasText: 'Come back later' }).click();
  await expect(editor(page)).toContainText('First draft words');
  await editor(page).getByText('First draft words').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' then changed');
  await waitSaved(page);
  await expect.poll(async () => (await bodies()).some((b) => b.includes('then changed')), { timeout: 10_000 }).toBe(true);
  // The words from before the second visit are still a version of their own.
  const all = await bodies();
  expect(all.some((b) => b.includes('First draft words') && !b.includes('then changed'))).toBe(true);
  await page.getByRole('button', { name: 'History' }).click();
  await page.locator('.history-list li button', { hasText: 'Edited' }).nth(1).click();
  await expect(page.locator('.history-preview')).toContainText('First draft words');
  await expect(page.locator('.history-preview')).not.toContainText('then changed');
  // Leave the sidebar as the later tests expect it.
  await page.request.delete(`/api/pages/${id}`);
});

test('import a real Notion export and edit its database', async ({ page }) => {
  await page.goto('/import');
  await page.locator('input[type=file]').setInputFiles(path.resolve('test/fixtures/notion-markdown-export.zip'));
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.locator('.report')).toContainText('8 pages', { timeout: 30_000 });
  await expect(page.locator('.report')).toContainText('1 database with 270 rows');
  await shot(page, '06-import-done.png');
  await page.getByRole('button', { name: 'Open imported pages' }).click();
  await page.locator('.inside a', { hasText: 'Habit Tracker' }).click();
  // Big databases draw 100 rows at a time; loading the rest shows all 270 imported rows.
  const dataRows = page.locator('.db-table tbody tr:not(.tg-more)');
  await expect(dataRows).toHaveCount(100);
  await expect(page.getByRole('button', { name: 'Load 100 more' })).toContainText('100 of 270');
  await page.getByRole('button', { name: 'Load 100 more' }).click();
  await page.getByRole('button', { name: 'Load 70 more' }).click();
  await expect(dataRows).toHaveCount(270);
  await expect(page.locator('.db-table thead')).toContainText('Practiced guitar');
  await page.getByLabel('Search rows').fill('May 2, 2025');
  await expect(page.locator('.db-table tbody tr')).toHaveCount(1);
  await shot(page, '07-database.png');
  const box = page.locator('.db-table tbody tr').first().getByLabel('Meditated');
  await expect(box).not.toBeChecked();
  await box.check();
  await page.waitForTimeout(500);
  await page.reload();
  await page.getByLabel('Search rows').fill('May 2, 2025');
  await expect(page.locator('.db-table tbody tr').first().getByLabel('Meditated')).toBeChecked();
});

test('import straight from Notion with an API token (against a stand-in for Notion)', async ({ page }) => {
  await page.goto('/import');
  await page.getByLabel('Notion API token').fill('ntn_wrong_wrong_wrong_wrong_wrong');
  await page.getByRole('button', { name: 'Import from Notion' }).click();
  await expect(page.getByRole('alert')).toContainText('did not accept that API token', { timeout: 15_000 });
  await page.getByLabel('Notion API token').fill('ntn_e2etoken_e2etoken_e2etoken');
  await page.getByRole('button', { name: 'Import from Notion' }).click();
  await expect(page.locator('.api-import .report h3')).toHaveText('Import finished', { timeout: 30_000 });
  await expect(page.locator('.api-import .report')).toContainText('5 rows');
  await shot(page, '15-notion-api-import.png');
  await page.getByRole('button', { name: 'Open imported pages' }).click();
  await page.locator('.inside a', { hasText: 'Team wiki' }).click();
  await expect(editor(page)).toContainText('Tuesdays 2pm');
  await expect(editor(page).locator('img[src^="/files/"]')).toHaveCount(1);
  await expect(editor(page).locator('.oyn-column')).toHaveCount(2); // Notion's columns stay columns
  await expect(editor(page).locator('.oyn-column').nth(1)).toContainText('Right column');
  await editor(page).locator('a.mention', { hasText: 'Projects' }).first().click();
  await expect(page.getByLabel('Page title')).toHaveValue('Projects');
  await expect(page.locator('.view-tabs')).toContainText('Board');
  const values = () => page.locator('table').locator('input, select').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  await expect.poll(values).toContain('Launch site');
  // Status is a real status column now (a pill), not a text box, so check the cell text.
  await expect(page.locator('table')).toContainText('In progress');
  await expect(page.locator('table')).toContainText('Write copy'); // relation to the other imported database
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
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('Comp set A');
  await waitSaved(page);
  await expect(page.locator('.crumbs')).toContainText('Deal pipeline');
  await page.locator('.crumbs a', { hasText: 'Deal pipeline' }).click();
  await expect(page.locator('.inside')).toContainText('Rent comps');
  // the inserted link opens the child page
  await editor(page).locator('a[href^="/p/"]').first().click();
  await expect(page.getByLabel('Page title')).toHaveValue('Rent comps');
});

test('@ links to a page; the link follows a rename and the target lists it under Linked from', async ({ page }) => {
  await page.goto('/');
  await page.locator('.tree a', { hasText: 'Deal pipeline' }).click();
  await expect(editor(page)).toContainText('Austin');
  await editor(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Comps are in @Rent');
  await expect(page.locator('.bn-suggestion-menu-item', { hasText: 'Rent comps' })).toBeVisible();
  await page.keyboard.press('Enter');
  await waitSaved(page);
  await expect(editor(page).locator('a.mention', { hasText: 'Rent comps' })).toHaveCount(2);
  await shot(page, '14-mention.png');
  // open it, rename it
  await editor(page).locator('a.mention').last().click();
  await expect(page.getByLabel('Page title')).toHaveValue('Rent comps');
  await expect(page.locator('.backlinks')).toContainText('Deal pipeline');
  await page.getByLabel('Page title').fill('Rent comps 2026');
  await waitSaved(page);
  await expect(page.locator('ul.tree[role=tree]')).toContainText('Rent comps 2026');
  // back on the linking page, both links show the new title without anyone editing it
  await page.locator('.backlinks a', { hasText: 'Deal pipeline' }).click();
  await expect(editor(page).locator('a.mention', { hasText: 'Rent comps 2026' })).toHaveCount(2);
  await page.reload();
  await expect(editor(page).locator('a.mention', { hasText: 'Rent comps 2026' })).toHaveCount(2);
  // the Markdown copy has a normal link with the current title
  await expect
    .poll(() => {
      const f = path.resolve(DATA, 'markdown/Deal pipeline.md');
      return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
    }, { timeout: 10_000 })
    .toMatch(/\[Rent comps 2026\]\([^)]+\.md\)/);
});

test('page icon, cover and callout block; all kept after reload and in the Markdown file', async ({ page }) => {
  await page.goto('/');
  await page.locator('.tree a', { hasText: 'Deal pipeline' }).click();
  await expect(editor(page)).toContainText('Austin');
  await page.getByRole('button', { name: 'Add icon' }).click();
  await page.getByRole('button', { name: 'Use 🏢' }).click();
  await expect(page.getByRole('button', { name: 'Change page icon' })).toHaveText('🏢');
  await page.getByRole('button', { name: 'Add cover' }).click();
  await page.getByRole('button', { name: 'Teal cover' }).click();
  await expect(page.getByRole('group', { name: 'Page cover' })).toBeVisible();
  // callout from the / menu
  await editor(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/callout');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Rent roll due Friday');
  await expect(editor(page).locator('.callout')).toContainText('Rent roll due Friday');
  await editor(page).getByRole('button', { name: 'Change callout icon' }).click();
  await page.getByRole('button', { name: 'Use 🔥' }).click();
  await expect(editor(page).getByRole('button', { name: 'Change callout icon' })).toHaveText('🔥');
  await waitSaved(page);
  await shot(page, '16-icon-cover-callout.png');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Change page icon' })).toHaveText('🏢');
  await expect(page.getByRole('group', { name: 'Page cover' })).toBeVisible();
  await expect(page.locator('ul.tree[role=tree] .node-icon').first()).toHaveText('🏢');
  await expect(editor(page).locator('.callout')).toContainText('Rent roll due Friday');
  await expect
    .poll(() => {
      const f = path.resolve(DATA, 'markdown/Deal pipeline.md');
      return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
    }, { timeout: 10_000 })
    .toContain('> 🔥 Rent roll due Friday');
  // remove both again
  await page.getByRole('group', { name: 'Page cover' }).hover();
  await page.getByRole('button', { name: 'Remove cover' }).click();
  await page.getByRole('button', { name: 'Change page icon' }).click();
  await page.getByRole('button', { name: 'Remove icon' }).click();
  await expect(page.getByRole('group', { name: 'Page cover' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Change page icon' })).toHaveCount(0);
});

test('math: block and inline equations, kept after reload and in the Markdown file', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.side-new')).toBeVisible();
  await page.getByRole('button', { name: 'New page' }).first().click();
  await page.getByLabel('Page title').fill('Underwriting math');
  await page.getByLabel('Page title').press('Enter');
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('Cap rate is ');
  await page.keyboard.type('/inline equation');
  await page.getByRole('option', { name: /^Inline equation/ }).click();
  await page.getByLabel('Inline equation (LaTeX)').fill('\\frac{NOI}{P}');
  await expect(page.locator('.math-preview .katex')).toBeVisible();
  await page.getByLabel('Inline equation (LaTeX)').press('Enter');
  await expect(editor(page).locator('.math-inline .katex')).toBeVisible();
  // a block equation on the next line
  await editor(page).getByText('Cap rate is').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/equation');
  await page.getByRole('option', { name: /^Equation/ }).click();
  await page.getByLabel('Equation (LaTeX)').fill('NOI = EGI - OpEx');
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(editor(page).locator('.equation .katex-display')).toBeVisible();
  await waitSaved(page);
  await page.reload();
  await expect(editor(page).locator('.equation .katex-display')).toBeVisible();
  await expect(editor(page).locator('.math-inline .katex')).toBeVisible();
  // click an equation to change it
  await editor(page).locator('.equation .math-view').click();
  await page.getByLabel('Equation (LaTeX)').fill('NOI = EGI - OpEx - CapEx');
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(editor(page).locator('.equation')).toContainText('CapEx');
  await expect
    .poll(() => {
      const f = path.resolve(DATA, 'markdown/Underwriting math.md');
      return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
    }, { timeout: 10_000 })
    .toMatch(/Cap rate is \$`\\frac\{NOI\}\{P\}`\$[\s\S]*```math\nNOI = EGI - OpEx - CapEx\n```/);
});

test('table of contents lists the headings, follows edits, and jumps to a heading', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.side-new')).toBeVisible();
  await page.getByRole('button', { name: 'New page' }).first().click();
  await page.getByLabel('Page title').fill('Investment memo');
  await page.getByLabel('Page title').press('Enter');
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('/table of contents');
  await page.getByRole('option', { name: /^Table of contents/ }).click();
  const toc = editor(page).getByRole('navigation', { name: 'Table of contents' });
  await expect(toc).toContainText('Add headings');
  await editor(page).locator('.toc').click({ position: { x: 5, y: 5 } }).catch(() => undefined);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.type('# Market');
  await page.keyboard.press('Enter');
  for (let i = 0; i < 30; i++) {
    await page.keyboard.type(`Line ${i}`);
    await page.keyboard.press('Enter');
  }
  await page.keyboard.type('## Returns');
  await expect(toc.getByRole('link')).toHaveText(['Market', 'Returns']);
  await waitSaved(page);
  await page.reload();
  await expect(toc.getByRole('link')).toHaveText(['Market', 'Returns']);
  await toc.getByRole('link', { name: 'Returns' }).click();
  await expect(editor(page).getByRole('heading', { name: 'Returns' })).toBeInViewport();
});

test('offline: pages never opened on this device can still be read', async ({ page, context }) => {
  await page.goto('/');
  await expect(page.locator('.side-new')).toBeVisible();
  // the app copies every page in the background; wait until it has them all
  const count = await page.evaluate(() => fetch('/api/tree').then((r) => r.json()).then((t) => t.length));
  await expect.poll(() => offlineCount(page, 'pages'), { timeout: 20_000 }).toBeGreaterThanOrEqual(count);
  await context.setOffline(true);
  await page.locator('ul.tree[role=tree] a', { hasText: 'Underwriting math' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Can’t reach the server' })).toBeVisible();
  await expect(page.getByText('Read only for now')).toBeVisible({ timeout: 10_000 });
  await expect(editor(page)).toContainText('Cap rate is');
  await expect(editor(page)).toHaveAttribute('contenteditable', 'false');
  await context.setOffline(false);
});

test('columns: put blocks side by side, kept after reload and in the Markdown file', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.side-new')).toBeVisible();
  await page.getByRole('button', { name: 'New page' }).first().click();
  await page.getByLabel('Page title').fill('Pros and cons');
  await page.getByLabel('Page title').press('Enter');
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('/2 columns');
  await page.getByRole('option', { name: /^2 columns/ }).click();
  const cols = editor(page).locator('.oyn-column');
  await expect(cols).toHaveCount(2);
  await page.keyboard.type('Strong rent growth');
  await page.keyboard.press('Enter');
  await page.keyboard.type('New roof in 2024');
  await cols.nth(1).locator('.bn-inline-content').first().click();
  await page.keyboard.type('Deferred maintenance');
  await waitSaved(page);
  await page.reload();
  await expect(cols).toHaveCount(2);
  await expect(cols.nth(0)).toContainText('Strong rent growth');
  await expect(cols.nth(0)).toContainText('New roof in 2024');
  await expect(cols.nth(1)).toContainText('Deferred maintenance');
  const [a, b] = [await cols.nth(0).boundingBox(), await cols.nth(1).boundingBox()];
  expect(b!.x).toBeGreaterThan(a!.x + a!.width - 1); // side by side, not stacked
  expect(Math.abs(a!.y - b!.y)).toBeLessThan(5);
  await expect
    .poll(() => {
      const f = path.resolve(DATA, 'markdown/Pros and cons.md');
      return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
    }, { timeout: 10_000 })
    .toMatch(/Strong rent growth[\s\S]*New roof in 2024[\s\S]*Deferred maintenance/);
});

test('synced block: same content on two pages, edit on either, Unsync keeps a copy', async ({ page }) => {
  const md = (name: string) => {
    const f = path.resolve(DATA, `markdown/${name}.md`);
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
  };
  await page.goto('/');
  await expect(page.locator('.side-new')).toBeVisible();
  await page.getByRole('button', { name: 'New page' }).first().click();
  await page.getByLabel('Page title').fill('Lease rules A');
  await page.getByLabel('Page title').press('Enter');
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('/Synced block');
  await page.getByRole('option', { name: /^Synced block/ }).click();
  const synced = editor(page).locator('.synced');
  await expect(synced).toHaveCount(1);
  await synced.locator('.bn-editor .bn-inline-content').first().click();
  await page.keyboard.type('Pets allowed with deposit');
  // Typing stays inside the synced content: the page around it gets no stray text.
  await expect(synced).toContainText('Pets allowed with deposit');
  await expect.poll(() => md('Lease rules A'), { timeout: 15_000 }).toContain('Pets allowed with deposit');
  expect(md('Lease rules A').split('Pets allowed with deposit').length - 1).toBe(1);

  await page.getByRole('button', { name: 'New page' }).first().click();
  await page.getByLabel('Page title').fill('Lease rules B');
  await page.getByLabel('Page title').press('Enter');
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('/synced pets');
  await page.getByRole('option', { name: /^Synced: Pets allowed/ }).click();
  const syncedB = editor(page).locator('.synced');
  await expect(syncedB).toContainText('Pets allowed with deposit');
  await expect(syncedB.locator('.synced-label')).toHaveText('Synced · on 2 pages');
  await syncedB.locator('.bn-editor .bn-inline-content').first().click();
  await page.keyboard.press('End');
  await page.keyboard.type(', 2 max');
  await expect.poll(() => md('Lease rules A'), { timeout: 15_000 }).toContain('Pets allowed with deposit, 2 max');

  await page.locator('.tree').getByText('Lease rules A', { exact: true }).click();
  await expect(page.getByLabel('Page title')).toHaveValue('Lease rules A');
  await expect(editor(page).locator('.synced')).toContainText('Pets allowed with deposit, 2 max');
  await shot(page, 'synced-block.png');

  await page.locator('.tree').getByText('Lease rules B', { exact: true }).click();
  await expect(page.getByLabel('Page title')).toHaveValue('Lease rules B');
  await editor(page).locator('.synced').getByRole('button', { name: 'Unsync' }).click();
  await expect(editor(page).locator('.synced')).toHaveCount(0);
  await expect(editor(page)).toContainText('Pets allowed with deposit, 2 max');
  await waitSaved(page);
  await page.reload();
  await expect(editor(page).locator('.synced')).toHaveCount(0);
  await expect(editor(page)).toContainText('Pets allowed with deposit, 2 max');
  // The synced content's own page never shows in the sidebar.
  await expect(page.locator('.tree')).not.toContainText('Synced block');
});

test('dark mode: pick it, it stays after reload, Auto follows the device', async ({ page }) => {
  await page.goto('/');
  await page.locator('.tree a', { hasText: 'Deal pipeline' }).click();
  await openSettings(page);
  await page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: 'Dark' }).click();
  const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await bg()).toBe('rgb(15, 21, 27)');
  await expect(page.locator('.bn-container')).toHaveAttribute('data-color-scheme', 'dark');
  await shot(page, '17-dark.png');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: 'Auto' }).click();
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(await bg()).toBe('rgb(247, 245, 239)');
});

test('database: add a number column, fill it, sort by it', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.side-new')).toBeVisible();
  await page.getByRole('button', { name: 'New database' }).click();
  await page.getByLabel('Page title').fill('Deals');
  await page.getByRole('button', { name: 'Add column' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Units');
  await page.getByLabel('Type').selectOption('number');
  // New number columns default to commas (18,500,000); this test is about plain typing and sorting.
  await expect(page.getByLabel('Number format')).toHaveValue('comma');
  await page.getByLabel('Number format').selectOption('number');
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

test('reorder pages by dragging above another, Move up/down, and favorites', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.side-new')).toBeVisible();
  await page.getByRole('button', { name: 'New page' }).first().click();
  await page.getByLabel('Page title').fill('Reorder me');
  await waitSaved(page);
  await page.getByLabel('Page title').blur();
  const top = page.locator('ul.tree[role=tree] > li > .node');
  await expect(top.last()).toContainText('Reorder me');
  // drop on the top edge of the first page: it goes above it, not inside it
  const src = top.filter({ hasText: 'Reorder me' });
  // Step by step, not dragTo: with a list longer than the sidebar, dragTo scrolls to the target before the
  // drag has begun, and Chrome then picks up whichever page has scrolled under the pressed mouse.
  await src.hover();
  const at = (await src.boundingBox())!;
  await page.mouse.down();
  await page.mouse.move(at.x + at.width / 2 + 10, at.y + at.height / 2, { steps: 5 });
  await top.first().hover({ position: { x: 60, y: 3 } });
  await top.first().hover({ position: { x: 62, y: 3 } });
  await page.mouse.up();
  await expect(top.first()).toContainText('Reorder me');
  await expect(page.locator('.crumbs')).not.toContainText('/');
  // Move down from the page menu (the phone-friendly way)
  await page.getByRole('button', { name: 'More' }).click();
  await expect(page.getByRole('menuitem', { name: 'Move up' })).toBeDisabled();
  await page.getByRole('menuitem', { name: 'Move down' }).click();
  await expect(top.nth(1)).toContainText('Reorder me');
  // order is kept after a reload
  await page.reload();
  await expect(top.nth(1)).toContainText('Reorder me');
  // favorites
  const favs = page.getByRole('region', { name: 'Favorites' });
  await expect(favs).toHaveCount(0);
  await page.getByRole('button', { name: 'Favorite' }).click();
  await expect(page.getByRole('button', { name: 'Favorite' })).toHaveAttribute('aria-pressed', 'true');
  await expect(favs).toContainText('Reorder me');
  await page.reload();
  await expect(favs).toContainText('Reorder me');
  await page.getByRole('button', { name: 'Favorite' }).click();
  await expect(favs).toHaveCount(0);
});

test('templates: save a page as one, start a new page from it; duplicate a page', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.side-new')).toBeVisible();
  await page.getByRole('button', { name: 'New page' }).first().click();
  await page.getByLabel('Page title').fill('Weekly review');
  await page.getByLabel('Page title').press('Enter');
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('Wins this week');
  await waitSaved(page);
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Save as template' }).click();
  await expect(page.getByRole('note')).toContainText('This is a template');
  await expect(page.locator('.crumbs')).toHaveText('Templates');
  await expect(editor(page)).toContainText('Wins this week');
  // templates stay out of the page list
  await expect(page.locator('ul.tree[role=tree] .node', { hasText: 'Weekly review' })).toHaveCount(1);
  await page.getByRole('link', { name: 'Templates' }).first().click();
  await expect(page.getByRole('heading', { name: 'Templates' })).toBeVisible();
  await expect(page.locator('.tpl-row')).toContainText('Weekly review');
  // a new empty page offers it
  await page.getByRole('button', { name: 'New page' }).first().click();
  const chooser = page.getByRole('group', { name: 'Start from a template' });
  await chooser.getByRole('button', { name: 'Weekly review' }).click();
  await expect(editor(page)).toContainText('Wins this week');
  await expect(page.getByLabel('Page title')).toHaveValue('Weekly review');
  await expect(chooser).toHaveCount(0);
  await page.reload();
  await expect(editor(page)).toContainText('Wins this week');
  await expect(page.locator('ul.tree[role=tree] .node', { hasText: 'Weekly review' })).toHaveCount(2);
  // Duplicate puts a copy right below
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Duplicate' }).click();
  await expect(page.getByLabel('Page title')).toHaveValue('Weekly review (copy)');
  await expect(editor(page)).toContainText('Wins this week');
});

// Playwright's dragTo scrolls the target into view after the mouse is down, which cancels an HTML5 drag
// inside a sideways-scrolling board. Bring both into view first, then move the mouse in steps like a person.
const dragHtml5 = async (page: Page, src: Locator, dst: Locator) => {
  await dst.scrollIntoViewIfNeeded();
  await src.scrollIntoViewIfNeeded();
  const a = (await src.boundingBox())!;
  const b = (await dst.boundingBox())!;
  await page.mouse.move(a.x + 12, a.y + 8);
  await page.mouse.down();
  await page.mouse.move(a.x + 30, a.y + 16, { steps: 4 });
  await page.mouse.move(b.x + b.width / 2, b.y + Math.min(40, b.height / 2), { steps: 10 });
  await page.mouse.up();
};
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
const addColumn = async (page: Page, name: string, type: string, extra?: (p: Page) => Promise<void>) => {
  await page.getByRole('button', { name: 'Add column' }).click();
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByLabel('Type').selectOption(type);
  if (extra) await extra(page);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.db-table thead')).toContainText(name);
};

test('board: group by status, drag a card to another column, it stays after reload', async ({ page }) => {
  const dbId = await newDatabase(page, 'Tasks');
  await addColumn(page, 'Status', 'select', (p) => p.getByLabel('Options, one per line').fill('To do\nDoing\nDone'));
  await page.getByRole('button', { name: 'New row' }).click();
  const row = page.locator('.db-table tbody tr').last();
  await row.locator('input').first().fill('Write README');
  await row.locator('input').first().press('Enter');
  await row.locator('input').nth(1).fill('To do');
  await row.locator('input').nth(1).press('Enter');

  await page.getByRole('button', { name: '+ Add view' }).click();
  await page.getByRole('menuitem', { name: 'Board' }).click();
  await expect(page.getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true');
  const lane = (name: string) => page.locator('.lane', { has: page.locator('.lane-head', { hasText: new RegExp(`^${name}\\d`) }) });
  await expect(lane('To do')).toContainText('Write README');
  await dragHtml5(page, lane('To do').locator('.board-card'), lane('Done'));
  await expect(lane('Done')).toContainText('Write README');
  await lane('Doing').getByRole('button', { name: '+ New' }).click();
  await expect(lane('Doing').locator('.board-card')).toHaveCount(1);
  await page.waitForTimeout(800);

  await page.reload();
  await expect(page.getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true');
  await expect(lane('Done')).toContainText('Write README');
  await expect(lane('To do').locator('.board-card')).toHaveCount(0);
  await expect(lane('Doing').locator('.board-card')).toHaveCount(1);
  const d = await (await page.request.get('/api/databases/' + dbId)).json();
  const statusCol = d.page.schema.find((c: any) => c.name === 'Status').id;
  expect(d.rows.map((r: any) => r.props[statusCol]).sort()).toEqual(['Doing', 'Done']);
  await shot(page, '13-board.png');
});

test('calendar: add a row on a day, drag it to another day, it stays after reload', async ({ page }) => {
  const dbId = await newDatabase(page, 'Showings');
  await addColumn(page, 'When', 'date');
  await page.getByRole('button', { name: '+ Add view' }).click();
  await page.getByRole('menuitem', { name: 'Calendar' }).click();
  const now = new Date();
  const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  await page.getByRole('button', { name: `New row on ${ym}-10` }).click();
  const day = (d: string) => page.locator(`.cal-day[data-day="${ym}-${d}"]`);
  await expect(day('10').locator('.cal-item')).toHaveCount(1);
  await dragHtml5(page, day('10').locator('.cal-item'), day('20'));
  await expect(day('20').locator('.cal-item')).toHaveCount(1);
  await expect(day('10').locator('.cal-item')).toHaveCount(0);
  await page.waitForTimeout(800);
  await page.reload();
  await expect(day('20').locator('.cal-item')).toHaveCount(1);
  const d = await (await page.request.get('/api/databases/' + dbId)).json();
  const col = d.page.schema.find((c: any) => c.name === 'When').id;
  expect(d.rows.map((r: any) => r.props[col])).toEqual([`${ym}-20`]);
  await page.getByRole('button', { name: 'Next month' }).click();
  await expect(page.locator('.cal-item')).toHaveCount(0);
  await shot(page, '14-calendar.png');
});

test('relation and multi-select columns: link a row from another database, tag it, export shows titles', async ({ page }) => {
  const propsDb = await newDatabase(page, 'Properties');
  await page.getByRole('button', { name: 'New row' }).click();
  const prow = page.locator('.db-table tbody tr').last();
  await prow.locator('input').first().fill('Oak Ridge');
  await prow.locator('input').first().press('Enter');
  await expect.poll(async () => (await (await page.request.get('/api/databases/' + propsDb)).json()).rows.map((r: any) => r.title)).toEqual(['Oak Ridge']);

  const dbId = await newDatabase(page, 'Contacts');
  await addColumn(page, 'Property', 'relation', (p) => p.getByLabel('Link to rows of').selectOption({ label: 'Properties' }));
  await addColumn(page, 'Tags', 'multi_select');
  await page.getByRole('button', { name: 'New row' }).click();
  const row = page.locator('.db-table tbody tr').last();
  await row.locator('input').first().fill('Dana Broker');
  await row.locator('input').first().press('Enter');

  await row.getByRole('button', { name: 'Edit Property' }).click();
  await page.getByRole('dialog').getByLabel('Oak Ridge').check();
  await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();
  await expect(row.locator('.link-pill')).toHaveText('Oak Ridge');

  await row.getByRole('button', { name: /^Tags:/ }).click();
  await page.getByPlaceholder('Find or add an option').fill('Hot lead');
  await page.getByPlaceholder('Find or add an option').press('Enter');
  await expect(page.getByRole('dialog').getByLabel('Hot lead')).toBeChecked();
  await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();
  await expect(row.locator('.pill')).toHaveText('Hot lead');
  await page.waitForTimeout(800);

  await page.reload();
  const r2 = page.locator('.db-table tbody tr').last();
  await expect(r2.locator('.link-pill')).toHaveText('Oak Ridge');
  await expect(r2.locator('.pill')).toHaveText('Hot lead');
  const csv = await (await page.request.get(`/api/databases/${dbId}/csv`)).text();
  expect(csv).toContain('Dana Broker,Oak Ridge,Hot lead');
  await r2.locator('.link-pill').click();
  await expect(page.getByLabel('Page title')).toHaveValue('Oak Ridge');
});

test('publish a page with a page inside; strangers can read it without signing in; unpublish takes it down', async ({ page, browser, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  await page.getByRole('button', { name: 'New page' }).first().click();
  await page.getByLabel('Page title').fill('Launch notes');
  await page.keyboard.press('Enter');
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('Ship date is Friday');
  await waitSaved(page);
  const rootUrl = page.url();
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Add a page inside' }).click();
  await expect(page).not.toHaveURL(rootUrl);
  await expect(page.getByLabel('Page title')).toHaveValue('');
  await page.getByLabel('Page title').fill('Launch FAQ');
  await page.keyboard.press('Enter');
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('Pricing stays free');
  await waitSaved(page);
  await page.goto(rootUrl);
  await expect(editor(page)).toContainText('Ship date');

  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Publish to the web' });
  await expect(panel.getByLabel('Include pages inside')).toBeChecked();
  await panel.getByRole('button', { name: 'Publish to the web' }).click();
  const link = panel.getByLabel('Public link');
  await expect(link).toHaveValue(/\/pub\/launch-notes-[a-z0-9]{6}$/);
  const url = await link.inputValue();
  await expect(page.getByRole('button', { name: 'Published' })).toBeVisible();
  await shot(page, '20-publish-panel.png');

  await panel.getByRole('button', { name: 'Copy link' }).click();
  await expect(panel.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);

  const pageId = rootUrl.split('/p/')[1];
  await panel.getByLabel('Let search engines list it').check();
  await expect.poll(async () => (await (await page.request.get(`/api/pages/${pageId}/publish`)).json()).indexable).toBe(true);

  const [opened] = await Promise.all([context.waitForEvent('page'), panel.getByRole('link', { name: 'Open' }).click()]);
  await opened.waitForLoadState();
  expect(opened.url()).toBe(url);
  await opened.close();

  // A stranger: fresh browser, no cookies, phone set to dark mode.
  const stranger = await browser.newContext({ colorScheme: 'dark' });
  const pub = await stranger.newPage();
  await expect.poll(async () => { await pub.goto(url); return pub.locator('article').textContent(); }, { timeout: 15_000 }).toContain('Ship date is Friday');
  await expect(pub.getByRole('heading', { level: 1 })).toHaveText('Launch notes');
  await expect(pub.locator('meta[name="robots"]')).toHaveCount(0);
  expect(await pub.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(15, 21, 27)');
  await pub.getByRole('link', { name: 'Launch FAQ' }).click();
  await expect(pub.getByRole('heading', { level: 1 })).toHaveText('Launch FAQ');
  await expect(pub.locator('article')).toContainText('Pricing stays free');
  await expect(pub.locator('.crumbs a', { hasText: 'Launch notes' })).toBeVisible();
  const subUrl = pub.url();
  await shot(pub, '21-public-page.png');

  // Turn off pages inside: the page inside is no longer public.
  await panel.getByLabel('Include pages inside').uncheck();
  await expect.poll(async () => (await stranger.request.get(subUrl)).status()).toBe(404);

  await panel.getByRole('button', { name: 'Unpublish' }).click();
  await expect(page.getByRole('button', { name: 'Publish', exact: true })).toBeVisible();
  const gone = await pub.goto(url);
  expect(gone?.status()).toBe(404);
  await expect(pub.getByRole('heading', { level: 1 })).toHaveText('This page isn’t published');
  await stranger.close();
});

test('publish panel fits a phone screen', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto('/');
  await page.getByRole('button', { name: 'Open pages' }).click();
  await page.locator('.tree a', { hasText: 'Launch notes' }).click();
  await expect(editor(page)).toContainText('Ship date');
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Publish to the web' });
  await expect(panel.getByRole('button', { name: 'Publish to the web' })).toBeInViewport({ ratio: 1 });
  await page.waitForTimeout(400); // let the drawer finish closing
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await shot(page, '22-publish-phone.png');
  await ctx.close();
});

/** GET on this server as if the browser had asked for another domain (DNS pointing here). */
const getAs = (host: string, p: string) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const port = Number(process.env.OYN_E2E_PORT || process.env.E2E_PORT) || 3917;
    http.get({ host: '127.0.0.1', port, path: p, headers: { host } }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    }).on('error', reject);
  });

test('connect your own domain to a published page, then disconnect it', async ({ page }) => {
  await page.goto('/');
  await page.locator('.tree a', { hasText: 'Launch notes' }).click();
  await expect(editor(page)).toContainText('Ship date');
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Publish to the web' });
  await panel.getByRole('button', { name: 'Publish to the web' }).click();
  await expect(panel.getByRole('button', { name: 'Connect domain' })).toBeDisabled();
  await panel.getByLabel('Your own domain (optional)').fill('https://Notes.Example.test/');
  await panel.getByRole('button', { name: 'Connect domain' }).click();
  const box = panel.getByLabel('Own domain');
  await expect(box).toContainText('notes.example.test shows this page once its DNS points here.');
  await expect(box).toContainText('an A record for notes.example.test to 127.0.0.1'); // the app is open at an IP here, so it says A, not CNAME
  await expect(box.getByRole('link', { name: 'Open notes.example.test' })).toHaveAttribute('href', 'https://notes.example.test');
  await shot(page, '23-own-domain.png');

  const home = await getAs('notes.example.test', '/');
  expect(home.status).toBe(200);
  expect(home.body).toContain('Ship date is Friday');
  expect((await getAs('notes.example.test', '/api/tree')).status).toBe(404);

  // Disconnecting takes it down at once; a name that isn't a public domain is refused with the reason shown.
  await box.getByRole('button', { name: 'Disconnect domain' }).click();
  await expect(panel.getByLabel('Your own domain (optional)')).toBeVisible();
  expect((await getAs('notes.example.test', '/')).body).not.toContain('Ship date is Friday');
  await panel.getByLabel('Your own domain (optional)').fill('nas.local');
  await panel.getByRole('button', { name: 'Connect domain' }).click();
  await expect(panel.locator('.bad')).toContainText('Use a domain people can reach from the internet.');
  await panel.getByRole('button', { name: 'Unpublish' }).click();
  await expect(page.getByRole('button', { name: 'Publish', exact: true })).toBeVisible();
});

test('presence: two devices see each other on a page, a remote cursor shows a name, closing one removes it', async ({ browser }) => {
  const EDGE_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';
  const ctxA = await browser.newContext(); // headless Chrome on Linux
  const ctxB = await browser.newContext({ userAgent: EDGE_WIN }); // separate storage = separate device
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();
  await a.goto('/');
  await a.getByRole('button', { name: 'New page' }).first().click();
  await a.getByLabel('Page title').fill('Here together');
  await expect(editor(a)).toBeVisible();
  await a.keyboard.press('Enter');
  await a.keyboard.type('Shared notes');
  await waitSaved(a);
  // Nobody else yet.
  await expect(a.locator('.here')).toHaveCount(0);

  await b.goto(a.url());
  await expect(editor(b)).toContainText('Shared notes');
  const fromB = a.locator('.here-avatar[title="Edge on Windows"]');
  await expect(fromB).toBeVisible({ timeout: 10_000 });
  await expect(fromB).toHaveText('EW');
  await expect(fromB).toHaveCSS('color', 'rgb(255, 255, 255)');
  await expect(fromB).toHaveCSS('border-top-width', '1px');
  const fromA = b.locator('.here-avatar[title="Chrome on Linux"]');
  await expect(fromA).toHaveText('CL');
  await expect(b.locator('.here-avatar')).toHaveCount(1);

  // The same device in a second tab shows once, and does not show itself.
  const b2 = await ctxB.newPage();
  await b2.goto(a.url());
  await expect(editor(b2)).toContainText('Shared notes');
  await expect(b2.locator('.here-avatar')).toHaveCount(1);
  await expect(b2.locator('.here-avatar[title="Chrome on Linux"]')).toBeVisible();
  await expect(a.locator('.here-avatar')).toHaveCount(1);

  // Typing on A shows A's cursor with its name, in A's color, on B.
  await editor(a).getByText('Shared notes').click();
  await a.keyboard.press('End');
  await a.keyboard.type(' plus more');
  await expect(editor(b)).toContainText('Shared notes plus more', { timeout: 10_000 });
  const label = b.locator('.bn-collaboration-cursor__base[data-active] .bn-collaboration-cursor__label', { hasText: 'Chrome on Linux' });
  await a.keyboard.type('!');
  await expect(label).toBeVisible({ timeout: 5_000 });
  await expect(label).toHaveCSS('color', 'rgb(255, 255, 255)');
  const avatarColor = await fromA.evaluate((el) => getComputedStyle(el).backgroundColor);
  await expect(label).toHaveCSS('background-color', avatarColor);
  await shot(b, '30-presence.png');

  // Phone width in dark mode: the row fits without sideways scrolling, and "+N" appears past four people.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark' });
  const p = await phone.newPage();
  await p.goto(a.url());
  await expect(editor(p)).toContainText('Shared notes');
  await expect(p.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(p.locator('.here-avatar')).toHaveCount(2);
  const extra = await Promise.all([0, 1, 2].map(() => browser.newContext()));
  for (const ctx of extra) {
    const x = await ctx.newPage();
    await x.goto(a.url());
    await expect(editor(x)).toContainText('Shared notes');
  }
  // A sees B, the phone and three more: four avatars and "+1".
  await expect(a.locator('.here-avatar')).toHaveCount(5, { timeout: 10_000 });
  await expect(a.locator('.here-more')).toHaveText('+1');
  // The phone sees A, B and three more: on a narrow screen three avatars and "+2", still no sideways scroll.
  await expect(p.locator('.here-more')).toHaveText('+2', { timeout: 10_000 });
  await expect(p.locator('.here-avatar')).toHaveCount(4);
  expect(await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  // Every page button still fits on screen next to the avatars.
  const more = await p.getByRole('button', { name: 'More' }).boundingBox();
  expect(more!.x + more!.width).toBeLessThanOrEqual(382);
  await shot(p, '31-presence-phone-dark.png');
  for (const ctx of extra) await ctx.close();
  await phone.close();
  await expect(a.locator('.here-avatar')).toHaveCount(1, { timeout: 10_000 });

  // Closing one of B's two tabs keeps B; closing the device removes it.
  await b2.close();
  await a.waitForTimeout(500);
  await expect(fromB).toBeVisible();
  await ctxB.close();
  await expect(a.locator('.here-avatar')).toHaveCount(0, { timeout: 10_000 });
  await ctxA.close();
});

test('comments: select text, comment, reply, resolve; still there after reload; page discussion', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New page' }).first().click();
  await page.getByLabel('Page title').fill('Budget review');
  await expect(editor(page)).toBeVisible();
  await page.keyboard.press('Enter');
  await page.keyboard.type('The budget needs another look before Friday');
  await waitSaved(page);
  // Select a word: the formatting toolbar offers Comment.
  await editor(page).getByText('The budget needs').dblclick({ position: { x: 40, y: 8 } });
  const quote = await page.evaluate(() => window.getSelection()!.toString().trim());
  expect(quote.length).toBeGreaterThan(1);
  await page.locator('.bn-formatting-toolbar').getByRole('button', { name: 'Comment' }).click();
  const panel = page.getByRole('complementary', { name: 'Comments' });
  await panel.getByLabel('New comment').fill('Is 40k enough?');
  await panel.getByRole('button', { name: 'Comment', exact: true }).click();
  const thread = panel.locator('.c-thread[data-thread]').first();
  await expect(thread).toContainText('Is 40k enough?');
  await expect(thread.locator('.c-quote-text')).toHaveText(quote);
  await expect(thread.locator('.c-removed')).toHaveCount(0);
  // The commented text is highlighted in the page (without changing the page).
  await expect.poll(() => page.evaluate(() => (CSS as any).highlights.get('oyn-comment-active')?.size ?? 0)).toBe(1);
  await expect(page.getByRole('button', { name: /^Comments/ })).toContainText('1');
  // Reply.
  await thread.getByLabel('Reply').fill('Probably not, ask finance');
  await thread.getByRole('button', { name: 'Reply' }).click();
  await expect(thread.locator('.c-comment')).toHaveCount(2);
  // Edit your own reply.
  await thread.locator('.c-comment').nth(1).getByRole('button', { name: 'Edit' }).click();
  await thread.getByLabel('Edit comment').fill('Probably not, ask finance today');
  await thread.getByRole('button', { name: 'Save' }).click();
  await expect(thread.locator('.c-comment').nth(1)).toContainText('ask finance today');
  await expect(thread.locator('.c-comment').nth(1)).toContainText('edited');
  await shot(page, '32-comments.png');
  // Resolve: it moves to Resolved.
  await thread.getByRole('button', { name: 'Resolve' }).click();
  await expect(panel.locator('.c-thread[data-thread]')).toHaveCount(0);
  await panel.getByRole('tab', { name: 'Resolved' }).click();
  await expect(panel.locator('.c-thread[data-thread]')).toHaveCount(1);
  await expect(panel).toContainText('Resolved by');
  // Comment on the whole page, at its foot.
  const discussion = page.getByRole('region', { name: 'Discussion' });
  await discussion.getByLabel('Add a comment to this page').fill('Overall this looks right');
  await discussion.getByRole('button', { name: 'Comment' }).click();
  await expect(discussion.locator('.c-thread')).toContainText('Overall this looks right');
  // Reload: all still there.
  await page.reload();
  await expect(editor(page)).toContainText('another look');
  await expect(page.getByRole('region', { name: 'Discussion' })).toContainText('Overall this looks right');
  await page.getByRole('button', { name: /^Comments/ }).click();
  await page.getByRole('complementary', { name: 'Comments' }).getByRole('tab', { name: 'Resolved' }).click();
  const again = page.getByRole('complementary', { name: 'Comments' }).locator('.c-thread[data-thread]');
  await expect(again).toContainText('Is 40k enough?');
  await expect(again).toContainText('ask finance today');
  // Reopen, then delete the reply.
  await again.getByRole('button', { name: 'Reopen' }).click();
  await page.getByRole('complementary', { name: 'Comments' }).getByRole('tab', { name: 'Open' }).click();
  const open = page.getByRole('complementary', { name: 'Comments' }).locator('.c-thread[data-thread]', { hasText: 'Is 40k' });
  page.once('dialog', (d) => void d.accept());
  await open.locator('.c-comment').nth(1).getByRole('button', { name: 'Delete' }).click();
  await expect(open.locator('.c-comment')).toHaveCount(1);
  // Delete the text it was on: the thread stays, marked as on removed text.
  await editor(page).getByText('The budget needs').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+Home');
  await page.keyboard.type('Rewritten');
  await waitSaved(page);
  await expect(open.locator('.c-removed')).toHaveText('On removed text', { timeout: 15_000 });
  await page.getByRole('complementary', { name: 'Comments' }).getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('complementary', { name: 'Comments' })).toHaveCount(0);
});

test('@ mentions a person: a chip in the page, kept after reload, @Name in Markdown; and in a comment', async ({ page }) => {
  await page.goto('/');
  await page.locator('.tree a', { hasText: 'Budget review' }).click();
  await expect(editor(page)).toContainText('Rewritten');
  await editor(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Owner: @Own');
  await expect(page.locator('.bn-suggestion-menu-item', { hasText: 'Person' })).toBeVisible();
  await page.keyboard.press('Enter');
  await waitSaved(page);
  await expect(editor(page).locator('.person-mention')).toHaveText('@Owner');
  await page.reload();
  await expect(editor(page).locator('.person-mention')).toHaveText('@Owner');
  await expect
    .poll(() => {
      const f = path.resolve(DATA, 'markdown/Budget review.md');
      return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
    }, { timeout: 10_000 })
    .toContain('Owner: @Owner');
  // In a comment: type @, pick the person.
  const discussion = page.getByRole('region', { name: 'Discussion' });
  const box = discussion.getByLabel('Add a comment to this page');
  await box.fill('Over to ');
  await box.press('End');
  await box.pressSequentially('@Ow');
  await discussion.getByRole('option', { name: 'Owner' }).click();
  await box.pressSequentially('for sign-off');
  await discussion.getByRole('button', { name: 'Comment' }).click();
  await expect(discussion.locator('.c-body .person-mention')).toHaveText('@Owner');
  await expect(discussion).toContainText('Over to @Owner for sign-off');
  await shot(page, '33-person-mention.png');
});

test('comments on a phone: in the More menu, the panel fits, dark mode', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark' });
  const page = await ctx.newPage();
  await page.goto('/');
  await page.getByRole('button', { name: 'Open pages' }).click();
  await page.locator('.tree a', { hasText: 'Budget review' }).click();
  await expect(editor(page)).toContainText('Rewritten');
  await expect(page.locator('.bar-actions').getByRole('button', { name: /^Comments/ })).toBeHidden();
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: /^Comments/ }).click();
  const panel = page.getByRole('complementary', { name: 'Comments' });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Close' })).toBeInViewport({ ratio: 1 });
  await expect(panel.locator('.c-thread[data-thread]').first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await shot(page, '34-comments-phone-dark.png');
  await ctx.close();
});

test('inbox and a commenter: two people on their own server', async ({ browser }) => {
  // Turning on accounts changes the whole server, so this runs on a separate one with its own data folder.
  const { spawn } = await import('node:child_process');
  const port = Number(process.env.OYN_E2E_PORT || process.env.E2E_PORT || 3917) + 4; // +1 fake Notion, +2 fake Claude, +3 team tests
  const dir = path.resolve(`.data-e2e-team-${port}`);
  fs.rmSync(dir, { recursive: true, force: true });
  const server = spawn('node', ['dist/server.js'], { env: { ...process.env, OYN_DATA_DIR: dir, PORT: String(port) }, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  try {
    for (let i = 0; i < 100; i++) {
      if (await fetch(`${base}/api/health`).then((r) => r.ok, () => false)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const ownerCtx = await browser.newContext({ baseURL: base });
    const owner = await ownerCtx.newPage();
    expect((await owner.request.post('/api/setup', { data: { name: 'Olive', email: 'olive@example.com', password: 'owner-password-1' } })).ok()).toBe(true);
    const inv = await (await owner.request.post('/api/workspaces/default/invites', { data: { role: 'member' } })).json();
    const caraCtx = await browser.newContext({ baseURL: base });
    const cara = await caraCtx.newPage();
    expect((await cara.request.post(`/api/invites/${inv.token}/accept`, { data: { name: 'Cara', email: 'cara@example.com', password: 'member-password-1' } })).ok()).toBe(true);
    const caraId = (await (await cara.request.get('/api/session')).json()).me.id;
    // Olive writes a page and lets Cara comment on it (read-only editor for Cara).
    const pg = await (await owner.request.post('/api/pages', { data: { title: 'Launch plan', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'We launch on the first of March', styles: {} }] }] } })).json();
    expect((await owner.request.put(`/api/pages/${pg.id}/sharing`, { data: { subject: `user:${caraId}`, role: 'comment' } })).ok()).toBe(true);

    await cara.goto(`/p/${pg.id}`);
    await expect(editor(cara)).toContainText('first of March');
    await expect(editor(cara)).toHaveAttribute('contenteditable', 'false');
    await editor(cara).getByText('We launch on').dblclick({ position: { x: 30, y: 8 } });
    await cara.locator('.bn-formatting-toolbar').getByRole('button', { name: 'Comment' }).click();
    const panel = cara.getByRole('complementary', { name: 'Comments' });
    const box = panel.getByLabel('New comment');
    await box.pressSequentially('Can we move it? @Ol');
    await panel.getByRole('option', { name: 'Olive' }).click();
    await panel.getByRole('button', { name: 'Comment', exact: true }).click();
    await expect(panel.locator('.c-thread[data-thread]')).toContainText('Can we move it? @Olive');
    // A commenter can't resolve someone else's thread, but can resolve their own: the button shows.
    await expect(panel.getByRole('button', { name: 'Resolve' })).toBeVisible();

    // Olive's inbox shows it; opening it lands on the thread.
    await owner.goto('/');
    await expect(owner.locator('.inbox-link .inbox-count')).toHaveText('1');
    await owner.locator('.inbox-link').click();
    const item = owner.locator('.inbox-item').first();
    await expect(item).toContainText('Cara mentioned you in a comment on Launch plan');
    await expect(item).toContainText('Can we move it? @Olive');
    await item.click();
    await expect(owner.getByLabel('Page title')).toHaveValue('Launch plan');
    const ownerPanel = owner.getByRole('complementary', { name: 'Comments' });
    await expect(ownerPanel.locator('.c-thread.active')).toContainText('Can we move it?');
    await expect(owner.locator('.inbox-link .inbox-count')).toHaveCount(0);
    // Olive replies; Cara sees it appear without reloading, and gets an inbox item.
    await ownerPanel.locator('.c-thread.active').getByLabel('Reply').fill('Yes, the 15th');
    await ownerPanel.locator('.c-thread.active').getByRole('button', { name: 'Reply' }).click();
    await expect(panel.locator('.c-thread[data-thread]')).toContainText('Yes, the 15th', { timeout: 10_000 });
    await cara.goto('/inbox');
    await expect(cara.locator('.inbox-item.unread')).toContainText('Olive replied to a comment on Launch plan');
    await cara.getByRole('button', { name: 'Mark all as read' }).click();
    await expect(cara.locator('.inbox-item.unread')).toHaveCount(0);
    await expect(cara.locator('.inbox-link .inbox-count')).toHaveCount(0);
    await shot(cara, '35-inbox.png');
    await ownerCtx.close();
    await caraCtx.close();
  } finally {
    server.kill();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('connect apps: connector address, copy, create and revoke an API token', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  await openSettings(page);
  await page.locator('.side-foot a', { hasText: 'Connect apps' }).click();
  await expect(page).toHaveURL(/\/connect$/);
  await expect(page.getByRole('heading', { name: 'Connect apps', level: 1 })).toBeVisible();
  const addr = page.getByRole('textbox', { name: 'Connector address' });
  await expect(addr).toHaveValue(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
  // no public address set, and this one is on this computer only
  await expect(page.getByText(/needs a public https address/)).toBeVisible();
  await expect(page.getByText(/on the web can’t reach this address/)).toBeVisible();
  await page.getByRole('button', { name: 'Copy connector address' }).click();
  await expect(page.locator('.copy-btn', { hasText: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(await addr.inputValue());
  await expect(page.getByLabel('Claude Code command', { exact: true })).toHaveText(`claude mcp add --transport http own-your-notes ${await addr.inputValue()}`);
  await expect(page.getByText('No apps connected yet.')).toBeVisible();

  // create a Read and write token
  const form = page.getByRole('form', { name: 'New API token' });
  await form.getByLabel('Name').fill('Sync script');
  await form.getByLabel('Access').selectOption({ label: 'Read and write' });
  await form.getByLabel('Expires').selectOption({ label: 'In 30 days' });
  await form.getByRole('button', { name: 'Create token' }).click();
  const shown = page.locator('code[aria-label="New API token"]');
  await expect(shown).toHaveText(/^oyn_\S{20,}$/);
  const token = (await shown.textContent())!;
  await expect(page.getByText(/Copy it now\. It won.t be shown again\./)).toBeVisible();
  await page.getByRole('button', { name: 'Copy API token' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(token);
  const row = page.getByRole('list', { name: 'API tokens' }).getByRole('listitem').filter({ hasText: 'Sync script' });
  await expect(row).toContainText(`…${token.slice(-4)}`);
  await expect(row).toContainText('Read and write');
  await expect(row).toContainText('Never used');
  await expect(row).toContainText('Expires');
  await shot(page, '15-connect-apps.png');

  // the token really works on the public API, and the list then shows it was used
  const me = await page.request.get('/api/v1/me', { headers: { Authorization: `Bearer ${token}` } });
  expect(me.status()).toBe(200);
  expect((await me.json()).scopes).toEqual(['read', 'write']);

  // the token is shown once: gone after a reload, still listed
  await page.reload();
  await expect(page.getByText(token)).toHaveCount(0);
  await expect(row).toBeVisible();
  await expect(row).not.toContainText('Never used');
  page.once('dialog', (d) => d.accept());
  await row.getByRole('button', { name: 'Revoke' }).click();
  await expect(row).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'API tokens' })).toBeVisible();
  await expect(row).toHaveCount(0);
  expect((await page.request.get('/api/v1/me', { headers: { Authorization: `Bearer ${token}` } })).status()).toBe(401);
});

test('connect an AI app with OAuth: consent page, it shows under Connected apps, Sign out stops it', async ({ page }) => {
  // The app registers itself, like Claude does.
  const callback = 'http://127.0.0.1:9/callback';
  const reg = await page.request.post('/oauth/register', { data: { client_name: 'Claude', redirect_uris: [callback], token_endpoint_auth_method: 'none' } });
  expect(reg.status()).toBe(201);
  const clientId = (await reg.json()).client_id;
  const verifier = 'v'.repeat(20) + Math.random().toString(36).slice(2) + 'x'.repeat(30);
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  // The person sees the consent page in their browser and presses Allow.
  let code = '';
  await page.route('http://127.0.0.1:9/**', (r) => {
    code = new URL(r.request().url()).searchParams.get('code') ?? '';
    return r.fulfill({ body: 'back in the app' });
  });
  const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: callback, code_challenge: challenge, code_challenge_method: 'S256', state: 's1', scope: 'read write' });
  await page.goto('/oauth/authorize?' + q);
  await expect(page.getByText('Claude', { exact: false }).first()).toBeVisible();
  await expect(page.getByText('127.0.0.1')).toBeVisible();
  await expect(page.getByRole('checkbox')).toBeChecked();
  await page.getByRole('button', { name: 'Allow' }).click();
  await expect(page.getByText('back in the app')).toBeVisible();
  expect(code).not.toBe('');
  const tok = await page.request.post('/oauth/token', { form: { grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: callback, code_verifier: verifier } });
  expect(tok.status()).toBe(200);
  const access = (await tok.json()).access_token as string;

  // The app can use the MCP server: list its tools.
  const auth = { Authorization: `Bearer ${access}`, Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' };
  const init = await page.request.post('/mcp', { headers: auth, data: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } } } });
  expect(init.status()).toBe(200);
  const tools = await page.request.post('/mcp', { headers: { ...auth, 'MCP-Protocol-Version': '2025-11-25' }, data: { jsonrpc: '2.0', id: 2, method: 'tools/list' } });
  expect((await tools.json()).result.tools.map((t: { name: string }) => t.name)).toContain('create_page');

  // It is listed under Connected apps; Sign out stops it.
  await page.goto('/connect');
  const app = page.getByRole('list', { name: 'Connected apps' }).getByRole('listitem').filter({ hasText: 'Claude' });
  await expect(app).toContainText('Read and write');
  await app.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByText('No apps connected yet.')).toBeVisible();
  expect((await page.request.get('/api/v1/me', { headers: { Authorization: `Bearer ${access}` } })).status()).toBe(401);
});

test('connect apps on a phone has no sideways scrolling', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto('/connect');
  await expect(page.getByRole('heading', { name: 'Connect apps', level: 1 })).toBeVisible();
  const form = page.getByRole('form', { name: 'New API token' });
  await form.getByLabel('Name').fill('Phone check');
  await form.getByRole('button', { name: 'Create token' }).click();
  await expect(page.locator('code[aria-label="New API token"]')).toHaveText(/^oyn_/);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await shot(page, '16-connect-apps-phone.png');
  // tidy up so later runs start clean
  page.once('dialog', (d) => d.accept());
  await page.getByRole('list', { name: 'API tokens' }).getByRole('listitem').filter({ hasText: 'Phone check' }).getByRole('button', { name: 'Revoke' }).click();
  await expect(page.getByText('No API tokens yet.')).toBeVisible();
  await ctx.close();
});

test("Notion's keyboard shortcuts: block types, check a to-do, duplicate, toggle, link, comment", async ({ page }) => {
  // Windows/Linux keys (Ctrl+Shift+number); Mac uses Cmd+Option+number through the same code.
  await page.goto('/');
  await page.getByRole('button', { name: 'New page' }).first().click();
  await page.getByLabel('Page title').fill('Shortcut practice');
  await expect(editor(page)).toBeVisible();
  await page.keyboard.press('Enter');
  const types = () => editor(page).evaluate((el) => [...el.querySelectorAll('.bn-block-content')].map((n) => `${n.getAttribute('data-content-type')}${n.getAttribute('data-level') ?? ''}:${n.textContent}`));
  const expected: Record<string, string> = { '1': 'heading', '2': 'heading2', '3': 'heading3', '4': 'checkListItem', '5': 'bulletListItem', '6': 'numberedListItem', '7': 'toggleListItem', '8': 'codeBlock', '0': 'paragraph' };
  await page.keyboard.type('Underwriting');
  for (const [d, type] of Object.entries(expected)) {
    await page.keyboard.press(`Control+Shift+${d}`);
    await expect.poll(types).toEqual([`${type}:Underwriting`]);
  }
  // Cmd/Ctrl+Enter checks a to-do.
  await page.keyboard.press('Control+Shift+4');
  await page.keyboard.press('Control+Enter');
  await expect(editor(page).locator('.bn-block-content[data-content-type="checkListItem"] input[type=checkbox]')).toBeChecked();
  await page.keyboard.press('Control+Shift+0');
  // Cmd/Ctrl+D duplicates the block and moves to the copy.
  await page.keyboard.press('Control+d');
  await page.keyboard.type(' copy');
  await expect.poll(types).toEqual(['paragraph:Underwriting', 'paragraph:Underwriting copy']);
  // "> " starts a toggle, '" ' a quote, like Notion.
  await page.keyboard.press('Enter');
  await page.keyboard.type('> Assumptions');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter'); // Enter on an empty toggle turns it back into text, as in Notion
  await page.keyboard.type('" Buy low');
  await expect.poll(async () => (await types()).slice(2)).toEqual(['toggleListItem:Assumptions', 'quote:Buy low']);
  // With text selected, Ctrl+K edits a link instead of opening search.
  await waitSaved(page);
  await editor(page).locator('.bn-inline-content', { hasText: 'Buy low' }).dblclick();
  await expect(page.locator('.bn-formatting-toolbar')).toBeVisible();
  await page.keyboard.press('Control+k');
  const url = page.getByPlaceholder('Edit URL');
  await expect(url).toBeVisible();
  await expect(page.getByRole('dialog', { name: /search/i })).toHaveCount(0);
  await url.fill('https://example.com/');
  await url.press('Enter');
  await expect(editor(page).locator('a[href="https://example.com/"]')).toBeVisible();
  // Ctrl+Shift+M comments on the selection.
  await editor(page).locator('.bn-inline-content', { hasText: 'Underwriting copy' }).dblclick();
  await page.keyboard.press('Control+Shift+m');
  await expect(page.locator('.comments-panel, aside').getByPlaceholder(/Add a comment/).first()).toBeVisible();
  await waitSaved(page);
  await page.reload();
  await expect.poll(async () => (await types()).slice(0, 4)).toEqual(['paragraph:Underwriting', 'paragraph:Underwriting copy', 'toggleListItem:Assumptions', 'quote:Buy low']);
});

test('~text~ strikes through, + links a page, Esc selects a block for Backspace or Ctrl+D', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New page' }).first().click();
  await page.getByLabel('Page title').fill('Plus target');
  await waitSaved(page);
  await page.getByRole('button', { name: 'New page' }).first().click();
  await page.getByLabel('Page title').fill('Markup practice');
  await expect(editor(page)).toBeVisible();
  await page.keyboard.press('Enter');
  const types = () => editor(page).evaluate((el) => [...el.querySelectorAll('.bn-block-content')].map((n) => `${n.getAttribute('data-content-type')}:${n.textContent}`));
  await page.keyboard.type('keep ~gone~ and 2~3 stays');
  await expect(editor(page).locator('s')).toHaveText('gone');
  await expect(editor(page).locator('s')).toHaveCount(1);
  // "+" after a number is maths, not a menu.
  await page.keyboard.press('Enter');
  await page.keyboard.type('2+2 ');
  await expect(page.locator('.bn-suggestion-menu')).toHaveCount(0);
  await page.keyboard.press('Enter');
  await page.keyboard.type('+Plus targ');
  await expect(page.locator('.bn-suggestion-menu')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(editor(page).locator('a.mention', { hasText: 'Plus target' })).toBeVisible();
  // Esc selects the block; Ctrl+D copies it; Esc + Backspace deletes it.
  await page.keyboard.press('Enter');
  await page.keyboard.type('Block to drop');
  await page.keyboard.press('Escape');
  await expect(editor(page).locator('.ProseMirror-selectednode')).toHaveCount(1);
  await page.keyboard.press('Control+d');
  await expect.poll(async () => (await types()).filter((t) => t.endsWith('Block to drop')).length).toBe(2);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Backspace');
  await expect.poll(async () => (await types()).filter((t) => t.endsWith('Block to drop')).length).toBe(1);
  await waitSaved(page);
  await page.reload();
  await expect(editor(page).locator('s')).toHaveText('gone');
  await expect(editor(page).locator('a.mention', { hasText: 'Plus target' })).toBeVisible();
  await expect.poll(async () => (await types()).filter((t) => t.endsWith('Block to drop')).length).toBe(1);
});

test('home says what this is and gives three first steps; the welcome can be hidden', async ({ page }) => {
  await page.goto('/');
  const welcome = page.locator('.welcome');
  await expect(welcome.getByRole('heading', { level: 1 })).toHaveText('Write a page, or bring your Notion over');
  await expect(welcome).toContainText('Pages and databases like Notion');
  await expect(welcome.getByRole('heading', { level: 3 })).toHaveText(['Write a page', 'Try a database', 'Bring your Notion over']);
  await expect(page.getByRole('heading', { name: 'Recently edited' })).toBeVisible();
  await expect(page.locator('.cards')).not.toBeEmpty();
  // "Saved" means nothing on the home screen, and the empty bar is gone on a wide screen.
  await expect(page.locator('.save')).toHaveCount(0);
  await expect(page.locator('.topbar')).toBeHidden();
  await shot(page, '01b-home-welcome.png');
  // Each step does what it says.
  await welcome.getByRole('button', { name: 'Import from Notion' }).click();
  await expect(page).toHaveURL(/\/import$/);
  await page.goto('/');
  await welcome.getByRole('button', { name: 'Make a database' }).click();
  await expect(page).toHaveURL(/\/p\//);
  await expect(page.locator('.db')).toBeVisible();
  await expect(page.locator('.save')).toBeVisible();
  await page.goto('/');
  await welcome.getByRole('button', { name: 'Write a page' }).click();
  await expect(page.getByLabel('Page title')).toBeVisible();
  await page.goto('/');
  await page.getByRole('button', { name: 'Hide this welcome' }).click();
  await expect(page.locator('.welcome')).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Recently edited' })).toBeVisible();
  await expect(page.locator('.welcome')).toHaveCount(0);
});

test('a page is mostly writing: no empty comment box, Saved floats in the corner, empty versions are named', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const res = await page.request.post('/api/pages', { data: { title: '' } });
  const p = (await res.json()) as { id: string };
  await page.goto(`/p/${p.id}`);
  await page.getByLabel('Page title').fill('Quiet page');
  await editor(page).click();
  await page.keyboard.type('Just the words.');
  await waitSaved(page);
  // The save badge doesn't take a row of its own: the page bar starts at the top.
  const bar = (await page.locator('.page-bar').boundingBox())!;
  expect(bar.y).toBeLessThan(20);
  const badge = (await page.locator('.save').boundingBox())!;
  const more = (await page.locator('.page-bar').getByRole('button', { name: 'More' }).boundingBox())!;
  expect(badge.x).toBeGreaterThan(more.x + more.width);
  // No comments yet: no "Discussion" heading and no Comment button, just one faint line.
  const disc = page.getByRole('region', { name: 'Discussion' });
  await expect(disc.getByRole('heading')).toHaveCount(0);
  await expect(disc.getByRole('button', { name: 'Comment' })).toHaveCount(0);
  await disc.getByLabel('Add a comment to this page').fill('First thought');
  await disc.getByRole('button', { name: 'Comment' }).click();
  await expect(disc.getByRole('heading', { name: 'Discussion' })).toBeVisible();
  await expect(disc.locator('.c-thread')).toContainText('First thought');
  await shot(page, 'quiet-page.png');
  // History says which version had nothing in it. (Wait for the live edit to land as a version first.)
  await expect.poll(async () => ((await (await page.request.get(`/api/pages/${p.id}/history`)).json()) as { size: number }[])[0].size, { timeout: 15_000 }).toBeGreaterThan(2);
  await page.getByRole('button', { name: 'History' }).click();
  await expect(page.locator('.history-list li', { hasText: 'Empty page' }).first()).toBeVisible();
  await expect(page.locator('.history-list li').first()).not.toContainText('Empty page');
});

test('sidebar: settings fold into one Settings row that remembers, and opens on its own screens', async ({ page }) => {
  await page.goto('/');
  const foot = page.locator('.side-foot');
  const settings = page.getByRole('button', { name: 'Settings', exact: true });
  await expect(settings).toHaveAttribute('aria-expanded', 'false');
  // Day-to-day links stay out; the set-once ones are folded away.
  await expect(foot.getByRole('link', { name: 'Trash' })).toBeVisible();
  await expect(foot.getByRole('link', { name: 'Templates' })).toBeVisible();
  for (const name of ['People', 'Backups and export', 'Connect apps', 'AI settings']) await expect(foot.getByRole('link', { name })).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Theme' })).toHaveCount(0);
  await settings.click();
  for (const name of ['People', 'Backups and export', 'Connect apps', 'AI settings']) await expect(foot.getByRole('link', { name })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Theme' })).toBeVisible();
  await page.reload();
  await expect(settings).toHaveAttribute('aria-expanded', 'true');
  await settings.click();
  await expect(settings).toHaveAttribute('aria-expanded', 'false');
  // Going straight to one of its screens shows where you are.
  await page.goto('/safety');
  await expect(settings).toHaveAttribute('aria-expanded', 'true');
  await expect(foot.getByRole('link', { name: 'Backups and export' })).toHaveClass(/here/);
});

test('New database starts with Name, Status and Date, so Board and Calendar work at once', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New database' }).click();
  await page.getByLabel('Page title').fill('Starter check');
  await expect(page.locator('.db-table thead th')).toContainText(['Name', 'Status', 'Date']);
  const id = page.url().split('/p/')[1];
  const db = await (await page.request.get('/api/databases/' + id)).json();
  expect(db.page.schema.map((c: { name: string; type: string }) => `${c.name}:${c.type}`)).toEqual(['Name:title', 'Status:status', 'Date:date']);
  // A database made through the API stays exactly as asked: just Name.
  const plain = await (await page.request.post('/api/pages', { data: { kind: 'database', title: 'Plain' } })).json();
  expect(plain.schema.map((c: { name: string }) => c.name)).toEqual(['Name']);
});
