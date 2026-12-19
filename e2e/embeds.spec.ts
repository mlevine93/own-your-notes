import { test, expect, type Page } from '@playwright/test';

// Embeds and web bookmarks from the / menu. The frames point at outside sites, which this test
// doesn't load; it checks the address each one is given and what's saved.

const editor = (page: Page) => page.locator('.doc .bn-editor:not(.synced .bn-editor)');
const waitSaved = (page: Page) => expect(page.locator('.save')).toHaveText('Saved', { timeout: 10_000 });

test("/embed shows a YouTube or Figma link inside the page, and the link can be changed", async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New page' }).first().click();
  await page.getByLabel('Page title').fill('Property tour');
  await expect(editor(page)).toBeVisible();
  await page.keyboard.press('Enter');
  const id = page.url().split('/p/')[1];

  await page.keyboard.type('/embed');
  await expect(page.locator('.bn-suggestion-menu-item').first()).toContainText('Embed');
  await page.keyboard.press('Enter');
  const box = editor(page).getByLabel('Embed link');
  await box.fill('not a link');
  await box.press('Enter');
  await expect(editor(page).getByRole('alert')).toHaveText('Paste a link that starts with https://');
  await box.fill('https://youtu.be/dQw4w9WgXcQ?t=30');
  await box.press('Enter');
  const frame = editor(page).locator('figure.embed iframe');
  await expect(frame).toHaveAttribute('src', 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=30');
  await expect(frame).toHaveAttribute('title', 'YouTube embed');
  await expect(frame).toHaveAttribute('sandbox', /allow-scripts/);
  await expect(editor(page).locator('figure.embed a', { hasText: 'Open ↗' })).toHaveAttribute('href', 'https://youtu.be/dQw4w9WgXcQ?t=30');

  // Change link: back to the box, then a Figma file.
  await editor(page).getByRole('button', { name: 'Change link' }).click();
  await editor(page).getByLabel('Embed link').fill('https://www.figma.com/design/KEY123/Floor-plans');
  await editor(page).getByRole('button', { name: 'Embed link' }).click();
  await expect(frame).toHaveAttribute('src', 'https://embed.figma.com/design/KEY123?embed-host=own-your-notes');

  await waitSaved(page);
  const content = (await (await page.request.get(`/api/pages/${id}?fresh=1`)).json()).content as any[];
  expect(content.find((b) => b.type === 'embed').props).toEqual({ url: 'https://www.figma.com/design/KEY123/Floor-plans', caption: '', height: 0 });
});

test('/bookmark: a card with the address when the page can’t be read, and Refresh tries again', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New page' }).first().click();
  await page.getByLabel('Page title').fill('Reading list');
  await expect(editor(page)).toBeVisible();
  await page.keyboard.press('Enter');
  const id = page.url().split('/p/')[1];
  await page.keyboard.type('/bookmark');
  await expect(page.locator('.bn-suggestion-menu-item').first()).toContainText('Web bookmark');
  await page.keyboard.press('Enter');
  await editor(page).getByLabel('Create bookmark').fill('https://nothing-here.invalid/report');
  await editor(page).getByRole('button', { name: 'Create bookmark' }).click();
  const card = editor(page).locator('a.bookmark');
  await expect(card).toHaveAttribute('href', 'https://nothing-here.invalid/report');
  await expect(card.locator('.bookmark-title')).toHaveText('https://nothing-here.invalid/report');
  await expect(card.locator('.bookmark-site')).toHaveText('nothing-here.invalid');
  await expect(editor(page).getByRole('status')).toContainText('Couldn’t read the page');
  await editor(page).getByRole('button', { name: 'Refresh' }).click();
  await expect(editor(page).getByRole('status')).toContainText('Couldn’t reach that page');
  await waitSaved(page);
  await page.reload();
  await expect(editor(page).locator('a.bookmark .bookmark-title')).toHaveText('https://nothing-here.invalid/report');
  const content = (await (await page.request.get(`/api/pages/${id}?fresh=1`)).json()).content as any[];
  expect(content.find((b) => b.type === 'bookmark').props).toMatchObject({ url: 'https://nothing-here.invalid/report', site: 'nothing-here.invalid' });
});

// Pasting a bare link offers Keep as link / Bookmark / Embed, like Notion.
const pasteText = (page: Page, text: string) =>
  page.evaluate((t) => {
    const dt = new DataTransfer();
    dt.setData('text/plain', t);
    document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, text);

test('pasting a link offers to keep it, or make it an embed or a bookmark', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New page' }).first().click();
  await page.getByLabel('Page title').fill('Paste links');
  await expect(editor(page)).toBeVisible();
  await page.keyboard.press('Enter');
  const id = page.url().split('/p/')[1];
  const menu = page.getByRole('menu', { name: 'Pasted link' });

  // Esc keeps it as a plain link in the text.
  await page.keyboard.type('Tour: ');
  await pasteText(page, 'https://example.org/tour');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(editor(page).locator('a[href="https://example.org/tour"]')).toHaveText('https://example.org/tour');

  // Embed in the middle of a line: the link leaves the text and the embed goes below the line.
  await page.keyboard.press('Enter');
  await page.keyboard.type('Video ');
  await pasteText(page, 'https://youtu.be/dQw4w9WgXcQ');
  await menu.getByRole('menuitem', { name: 'Embed' }).click();
  await expect(editor(page).locator('figure.embed iframe')).toHaveAttribute('src', 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
  await expect(editor(page).locator('.bn-block-content', { hasText: 'Video' })).toHaveText('Video ');

  // Keyboard, on an empty line: arrow down to Bookmark, Enter. The line becomes the card. The server
  // can't read this test address, so the card shows it.
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await pasteText(page, 'https://example.org/deck');
  await expect(menu.getByRole('menuitem', { name: 'Keep as link' })).toHaveClass('on');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(editor(page).locator('.bookmark')).toHaveAttribute('href', 'https://example.org/deck');

  // Plain text pastes as usual, no menu.
  await editor(page).locator('.bn-block-content', { hasText: 'Video' }).click({ position: { x: 4, y: 8 } });
  await pasteText(page, 'not a link');
  await expect(menu).toHaveCount(0);

  await waitSaved(page);
  const content = (await (await page.request.get(`/api/pages/${id}?fresh=1`)).json()).content as any[];
  expect(content.map((b) => b.type)).toEqual(expect.arrayContaining(['embed', 'bookmark']));
  expect(content.find((b) => b.type === 'bookmark').props.url).toBe('https://example.org/deck');
  expect(JSON.stringify(content)).not.toContain('"text":"https://example.org/deck"');
});
