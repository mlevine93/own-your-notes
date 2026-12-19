import { test, expect } from '@playwright/test';

// Notion-style sub-items: turn them on in Properties, rows nest under their Parent item, add a
// sub-item from the parent, turn them off again (values kept).

test('sub-items: turn on, nest a row, add a sub-item, turn off', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New database' }).click();
  await page.getByLabel('Page title').fill('Launch tasks');
  await page.getByLabel('Page title').press('Tab');
  await expect(page.locator('.tree a', { hasText: 'Launch tasks' }).first()).toBeVisible();
  const dbId = page.url().split('/p/')[1];
  const db = async () => (await (await page.request.get(`/api/databases/${dbId}`)).json()) as any;

  await page.getByRole('button', { name: 'Properties' }).click();
  const panel = page.getByRole('region', { name: 'Properties' });
  await panel.getByLabel('Nest rows as sub-items').check();
  await expect(panel).toContainText('Rows nest under their Parent item');
  await expect.poll(async () => (await db()).page.schema.map((c: any) => c.name)).toEqual(expect.arrayContaining(['Parent item', 'Sub-items']));
  const schema = (await db()).page.schema as any[];
  const par = schema.find((c) => c.subItems);

  const parent = await (await page.request.post('/api/pages', { data: { parentId: dbId, title: 'Show HN' } })).json();
  await page.request.post('/api/pages', { data: { parentId: dbId, title: 'Write the post', props: { [par.id]: [parent.id] } } });
  await page.reload();
  // The sub-item sits under its parent, closed.
  await expect(page.getByRole('row', { name: /Show HN/ })).toBeVisible();
  await expect(page.locator('.db-table tbody .title-cell')).toHaveCount(1); // (its Sub-items cell names the child)
  await page.getByRole('button', { name: 'Show sub-items of Show HN (1)' }).click();
  await expect(page.locator('tr.sub-row input.cell').first()).toHaveValue('Write the post');

  // A new sub-item from the parent.
  await page.getByRole('button', { name: 'New sub-item in Show HN' }).click();
  await expect.poll(async () => (await db()).rows.filter((r: any) => (r.props[par.id] ?? []).includes(parent.id)).length).toBe(2);
  await expect(page.locator('tr.sub-row')).toHaveCount(2);
  await page.getByRole('button', { name: /Hide sub-items of Show HN/ }).click();
  await expect(page.locator('tr.sub-row')).toHaveCount(0);

  // Off: every row is flat again; the properties and links stay.
  await page.getByRole('button', { name: 'Properties' }).click();
  await panel.getByLabel('Nest rows as sub-items').uncheck();
  await expect(page.locator('.db-table tbody .title-cell')).toHaveCount(3);
  await expect(page.locator('tr.sub-row')).toHaveCount(0);
  await expect.poll(async () => (await db()).page.schema.some((c: any) => c.subItems)).toBe(false);
  expect((await db()).rows.filter((r: any) => (r.props[par.id] ?? []).includes(parent.id)).length).toBe(2);
});
