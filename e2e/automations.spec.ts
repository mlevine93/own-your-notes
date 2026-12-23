import { test, expect } from '@playwright/test';

// Database automations from the Automations panel: a property trigger that sets another value,
// and a schedule run with "Run now". The server runs them; the test checks what it changed.

test('an automation sets Date when Status becomes Done; it can be turned off; a schedule runs now', async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto('/');
  await page.getByRole('button', { name: 'New database' }).click();
  await page.getByLabel('Page title').fill('Deal pipeline auto');
  await page.getByLabel('Page title').press('Tab');
  await expect(page.locator('.tree a', { hasText: 'Deal pipeline auto' }).first()).toBeVisible();
  const dbId = page.url().split('/p/')[1];
  const db = async () => (await (await page.request.get(`/api/databases/${dbId}`)).json()) as any;

  await page.getByRole('button', { name: 'Automations', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Automations' });
  await expect(panel).toContainText('Changes an automation makes never set off another one');
  await panel.getByRole('button', { name: '+ New automation' }).click();
  const form = panel.getByRole('form', { name: 'Automation' });
  await form.getByLabel('When').selectOption({ label: 'A property is edited' });
  await form.getByLabel('Property', { exact: true }).selectOption({ label: 'Status' });
  await form.getByLabel('Is set to').selectOption({ label: 'Done' });
  const act = form.getByRole('group', { name: 'Action 1' });
  await act.getByLabel('Property to set').selectOption({ label: 'Date' });
  await expect(act.getByLabel('Value')).toHaveValue('@now');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(panel.locator('.auto-item')).toContainText('When Status is set to Done');
  await expect(panel.locator('.auto-item')).toContainText('Set Date to now');

  // A row whose Status becomes Done gets today's date from the server.
  const row = await (await page.request.post('/api/pages', { data: { parentId: dbId, title: '12 Main St' } })).json();
  await page.request.patch(`/api/pages/${row.id}`, { data: { props: { status: 'Done' } } });
  await expect.poll(async () => (await db()).rows.find((r: any) => r.id === row.id).props.date ?? '', { timeout: 10_000 }).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  await panel.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Automations', exact: true }).click();
  await expect(panel.getByRole('status')).toContainText('Set Date');

  // Off: another row going to Done keeps its empty date.
  await panel.getByLabel('When Status is set to Done on').uncheck();
  await expect(panel.getByLabel('When Status is set to Done on')).not.toBeChecked();
  const row2 = await (await page.request.post('/api/pages', { data: { parentId: dbId, title: '9 Oak Ave' } })).json();
  await page.request.patch(`/api/pages/${row2.id}`, { data: { props: { status: 'Done' } } });
  await page.waitForTimeout(4000);
  expect((await db()).rows.find((r: any) => r.id === row2.id).props.date ?? null).toBeNull();

  // A schedule that adds a row: Run now.
  await panel.getByRole('button', { name: '+ New automation' }).click();
  await form.getByLabel('Automation name').fill('Weekly review');
  await form.getByLabel('When').selectOption({ label: 'On a schedule' });
  await expect(form.getByRole('group', { name: 'Action 1' })).toHaveCount(0); // "set" doesn't fit a schedule
  await form.getByLabel('Add an action').selectOption({ label: 'Add a row' });
  await form.getByLabel('New row title').fill('Pipeline review');
  await form.getByRole('button', { name: 'Save' }).click();
  const weekly = panel.locator('.auto-item', { hasText: 'Weekly review' });
  await expect(weekly).toContainText('next');
  await weekly.getByRole('button', { name: 'Run now' }).click();
  await expect(weekly.getByRole('status')).toContainText('Added “Pipeline review” to Deal pipeline auto');
  await expect(page.locator('.db')).toContainText('Pipeline review');

  // Delete it.
  await weekly.getByRole('button', { name: 'Edit' }).click();
  await form.getByRole('button', { name: 'Delete' }).click();
  await expect(panel.locator('.auto-item', { hasText: 'Weekly review' })).toHaveCount(0);
});
