import { test, expect, type Page } from '@playwright/test';

// Dates and reminders in a page ("@tomorrow 3pm", "@remind fri"), and reminders on a date column.

const editor = (page: Page) => page.locator('.doc .bn-editor:not(.synced .bn-editor)');
const waitSaved = (page: Page) => expect(page.locator('.save')).toHaveText('Saved', { timeout: 10_000 });

test('@ inserts a date or a reminder; a date can become a reminder; the server lists it', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New page' }).first().click();
  await page.getByLabel('Page title').fill('Closing checklist');
  await expect(editor(page)).toBeVisible();
  await page.keyboard.press('Enter');
  const id = page.url().split('/p/')[1];

  // A plain date.
  await page.keyboard.type('Walkthrough @tomorrow 3pm');
  await expect(page.locator('.bn-suggestion-menu-item', { hasText: 'Tomorrow 3:00 PM' }).first()).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(editor(page).locator('.date-mention')).toHaveText('@Tomorrow 3:00 PM');

  // A reminder.
  await page.keyboard.press('Enter');
  await page.keyboard.type('Wire funds @remind tomorrow 10am');
  const item = page.locator('.bn-suggestion-menu-item', { hasText: 'Remind me Tomorrow 10:00 AM' });
  await expect(item).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(editor(page).locator('.date-mention.reminder')).toHaveText('⏰ Tomorrow 10:00 AM');
  await waitSaved(page);

  const list = async () => (await (await page.request.get(`/api/pages/${id}/reminders`)).json()) as { at: number; label: string }[];
  await expect.poll(async () => (await list()).map((r) => r.label)).toEqual([expect.stringContaining('Wire funds')]);
  const at = (await list())[0].at;
  const want = await page.evaluate(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 10, 0).getTime();
  });
  expect(at).toBe(want);

  // Turn the plain date into a reminder from its chip.
  await editor(page).locator('.date-mention:not(.reminder)').click();
  const box = page.getByRole('group', { name: 'Date' });
  await box.getByLabel('Remind me').check();
  await box.getByRole('button', { name: 'Done' }).click();
  await expect(editor(page).locator('.date-mention.reminder')).toHaveCount(2);
  await waitSaved(page);
  await expect.poll(async () => (await list()).length).toBe(2);

  // Kept after a reload.
  await page.reload();
  await expect(editor(page).locator('.date-mention.reminder')).toHaveCount(2);
});

test('a date column can remind people ahead of each row’s date', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New database' }).click();
  await page.getByLabel('Page title').fill('Closings');
  await page.getByLabel('Page title').press('Tab');
  await expect(page.locator('.tree a', { hasText: 'Closings' }).first()).toBeVisible();
  const dbId = page.url().split('/p/')[1];
  const db = await (await page.request.get(`/api/databases/${dbId}`)).json();
  const date = db.page.schema.find((c: any) => c.type === 'date');
  const row = await (await page.request.post('/api/pages', { data: { parentId: dbId, title: '12 Main St', props: { [date.id]: '2099-01-05' } } })).json();
  await page.reload();

  await page.getByRole('button', { name: `Edit column ${date.name}` }).click();
  const editorBox = page.locator('.col-editor');
  await editorBox.getByLabel('Remind').selectOption({ label: '1 day before' });
  await expect(editorBox).toContainText('A date with no time counts as 9:00 AM');
  await editorBox.getByRole('button', { name: 'Save' }).click();
  await expect(editorBox).toHaveCount(0);

  const tz = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  await expect.poll(async () => (await (await page.request.get(`/api/databases/${dbId}`)).json()).page.schema.find((c: any) => c.id === date.id).remind).toEqual({ before: 1440, tz });
  const list = (await (await page.request.get(`/api/pages/${row.id}/reminders`)).json()) as { label: string }[];
  expect(list.map((r) => r.label)).toEqual([`${date.name}: 2099-01-05`]);

  // And off again.
  await page.getByRole('button', { name: `Edit column ${date.name}` }).click();
  await expect(editorBox.getByLabel('Remind')).toHaveValue('1440');
  await editorBox.getByLabel('Remind').selectOption({ label: 'No reminder' });
  await editorBox.getByRole('button', { name: 'Save' }).click();
  await expect.poll(async () => (await (await page.request.get(`/api/pages/${row.id}/reminders`)).json()).length).toBe(0);
});
