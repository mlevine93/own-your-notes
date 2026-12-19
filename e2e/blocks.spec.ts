// Table and file blocks, typed and uploaded the way a person does it, then checked after a reload,
// in the Markdown copy and through the file link.
import { test, expect, type Page } from '@playwright/test';

const editor = (page: Page) => page.locator('.doc .bn-editor:not(.synced .bn-editor)');
const waitSaved = (page: Page) => expect(page.locator('.save')).toHaveText('Saved', { timeout: 10_000 });

async function newPage(page: Page, title: string) {
  const r = await page.request.post('/api/pages', { data: { title, content: [] } });
  const { id } = await r.json();
  await page.goto(`/p/${id}`);
  await expect(editor(page)).toBeVisible();
  await editor(page).locator('.bn-inline-content').first().click();
  return id as string;
}

test('table block: insert from the / menu, type in cells with Tab, kept after reload and in Markdown', async ({ page }) => {
  const id = await newPage(page, 'Rent roll');
  await page.keyboard.type('/table');
  await expect(page.locator('.bn-suggestion-menu')).toBeVisible();
  await page.keyboard.press('Enter');
  const table = editor(page).locator('.bn-block-content[data-content-type="table"] table');
  await expect(table).toBeVisible();
  await table.locator('td, th').first().click();
  await page.keyboard.type('Unit');
  await page.keyboard.press('Tab');
  await page.keyboard.type('Rent');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.type('101');
  await page.keyboard.press('Tab');
  await page.keyboard.type('1450');
  await waitSaved(page);
  await page.reload();
  const cells = () => table.locator('td, th').allTextContents();
  await expect.poll(async () => (await cells()).filter(Boolean)).toEqual(['Unit', 'Rent', '101', '1450']);
  const md = await (await page.request.get(`/api/pages/${id}/markdown`)).text();
  expect(md).toMatch(/\|\s*Unit\s*\|\s*Rent\s*\|/);
  expect(md).toMatch(/\|\s*101\s*\|\s*1450\s*\|/);
});

test('file block: upload from the / menu, name shows, kept after reload, link downloads the same bytes', async ({ page }) => {
  const id = await newPage(page, 'Lease docs');
  await page.keyboard.type('/file');
  await expect(page.locator('.bn-suggestion-menu')).toBeVisible();
  await page.keyboard.press('Enter');
  const input = page.locator('.bn-panel input[type=file], .bn-file-panel input[type=file], [class*="FilePanel"] input[type=file]').first();
  await expect(input).toBeAttached();
  const bytes = Buffer.from('Lease abstract: 12 months, $1,450/mo');
  await input.setInputFiles({ name: 'lease-abstract.txt', mimeType: 'text/plain', buffer: bytes });
  const block = editor(page).locator('.bn-block-content[data-content-type="file"]');
  await expect(block).toContainText('lease-abstract.txt');
  await waitSaved(page);
  await page.reload();
  await expect(block).toContainText('lease-abstract.txt');
  const page_ = await (await page.request.get(`/api/pages/${id}`)).json();
  const url: string = JSON.stringify(page_).match(/\/files\/[^"\\]+/)?.[0] ?? '';
  expect(url).toContain('lease-abstract.txt');
  const got = await page.request.get(url);
  expect(got.status()).toBe(200);
  expect(Buffer.from(await got.body()).equals(bytes)).toBe(true);
  const md = await (await page.request.get(`/api/pages/${id}/markdown`)).text();
  expect(md).toContain('lease-abstract.txt');
});

test('Heading 4 from the / menu: kept after reload and written as #### in Markdown', async ({ page }) => {
  const id = await newPage(page, 'Heading levels');
  await page.keyboard.type('/heading 4');
  await expect(page.locator('.bn-suggestion-menu-item').first()).toContainText('Heading 4');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Fine print');
  await expect(editor(page).locator('h4')).toHaveText('Fine print');
  await waitSaved(page);
  await page.reload();
  await expect(editor(page).locator('h4')).toHaveText('Fine print');
  const md = await (await page.request.get(`/api/pages/${id}/markdown`)).text();
  expect(md).toContain('#### Fine print');
});
