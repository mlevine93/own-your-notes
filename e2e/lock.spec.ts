import { test, expect } from '@playwright/test';

// Lock page (Notion's guard against accidental edits): the page turns read-only for everyone until
// someone who can edit unlocks it. It survives a reload and isn't a new version.

const editor = (page: import('@playwright/test').Page) => page.locator('.doc .bn-editor:not(.synced .bn-editor)');

test('lock a page: title and body read-only, kept after reload, Unlock makes it editable again', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New page' }).first().click();
  await page.getByLabel('Page title').fill('Investment memo');
  await expect(editor(page)).toBeVisible();
  await page.keyboard.press('Enter');
  await page.keyboard.type('Cap rate 5.25%');
  const id = page.url().split('/p/')[1];
  await expect(page.locator('.save')).toHaveText('Saved', { timeout: 10_000 });
  const revs = async () => ((await (await page.request.get(`/api/pages/${id}/history`)).json()) as any[]).length;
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
