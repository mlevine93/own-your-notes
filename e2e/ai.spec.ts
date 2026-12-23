// AI with your own Claude key: settings, Ask your notes, Ask AI in the editor, Fill with AI in a database.
// Claude is played by test/fake-anthropic.ts (started by playwright.config.ts), so nothing costs money.
import { test, expect, type Page } from '@playwright/test';
import path from 'node:path';

const shots = process.env.SHOTS_DIR;
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: path.join(shots, name) });
};
// The page's own editor, not the one inside a synced block.
const editor = (page: Page) => page.locator('.doc .bn-editor:not(.synced .bn-editor)');
const para = (t: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t, styles: {} }], children: [] });
const KEY = 'sk-ant-api03-e2e-test-key-0000000000000wxyz';

async function create(page: Page, body: Record<string, unknown>) {
  const res = await page.request.post('/api/pages', { data: body });
  expect(res.ok()).toBeTruthy();
  return (await res.json()) as { id: string; head_rev: number };
}

test.describe.configure({ mode: 'serial' });

/** Settings in the sidebar folds away; open it (if it isn't already) to reach People, AI settings, theme... */
const openSettings = async (page: Page) => {
  const b = page.getByRole('button', { name: 'Settings', exact: true });
  if ((await b.getAttribute('aria-expanded')) !== 'true') await b.click();
};

