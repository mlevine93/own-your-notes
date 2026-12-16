// Keyboard shortcuts Notion users rely on (https://www.notion.com/help/keyboard-shortcuts), and the phone
// formatting toolbar staying on screen. Found missing in the QA pass of 2026-12-16.
import { test, expect, type Page } from '@playwright/test';

const editor = (page: Page) => page.locator('.doc .bn-editor:not(.synced .bn-editor)');
const types = (page: Page) => editor(page).evaluate((el) => [...el.querySelectorAll('.bn-block-content')].map((b) => b.getAttribute('data-content-type')));
const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text, styles: {} }] });

async function open(page: Page, content: unknown[], title = 'Shortcuts') {
  const r = await page.request.post('/api/pages', { data: { title, content } });
  const { id } = await r.json();
  await page.goto(`/p/${id}`);
  await expect(editor(page)).toBeVisible();
  return id as string;
}
async function cursorIn(page: Page, text: string) {
  await editor(page).getByText(text).click();
  await page.keyboard.press('End');
}

test('Ctrl+Alt+4 to 8 turn a block into to-do, bullet, numbered, toggle and code', async ({ page }) => {
  await open(page, [para('hello')]);
  await cursorIn(page, 'hello');
  for (const [key, type] of [['4', 'checkListItem'], ['5', 'bulletListItem'], ['6', 'numberedListItem'], ['7', 'toggleListItem'], ['8', 'codeBlock']]) {
    await page.keyboard.press(`Control+Alt+${key}`);
    await expect.poll(async () => (await types(page))[0]).toBe(type);
  }
  await expect(editor(page)).toContainText('hello');
});

test('Ctrl+D duplicates a block; Ctrl+Enter checks a to-do', async ({ page }) => {
  await open(page, [{ type: 'checkListItem', props: { checked: false }, content: [{ type: 'text', text: 'Call broker', styles: {} }] }]);
  await cursorIn(page, 'Call broker');
  await page.keyboard.press('Control+Enter');
  await expect(editor(page).locator('input[type=checkbox]').first()).toBeChecked();
  await page.keyboard.press('Control+d');
  await expect(editor(page).locator('input[type=checkbox]')).toHaveCount(2);
  await expect(editor(page).locator('input[type=checkbox]').nth(1)).toBeChecked();
  expect((await editor(page).innerText()).split('Call broker').length - 1).toBe(2);
});

test('Down arrow from the title goes into the page; Backspace on an empty first line goes back up', async ({ page }) => {
  await open(page, [para('')], 'Title here');
  await page.getByLabel('Page title').click();
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.type('Body words');
  await expect(editor(page)).toContainText('Body words');
  await expect(page.getByLabel('Page title')).toHaveValue('Title here');
  // Clear the line, then Backspace once more lands at the end of the title.
  for (let i = 0; i < 'Body words'.length; i++) await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await page.keyboard.type('!');
  await expect(page.getByLabel('Page title')).toHaveValue('Title here!');
});

test('Ctrl+P opens search, Ctrl+Shift+L switches dark and light, Ctrl+[ goes back', async ({ page }) => {
  const first = await open(page, [para('first page')], 'First');
  await open(page, [para('second page')], 'Second');
  await page.locator('body').click({ position: { x: 600, y: 20 } });
  await page.keyboard.press('Control+p');
  await expect(page.getByRole('dialog').locator('input').first()).toBeVisible();
  await page.keyboard.press('Escape');
  const before = await page.evaluate(() => document.documentElement.dataset.theme);
  await page.keyboard.press('Control+Shift+l');
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe(before === 'dark' ? 'light' : 'dark');
  await page.keyboard.press('Control+Shift+l');
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe(before);
  await page.keyboard.press('Control+[');
  await expect(page).toHaveURL(new RegExp(`/p/${first}$`));
});

test('phone: the formatting toolbar stays on screen', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await open(page, [para('Pipeline for next year')]);
  await editor(page).getByText('Pipeline').dblclick();
  const bar = page.locator('.bn-formatting-toolbar');
  await expect(bar).toBeVisible();
  const box = (await bar.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await ctx.close();
});

test('Ctrl+K on selected text opens the link box, not search', async ({ page }) => {
  await open(page, [para('broker site')]);
  await editor(page).getByText('broker site').dblclick();
  await page.keyboard.press('Control+k');
  await expect(page.locator('.bn-container input[placeholder]').first()).toBeVisible();
  await expect(page.getByRole('dialog', { name: /search/i })).toHaveCount(0);
});

test('[[ opens the page link menu; ``` makes a code block', async ({ page }) => {
  await open(page, [para('')], 'Target Deal Memo');
  await open(page, [para('start')], 'Linker');
  await cursorIn(page, 'start');
  await page.keyboard.type(' [[Target');
  const item = page.locator('.bn-suggestion-menu-item', { hasText: 'Target Deal Memo' });
  await expect(item).toBeVisible();
  await item.click();
  await expect(editor(page).locator('a, [data-inline-content-type]', { hasText: 'Target Deal Memo' }).first()).toBeVisible();
  await page.keyboard.press('Enter');
  await page.keyboard.type('```');
  await expect.poll(async () => (await types(page)).at(-1)).toBe('codeBlock');
});

test('a page trashed elsewhere says so and can be restored', async ({ page }) => {
  const id = await open(page, [para('typed here')], 'Gets trashed');
  await page.request.delete(`/api/pages/${id}`);
  await cursorIn(page, 'typed here');
  await page.keyboard.type(' and more');
  await expect(page.getByText('This page was moved to the trash')).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Restore page' }).click();
  await expect(page.getByText('This page was moved to the trash')).toHaveCount(0);
  await expect.poll(async () => (await (await page.request.get(`/api/pages/${id}`)).json()).deleted_at ?? null).toBeNull();
});
