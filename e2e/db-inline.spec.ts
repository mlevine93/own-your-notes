import { test, expect, type Page, type Locator } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

// Inline databases and linked views: a database shown inside a page (the "database" editor block).
const DATA = `.data-e2e-${process.env.OYN_E2E_PORT || process.env.E2E_PORT || 3917}`;
const shots = process.env.SHOTS_DIR;
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: path.join(shots, name), fullPage: false });
};
// The page's own editor, not the one inside a synced block.
const editor = (page: Page) => page.locator('.doc .bn-editor:not(.synced .bn-editor)');
const waitSaved = (page: Page) => expect(page.locator('.save')).toHaveText('Saved', { timeout: 10_000 });
const dbBlocks = (page: Page) => editor(page).locator('.dbblock');
const titleInputs = (block: Locator) => block.locator('.db-table tbody tr td:first-child input');
const PAGE = 'Inline DB page';
const SOURCE = 'Linked source';

test.describe.configure({ mode: 'serial' });

/** Types a row into the inline table with the keyboard, so keys must reach the cell, not the page. */
async function addRow(page: Page, block: Locator, title: string, units: string) {
  const rows = block.locator('.db-table tbody tr');
  const n = await rows.count();
  await block.getByRole('button', { name: 'New row', exact: true }).click();
  await expect(rows).toHaveCount(n + 1);
  const row = rows.last();
  await row.locator('input').first().click();
  await page.keyboard.type(title + 'x');
  await page.keyboard.press('Backspace'); // Backspace edits the cell; it never deletes page blocks
  await page.keyboard.press('Enter');
  await row.locator('input[type=number]').click();
  await page.keyboard.type(units);
  await page.keyboard.press('Enter');
}

const pageId = async (page: Page, title: string) => {
  const tree = await (await page.request.get('/api/tree')).json();
  return tree.find((t: any) => t.title === title && t.kind === 'page').id as string;
};
const content = async (page: Page, id: string) => (await (await page.request.get(`/api/pages/${id}`)).json()).content as any[];
const openPage = async (page: Page, title: string) => {
  await page.goto('/');
  await page.locator('.tree a', { hasText: title }).first().click();
  await expect(page.getByLabel('Page title')).toHaveValue(title);
};

