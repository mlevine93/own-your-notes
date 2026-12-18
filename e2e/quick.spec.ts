// Quick note (/quick): the small window the desktop app opens with Ctrl+Alt+N or its tray icon.
// Type, save, and the note lands as a new page in "Inbox". Favorites and recent pages open in one click.
import { test, expect, type Page } from '@playwright/test';
import path from 'node:path';

const shots = process.env.SHOTS_DIR;
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: path.join(shots, name) });
};

type Item = { id: string; parent_id: string | null; title: string; kind: string; is_row: boolean };
const tree = async (page: Page) => (await (await page.request.get('/api/tree')).json()) as Item[];
const inboxOf = (t: Item[]) => t.find((x) => x.parent_id === null && x.kind === 'page' && !x.is_row && x.title.toLowerCase() === 'inbox');

test.describe.configure({ mode: 'serial' });
test.use({ viewport: { width: 380, height: 560 } });

test('a quick note is saved as a new page in Inbox (made if missing), first line as its title', async ({ page }) => {
  await page.goto('/quick');
  const box = page.getByRole('textbox', { name: 'Quick note' });
  await expect(box).toBeFocused();
  await expect(page.getByRole('button', { name: 'Save to Inbox' })).toBeDisabled();
  await box.fill('Call Dana about the lease\nAsk about the 2nd floor and https://example.com/plan');
  await shot(page, 'quick-1-typing.png');
  await box.press('Control+Enter');
  await expect(page.getByRole('status')).toContainText('Saved to Inbox as “Call Dana about the lease”');
  await expect(box).toHaveValue('');
  await expect(box).toBeFocused();

  const t = await tree(page);
  const inbox = inboxOf(t);
  expect(inbox).toBeTruthy();
  const note = t.find((x) => x.parent_id === inbox!.id && x.title === 'Call Dana about the lease');
  expect(note).toBeTruthy();
  const body = (await (await page.request.get(`/api/pages/${note!.id}`)).json()) as { content: any[] };
  // The title isn't repeated in the body; the rest is, with its link clickable.
  expect(body.content).toHaveLength(1);
  const inline = body.content[0].content;
  expect(inline[0]).toMatchObject({ type: 'text', text: 'Ask about the 2nd floor and ' });
  expect(inline[1]).toMatchObject({ type: 'link', href: 'https://example.com/plan' });

  // A second note goes in the same Inbox, not a new one.
  await box.fill('Second thought');
  await page.getByRole('button', { name: 'Save to Inbox' }).click();
  await expect(page.getByRole('status')).toContainText('Second thought');
  const t2 = await tree(page);
  expect(t2.filter((x) => x.parent_id === null && x.title.toLowerCase() === 'inbox')).toHaveLength(1);
  expect(t2.some((x) => x.parent_id === inbox!.id && x.title === 'Second thought')).toBeTruthy();
  await shot(page, 'quick-2-saved.png');
});

test('what is typed survives closing the window, and a failed save keeps it', async ({ page, context }) => {
  await page.goto('/quick');
  const box = page.getByRole('textbox', { name: 'Quick note' });
  await box.fill('Half-written idea');
  await page.reload();
  await expect(box).toHaveValue('Half-written idea');

  // The server can't be reached: the note stays, and the person is told.
  await context.route('**/api/pages', (r) => r.abort('internetdisconnected'));
  await page.getByRole('button', { name: 'Save to Inbox' }).click();
  await expect(page.getByRole('alert')).toContainText('Not saved yet');
  await expect(box).toHaveValue('Half-written idea');
  await page.reload();
  await expect(box).toHaveValue('Half-written idea');

  await context.unroute('**/api/pages');
  await page.getByRole('button', { name: 'Save to Inbox' }).click();
  await expect(page.getByRole('status')).toContainText('Half-written idea');
  await page.reload();
  await expect(box).toHaveValue('');
});

test('favorites and recent pages are listed and open the page', async ({ page }) => {
  const res = await page.request.post('/api/pages', { data: { title: 'Deal pipeline' } });
  const fav = (await res.json()) as { id: string };
  await page.request.post(`/api/pages/${fav.id}/favorite`, { data: { on: true } });
  await page.request.post('/api/pages', { data: { title: 'Weekly notes' } });

  await page.goto('/quick');
  const favs = page.getByRole('navigation', { name: 'Pages' }).locator('section', { hasText: 'Favorites' });
  await expect(favs.getByRole('link', { name: 'Deal pipeline' })).toBeVisible();
  const recent = page.getByRole('navigation', { name: 'Pages' }).locator('section', { hasText: 'Recent' });
  await expect(recent.getByRole('link', { name: 'Weekly notes' })).toBeVisible();
  // A favorite isn't listed twice, and Inbox itself isn't a "recent page".
  await expect(recent.getByRole('link', { name: 'Deal pipeline' })).toHaveCount(0);
  await expect(recent.getByRole('link', { name: 'Inbox', exact: true })).toHaveCount(0);
  await shot(page, 'quick-3-lists.png');

  await favs.getByRole('link', { name: 'Deal pipeline' }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${fav.id}$`));
  await expect(page.getByLabel('Page title')).toHaveValue('Deal pipeline');
});

test.describe('desktop window', () => {
  // The app catches these addresses at the window level, before a service worker could answer them;
  // block the service worker here so the test sees the requests the same way.
  test.use({ serviceWorkers: 'block' });
  test('in the desktop app, pages open and Esc hides through /quick/open and /quick/hide; in a browser those lead on', async ({ page }) => {
    const { id } = (await (await page.request.post('/api/pages', { data: { title: 'Opened from widget' } })).json()) as { id: string };
    await page.goto('/quick?app=desktop');
    // The desktop app catches these addresses before they load. Record that they were asked for.
    const asked: string[] = [];
    await page.route('**/quick/**', (r) => {
      asked.push(new URL(r.request().url()).pathname);
      return r.fulfill({ status: 204, body: '' });
    });
    await page.getByRole('link', { name: 'Opened from widget' }).click();
    await expect.poll(() => asked).toContain(`/quick/open/${id}`);
    await page.goto('/quick?app=desktop');
    await page.getByRole('textbox', { name: 'Quick note' }).press('Escape');
    await expect.poll(() => asked).toContain('/quick/hide');
    await page.unroute('**/quick/**');

    // Opened in a browser, those addresses still do the sensible thing.
    await page.goto(`/quick/open/${id}`);
    await expect(page).toHaveURL(new RegExp(`/p/${id}$`));
    await page.goto('/quick/hide');
    await expect(page).toHaveURL(/\/quick$/);
    await expect(page.getByRole('textbox', { name: 'Quick note' })).toBeVisible();
  });
});

test('a note saved in the Quick note window refreshes the main window’s page list without a reload', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const main = await ctx.newPage();
  await main.goto('/');
  await expect(main.locator('.sidebar')).toContainText('Inbox');
  const quick = await ctx.newPage();
  await quick.goto('/quick');
  await quick.getByRole('textbox', { name: 'Quick note' }).fill('Shows up in the sidebar');
  const refreshed = main.waitForRequest((r) => new URL(r.url()).pathname === '/api/tree', { timeout: 5000 });
  await quick.getByRole('button', { name: 'Save to Inbox' }).click();
  await expect(quick.getByRole('status')).toBeVisible();
  await refreshed;
  await ctx.close();
});
