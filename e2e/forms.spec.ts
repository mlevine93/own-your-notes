import { test, expect } from '@playwright/test';

// Database forms from the Forms panel: make one, answer it at its public link, see the new row,
// then close it and see the link refuse answers.

test('a form takes an answer as a new row, and a closed form refuses answers', async ({ page, browser }) => {
  test.setTimeout(60_000);
  await page.goto('/');
  await page.getByRole('button', { name: 'New database' }).click();
  await page.getByLabel('Page title').fill('Leads form db');
  await page.getByLabel('Page title').press('Tab');
  await expect(page.locator('.tree a', { hasText: 'Leads form db' }).first()).toBeVisible();
  const dbId = page.url().split('/p/')[1];
  const db = async () => (await (await page.request.get(`/api/databases/${dbId}`)).json()) as any;
  const schema = (await db()).page.schema as { id: string; name: string; type: string }[];
  const status = schema.find((c) => c.type === 'status' || c.type === 'select')!;

  await page.getByRole('button', { name: 'Forms' }).click();
  const panel = page.getByRole('region', { name: 'Forms' });
  await expect(panel).toContainText('each answer becomes a new row');
  await panel.getByRole('button', { name: '+ New form' }).click();
  const form = panel.getByRole('form', { name: 'Form' });
  await form.getByLabel('Form title').fill('Tell us about your deal');
  await form.getByLabel('Form description').fill('We read every answer.');
  const q = form.getByRole('group', { name: `Question ${status.name}` });
  await q.getByLabel(`Ask for ${status.name}`).check();
  await q.getByLabel('Question').fill('Where is it at?');
  await form.getByRole('button', { name: 'Save' }).click();
  const item = panel.locator('.auto-item', { hasText: 'Tell us about your deal' });
  await expect(item).toContainText('0 answers');
  const link = await item.getByLabel('Link to Tell us about your deal').inputValue();
  expect(link).toMatch(/\/f\/[A-Za-z0-9_-]{20,}$/);

  // Someone with no account answers it.
  const guest = await browser.newContext({ storageState: undefined });
  const g = await guest.newPage();
  await g.goto(link);
  await expect(g.getByRole('heading', { name: 'Tell us about your deal' })).toBeVisible();
  await expect(g.locator('main')).toContainText('We read every answer.');
  const opt = (status as any).options?.[0] as string;
  await g.getByRole('group', { name: 'Where is it at?' }).getByLabel(opt).check();
  await g.getByLabel(schema.find((c) => c.type === 'title')!.name).fill('48 units, Tampa');
  await g.getByRole('button', { name: 'Send' }).click();
  await expect(g.getByRole('status')).toContainText('Thanks, your answers were sent.');

  await expect.poll(async () => (await db()).rows.map((r: any) => r.title)).toContain('48 units, Tampa');
  const row = (await db()).rows.find((r: any) => r.title === '48 units, Tampa');
  expect(row.props[status.id]).toBe(opt);
  // The table that was open the whole time picks up the answer by itself.
  await expect(page.getByRole('row', { name: /48 units, Tampa/ })).toContainText(opt, { timeout: 15_000 });
  await panel.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Forms' }).click();
  await expect(item).toContainText('1 answer');

  // Closed: the link says so and keeps nothing.
  await panel.getByLabel('Tell us about your deal taking answers').uncheck();
  await expect(panel.getByLabel('Tell us about your deal taking answers')).not.toBeChecked();
  await expect(item).toContainText('Closed');
  const res = await g.goto(link);
  expect(res!.status()).toBe(410);
  await expect(g.locator('main')).toContainText('isn’t taking answers');
  await guest.close();
});