test('inline database: create it from /, add a column and rows, text around it is kept after reload', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New page' }).first().click();
  await page.getByLabel('Page title').fill(PAGE);
  await expect(editor(page)).toBeVisible();
  await page.keyboard.press('Enter');
  await page.keyboard.type('Text above the database');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/database');
  await page.getByText('Database - inline', { exact: true }).click();
  const block = dbBlocks(page).first();
  await expect(block.locator('.dbblock-title')).toHaveText('Untitled database');

  // A column, through the database's own dialog.
  await block.getByRole('button', { name: 'Add column' }).first().click();
  await page.getByLabel('Name', { exact: true }).fill('Units');
  await page.getByLabel('Type').selectOption('number');
  await page.getByLabel('Number format').selectOption('number'); // plain, so the cell is a box to type in
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(block.locator('.db-table thead')).toContainText('Units');

  await addRow(page, block, 'Oak Ridge', '120');
  await addRow(page, block, 'Pine Court', '340');
  await expect(titleInputs(block)).toHaveCount(2);

  // Back to the page text: write below the database.
  await editor(page).getByText('Text above the database').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('Text below the database');
  await waitSaved(page);

  const id = await pageId(page, PAGE);
  // The server stores the live document a moment after the device has it (it batches for ~1.5s).
  let dbId = '';
  await expect
    .poll(async () => (dbId = (await content(page, id)).find((b) => b.type === 'database')?.props.dbId ?? ''), { timeout: 15_000 })
    .toBeTruthy();
  await expect
    .poll(async () => (await (await page.request.get('/api/databases/' + dbId)).json()).rows.map((r: any) => r.title))
    .toEqual(['Oak Ridge', 'Pine Court']);
  // What was typed in cells went to the database only, not into the page text.
  await expect.poll(async () => JSON.stringify(await content(page, id))).toContain('Text below the database');
  expect(JSON.stringify(await content(page, id))).not.toContain('Oak Ridge');
  await shot(page, '30-inline-database.png');

  await page.reload();
  await expect(editor(page)).toContainText('Text above the database');
  await expect(editor(page)).toContainText('Text below the database');
  const again = dbBlocks(page).first();
  await expect(again.locator('.db-table thead')).toContainText('Units');
  await expect(titleInputs(again)).toHaveCount(2);
  await expect(titleInputs(again).nth(0)).toHaveValue('Oak Ridge');
  await expect(titleInputs(again).nth(1)).toHaveValue('Pine Court');
  await expect(again.locator('.db-table tbody tr').nth(1).locator('input[type=number]')).toHaveValue('340');
  // Order in the stored page: text, database, text.
  const outline = (await content(page, id))
    .map((b) => (b.type === 'paragraph' ? (b.content ?? []).map((c: any) => c.text ?? '').join('') : b.type))
    .filter(Boolean);
  expect(outline).toEqual(['Text above the database', 'database', 'Text below the database']);

  // The database is a page inside this page in the sidebar.
  const tree = await (await page.request.get('/api/tree')).json();
  expect(tree.find((t: any) => t.id === dbId)).toMatchObject({ parent_id: id, kind: 'database', title: 'Untitled database' });
  const node = page.locator('ul[role=tree] li[role=treeitem]').filter({ has: page.locator('.node-title', { hasText: new RegExp(`^${PAGE}$`) }) }).first();
  if ((await node.getAttribute('aria-expanded')) === 'false') await node.locator('.twisty').first().click();
  await expect(node.locator('ul[role=group]').first()).toContainText('Untitled database');

  // The title opens the database as a full page.
  await again.locator('.dbblock-title').click();
  await expect(page.getByLabel('Page title')).toHaveValue('Untitled database');
  await expect(page.locator('.db-table tbody tr')).toHaveCount(2);
  await page.locator('.crumbs a', { hasText: PAGE }).click();
  await expect(dbBlocks(page)).toHaveCount(1);

  // The Markdown copy links to the CSV and shows the rows as a table.
  const md = () => {
    const f = path.resolve(DATA, `markdown/${PAGE}.md`);
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
  };
  await expect.poll(md, { timeout: 15_000 }).toContain('[Untitled database](Inline%20DB%20page/Untitled%20database.csv)');
  await expect.poll(md, { timeout: 15_000 }).toMatch(/\|\s*Pine Court\s*\|\s*340\s*\|/);
  expect(md()).toMatch(/\|\s*Name\s*\|\s*Units\s*\|/);
  expect(md()).toMatch(/\|\s*Oak Ridge\s*\|\s*120\s*\|/);
  expect(md().indexOf('Text above the database')).toBeLessThan(md().indexOf('[Untitled database]'));
  expect(md().indexOf('Pine Court')).toBeLessThan(md().indexOf('Text below the database'));
  await expect.poll(() => fs.existsSync(path.resolve(DATA, `markdown/${PAGE}/Untitled database.csv`)), { timeout: 15_000 }).toBe(true);
});

test('linked view of another database shows its rows; deleting the block keeps the database', async ({ page }) => {
  // A database elsewhere, with one row.
  await page.goto('/');
  await page.getByRole('button', { name: 'New database' }).click();
  await page.getByLabel('Page title').fill(SOURCE);
  await page.getByLabel('Page title').press('Tab');
  await expect(page.locator('.tree')).toContainText(SOURCE);
  const srcId = page.url().split('/p/')[1];
  await page.getByRole('button', { name: 'New row', exact: true }).click();
  const r = page.locator('.db-table tbody tr').last();
  await r.locator('input').first().fill('Elm Flats');
  await r.locator('input').first().press('Enter');
  await expect.poll(async () => (await (await page.request.get('/api/databases/' + srcId)).json()).rows.map((x: any) => x.title)).toEqual(['Elm Flats']);

  await openPage(page, PAGE);
  await expect(dbBlocks(page)).toHaveCount(1);
  await editor(page).getByText('Text below the database').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type(`/linked view of ${SOURCE}`);
  await page.getByText(`Linked view of ${SOURCE}`, { exact: true }).click();
  await expect(dbBlocks(page)).toHaveCount(2);
  const linked = dbBlocks(page).filter({ has: page.locator('.dbblock-title', { hasText: SOURCE }) });
  await expect(titleInputs(linked)).toHaveCount(1);
  await expect(titleInputs(linked).first()).toHaveValue('Elm Flats');
  // An edit in the linked view goes to the database itself.
  await titleInputs(linked).first().click();
  await page.keyboard.press('End');
  await page.keyboard.type(' West');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await (await page.request.get('/api/databases/' + srcId)).json()).rows.map((x: any) => x.title)).toEqual(['Elm Flats West']);
  await waitSaved(page);
  const id = await pageId(page, PAGE);
  await expect.poll(async () => (await content(page, id)).filter((b) => b.type === 'database').map((b) => b.props.dbId)).toContain(srcId);
  await shot(page, '31-linked-view.png');

  // Delete the linked view block from the block menu.
  await linked.locator('.dbblock-title').hover();
  await page.getByRole('button', { name: 'Open block menu' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(dbBlocks(page)).toHaveCount(1);
  await waitSaved(page);
  await expect.poll(async () => (await content(page, id)).filter((b) => b.type === 'database').map((b) => b.props.dbId)).not.toContain(srcId);
  // The database and its row are still there.
  const d = await (await page.request.get('/api/databases/' + srcId)).json();
  expect(d.rows.map((x: any) => x.title)).toEqual(['Elm Flats West']);
  await expect(page.getByRole('tree', { name: 'All pages' })).toContainText(SOURCE);
  await expect(editor(page)).toContainText('Text below the database');
});

