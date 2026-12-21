// What someone meets in their first ten minutes, on a server with nothing in it yet.
import { test, expect, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const port = Number(process.env.OYN_E2E_PORT || process.env.E2E_PORT || 3917) + 20;
const base = `http://127.0.0.1:${port}`;
let server: ChildProcess;

test.use({ baseURL: base });
test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const dir = path.resolve(`.data-e2e-first-${port}`);
  fs.rmSync(dir, { recursive: true, force: true });
  server = spawn('node', ['dist/server.js'], { env: { ...process.env, OYN_DATA_DIR: dir, PORT: String(port) }, stdio: 'ignore' });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${base}/api/health`).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('first-use test server did not start');
});
test.afterAll(() => void server?.kill());

const titles = (page: Page) => page.locator('.db-table tbody .title-cell input.cell').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));

test('first import: the result is on screen, opens the pages, and links work both ways', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Import from Notion' }).click();
  await page.locator('input[type=file]').setInputFiles(path.resolve('test/fixtures/notion-markdown-export.zip'));
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.locator('.report')).toContainText('8 pages', { timeout: 30_000 });
  const openPages = page.getByRole('button', { name: 'Open imported pages' });
  await expect(openPages).toBeInViewport();
  await openPages.click();
  await expect(page.getByLabel('Page title')).toHaveValue('Getting Started on Mobile');

  // Home links to My tasks, so My tasks says so, and that leads back.
  const side = page.locator('.sidebar');
  await side.getByRole('link', { name: 'Home', exact: true }).click();
  await page.locator('.doc .bn-editor a', { hasText: 'My tasks' }).click();
  await expect(page.getByLabel('Page title')).toHaveValue('My tasks');
  const from = page.getByRole('region', { name: 'Linked from' });
  await expect(from.getByRole('link')).toHaveText(['Home']);
  await from.getByRole('link', { name: 'Home' }).click();
  await expect(page.getByLabel('Page title')).toHaveValue('Home');
  // Two views Notion left out of the export keep their name, without a link that goes nowhere.
  await expect(page.locator('.doc .bn-editor')).toContainText('Untitled');
  await expect(page.locator('.doc .bn-editor a', { hasText: 'Untitled' })).toHaveCount(0);
});

test('a dead address says the page is not there, and does not offer to request access', async ({ page }) => {
  await page.goto(`/p/Home%20${'a'.repeat(32)}/Untitled%20${'b'.repeat(32)}.csv`);
  await expect(page.getByRole('heading', { name: 'Can’t open this page' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Request access' })).toHaveCount(0);
});

test('a new row is ready for its name in every view that lists names', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New database' }).click();
  await page.getByLabel('Page title').fill('Errands');
  await page.getByRole('button', { name: 'New row' }).click();
  const first = page.locator('.db-table tbody .title-cell input.cell').first();
  await expect(first).toBeFocused();
  await page.keyboard.type('Buy oat milk');
  await page.keyboard.press('Enter');
  expect(await titles(page)).toEqual(['Buy oat milk']);

  let n = 1;
  for (const [view, scope] of [['Board', '.board'], ['List', '.list-view'], ['Gallery', '.gallery']] as const) {
    await page.getByRole('button', { name: '+ Add view' }).click();
    await page.getByText(view, { exact: true }).last().click();
    const box = page.locator(scope);
    await box.getByRole('button', { name: '+ New', exact: true }).first().click();
    await expect(box.getByLabel('Name', { exact: true })).toBeFocused();
    await page.keyboard.type(`From the ${view} view`);
    await page.keyboard.press('Enter');
    await expect(box.getByRole('link', { name: `From the ${view} view` })).toBeVisible();
    n++;
  }
  await expect(page.locator('.save')).toHaveText('Saved');
  await page.reload();
  await page.getByRole('tab', { name: 'Table', exact: true }).click();
  await expect(page.locator('.db-table tbody .title-cell')).toHaveCount(n);
  expect((await titles(page)).sort()).toEqual(['Buy oat milk', 'From the Board view', 'From the Gallery view', 'From the List view']);
});