test('without a key, Ask AI lets you paste one right there and carry on', async ({ page }) => {
  const p = await create(page, { title: 'Empty AI page', content: [para('Something to summarize')] });
  await page.goto(`/p/${p.id}`);
  await editor(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/ask ai');
  await page.getByRole('option', { name: /Ask AI/ }).click();
  const dlg = page.getByRole('dialog', { name: 'Ask AI' });
  await expect(dlg).toContainText('AI needs your Claude API key');
  await expect(dlg.getByRole('link', { name: 'AI settings' })).toHaveAttribute('href', '/ai');
  await dlg.getByLabel('Claude API key').fill(KEY);
  await dlg.getByLabel('Claude API key').press('Enter');
  // Same dialog, now ready: no trip to settings, the page is still open behind it.
  await expect(dlg.getByRole('button', { name: 'Summarize this page' })).toBeVisible();
  expect(await page.content()).not.toContain('e2e-test-key');
  await dlg.getByRole('button', { name: 'Summarize this page' }).click();
  await expect(dlg.getByRole('button', { name: 'Insert below' })).toBeVisible();
  await page.goto('/ai');
  await expect(page.locator('code').first()).toHaveText('…wxyz');
});

test('AI settings: save a key (only its end is shown), test it, pick a model', async ({ page }) => {
  await page.goto('/');
  await openSettings(page);
  await page.getByRole('link', { name: 'AI settings' }).click();
  await page.getByLabel('Claude API key').fill(KEY);
  await page.getByRole('button', { name: 'Save key' }).click();
  await expect(page.getByText('Key saved.')).toBeVisible();
  await expect(page.locator('code')).toHaveText('…wxyz');
  await expect(page.getByLabel('Claude API key')).toHaveValue('');
  expect(await page.content()).not.toContain('e2e-test-key');
  await page.getByRole('button', { name: 'Test the key' }).click();
  await expect(page.getByText('It works. Claude answered using claude-opus-5-5.')).toBeVisible();
  await page.getByRole('radio', { name: /Claude Sonnet 5.5/ }).check();
  await page.reload();
  await expect(page.getByRole('radio', { name: /Claude Sonnet 5.5/ })).toBeChecked();
  await shot(page, 'ai-settings.png');
  await page.getByRole('radio', { name: /Claude Opus 5.5/ }).check();
  await expect(page.getByRole('radio', { name: /Claude Opus 5.5/ })).toBeChecked();
});

test('AI settings: a monthly limit shows how much of it is used, and can be cleared', async ({ page }) => {
  await page.goto('/ai');
  const limit = page.getByLabel('Monthly limit per person, in US dollars (empty = no limit)');
  await limit.fill('5');
  await page.getByRole('button', { name: 'Save limit' }).click();
  await expect(page.getByRole('meter', { name: 'AI used this month' })).toBeVisible();
  await expect(page.getByText(/^\$0\.\d\d of \$5\.00 used \(\d+%\)\. Resets on /)).toBeVisible();
  await page.reload();
  await expect(limit).toHaveValue('5');
  await shot(page, 'ai-usage.png');
  await limit.fill('');
  await page.getByRole('button', { name: 'Save limit' }).click();
  await expect(page.getByRole('meter')).toHaveCount(0);
  await expect(page.getByText(/of Claude use so far|No AI use yet this month/)).toBeVisible();
});

test('Ask your notes: the answer cites the right page, and the citation opens it', async ({ page }) => {
  const deal = await create(page, { title: 'Riverside Apartments', content: [para('Austin, 240 units, seller call Tuesday')] });
  await create(page, { title: 'Weekend errands', content: [para('Lemons and pasta')] });
  await page.goto('/');
  await page.getByRole('button', { name: /Ask your notes/ }).click();
  await page.getByLabel('Question').fill('How many units is Riverside?');
  await page.getByLabel('Question').press('Enter');
  const turn = page.locator('.ask-turn').last();
  await expect(turn.locator('.ask-text')).toHaveText('From your notes: Riverside Apartments 1.', { timeout: 15_000 });
  await expect(turn.locator('.ask-sources')).toContainText('1. Riverside Apartments');
  await expect(turn.locator('.ask-sources')).not.toContainText('Weekend errands');
  await shot(page, 'ai-ask.png');
  // Follow-up questions keep the conversation.
  await page.getByLabel('Question').fill('And the seller call?');
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(page.locator('.ask-turn')).toHaveCount(2);
  await expect(page.locator('.ask-turn').nth(1).locator('.ask-text')).toContainText('Riverside Apartments', { timeout: 15_000 });
  await turn.locator('a.cite').click();
  await expect(page).toHaveURL(new RegExp(`/p/${deal.id}$`));
  await expect(editor(page)).toContainText('240 units');
});

test('Ask your notes: a count comes from every row of the database, and Sources lists only what is cited', async ({ page }) => {
  const db = await create(page, { title: 'Offers', kind: 'database' });
  await page.request.put(`/api/databases/${db.id}/schema`, { data: { schema: [{ id: 'title', name: 'Name', type: 'title' }, { id: 'u', name: 'Units', type: 'number' }] } });
  for (let i = 0; i < 60; i++) await create(page, { parentId: db.id, title: `Offer ${i}`, props: { u: i } });
  await page.goto('/ask');
  const box = page.getByLabel('Question');
  await box.fill(`query ${JSON.stringify({ database_id: db.id, where: [{ column: 'Units', op: 'ge', value: 5 }], calculate: [{ column: 'Units', fn: 'sum' }] })}`);
  await box.press('Enter');
  const turn = page.locator('.ask-turn').last();
  await expect(turn.locator('.ask-text')).toContainText('Rows that match: 55', { timeout: 15_000 });
  await expect(turn.locator('.ask-text')).toContainText('"sum of Units":1760');
  await expect(turn.locator('.ask-sources')).toHaveCount(0); // the stand-in read the database but cited nothing
});

test('Ask AI about this page starts from that page', async ({ page }) => {
  const p = await create(page, { title: 'Lake trip', content: [para('Kayaks at 8am')] });
  await page.goto(`/p/${p.id}`);
  await page.getByRole('button', { name: 'Ask AI about this page' }).click();
  await expect(page.getByText('About “Lake trip”')).toBeVisible();
  await page.getByLabel('Question').fill('When do we leave?');
  await page.getByLabel('Question').press('Enter');
  await expect(page.locator('.ask-text').first()).toContainText('Lake trip 1', { timeout: 15_000 });
});

test('Ask AI on selected text: fix spelling, then replace the selection; kept after reload', async ({ page }) => {
  const p = await create(page, { title: 'Memo draft' });
  await page.goto(`/p/${p.id}`);
  await editor(page).click();
  await page.keyboard.type('teh plan is teh best');
  await page.keyboard.press('Shift+Home');
  await page.getByRole('button', { name: 'Ask AI', exact: true }).click();
  const dlg = page.getByRole('dialog', { name: 'Ask AI' });
  await dlg.getByRole('button', { name: 'Fix spelling and grammar' }).click();
  await expect(dlg.locator('.ai-out')).toHaveText('the plan is the best', { timeout: 15_000 });
  await shot(page, 'ai-rewrite.png');
  await dlg.getByRole('button', { name: 'Replace selection' }).click();
  await expect(dlg).toHaveCount(0);
  await expect(editor(page)).toContainText('the plan is the best');
  await expect(editor(page)).not.toContainText('teh');
  await expect(page.locator('.save')).toHaveText('Saved', { timeout: 10_000 });
  await page.reload();
  await expect(editor(page)).toContainText('the plan is the best');
  // The words before AI changed them are a version in History.
  const hist = await (await page.request.get(`/api/pages/${p.id}/history`)).json();
  const revs = await Promise.all(hist.map((h: { id: number }) => page.request.get(`/api/pages/${p.id}/history/${h.id}`).then((r) => r.json())));
  expect(revs.some((r) => JSON.stringify(r).includes('teh plan'))).toBe(true);
});

test('Ask AI on one word, then on the whole line: the reminder and the colors stay', async ({ page }) => {
  const at = Date.now() + 86_400_000;
  const p = await create(page, {
    title: 'Rent call',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'teh call ', styles: { textColor: 'red' } },
          { type: 'datemention', props: { date: new Date(at).toISOString().slice(0, 10), time: '09:00', remind: true, at, by: '', rid: 'ai-keep' } },
          { type: 'text', text: ' about teh rent', styles: {} },
        ],
        children: [],
      },
      para('teh next line'),
    ],
  });
  await page.goto(`/p/${p.id}`);
  const dlg = page.getByRole('dialog', { name: 'Ask AI' });
  const fix = async (sent: string) => {
    await page.getByRole('button', { name: 'Ask AI', exact: true }).click();
    await dlg.getByRole('button', { name: 'Fix spelling and grammar' }).click();
    await expect(dlg.locator('.ai-out')).toContainText(sent, { timeout: 15_000 });
    await dlg.getByRole('button', { name: 'Replace selection' }).click();
    await expect(dlg).toHaveCount(0);
  };
  const line = editor(page).locator('p').first();
  const saved = async () => (await (await page.request.get(`/api/pages/${p.id}`)).json()).content as { content: { type: string; text?: string; styles?: object; props?: object }[] }[];

  await line.getByText('teh call').dblclick({ position: { x: 5, y: 8 } });
  await fix('the');
  await expect(line).toContainText('the call');
  await expect(line).toContainText('about teh rent'); // not selected, not touched
  await expect(line.locator('[data-inline-content-type="datemention"]')).toHaveCount(1);

  await line.getByText('about teh rent').click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await fix('about the rent');
  await expect(line).toContainText('about the rent');
  await expect.poll(async () => JSON.stringify(await saved()), { timeout: 10_000 }).toContain('about the rent');
  const [first, second] = await saved();
  expect(first.content[0]).toMatchObject({ text: 'the call ', styles: { textColor: 'red' } });
  expect(first.content[1]).toMatchObject({ type: 'datemention', props: { remind: true, at, rid: 'ai-keep' } });
  expect(JSON.stringify(second)).toContain('teh next line');
});