test('a database moved to the trash shows a plain note in the page with a link to the trash', async ({ page }) => {
  await openPage(page, PAGE);
  // Show the trashed database in a linked view, then trash it.
  await editor(page).getByText('Text below the database').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type(`/linked view of ${SOURCE}`);
  await page.getByText(`Linked view of ${SOURCE}`, { exact: true }).click();
  await expect(dbBlocks(page)).toHaveCount(2);
  await waitSaved(page);
  const tree = await (await page.request.get('/api/tree')).json();
  const srcId = tree.find((t: any) => t.title === SOURCE).id;
  expect((await page.request.delete(`/api/pages/${srcId}`)).ok()).toBe(true);
  await page.reload();
  const note = editor(page).locator('.dbblock-missing');
  await expect(note).toContainText(`The database “${SOURCE}” is in the trash.`);
  await note.getByRole('link', { name: 'Open the trash' }).click();
  await expect(page).toHaveURL(/\/trash$/);
  await expect(page.locator('body')).toContainText(SOURCE);
});

test('a second device sees the inline database in the page', async ({ browser }) => {
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext(); // separate storage = separate device
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();
  await openPage(a, PAGE);
  await b.goto(a.url());
  for (const p of [a, b]) {
    const block = dbBlocks(p).filter({ has: p.locator('.dbblock-title', { hasText: 'Untitled database' }) });
    await expect(titleInputs(block)).toHaveCount(2);
    await expect(titleInputs(block).first()).toHaveValue('Oak Ridge');
  }
  // Live: text typed on one device below the database shows on the other.
  await editor(a).getByText('Text above the database').click();
  await a.keyboard.press('End');
  await a.keyboard.type(' LIVE-A');
  await expect(editor(b)).toContainText('Text above the database LIVE-A', { timeout: 10_000 });
  await expect(dbBlocks(b).filter({ has: b.locator('.dbblock-title', { hasText: 'Untitled database' }) })).toHaveCount(1);
  await ctxA.close();
  await ctxB.close();
});

test('phone width: the page with an inline database has no sideways scrolling', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto('/');
  await page.getByRole('button', { name: 'Open pages' }).click();
  await page.locator('.tree a', { hasText: PAGE }).first().click();
  const block = dbBlocks(page).filter({ has: page.locator('.dbblock-title', { hasText: 'Untitled database' }) });
  await expect(titleInputs(block)).toHaveCount(2);
  await page.waitForTimeout(400); // let the drawer finish closing
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await shot(page, '32-inline-database-phone.png');
  await ctx.close();
});

test('a linked view opens on its own view (as imported from Notion), and switching tabs there sticks after reload', async ({ page }) => {
  await page.goto('/');
  const db = await (await page.request.post('/api/pages', { data: { title: 'Viewed source', kind: 'database' } })).json();
  const put = await page.request.put(`/api/databases/${db.id}/views`, {
    data: { views: [{ id: 'table', name: 'Everything', type: 'table' }, { id: 'notion-needs', name: 'Needs you', type: 'list' }] },
  });
  expect(put.ok()).toBeTruthy();
  const host = await (await page.request.post('/api/pages', { data: {
    title: 'Dashboard with a linked view',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Above the view', styles: {} }], children: [] },
      { type: 'database', props: { dbId: db.id, viewId: 'notion-needs' }, children: [] },
    ],
  } })).json();
  await page.goto(`/p/${host.id}`);
  const block = dbBlocks(page).first();
  await expect(block.locator('.dbblock-title')).toHaveText('Viewed source');
  await expect(block.getByRole('tab', { name: 'Needs you' })).toHaveAttribute('aria-selected', 'true');
  // The database opened on its own page still starts on its first view.
  await page.goto(`/p/${db.id}`);
  await expect(page.getByRole('tab', { name: 'Everything' })).toHaveAttribute('aria-selected', 'true');
  // Picking another view in the block is remembered for that block.
  await page.goto(`/p/${host.id}`);
  await dbBlocks(page).first().getByRole('tab', { name: 'Everything' }).click();
  await page.reload();
  await expect(dbBlocks(page).first().getByRole('tab', { name: 'Everything' })).toHaveAttribute('aria-selected', 'true');
});
