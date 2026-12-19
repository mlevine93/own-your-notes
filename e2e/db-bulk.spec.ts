import { test, expect } from '@playwright/test';

// Table conveniences Notion has: pick rows and change them together, duplicate a view, keep the first
// column in place.

test('pick rows to set a property on all or delete them; duplicate a view; freeze the first column', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New database' }).click();
  await page.getByLabel('Page title').fill('Bulk deals');
  await page.getByLabel('Page title').press('Tab');
  await expect(page.locator('.tree a', { hasText: 'Bulk deals' }).first()).toBeVisible();
  const dbId = page.url().split('/p/')[1];
  const db = async () => (await (await page.request.get(`/api/databases/${dbId}`)).json()) as any;
  for (const t of ['Oak Ave', 'Main St', 'Pine Rd']) await page.request.post('/api/pages', { data: { parentId: dbId, title: t } });
  await page.reload();
  await expect(page.getByRole('row', { name: /Pine Rd/ })).toBeVisible();
  const status = ((await db()).page.schema as any[]).find((c) => c.type === 'status');

  // Pick two rows, set Status on both.
  await page.getByLabel('Select Oak Ave').check();
  await page.getByLabel('Select Main St').check();
  const bar = page.getByRole('toolbar', { name: 'Selected rows' });
  await expect(bar).toContainText('2 selected');
  await bar.getByLabel('Property to set').selectOption({ label: status.name });
  await bar.getByRole('button', { name: `${status.name}: empty` }).click();
  const picker = page.getByRole('dialog', { name: status.name });
  const doneBtn = picker.getByRole('group', { name: /complete|done/i }).getByRole('button').first();
  const last = (await doneBtn.innerText()).trim();
  await doneBtn.click();
  await expect.poll(async () => (await db()).rows.filter((r: any) => r.props[status.id] === last).map((r: any) => r.title).sort()).toEqual(['Main St', 'Oak Ave']);
  expect((await db()).rows.find((r: any) => r.title === 'Pine Rd').props[status.id] ?? null).not.toBe(last);

  // Delete the picked rows (to the trash, after asking).
  page.once('dialog', (d) => void d.accept());
  await bar.getByRole('button', { name: 'Delete' }).click();
  await expect(bar).toHaveCount(0);
  await expect.poll(async () => (await db()).rows.map((r: any) => r.title)).toEqual(['Pine Rd']);
  const trash = (await (await page.request.get('/api/trash')).json()) as any[];
  expect(trash.map((t) => t.title)).toEqual(expect.arrayContaining(['Oak Ave', 'Main St']));

  // Select all, then clear.
  await page.getByLabel('Select all rows shown').check();
  await expect(bar).toContainText('1 selected');
  await bar.getByRole('button', { name: 'Clear' }).click();
  await expect(bar).toHaveCount(0);

  // Duplicate the view, with freeze turned on in the copy only.
  await page.getByRole('button', { name: 'View settings' }).click();
  await page.getByRole('button', { name: 'Duplicate view' }).click();
  await expect.poll(async () => (await db()).page.views.map((v: any) => v.name)).toEqual(['Table', 'Table (copy)']);
  await page.getByRole('button', { name: 'View settings' }).click();
  await page.getByLabel('Keep the first column in place when scrolling sideways').check();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.db-table')).toHaveClass(/freeze/);
  await expect.poll(async () => (await db()).page.views.map((v: any) => !!v.freeze)).toEqual([false, true]);
});