test('Ask AI turns two lines into a list: only those lines go, and their reminder stays', async ({ page }) => {
  const at = Date.now() + 86_400_000;
  const p = await create(page, {
    title: 'Two lines',
    content: [
      para('Line one'),
      { type: 'paragraph', content: [{ type: 'text', text: 'Line two ', styles: {} }, { type: 'datemention', props: { date: new Date(at).toISOString().slice(0, 10), time: '09:00', remind: true, at, by: '', rid: 'ai-list' } }], children: [] },
      para('Line three'),
    ],
  });
  await page.goto(`/p/${p.id}`);
  await editor(page).getByText('Line one').click({ position: { x: 1, y: 8 } }); // before the first letter
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+End');
  await page.getByRole('button', { name: 'Ask AI', exact: true }).click();
  const dlg = page.getByRole('dialog', { name: 'Ask AI' });
  await dlg.getByRole('button', { name: 'Summarize', exact: true }).click();
  await expect(dlg.locator('.ai-out')).toContainText('Short summary of', { timeout: 15_000 });
  await dlg.getByRole('button', { name: 'Replace selection' }).click();
  const shape = async () => ((await (await page.request.get(`/api/pages/${p.id}`)).json()).content as { type: string; content: { type: string; text?: string }[] }[]).map((b) => `${b.type}: ${b.content.map((c) => c.text ?? c.type).join('')}`).filter((x) => x !== 'paragraph: ');
  await expect.poll(shape, { timeout: 10_000 }).toEqual(['bulletListItem: Short summary of Line one', 'paragraph: datemention', 'paragraph: Line three']);
});

