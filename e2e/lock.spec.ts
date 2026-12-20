import { test, expect } from '@playwright/test';

// Lock page (Notion's guard against accidental edits): the page turns read-only for everyone until
// someone who can edit unlocks it. It survives a reload and isn't a new version.

const editor = (page: import('@playwright/test').Page) => page.locator('.doc .bn-editor:not(.synced .bn-editor)');

test('lock a page: title and body read-only, kept after reload, Unlock makes it editable again', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New page' }).first().click();
  const TITLE = 'Investment memo', BODY = 'Cap rate 5.25%';
  await page.getByLabel('Page title').fill(TITLE);
  await expect(editor(page)).toBeVisible();
  await page.keyboard.press('Enter');
  await page.keyboard.type(BODY);
  const id = page.url().split('/p/')[1];
  await expect(page.locator('.save')).toHaveText('Saved', { timeout: 10_000 });
  const revs = async () => ((await (await page.request.get(`/api/pages/${id}/history`)).json()) as any[]).length;
  // The title and live edits stored first, so only the lock/style could add a version.
  await expect.poll(async () => (await (await page.request.get(`/api/pages/${id}?fresh=1`)).json()).title).toBe(TITLE);
  await expect.poll(async () => JSON.stringify((await (await page.request.get(`/api/pages/${id}?fresh=1`)).json()).content)).toContain(BODY);
  const before = await revs();

  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Lock page' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'This page is locked' })).toBeVisible();
  await expect(editor(page)).toHaveAttribute('contenteditable', 'false');
  await expect(page.getByLabel('Page title')).toHaveAttribute('readonly', '');
  expect((await (await page.request.get(`/api/pages/${id}`)).json()).locked).toBe(1);
  expect(await revs()).toBe(before);

  await page.reload();
  await expect(page.getByRole('status').filter({ hasText: 'This page is locked' })).toBeVisible();
  await expect(editor(page)).toHaveAttribute('contenteditable', 'false');
  await page.getByRole('button', { name: 'More' }).click();
  await expect(page.getByRole('menuitemcheckbox', { name: '✓ Lock page' })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');

  await page.getByRole('status').filter({ hasText: 'This page is locked' }).getByRole('button', { name: 'Unlock' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'This page is locked' })).toHaveCount(0);
  await expect(editor(page)).toHaveAttribute('contenteditable', 'true');
  await editor(page).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' going in');
  await expect(page.locator('.save')).toHaveText('Saved', { timeout: 10_000 });
  const body = (await (await page.request.get(`/api/pages/${id}?fresh=1`)).json()).content;
  expect(JSON.stringify(body)).toContain('going in');
  expect((await (await page.request.get(`/api/pages/${id}`)).json()).locked).toBe(0);
});

test('page style: serif or mono font, small text, full width; kept after reload, not a version', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New page' }).first().click();
  const TITLE = 'Styled memo', BODY = 'Some words';
  await page.getByLabel('Page title').fill(TITLE);
  await expect(editor(page)).toBeVisible();
  await page.keyboard.press('Enter');
  await page.keyboard.type(BODY);
  const id = page.url().split('/p/')[1];
  await expect(page.locator('.save')).toHaveText('Saved', { timeout: 10_000 });
  const revs = async () => ((await (await page.request.get(`/api/pages/${id}/history`)).json()) as any[]).length;
  // The title and live edits stored first, so only the lock/style could add a version.
  await expect.poll(async () => (await (await page.request.get(`/api/pages/${id}?fresh=1`)).json()).title).toBe(TITLE);
  await expect.poll(async () => JSON.stringify((await (await page.request.get(`/api/pages/${id}?fresh=1`)).json()).content)).toContain(BODY);
  const before = await revs();
  const doc = page.locator('.doc').first();
  const more = page.getByRole('button', { name: 'More' });
  const fontOf = () => editor(page).evaluate((el) => getComputedStyle(el).fontFamily);
  const sansFont = await fontOf();

  await more.click();
  await page.getByRole('menuitemradio', { name: 'Serif font' }).click();
  await expect(doc).toHaveClass(/font-serif/);
  await expect.poll(fontOf).toMatch(/Georgia/);
  await page.getByRole('menuitemradio', { name: 'Mono font' }).click();
  await expect(doc).toHaveClass(/font-mono/);
  await expect.poll(fontOf).toMatch(/Menlo|Consolas|monospace/);
  await page.getByRole('menuitemcheckbox', { name: 'Small text' }).click();
  await expect(doc).toHaveClass(/small-text/);
  await page.getByRole('menuitemcheckbox', { name: 'Full width' }).click();
  await expect(doc).toHaveClass(/\bwide\b/);
  expect((await (await page.request.get(`/api/pages/${id}`)).json()).style).toEqual({ font: 'mono', small: true, wide: true });
  expect(await revs()).toBe(before);

  await page.reload();
  await expect(doc).toHaveClass(/font-mono/);
  await expect(doc).toHaveClass(/small-text/);
  await expect(doc).toHaveClass(/\bwide\b/);
  expect(await editor(page).evaluate((el) => getComputedStyle(el).fontSize)).toBe('14px');

  // Back to the defaults.
  await more.click();
  await page.getByRole('menuitemradio', { name: 'Default font' }).click();
  await page.getByRole('menuitemcheckbox', { name: '✓ Small text' }).click();
  await page.getByRole('menuitemcheckbox', { name: '✓ Full width' }).click();
  await expect(doc).toHaveClass('doc');
  await expect.poll(fontOf).toBe(sansFont);
  expect((await (await page.request.get(`/api/pages/${id}`)).json()).style).toBeNull();
});
