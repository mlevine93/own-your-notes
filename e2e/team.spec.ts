// Teams through the real screens: turn on accounts, invite a member, share pages, a guest, a second workspace.
// Turning on accounts changes the whole server, so these run on their own server and data folder.
import { test, expect, type Page, type Browser } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { startFakeOidc, type FakeOidc } from '../test/fake-oidc';

const shots = process.env.SHOTS_DIR;
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: path.join(shots, name), fullPage: false });
};
const editor = (page: Page) => page.locator('.doc .bn-editor');
const waitSaved = (page: Page) => expect(page.locator('.save')).toHaveText('Saved', { timeout: 10_000 });

const port = Number(process.env.OYN_E2E_PORT || process.env.E2E_PORT || 3917) + 3;
const base = `http://127.0.0.1:${port}`;
let server: ChildProcess;
let idp: FakeOidc;

test.describe.configure({ mode: 'serial' });

/** Settings in the sidebar folds away; open it (if it isn't already) to reach People, AI settings, theme... */
const openSettings = async (page: Page) => {
  const b = page.getByRole('button', { name: 'Settings', exact: true });
  if ((await b.getAttribute('aria-expanded')) !== 'true') await b.click();
};

test.beforeAll(async () => {
  const dir = path.resolve(`.data-e2e-people-${port}`);
  fs.rmSync(dir, { recursive: true, force: true });
  // A stand-in for Google sign-in, on this computer only.
  idp = await startFakeOidc();
  const oidcEnv = { OYN_PUBLIC_URL: base, OYN_OIDC_ISSUER: idp.issuer, OYN_OIDC_CLIENT_ID: idp.clientId, OYN_OIDC_CLIENT_SECRET: idp.clientSecret, OYN_OIDC_NAME: 'Acme SSO' };
  server = spawn('node', ['dist/server.js'], { env: { ...process.env, ...oidcEnv, OYN_DATA_DIR: dir, PORT: String(port), OYN_ANTHROPIC_BASE_URL: `http://127.0.0.1:${port - 1}` }, stdio: 'ignore' });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${base}/api/health`).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('team test server did not start');
});
test.afterAll(async () => {
  server?.kill();
  await idp?.close();
});

const fresh = async (browser: Browser, opts: Parameters<Browser['newContext']>[0] = {}) => {
  const ctx = await browser.newContext({ baseURL: base, ...opts });
  return { ctx, page: await ctx.newPage() };
};
let ownerState: string;
let mayaState: string;
let inviteUrl = '';

test('turn on accounts, then sign in with email and password', async ({ browser }) => {
  const { ctx, page } = await fresh(browser);
  await page.goto('/');
  await page.getByRole('button', { name: 'New page' }).first().click();
  await page.getByLabel('Page title').fill('Owner diary');
  await page.keyboard.press('Enter');
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('Private thoughts about the Austin deal');
  await waitSaved(page);

  await openSettings(page);
  await page.getByRole('link', { name: 'People' }).click();
  await expect(page.getByRole('heading', { name: 'Turn on accounts' })).toBeVisible();
  await page.getByLabel('Your name').fill('Olive Owner');
  await page.getByLabel('Your email').fill('olive@example.com');
  await page.getByLabel('Password (8 or more characters)').fill('owner-password-1');
  await page.getByLabel('Password again').fill('owner-password-2');
  await page.getByRole('button', { name: 'Turn on accounts' }).click();
  await expect(page.getByRole('alert')).toHaveText('The two passwords don’t match');
  await page.getByLabel('Password again').fill('owner-password-1');
  await page.getByRole('button', { name: 'Turn on accounts' }).click();
  await expect(page.getByRole('heading', { name: 'Members' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Members' })).toContainText('Olive Owner (you)');
  // The old page is in the Private section.
  await expect(page.getByRole('region', { name: 'Private' })).toContainText('Owner diary');
  await shot(page, '40-people.png');

  // Sign out, then back in with email and password.
  const offlineCopies = () => page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name).filter((n) => n?.startsWith('oyn')));
  expect((await offlineCopies()).length).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  // Signing out sends any unsent edits, then removes this browser's offline copy of the notes.
  expect(await offlineCopies()).toEqual([]);
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('oyn:meta:') || k === 'oyn:ws'))).toEqual([]);
  await page.getByLabel('Email', { exact: true }).fill('olive@example.com');
  await page.getByLabel('Password', { exact: true }).fill('wrong-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('Wrong email or password');
  await page.getByLabel('Password', { exact: true }).fill('owner-password-1');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('region', { name: 'Private' })).toContainText('Owner diary');
  ownerState = JSON.stringify(await ctx.storageState());
  await ctx.close();
});

test('invite a member with a link; they see workspace pages but not private ones', async ({ browser, context }) => {
  const { ctx, page } = await fresh(browser, { storageState: JSON.parse(ownerState) });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  // A page in the Workspace section is shared with every member.
  await page.getByRole('button', { name: 'New page in Workspace' }).click();
  await page.getByLabel('Page title').fill('Team roadmap');
  await page.keyboard.press('Enter');
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('Close the Dallas deal in Q1');
  await waitSaved(page);
  await expect(page.getByRole('region', { name: 'Workspace' })).toContainText('Team roadmap');

  await openSettings(page);
  await page.getByRole('link', { name: 'People' }).click();
  await page.getByLabel('Their email (optional: only that email can use the link)').fill('maya@example.com');
  await page.getByRole('button', { name: 'Create invite link' }).click();
  inviteUrl = await page.getByLabel('Invite link').inputValue();
  expect(inviteUrl).toMatch(new RegExp(`^${base}/invite/[A-Za-z0-9_-]{40,}$`));
  await expect(page.getByRole('list', { name: 'Open invites' })).toContainText('maya@example.com');
  await ctx.close();

  const m = await fresh(browser);
  await m.page.goto(inviteUrl);
  await expect(m.page.getByRole('heading', { name: 'Olive Owner invited you' })).toBeVisible();
  await expect(m.page.getByLabel('Email', { exact: true })).toHaveValue('maya@example.com');
  await m.page.getByLabel('Your name').fill('Maya Member');
  await m.page.getByLabel('Password (8 or more characters)').fill('maya-password-1');
  await m.page.getByRole('button', { name: 'Create account and join' }).click();
  await expect(m.page.getByRole('region', { name: 'Workspace' })).toContainText('Team roadmap');
  await expect(m.page.locator('.sidebar')).not.toContainText('Owner diary');
  await m.page.locator('.tree a', { hasText: 'Team roadmap' }).click();
  await expect(editor(m.page)).toContainText('Close the Dallas deal');
  await expect(editor(m.page)).toHaveAttribute('contenteditable', 'true');
  // The same link can't be used twice.
  const again = await fresh(browser);
  await again.page.goto(inviteUrl);
  await expect(again.page.getByRole('alert')).toContainText('expired or was already used');
  await again.ctx.close();
  mayaState = JSON.stringify(await m.ctx.storageState());
  await m.ctx.close();
});

test('share a private page as view-only: the member can read it but not edit it', async ({ browser }) => {
  const o = await fresh(browser, { storageState: JSON.parse(ownerState) });
  await o.page.goto('/');
  await o.page.locator('.tree a', { hasText: 'Owner diary' }).click();
  await o.page.getByRole('button', { name: 'Share' }).click();
  const panel = o.page.getByRole('dialog', { name: 'Share' });
  await expect(panel.getByLabel('Access for everyone in the workspace')).toHaveValue('');
  await panel.getByLabel('Add a person').selectOption({ label: 'Maya Member' });
  await panel.getByLabel('Their access').selectOption('view');
  await panel.getByRole('button', { name: 'Add' }).click();
  await expect(panel.getByRole('list', { name: 'People with access' })).toContainText('Maya Member');
  await expect(panel.getByLabel('Access for Maya Member')).toHaveValue('view');
  await shot(o.page, '41-share.png');

  const m = await fresh(browser, { storageState: JSON.parse(mayaState) });
  await m.page.goto('/');
  await expect(m.page.getByRole('region', { name: 'Shared with you' })).toContainText('Owner diary');
  await m.page.locator('.tree a', { hasText: 'Owner diary' }).click();
  await expect(editor(m.page)).toContainText('Private thoughts');
  await expect(editor(m.page)).toHaveAttribute('contenteditable', 'false');
  await expect(m.page.getByLabel('Page title')).toHaveAttribute('readonly', '');
  // She can see who has access, but can't change it.
  await m.page.getByRole('button', { name: 'Share' }).click();
  await expect(m.page.getByRole('dialog', { name: 'Share' }).getByLabel('Access for Maya Member')).toBeDisabled();
  await m.page.keyboard.press('Escape');

  // Raise her to edit: her open page switches to editable by itself, and her words reach the owner live.
  await panel.getByLabel('Access for Maya Member').selectOption('edit');
  await expect(panel.getByLabel('Access for Maya Member')).toHaveValue('edit');
  await expect(editor(m.page)).toHaveAttribute('contenteditable', 'true', { timeout: 10_000 });
  await editor(m.page).click();
  await m.page.keyboard.press('Control+End');
  await m.page.keyboard.press('Enter');
  await m.page.keyboard.type('Maya was here');
  await expect(editor(o.page)).toContainText('Maya was here', { timeout: 10_000 });

  // Lower her back to view: her open page turns read-only right away, without her reloading.
  await panel.getByLabel('Access for Maya Member').selectOption('view');
  await expect(editor(m.page)).toHaveAttribute('contenteditable', 'false', { timeout: 10_000 });
  await expect(editor(m.page)).toContainText('Maya was here');

  // Remove her: her open page closes by itself and the page leaves her sidebar.
  await panel.getByRole('button', { name: 'Remove Maya Member' }).click();
  await expect(panel.getByRole('list', { name: 'People with access' })).not.toContainText('Maya Member');
  await expect(m.page.locator('.sidebar')).not.toContainText('Owner diary', { timeout: 10_000 });
  await expect(m.page.locator('.sidebar')).toContainText('Team roadmap');
  await expect(editor(m.page)).toHaveCount(0);
  await o.ctx.close();
  await m.ctx.close();
});

test('AI keys: the admin shares a server key or not; a member adds their own key', async ({ browser }) => {
  // The stand-in for api.anthropic.com is the suite's (playwright.config.ts, base port + 2).
  const o = await fresh(browser, { storageState: JSON.parse(ownerState) });
  await o.page.goto('/ai');
  await o.page.getByLabel('Server Claude API key').fill('sk-ant-e2e-server-000000000000ssss');
  await o.page.getByRole('button', { name: 'Save key' }).nth(1).click();
  await expect(o.page.locator('.ai-settings').getByRole('status')).toHaveText('Server key saved.');
  await expect(o.page.locator('.ai-settings').getByRole('note')).toHaveText(/use the key this server shares/);

  const m = await fresh(browser, { storageState: JSON.parse(mayaState) });
  await m.page.goto('/ai');
  await expect(m.page.locator('.ai-settings').getByRole('note')).toHaveText(/use the key this server shares/);
  await expect(m.page.getByLabel('Server Claude API key')).toHaveCount(0); // members can't change it
  await expect(m.page.locator('main, .screen').first()).not.toContainText('ssss'); // or see any of it

  // The admin stops sharing: Maya is told to add her own key, and AI refuses until she does.
  await o.page.getByLabel(/Let people who haven’t added their own key/).uncheck();
  await expect(o.page.getByLabel(/Let people who haven’t added their own key/)).not.toBeChecked();
  await m.page.reload();
  await expect(m.page.locator('.ai-settings').getByRole('note')).toHaveText('This server doesn’t share its key. Add your own to use AI.');

  await m.page.getByLabel('Your Claude API key').fill('sk-ant-e2e-maya-0000000000000mmmm');
  await m.page.getByRole('button', { name: 'Save key' }).click();
  await expect(m.page.locator('.ai-settings').getByRole('status')).toHaveText('Your key is saved.');
  await expect(m.page.locator('.ai-settings').getByRole('note')).toHaveText('Your AI requests use your own key.');
  await expect(m.page.locator('.ai-settings')).toContainText('…mmmm');
  await m.page.getByRole('button', { name: 'Test the key' }).click();
  await expect(m.page.locator('.ai-settings').getByRole('status')).toHaveText(/It works\. .*with your key\./);
  await m.page.getByRole('radiogroup', { name: 'Model for your key' }).getByLabel(/Claude Haiku 5\.5/).check();
  await m.page.reload();
  await expect(m.page.getByRole('radiogroup', { name: 'Model for your key' }).getByLabel(/Claude Haiku 5\.5/)).toBeChecked();
  await shot(m.page, '46-ai-own-key.png');

  await m.page.getByRole('button', { name: 'Remove my key' }).click();
  await expect(m.page.locator('.ai-settings').getByRole('note')).toHaveText('This server doesn’t share its key. Add your own to use AI.');
  await o.page.getByLabel(/Let people who haven’t added their own key/).check();
  await o.ctx.close();
  await m.ctx.close();
});

test('invite a guest by email from the Share menu; the guest sees only that page', async ({ browser }) => {
  const o = await fresh(browser, { storageState: JSON.parse(ownerState) });
  await o.page.goto('/');
  await o.page.locator('.tree a', { hasText: 'Team roadmap' }).click();
  await o.page.getByRole('button', { name: 'Share' }).click();
  const panel = o.page.getByRole('dialog', { name: 'Share' });
  await panel.getByLabel('Invite by email').fill('client@example.org');
  await panel.getByLabel('Invite with access').selectOption('comment');
  await panel.getByRole('button', { name: 'Invite' }).click();
  const link = await panel.getByLabel('Guest invite link').inputValue();
  await o.ctx.close();

  const g = await fresh(browser);
  await g.page.goto(link);
  await expect(g.page.getByText('the page Team roadmap (can comment)')).toBeVisible();
  await g.page.getByLabel('Your name').fill('Cleo Client');
  await g.page.getByLabel('Password (8 or more characters)').fill('client-password-1');
  await g.page.getByRole('button', { name: 'Create account and join' }).click();
  await expect(editor(g.page)).toContainText('Close the Dallas deal');
  await expect(editor(g.page)).toHaveAttribute('contenteditable', 'false');
  await expect(g.page.getByRole('region', { name: 'Shared with you' })).toContainText('Team roadmap');
  await expect(g.page.locator('.sidebar')).not.toContainText('Owner diary');
  // No Workspace section to add pages to, and no member list.
  await expect(g.page.getByRole('button', { name: 'New page in Workspace' })).toHaveCount(0);
  await openSettings(g.page);
  await g.page.getByRole('link', { name: 'People' }).click();
  await expect(g.page.getByRole('heading', { name: 'Members' })).toHaveCount(0);
  await g.ctx.close();
});

test('a private page inside a shared page: members stop seeing it', async ({ browser }) => {
  const o = await fresh(browser, { storageState: JSON.parse(ownerState) });
  await o.page.goto('/');
  await o.page.locator('.tree a', { hasText: 'Team roadmap' }).click();
  await editor(o.page).click();
  await o.page.keyboard.press('Control+End');
  await o.page.keyboard.press('Enter');
  await o.page.keyboard.type('/page ins');
  await o.page.getByText('Page inside', { exact: true }).click();
  await expect(o.page.getByLabel('Page title')).toHaveValue('Untitled');
  await o.page.getByLabel('Page title').fill('Budget numbers');
  await o.page.keyboard.press('Enter');
  await expect(editor(o.page)).toBeFocused();
  await o.page.keyboard.type('Only for Olive');
  await waitSaved(o.page);
  await expect(o.page.locator('.sidebar')).toContainText('Budget numbers');

  const m = await fresh(browser, { storageState: JSON.parse(mayaState) });
  await expect(async () => {
    await m.page.goto('/');
    await expect(m.page.locator('.sidebar')).toContainText('Budget numbers', { timeout: 2000 });
  }).toPass({ timeout: 15_000 });

  await o.page.getByRole('button', { name: 'Share' }).click();
  const panel = o.page.getByRole('dialog', { name: 'Share' });
  await expect(panel.getByLabel('Access for everyone in the workspace')).toHaveValue('');
  await expect(panel).toContainText('Can edit from “Team roadmap”');
  await panel.getByLabel('Only the people listed here can open it').check();
  await expect(panel.getByLabel('Only the people listed here can open it')).toBeChecked();
  await expect(panel).not.toContainText('from “Team roadmap”');
  await expect(panel.getByRole('list', { name: 'People with access' })).toContainText('Olive Owner');
  await shot(o.page, '43-restricted.png');

  await m.page.reload();
  await expect(m.page.locator('.sidebar')).toContainText('Team roadmap');
  await expect(m.page.locator('.sidebar')).not.toContainText('Budget numbers');
  await o.ctx.close();
  await m.ctx.close();
});

test('a second workspace keeps its pages apart; switch between them', async ({ browser }) => {
  const o = await fresh(browser, { storageState: JSON.parse(ownerState) });
  await o.page.goto('/people');
  await o.page.getByLabel('New workspace name').fill('Side project');
  await o.page.getByRole('button', { name: 'Create workspace' }).click();
  const sw = o.page.getByRole('combobox', { name: 'Workspace', exact: true });
  await expect(sw).toHaveValue(/.+/);
  await expect(sw.locator('option:checked')).toHaveText('Side project');
  await expect(o.page.locator('.sidebar')).not.toContainText('Team roadmap');
  await o.page.getByRole('button', { name: 'New page' }).first().click();
  await o.page.getByLabel('Page title').fill('Side notes');
  await o.page.keyboard.press('Enter');
  await expect(editor(o.page)).toBeFocused();
  await o.page.keyboard.type('Only here');
  await waitSaved(o.page);
  await sw.selectOption({ label: 'My notes' });
  await expect(o.page.locator('.sidebar')).toContainText('Team roadmap');
  await expect(o.page.locator('.sidebar')).not.toContainText('Side notes');
  await o.ctx.close();
});

test('forgot password: the server admin makes a reset link; it sets a new password', async ({ browser }) => {
  // Without email set up, the sign-in screen says who to ask.
  const m = await fresh(browser);
  await m.page.goto('/');
  await m.page.getByRole('button', { name: 'Forgot your password?' }).click();
  await expect(m.page.getByText('This server doesn’t send email. Ask the person who runs it for a reset link')).toBeVisible();

  const o = await fresh(browser, { storageState: JSON.parse(ownerState) });
  await o.page.goto('/people');
  await o.page.getByRole('list', { name: 'Members' }).locator('li', { hasText: 'Maya Member' }).getByRole('button', { name: 'Reset link' }).click();
  const link = await o.page.getByLabel('Reset link').inputValue();
  expect(link).toMatch(new RegExp(`^${base}/reset/[A-Za-z0-9_-]{40,}$`));
  await o.ctx.close();

  await m.page.goto(link);
  await expect(m.page.getByRole('heading', { name: 'Pick a new password' })).toBeVisible();
  await expect(m.page.getByText('For Maya Member (maya@example.com)')).toBeVisible();
  await m.page.getByLabel('New password (8 or more characters)').fill('maya-password-2');
  await m.page.getByLabel('New password again').fill('maya-password-2');
  await m.page.getByRole('button', { name: 'Save new password' }).click();
  await expect(m.page.getByRole('region', { name: 'Workspace' })).toContainText('Team roadmap');
  // The link works once.
  await m.page.goto(link);
  await expect(m.page.getByRole('alert')).toContainText('expired or was already used');
  await m.ctx.close();
});

test('join from an invite link with an outside account (single sign-on), then sign in with it', async ({ browser }) => {
  const o = await fresh(browser, { storageState: JSON.parse(ownerState) });
  await o.page.goto('/people');
  await o.page.getByLabel('Their email (optional: only that email can use the link)').fill('nina@example.com');
  await o.page.getByRole('button', { name: 'Create invite link' }).click();
  const link = await o.page.getByLabel('Invite link').inputValue();
  await o.ctx.close();

  const n = await fresh(browser);
  await n.page.goto(link);
  await n.page.getByRole('link', { name: 'Join with Acme SSO' }).click();
  await expect(n.page.getByRole('heading', { name: 'Test sign-in provider' })).toBeVisible();
  await n.page.getByLabel('Email', { exact: true }).fill('nina@example.com');
  await n.page.getByLabel('Name', { exact: true }).fill('Nina Newhire');
  await n.page.getByRole('button', { name: 'Sign in' }).click();
  await expect(n.page.getByRole('region', { name: 'Workspace' })).toContainText('Team roadmap');
  // No password yet; she can add one.
  await openSettings(n.page);
  await n.page.getByRole('link', { name: 'People' }).click();
  await expect(n.page.getByRole('button', { name: 'Set a password' })).toBeVisible();
  await expect(n.page.getByLabel('Current password')).toHaveCount(0);

  // Sign out, then back in with the same outside account.
  await n.page.getByRole('button', { name: 'Sign out' }).click();
  await n.page.getByRole('link', { name: 'Continue with Acme SSO' }).click();
  await n.page.getByLabel('Email', { exact: true }).fill('nina@example.com');
  await n.page.getByRole('button', { name: 'Sign in' }).click();
  await expect(n.page.getByRole('region', { name: 'Workspace' })).toContainText('Team roadmap');
  await n.ctx.close();

  // Someone with no account and no invite is turned away with a clear reason.
  const x = await fresh(browser);
  await x.page.goto('/');
  await x.page.getByRole('link', { name: 'Continue with Acme SSO' }).click();
  await x.page.getByLabel('Email', { exact: true }).fill('stranger@example.com');
  await x.page.getByRole('button', { name: 'Sign in' }).click();
  await expect(x.page.getByRole('alert')).toContainText('There’s no account here for stranger@example.com');
  await expect(x.page).toHaveURL(`${base}/`);
  await shot(x.page, '44-sso-refused.png');
  await x.ctx.close();
});

test('phone: Share panel and People screen fit, no sideways scrolling', async ({ browser }) => {
  const o = await fresh(browser, { storageState: JSON.parse(ownerState), viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await o.page.goto('/');
  await o.page.getByRole('button', { name: 'Open pages' }).click();
  await o.page.locator('.tree a', { hasText: 'Team roadmap' }).click();
  await expect(editor(o.page)).toContainText('Dallas');
  const more = await o.page.getByRole('button', { name: 'More' }).boundingBox();
  expect(more!.x + more!.width).toBeLessThanOrEqual(390);
  await o.page.getByRole('button', { name: 'Share' }).click();
  const panel = o.page.getByRole('dialog', { name: 'Share' });
  await expect(panel.getByLabel('Invite by email')).toBeInViewport();
  await o.page.waitForTimeout(400);
  expect(await o.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await shot(o.page, '42-share-phone.png');
  // History moved into More on phones.
  await o.page.keyboard.press('Escape');
  await o.page.getByRole('button', { name: 'More' }).click();
  await o.page.getByRole('menuitem', { name: 'History' }).click();
  await expect(o.page.getByRole('heading', { name: /History|Versions/ })).toBeVisible();
  await o.page.goto('/people');
  await expect(o.page.getByRole('heading', { name: 'Members' })).toBeVisible();
  expect(await o.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await o.ctx.close();
});

const signIn = async (browser: Browser, email: string, password: string, opts: Parameters<Browser['newContext']>[0] = {}) => {
  const s = await fresh(browser, opts);
  await s.page.goto('/');
  await s.page.getByLabel('Email', { exact: true }).fill(email);
  await s.page.getByLabel('Password', { exact: true }).fill(password);
  await s.page.getByRole('button', { name: 'Sign in' }).click();
  await expect(s.page.getByRole('region', { name: 'Workspace' })).toBeVisible();
  return s;
};

test('teamspaces: make one, add a page to it, someone asks for access, approve it from the inbox, they join', async ({ browser }) => {
  const o = await fresh(browser, { storageState: JSON.parse(ownerState) });
  await o.page.goto('/people');
  await o.page.getByLabel('New teamspace name').fill('Acquisitions');
  await o.page.getByRole('button', { name: 'Create teamspace' }).click();
  await expect(o.page.getByRole('list', { name: 'Teamspaces' })).toContainText('Open · 1 member · you’re an owner');
  // It gets its own section in the sidebar, and a page made there belongs to it.
  const sec = o.page.getByRole('region', { name: 'Acquisitions' });
  await expect(sec).toContainText('Pages here are shared with this teamspace’s members.');
  await o.page.getByRole('button', { name: 'New page in Acquisitions' }).click();
  await o.page.getByLabel('Page title').fill('Pipeline review');
  await o.page.keyboard.press('Enter');
  await expect(editor(o.page)).toBeFocused();
  await o.page.keyboard.type('Three deals in diligence');
  await waitSaved(o.page);
  await expect(sec).toContainText('Pipeline review');
  const pageUrl = o.page.url();
  await o.page.getByRole('button', { name: 'Share' }).click();
  await expect(o.page.getByRole('dialog', { name: 'Share' }).getByLabel('Access for Acquisitions')).toHaveValue('edit');
  await o.page.keyboard.press('Escape');

  // Maya isn't in the teamspace: the link shows a way to ask for access.
  const m = await signIn(browser, 'maya@example.com', 'maya-password-2');
  await expect(m.page.locator('.sidebar')).not.toContainText('Pipeline review');
  await m.page.goto(pageUrl);
  await expect(m.page.getByRole('heading', { name: 'You don’t have access to this page' })).toBeVisible();
  await expect(m.page.locator('.sidebar')).not.toContainText('Three deals');
  await m.page.getByLabel('Access you need').selectOption('edit');
  await m.page.getByLabel('Note (optional)').fill('I’m running the Austin deal');
  await m.page.getByRole('button', { name: 'Request access' }).click();
  await expect(m.page.getByText('Request sent (can edit)')).toBeVisible();
  // Coming back later still shows it as sent.
  await m.page.reload();
  await expect(m.page.getByText('Request sent (can edit)')).toBeVisible();

  // The owner sees it in the inbox; opening it opens the Share menu with the request.
  await o.page.getByRole('link', { name: /Inbox/ }).click();
  const item = o.page.locator('.inbox-item', { hasText: 'asked for access to' });
  await expect(item).toContainText('Maya Member asked for access to Pipeline review');
  await expect(item).toContainText('I’m running the Austin deal');
  await item.click();
  const panel = o.page.getByRole('dialog', { name: 'Share' });
  const asks = panel.getByRole('region', { name: 'Asked for access' });
  await expect(asks).toContainText('Wants: can edit · “I’m running the Austin deal”');
  await shot(o.page, '45-access-request.png');
  await asks.getByRole('button', { name: 'Approve Maya Member' }).click();
  await expect(panel.getByLabel('Access for Maya Member')).toHaveValue('edit');
  await expect(panel.getByRole('region', { name: 'Asked for access' })).toHaveCount(0);

  // Maya's open screen gets the page by itself (access changes reach open pages), and she can edit.
  await expect(editor(m.page)).toContainText('Three deals', { timeout: 10_000 });
  await expect(editor(m.page)).toHaveAttribute('contenteditable', 'true');
  await m.page.getByRole('link', { name: /Inbox/ }).click();
  await expect(m.page.locator('.inbox-item').first()).toContainText('Olive Owner gave you access to Pipeline review');

  // She joins the open teamspace from People; it shows up in her sidebar.
  await openSettings(m.page);
  await m.page.getByRole('link', { name: 'People' }).click();
  const row = m.page.getByRole('list', { name: 'Teamspaces' }).locator('li', { hasText: 'Acquisitions' });
  await row.getByRole('button', { name: 'Join' }).click();
  await expect(row).toContainText('2 members · you’re a member');
  await expect(m.page.getByRole('region', { name: 'Acquisitions' })).toContainText('Pipeline review');
  await shot(m.page, '46-teamspaces.png');
  // A closed teamspace stays hidden from people outside it.
  await o.page.goto('/people');
  await o.page.getByLabel('New teamspace name').fill('Board');
  await o.page.getByLabel('Closed').check();
  await o.page.getByRole('button', { name: 'Create teamspace' }).click();
  await expect(o.page.getByRole('list', { name: 'Teamspaces' })).toContainText('Closed · 1 member');
  await m.page.reload();
  await expect(m.page.getByRole('list', { name: 'Teamspaces' })).not.toContainText('Board');
  // Its owner adds Maya from Manage; now she sees it.
  const board = o.page.getByRole('list', { name: 'Teamspaces' }).locator('li.team-li', { hasText: 'Board' });
  await board.getByRole('button', { name: 'Manage' }).click();
  await board.getByLabel('Add to Board').selectOption({ label: 'Maya Member' });
  await board.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(board.getByRole('list', { name: 'Members of Board' })).toContainText('Maya Member');
  await m.page.reload();
  await expect(m.page.getByRole('list', { name: 'Teamspaces' })).toContainText('Board');
  await expect(m.page.getByRole('region', { name: 'Board' })).toBeVisible();
  await o.ctx.close();
  await m.ctx.close();
});

test('link sharing: anyone in the workspace with the link can open a private page, view only', async ({ browser }) => {
  const o = await fresh(browser, { storageState: JSON.parse(ownerState) });
  await o.page.goto('/');
  await o.page.getByRole('button', { name: 'New page in Private' }).click();
  await o.page.getByLabel('Page title').fill('Offsite plan');
  await o.page.keyboard.press('Enter');
  await expect(editor(o.page)).toBeFocused();
  await o.page.keyboard.type('Lake house, March');
  await waitSaved(o.page);
  await o.page.getByRole('button', { name: 'Share' }).click();
  const panel = o.page.getByRole('dialog', { name: 'Share' });
  const link = await panel.getByLabel('Page link').inputValue();
  expect(link).toBe(o.page.url());
  await panel.getByLabel('Who can open it with the link').selectOption('wslink');
  await expect(panel.getByLabel('Link gives')).toHaveValue('view');
  await expect(panel.getByLabel('Link gives').locator('option')).toHaveText(['Can view', 'Can comment', 'Can edit']);

  const m = await signIn(browser, 'maya@example.com', 'maya-password-2');
  await expect(m.page.locator('.sidebar')).not.toContainText('Offsite plan');
  await m.page.goto(link);
  await expect(editor(m.page)).toContainText('Lake house');
  await expect(editor(m.page)).toHaveAttribute('contenteditable', 'false');
  // Back to "only people with access": her open page closes.
  await panel.getByLabel('Who can open it with the link').selectOption('');
  await expect(editor(m.page)).toHaveCount(0, { timeout: 10_000 });
  await o.ctx.close();
  await m.ctx.close();
});

test('phone: teamspaces, the request screen and the Share menu fit', async ({ browser }) => {
  const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
  const o = await fresh(browser, { storageState: JSON.parse(ownerState), ...phone });
  await o.page.goto('/people');
  await expect(o.page.getByRole('list', { name: 'Teamspaces' })).toContainText('Acquisitions');
  const board = o.page.getByRole('list', { name: 'Teamspaces' }).locator('li.team-li', { hasText: 'Board' });
  await board.getByRole('button', { name: 'Manage' }).click();
  await expect(board.getByRole('list', { name: 'Members of Board' })).toBeVisible();
  await o.page.waitForTimeout(300);
  expect(await o.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await o.page.getByRole('button', { name: 'Open pages' }).click();
  await o.page.locator('.tree a', { hasText: 'Offsite plan' }).click();
  await o.page.getByRole('button', { name: 'Share' }).click();
  await expect(o.page.getByRole('dialog', { name: 'Share' }).getByLabel('Page link')).toBeVisible();
  await o.page.waitForTimeout(300);
  expect(await o.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await shot(o.page, '47-share-link-phone.png');
  const url = o.page.url();
  await o.ctx.close();
  const m = await signIn(browser, 'maya@example.com', 'maya-password-2', phone);
  await m.page.goto(url);
  await expect(m.page.getByRole('button', { name: 'Request access' })).toBeVisible();
  expect(await m.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await m.ctx.close();
});

test('a button that notifies the people in a row: they get it in their inbox', async ({ browser }) => {
  const o = await fresh(browser, { storageState: JSON.parse(ownerState) });
  const m = await signIn(browser, 'maya@example.com', 'maya-password-2');
  const mayaId = (await (await m.page.request.get('/api/session')).json()).me.id;
  const db = await (await o.page.request.post('/api/pages', { data: { kind: 'database', title: 'Deal reviews', section: 'workspace' } })).json();
  await o.page.request.put(`/api/databases/${db.id}/schema`, { data: { schema: [{ id: 'title', name: 'Deal', type: 'title' }, { id: 'rev', name: 'Reviewer', type: 'person' }] } });
  await o.page.request.post('/api/pages', { data: { parentId: db.id, title: 'Austin portfolio', props: { rev: [`user:${mayaId}`] } } });
  await o.page.goto(`/p/${db.id}`);
  await o.page.getByRole('button', { name: 'Add column' }).click();
  await o.page.getByLabel('Name', { exact: true }).fill('Ask');
  await o.page.getByLabel('Type').selectOption('button');
  await o.page.getByLabel('Button text').fill('Ask for review');
  const first = o.page.getByRole('group', { name: 'Action 1' });
  await first.getByLabel('What to do').selectOption('notify');
  await expect(first.getByLabel('People to notify')).toHaveValue('rev');
  await first.getByLabel('Message').fill('Please review the rent roll');
  await o.page.getByRole('button', { name: 'Save' }).click();
  await o.page.locator('.db-table tbody tr').first().getByRole('button', { name: 'Ask for review' }).click();

  await m.page.getByRole('link', { name: /Inbox/ }).click();
  const item = m.page.locator('.inbox-item', { hasText: 'Please review the rent roll' });
  await expect(item).toContainText('Olive Owner sent you a note about');
  await expect(item).toContainText('Austin portfolio');
  await o.ctx.close();
  await m.ctx.close();
});

test('comments get emoji reactions; commenting follows a page and others’ edits reach the inbox', async ({ browser }) => {
  const o = await fresh(browser, { storageState: JSON.parse(ownerState) });
  await o.page.goto('/');
  await o.page.getByRole('button', { name: 'New page in Workspace' }).click();
  await o.page.getByLabel('Page title').fill('Weekly sync');
  await o.page.keyboard.press('Enter');
  await expect(editor(o.page)).toBeFocused();
  await o.page.keyboard.type('Agenda');
  await waitSaved(o.page);
  const url = o.page.url();

  const m = await signIn(browser, 'maya@example.com', 'maya-password-2');
  await m.page.goto(url);
  const mDisc = m.page.getByRole('region', { name: 'Discussion' });
  await mDisc.getByLabel('Add a comment to this page').fill('Looks good to me');
  await mDisc.getByRole('button', { name: 'Comment' }).click();
  await expect(mDisc.locator('.c-thread')).toContainText('Looks good to me');

  // The owner reacts with 👍 from the quick row.
  await o.page.reload();
  const oDisc = o.page.getByRole('region', { name: 'Discussion' });
  await expect(oDisc).toContainText('Looks good to me');
  await oDisc.getByRole('button', { name: 'Add reaction' }).click();
  await o.page.getByRole('dialog', { name: 'Choose a reaction' }).getByRole('button', { name: 'React with 👍' }).click();
  await expect(oDisc.getByRole('button', { name: '👍 1: Olive Owner' })).toHaveAttribute('aria-pressed', 'true');
  await shot(o.page, '48-reactions.png');

  // Maya sees it (within a few seconds) and adds hers by clicking the same chip.
  await expect(mDisc.getByRole('button', { name: '👍 1: Olive Owner' })).toHaveAttribute('aria-pressed', 'false', { timeout: 10_000 });
  await mDisc.getByRole('button', { name: '👍 1: Olive Owner' }).click();
  await expect(mDisc.getByRole('button', { name: /^👍 2: / })).toHaveAttribute('aria-pressed', 'true');
  await mDisc.getByRole('button', { name: /^👍 2: / }).click();
  await expect(mDisc.getByRole('button', { name: '👍 1: Olive Owner' })).toHaveAttribute('aria-pressed', 'false');

  // Maya follows the page because she commented: the owner's edit reaches her inbox.
  await editor(o.page).click();
  await o.page.keyboard.press('Control+End');
  await o.page.keyboard.press('Enter');
  await o.page.keyboard.type('Decision: go ahead');
  await waitSaved(o.page);
  await expect(async () => {
    await m.page.goto('/inbox');
    // One notice for the page, brought up to date with the latest edit while unread.
    await expect(m.page.locator('.inbox-item', { hasText: 'edited' })).toContainText('Olive Owner edited Weekly sync', { timeout: 1000 });
    await expect(m.page.locator('.inbox-item', { hasText: 'edited' })).toContainText('Decision: go ahead', { timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  await expect(m.page.locator('.inbox-item', { hasText: 'edited' })).toHaveCount(1);
  // She turns following off from the page's More menu.
  await m.page.locator('.inbox-item', { hasText: 'edited' }).click();
  await m.page.getByRole('button', { name: 'More' }).click();
  const fol = m.page.getByRole('menuitemcheckbox', { name: '✓ Following' });
  await expect(fol).toHaveAttribute('aria-checked', 'true');
  await fol.click();
  await expect(m.page.getByRole('menuitemcheckbox', { name: 'Follow' })).toHaveAttribute('aria-checked', 'false');
  await m.page.keyboard.press('Escape');

  // Follow a person: Maya's screen keeps the owner's cursor in view while they write far down the page.
  await m.page.reload();
  await expect(editor(m.page)).toContainText('Decision');
  await editor(o.page).click();
  await o.page.keyboard.press('Control+End');
  for (let i = 0; i < 40; i++) await o.page.keyboard.press('Enter');
  await o.page.keyboard.type('Bottom line');
  const caret = m.page.locator('.bn-collaboration-cursor__label', { hasText: 'Olive Owner' });
  await expect(caret).toHaveCount(1, { timeout: 10_000 });
  await m.page.evaluate(() => window.scrollTo(0, 0));
  await expect(caret).not.toBeInViewport();
  await m.page.getByRole('button', { name: 'Follow Olive Owner' }).click();
  await expect(caret).toBeInViewport({ timeout: 5000 });
  await o.page.keyboard.type(' and more');
  await expect(m.page.locator('.follow-pill')).toContainText('Following Olive Owner');
  await o.ctx.close();
  await m.ctx.close();
});

test('database: see which cell someone is in, follow them, and comment on one property of a row', async ({ browser }) => {
  const o = await fresh(browser, { storageState: JSON.parse(ownerState) });
  await o.page.goto('/');
  await o.page.getByRole('button', { name: 'New database' }).click();
  await o.page.getByLabel('Page title').fill('Pipeline');
  // This test adds its own Stage column to a bare table, so drop the starter Status and Date.
  await expect(o.page).toHaveURL(/\/p\//);
  const pipeId = o.page.url().split('/p/')[1];
  expect((await o.page.request.put(`/api/databases/${pipeId}/schema`, { data: { schema: [{ id: 'title', name: 'Name', type: 'title' }] } })).ok()).toBeTruthy();
  await o.page.reload();
  await expect(o.page.locator('.db-table thead')).not.toContainText('Status');
  await o.page.getByRole('button', { name: 'Add column' }).click();
  await o.page.getByLabel('Name', { exact: true }).fill('Stage');
  await o.page.getByRole('button', { name: 'Save' }).click();
  await o.page.getByRole('button', { name: 'New row' }).click();
  const row = o.page.locator('.db-table tbody tr').first();
  await row.locator('input').first().fill('Austin');
  await row.locator('input').first().press('Enter');
  await o.page.getByRole('button', { name: 'Share' }).click();
  await o.page.getByRole('dialog', { name: 'Share' }).getByLabel('Access for everyone in the workspace').selectOption('edit');
  await o.page.keyboard.press('Escape');
  const url = o.page.url();

  const m = await signIn(browser, 'maya@example.com', 'maya-password-2');
  await m.page.goto(url);
  await expect(m.page.locator('.db-table tbody tr')).toHaveCount(1);
  // The owner clicks into the Stage cell: Maya sees the cell outlined with the owner's name.
  await o.page.locator('.db-table tbody tr').first().locator('td').nth(1).locator('input').first().click();
  await expect(m.page.locator('.cell-here-name')).toHaveText('Olive Owner', { timeout: 10_000 });
  // Maya follows the owner from the avatar; Stop ends it.
  await m.page.getByRole('button', { name: 'Follow Olive Owner' }).click();
  await expect(m.page.getByRole('status').filter({ hasText: 'Following Olive Owner' })).toBeVisible();
  await m.page.locator('.follow-pill').getByRole('button', { name: 'Stop' }).click();
  await expect(m.page.locator('.follow-pill')).toHaveCount(0);
  // Leaving the cell clears the outline.
  await o.page.getByLabel('Page title').click();
  await expect(m.page.locator('.cell-here-name')).toHaveCount(0, { timeout: 10_000 });

  // The owner comments on the row's Stage property from the row page.
  await o.page.locator('.db-table tbody tr').first().getByRole('link', { name: 'Open' }).click();
  await o.page.getByRole('button', { name: 'Comment on Stage' }).click();
  const panel = o.page.getByRole('complementary', { name: 'Comments' });
  await expect(panel.locator('.c-draft')).toContainText('Stage');
  await panel.getByLabel('New comment').fill('Is this still LOI?');
  await panel.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect(o.page.getByRole('button', { name: '1 comment on Stage' })).toBeVisible();
  await shot(o.page, '49-property-comment.png');

  // In the table, Maya sees a count in that cell; it opens the row with the thread.
  await m.page.reload();
  const badge = m.page.getByRole('link', { name: '1 comment on Stage' });
  await expect(badge).toBeVisible();
  await badge.click();
  await expect(m.page.getByRole('complementary', { name: 'Comments' })).toContainText('Is this still LOI?');
  await o.ctx.close();
  await m.ctx.close();
});
