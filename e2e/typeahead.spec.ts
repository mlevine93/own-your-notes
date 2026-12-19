import { test, expect } from '@playwright/test';

// Show HN QA 2026-12-19: typing right after "New page" lost the first letters ("Phone page" became
// "hone page") because the title box only appears once the page has been made and loaded.
test('letters typed right after "New page", before the title box is ready, start the title', async ({ page }) => {
  await page.goto('/');
  // Make the round trip slow so the typing surely lands before the page exists.
  await page.route('**/api/pages', async (route) => {
    if (route.request().method() === 'POST') await new Promise((r) => setTimeout(r, 700));
    await route.continue();
  });
  await page.getByRole('button', { name: 'New page' }).first().click();
  await page.keyboard.type('Quixk', { delay: 20 });
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await page.keyboard.type('ck plan', { delay: 20 });
  const title = page.getByLabel('Page title');
  await expect(title).toHaveValue('Quick plan');
  await expect(title).toBeFocused();
  // Typing goes on at the end of the title.
  await page.keyboard.type(' 2027');
  await expect(title).toHaveValue('Quick plan 2027');
  await expect(page.getByRole('tree', { name: 'All pages' })).toContainText('Quick plan 2027');
});

test('title, Enter and the first line, all typed before the page is ready, land in title and body', async ({ page }) => {
  await page.goto('/');
  await page.route('**/api/pages', async (route) => {
    if (route.request().method() === 'POST') await new Promise((r) => setTimeout(r, 700));
    await route.continue();
  });
  await page.getByRole('button', { name: 'New page' }).first().click();
  await page.keyboard.type('Fast start');
  await page.keyboard.press('Enter');
  await page.keyboard.type('first line');
  await expect(page.getByLabel('Page title')).toHaveValue('Fast start');
  const body = page.locator('.doc .bn-editor:not(.synced .bn-editor)');
  await expect(body).toContainText('first line');
  // Typing goes on in the body.
  await page.keyboard.type(' and more');
  await expect(body).toContainText('first line and more');
  await expect(page.locator('.save')).toHaveText('Saved', { timeout: 10_000 });
  await page.reload();
  await expect(page.getByLabel('Page title')).toHaveValue('Fast start');
  await expect(body).toContainText('first line and more');
});
