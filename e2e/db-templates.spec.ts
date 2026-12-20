import { test, expect, type Page } from '@playwright/test';

// Database templates: make one from the Templates panel, write its page and values, make it the
// default, and see a new row start from it. Then make it repeat.

const editor = (page: Page) => page.locator('.doc .bn-editor:not(.synced .bn-editor)');
const waitSaved = (page: Page) => expect(page.locator('.save')).toHaveText('Saved', { timeout: 10_000 });

test('a database template: write it, make it the default, new rows start from it, and it can repeat', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New database' }).click();
  await page.getByLabel('Page title').fill('Deal tracker');
  await page.getByLabel('Page title').press('Tab');
  await expect(page.locator('.tree')).toContainText('Deal tracker');
  const dbId = page.url().split('/p/')[1];
  const schema = (await (await page.request.get(`/api/databases/${dbId}`)).json()).page.schema;
  await page.request.put(`/api/databases/${dbId}/schema`, { data: { schema: [...schema, { id: 'owner', name: 'Owner', type: 'text' }] } });
  await page.reload();
  await expect(page.locator('.db')).toBeVisible();

  // No templates yet: the panel says what one is.
  await page.getByRole('button', { name: 'Templates', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Templates' });
  await expect(panel).toContainText('A template is a row you copy');
  await panel.getByRole('button', { name: '+ New template' }).click();

  // The template's own page: a note says what it is, and its values can be set like a row's.
  await expect(page.locator('.tpl-note')).toContainText('This is a template for the Deal tracker database');
  await page.getByLabel('Page title').fill('New deal');
  await expect(editor(page)).toBeVisible();
  await page.locator('.row-prop[data-col="Owner"] input').fill('Mack');
  await page.locator('.row-prop[data-col="Owner"] input').press('Enter');
  await editor(page).click();
  await page.keyboard.type('Ask for the rent roll and T12');
  await waitSaved(page);
  // It isn't a row and isn't in the sidebar.
  await expect(page.locator('.tree')).not.toContainText('New deal');

  // Back to the database: make it the default.
  await page.locator('.crumbs a', { hasText: 'Deal tracker' }).click();
  await expect(page.locator('.db')).toBeVisible();
  await expect(page.locator('.db-table tbody tr')).toHaveCount(0);
  await page.getByRole('button', { name: 'Templates', exact: true }).click();
  await expect(panel.locator('.tpl-item')).toHaveCount(1);
  await panel.getByRole('button', { name: 'Set as default' }).click();
  await expect(panel.locator('.tpl-badge')).toHaveText('Default');

  // A plain "New row" now starts from it.
  await page.getByRole('button', { name: 'New row' }).click();
  await expect(page.locator('.db-table tbody tr')).toHaveCount(1);
  await expect(page.locator('.db-table tbody tr td:first-child input')).toHaveValue('New deal');
  const rows = (await (await page.request.get(`/api/databases/${dbId}`)).json()).rows;
  expect(rows).toHaveLength(1);
  expect(rows[0].props.owner).toBe('Mack');
  await page.goto(`/p/${rows[0].id}`);
  await expect(editor(page)).toContainText('Ask for the rent roll and T12');
  await expect(page.locator('.row-prop[data-col="Owner"] input')).toHaveValue('Mack');

  // Picking the template in the panel makes a row and opens it.
  await page.goto(`/p/${dbId}`);
  await page.getByRole('button', { name: 'Templates', exact: true }).click();
  await panel.getByRole('button', { name: 'New deal' }).click();
  await expect(page.getByLabel('Page title')).toHaveValue('New deal');
  await expect(editor(page)).toContainText('Ask for the rent roll and T12');
  expect((await (await page.request.get(`/api/databases/${dbId}`)).json()).rows).toHaveLength(2);

  // Repeat every Monday and Friday at 08:00, with the day in Date.
  await page.goto(`/p/${dbId}`);
  await page.getByRole('button', { name: 'Templates', exact: true }).click();
  await panel.getByRole('button', { name: 'Repeat…' }).click();
  const form = panel.getByRole('form', { name: 'Repeat' });
  await form.getByLabel('How often').selectOption('week');
  for (const d of ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']) await form.getByLabel(d, { exact: true }).setChecked(d === 'Mon' || d === 'Fri');
  await form.getByLabel('Time').fill('08:00');
  await form.getByLabel('Date column').selectOption({ label: 'Date' });
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(panel.locator('.tpl-rep')).toContainText('Every Mon, Fri at 08:00');
  await expect(panel.locator('.tpl-rep')).toContainText('next');
  await page.reload();
  await page.getByRole('button', { name: 'Templates', exact: true }).click();
  await expect(panel.locator('.tpl-rep')).toContainText('Every Mon, Fri at 08:00');

  // Stop repeating; take the default off: new rows are blank again.
  await panel.getByRole('button', { name: 'Repeat…' }).click();
  await panel.getByRole('button', { name: 'Stop repeating' }).click();
  await expect(panel.locator('.tpl-rep')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Remove default' }).click();
  await expect(panel.locator('.tpl-badge')).toHaveCount(0);
  await page.getByRole('button', { name: 'New row' }).click();
  await expect(page.locator('.db-table tbody tr')).toHaveCount(3);
  await expect(page.locator('.db-table tbody tr td:first-child input').last()).toHaveValue('');
});