test('/ Ask AI on the page: summarize and insert below, or discard', async ({ page }) => {
  const p = await create(page, { title: 'Call notes', content: [para('Seller wants to close by March'), para('Needs rent roll')] });
  await page.goto(`/p/${p.id}`);
  await editor(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/ask');
  await page.getByRole('option', { name: /Ask AI/ }).click();
  const dlg = page.getByRole('dialog', { name: 'Ask AI' });
  await dlg.getByRole('button', { name: 'Summarize this page' }).click();
  await expect(dlg.locator('.ai-out')).toContainText('Short summary of', { timeout: 15_000 });
  await dlg.getByRole('button', { name: 'Insert below' }).click();
  await expect(editor(page).locator('li, [data-content-type="bulletListItem"]').filter({ hasText: 'Short summary of' })).toHaveCount(1);
  await expect(editor(page)).toContainText('Needs rent roll');

  // Discard leaves the page alone.
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/ask');
  await page.getByRole('option', { name: /Ask AI/ }).click();
  await dlg.getByLabel('Tell AI what to write').fill('A closing checklist');
  await dlg.getByRole('button', { name: 'Go' }).click();
  await expect(dlg.locator('.ai-out')).toContainText('AI wrote: A closing checklist', { timeout: 15_000 });
  await dlg.getByRole('button', { name: 'Discard' }).click();
  await expect(editor(page)).not.toContainText('AI wrote');
  await expect(page.locator('.save')).toHaveText('Saved', { timeout: 10_000 });
});

test('Fill with AI: a select and a number column filled from each row', async ({ page }) => {
  const db = await create(page, { title: 'Deal tracker', kind: 'database' });
  await page.request.put(`/api/databases/${db.id}/schema`, {
    data: {
      schema: [
        { id: 'title', name: 'Name', type: 'title' },
        { id: 'stage', name: 'Stage', type: 'select', options: ['Sourcing', 'Under contract', 'Closed'] },
        { id: 'units', name: 'Units', type: 'number' },
      ],
    },
  });
  await create(page, { parentId: db.id, title: 'Riverside', content: [para('We are under contract. 240 units.')] });
  await create(page, { parentId: db.id, title: 'Hilltop', content: [para('Closed in May. 96 units.')] });
  await page.goto(`/p/${db.id}`);
  await page.getByRole('button', { name: 'Edit column Stage' }).click();
  await page.getByRole('button', { name: /Fill with AI/ }).click();
  const dlg = page.getByRole('dialog', { name: 'Fill with AI' });
  await dlg.getByLabel('What should go in this column?').fill('The deal stage');
  await dlg.getByRole('button', { name: 'Fill' }).click();
  await expect(dlg.locator('.fill-progress')).toContainText('2 of 2 rows filled', { timeout: 20_000 });
  await shot(page, 'ai-fill.png');
  await dlg.getByRole('button', { name: 'Done' }).click();
  const row = (t: string, v: string) => page.getByRole('row', { name: new RegExp(`^${t} .*${v}`) });
  await expect(row('Riverside', 'Under contract')).toBeVisible();
  await expect(row('Hilltop', 'Closed')).toBeVisible();

  await page.getByRole('button', { name: 'Edit column Units' }).click();
  await page.getByRole('button', { name: /Fill with AI/ }).click();
  await dlg.getByLabel('What should go in this column?').fill('Number of units');
  await dlg.getByRole('button', { name: 'Fill' }).click();
  await expect(dlg.locator('.fill-progress')).toContainText('2 of 2 rows filled', { timeout: 20_000 });
  await dlg.getByRole('button', { name: 'Done' }).click();
  await page.reload();
  await expect(row('Riverside', '240')).toBeVisible();
  await expect(row('Hilltop', '96')).toBeVisible();
});

test('phone: Ask your notes and the Ask AI dialog fit the screen', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  await page.goto('/ask');
  await page.getByLabel('Question').fill('How many units is Riverside?');
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(page.locator('.ask-text')).toContainText('Riverside', { timeout: 15_000 });
  const wide = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(await wide()).toBeLessThanOrEqual(0);
  await shot(page, 'ai-phone-ask.png');
  const p = await create(page, { title: 'Phone page', content: [para('Text to tidy up')] });
  await page.goto(`/p/${p.id}`);
  await page.getByRole('button', { name: 'Ask AI about this page' }).click();
  await expect(page.getByText('About “Phone page”')).toBeVisible();
  expect(await wide()).toBeLessThanOrEqual(0);
  await ctx.close();
});
