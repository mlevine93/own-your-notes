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

// Desktop app test 2026-12-23: on a slow computer, Enter in the title and then typing put the first line's
// letters in the title ("Trip to MaineBook the cabin"), because the page body wasn't open yet.
test('typing after Enter in the title waits for the page body, line breaks included', async ({ page }) => {
  await page.goto('/');
  // Hold the live connection back, so the body surely opens after the typing.
  await page.routeWebSocket(/\/collab/, async (ws) => {
    await new Promise((r) => setTimeout(r, 1500));
    ws.connectToServer();
  });
  await page.getByRole('button', { name: 'New page' }).first().click();
  const title = page.getByLabel('Page title');
  await title.fill('Trip to Maine');
  const body = page.locator('.doc .bn-editor:not(.synced .bn-editor)');
  await expect(body).toHaveCount(0); // still opening: otherwise this test shows nothing
  await page.keyboard.press('Enter');
  await page.keyboard.type('Book the cabix');
  await page.keyboard.press('Backspace');
  await page.keyboard.type('n');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Pack boots');
  await expect(body).toContainText('Pack boots');
  await page.keyboard.type(' and socks');
  await expect(title).toHaveValue('Trip to Maine');
  await expect(body.locator('.bn-block-content').nth(0)).toHaveText('Book the cabin');
  await expect(body.locator('.bn-block-content').nth(1)).toHaveText('Pack boots and socks');
});
