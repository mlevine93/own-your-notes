// Installable app: manifest and icons, service worker, offline start and pictures, Share to Notes,
// Install app, New version ready, and the phone layout. Runs against the built server (dist/web/sw.js).
import { test, expect, type Page, type BrowserContext } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const shots = process.env.PWA_SHOTS_DIR;
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: path.join(shots, name) });
};
// The page's own editor, not the one inside a synced block.
const editor = (page: Page) => page.locator('.doc .bn-editor:not(.synced .bn-editor)');
const para = (t: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t, styles: {} }], children: [] });
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGP4X+GJFTEMLQkA8M1wAXemTHwAAAAASUVORK5CYII=', 'base64');

/** Wait until the service worker is running and in charge of this page. */
async function swInCharge(page: Page) {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller)
      await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
  });
}

async function newPage(ctx: BrowserContext | Page, body: Record<string, unknown>) {
  const res = await ctx.request.post('/api/pages', { data: body });
  expect(res.ok()).toBeTruthy();
  return (await res.json()) as { id: string; head_rev: number };
}

test.describe.configure({ mode: 'serial' });

/** Settings in the sidebar folds away; open it (if it isn't already) to reach People, AI settings, theme... */
const openSettings = async (page: Page) => {
  const b = page.getByRole('button', { name: 'Settings', exact: true });
  if ((await b.getAttribute('aria-expanded')) !== 'true') await b.click();
};

test('manifest is served with the right type, its icons load, and Chrome finds the app installable', async ({ page }) => {
  const res = await page.request.get('/manifest.webmanifest');
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toBe('application/manifest+json');
  const m = await res.json();
  expect(m.name).toBe('Own Your Notes');
  expect(m.short_name).toBe('Notes');
  expect(m.display).toBe('standalone');
  expect(m.share_target.action).toBe('/share');
  for (const icon of m.icons) {
    const r = await page.request.get(icon.src);
    expect(r.status(), icon.src).toBe(200);
    expect(r.headers()['content-type']).toBe(icon.type);
  }
  expect(m.icons.some((i: any) => i.purpose === 'maskable' && i.sizes === '512x512')).toBeTruthy();
  const apple = await page.request.get('/icons/apple-touch-icon.png');
  expect(apple.headers()['content-type']).toBe('image/png');

  await page.goto('/');
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest');
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', '/icons/apple-touch-icon.png');
  await swInCharge(page);
  const cdp = await page.context().newCDPSession(page);
  const { installabilityErrors } = (await cdp.send('Page.getInstallabilityErrors' as never)) as { installabilityErrors: { errorId: string }[] };
  // Playwright's browser contexts are incognito windows, where Chrome never installs apps; anything else is a real problem.
  expect(installabilityErrors.filter((e) => e.errorId !== 'in-incognito')).toEqual([]);
  const { errors } = (await cdp.send('Page.getAppManifest' as never)) as { errors: unknown[] };
  expect(errors).toEqual([]);
  const sw = await page.request.get('/sw.js');
  expect(sw.headers()['content-type']).toBe('text/javascript');
  expect(sw.headers()['cache-control']).toBe('no-cache');
});

test('offline: the app opens with no network, with the page list and a page opened before', async ({ page, context }) => {
  const p = await newPage(page, { title: 'Packing list', content: [para('Passport, charger, rain jacket')] });
  await page.goto('/');
  await swInCharge(page);
  await page.locator('.tree a', { hasText: 'Packing list' }).click();
  await expect(editor(page)).toContainText('Passport, charger');
  await expect(page.locator('.save')).toHaveText('Saved', { timeout: 10_000 });

  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('.tree')).toContainText('Packing list');
  await expect(editor(page)).toContainText('Passport, charger', { timeout: 15_000 });
  // Still editable offline (the device copy), and kept for later.
  await editor(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(', sunglasses');
  await expect(page.locator('.save')).toHaveText('Saved on this device', { timeout: 15_000 });
  await page.goto('/');
  await expect(page.locator('.tree')).toContainText('Packing list');
  await context.setOffline(false);
  await page.goto(`/p/${p.id}`);
  await expect(editor(page)).toContainText('sunglasses');
  await expect(page.locator('.save')).toHaveText('Saved', { timeout: 15_000 });
  await expect.poll(async () => JSON.stringify((await (await page.request.get(`/api/pages/${p.id}`)).json()).content), { timeout: 15_000 }).toContain('sunglasses');
});

test('the service worker never stores API answers (offline reading uses the IndexedDB copy)', async ({ page }) => {
  await page.goto('/');
  await swInCharge(page);
  await page.evaluate(async () => {
    await fetch('/api/tree');
    await fetch('/api/status');
  });
  const keys = await page.evaluate(async () => {
    const out: string[] = [];
    for (const n of await caches.keys()) for (const r of await (await caches.open(n)).keys()) out.push(new URL(r.url).pathname);
    return out;
  });
  expect(keys.length).toBeGreaterThan(0); // the app itself is kept
  expect(keys.filter((k) => k.startsWith('/api/'))).toEqual([]);
});

test('a page never opened on this device reads offline, picture included', async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const p = await newPage(page, { title: 'Trip itinerary', content: [para('Day 1: ferry at 9:40')] });
  const up = await page.request.post('/api/files', { multipart: { file: { name: 'dot.png', mimeType: 'image/png', buffer: PNG }, pageId: p.id } });
  const file = await up.json();
  await page.request.put(`/api/pages/${p.id}`, {
    data: { baseRev: p.head_rev, clientId: 'e2e', content: [para('Day 1: ferry at 9:40'), { type: 'image', props: { url: file.url, name: 'dot.png', caption: '' }, children: [] }] },
  });

  await page.goto('/');
  await swInCharge(page);
  await page.reload(); // the copy runs in the background after the sidebar loads
  // Wait until both the page (IndexedDB) and its picture (service worker) are on the device.
  await expect
    .poll(
      () =>
        page.evaluate(
          ({ id, url }) =>
            new Promise<boolean>((ok) => {
              const r = indexedDB.open('oyn-offline');
              r.onsuccess = () => {
                const g = r.result.transaction('pages').objectStore('pages').get(id);
                g.onsuccess = async () => {
                  const pic = await caches.match(url);
                  ok(!!g.result && JSON.stringify(g.result.value.content).includes('dot.png') && !!pic);
                };
                g.onerror = () => ok(false);
              };
              r.onerror = () => ok(false);
            }),
          { id: p.id, url: file.url },
        ),
      { timeout: 30_000 },
    )
    .toBe(true);

  await ctx.setOffline(true);
  await page.reload();
  await page.locator('.tree a', { hasText: 'Trip itinerary' }).click();
  await expect(page.locator('.doc')).toContainText('Day 1: ferry at 9:40', { timeout: 15_000 });
  await expect(page.getByText('Read only for now')).toBeVisible();
  await expect.poll(() => page.locator('.doc img').first().evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  await shot(page, 'pwa-offline-copy.png');

  // Back online, the same page opens in the live editor again.
  await ctx.setOffline(false);
  await page.reload();
  await expect(editor(page)).toContainText('Day 1: ferry at 9:40');
  await expect(page.getByText('Read only for now')).toHaveCount(0);
  await ctx.close();
});

test('share to Notes (Android share sheet): text, link and a picture become a page in Inbox', async ({ page }) => {
  await page.goto('/');
  await swInCharge(page);
  // What Android does when you pick Notes in the share sheet: a multipart POST to the manifest's share_target.
  await page.evaluate((png) => {
    const f = document.createElement('form');
    f.method = 'POST';
    f.action = '/share';
    f.enctype = 'multipart/form-data';
    for (const [k, v] of [['title', 'Cast iron care'], ['text', 'Dry it on the stove, then a thin coat of oil'], ['url', 'https://example.com/cast-iron']]) {
      const i = document.createElement('input');
      i.name = k;
      i.value = v;
      f.append(i);
    }
    const fi = document.createElement('input');
    fi.type = 'file';
    fi.name = 'files';
    const dt = new DataTransfer();
    dt.items.add(new File([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], 'pan.png', { type: 'image/png' }));
    fi.files = dt.files;
    f.append(fi);
    document.body.append(f);
    f.submit();
  }, PNG.toString('base64'));
  await page.waitForURL(/\/share\?id=/);
  await expect(page.getByRole('heading', { name: 'Save to Notes' })).toBeVisible();
  await expect(page.getByLabel('Title')).toHaveValue('Cast iron care');
  await expect(page.locator('.share-files')).toContainText('pan.png');
  await expect(page.getByLabel(/In “Inbox”/)).toBeChecked();
  await shot(page, 'pwa-share.png');
  await page.getByRole('button', { name: 'Save page' }).click();
  await page.waitForURL(/\/p\//);
  await expect(page.getByLabel('Page title')).toHaveValue('Cast iron care');
  await expect(editor(page)).toContainText('Dry it on the stove');
  await expect(editor(page).locator('a[href="https://example.com/cast-iron"]')).toBeVisible();
  await expect.poll(() => editor(page).locator('img').first().evaluate((i: HTMLImageElement) => i.naturalWidth).catch(() => 0), { timeout: 10_000 }).toBeGreaterThan(0);
  const id = new URL(page.url()).pathname.slice(3);
  const tree: any[] = await (await page.request.get('/api/tree')).json();
  const inbox = tree.find((t) => t.title === 'Inbox' && t.parent_id === null);
  expect(inbox).toBeTruthy();
  expect(tree.find((t) => t.id === id).parent_id).toBe(inbox.id);
  // The shared files are cleared from the device once saved.
  expect(await page.evaluate(async () => (await (await caches.open('oyn-share')).keys()).length)).toBe(0);

  // A second share goes in the same Inbox; a third, saved at the top level.
  await page.goto('/share?title=Second%20thought&text=Call%20the%20plumber');
  await page.getByRole('button', { name: 'Save page' }).click();
  await page.waitForURL(/\/p\//);
  await page.goto('/share?text=Buy%20lemons%0Aand%20mint');
  await expect(page.getByLabel('Title')).toHaveValue('Buy lemons');
  await page.getByLabel('As a new top-level page').check();
  await page.getByRole('button', { name: 'Save page' }).click();
  await page.waitForURL(/\/p\//);
  await expect(editor(page)).toContainText('and mint');
  const tree2: any[] = await (await page.request.get('/api/tree')).json();
  expect(tree2.filter((t) => t.title === 'Inbox')).toHaveLength(1);
  expect(tree2.find((t) => t.title === 'Second thought').parent_id).toBe(inbox.id);
  expect(tree2.find((t) => t.title === 'Buy lemons').parent_id).toBeNull();
});

test('share without the service worker: the server passes the words on to the Save screen', async ({ page }) => {
  const res = await page.request.post('/share', { multipart: { title: 'From the server', text: 'Hello' }, maxRedirects: 0 });
  expect(res.status()).toBe(303);
  expect(res.headers().location).toBe('/share?title=From+the+server&text=Hello');
});

test('Install app: uses the browser’s install dialog where it has one', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => {
    const e = new Event('beforeinstallprompt', { cancelable: true }) as any;
    e.prompt = async () => ((window as any).__prompted = true);
    e.userChoice = Promise.resolve({ outcome: 'accepted' });
    window.dispatchEvent(e);
  });
  const btn = page.getByRole('button', { name: 'Install app' });
  await expect(btn).toBeVisible();
  await btn.click();
  await expect.poll(() => page.evaluate(() => (window as any).__prompted)).toBe(true);
  await expect(btn).toHaveCount(0);
});

test('Install app on iPhone Safari shows the Add to Home Screen steps', async ({ browser }) => {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  });
  const page = await ctx.newPage();
  await page.goto('/');
  await page.getByRole('button', { name: 'Open pages' }).click();
  await page.getByRole('button', { name: 'Install app' }).click();
  const steps = page.getByRole('region', { name: 'How to install on iPhone or iPad' });
  await expect(steps).toContainText('Add to Home Screen');
  await expect(steps).toContainText('Share');
  await steps.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await shot(page, 'pwa-ios-install.png');
  await ctx.close();
});

test('opened from the home screen: no Install app, and a Back button since there is no browser bar', async ({ browser }) => {
  const ctx = await browser.newContext();
  await ctx.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = (q: string) => (q.includes('display-mode: standalone') ? ({ ...real(q), matches: true, media: q, addEventListener() {}, removeEventListener() {} } as any) : real(q));
  });
  const page = await ctx.newPage();
  await page.goto('/');
  await page.evaluate(() => {
    const e = new Event('beforeinstallprompt') as any;
    e.prompt = async () => undefined;
    e.userChoice = Promise.resolve({ outcome: 'dismissed' });
    window.dispatchEvent(e);
  });
  await expect(page.getByRole('button', { name: 'Install app' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Back' })).toHaveCount(0); // nothing to go back to on the home screen
  await page.locator('.tree a', { hasText: 'Packing list' }).click();
  await expect(page.getByLabel('Page title')).toHaveValue('Packing list');
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page).toHaveURL(/\/$/);
  await ctx.close();
});

test('"New page" home screen shortcut makes a page and opens it', async ({ page }) => {
  const before: any[] = await (await page.request.get('/api/tree')).json();
  await page.goto('/new');
  await page.waitForURL(/\/p\//);
  await expect(page.getByLabel('Page title')).toHaveValue('');
  const after: any[] = await (await page.request.get('/api/tree')).json();
  expect(after.length).toBe(before.length + 1);
  // Back doesn't land on /new again (which would make another page).
  expect(await page.evaluate(() => location.pathname)).not.toBe('/new');
});

test('a new version: "New version ready", Reload switches to it', async ({ page }) => {
  await page.goto('/');
  await swInCharge(page);
  const file = path.resolve('dist/web/sw.js');
  const original = fs.readFileSync(file, 'utf8');
  try {
    fs.writeFileSync(file, original + `\n// e2e new version ${Date.now()}\n`);
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())!.update());
    const banner = page.locator('.update-banner');
    await expect(banner).toContainText('A new version of Notes is ready', { timeout: 20_000 });
    await shot(page, 'pwa-update.png');
    const reloaded = page.waitForEvent('load');
    await banner.getByRole('button', { name: 'Reload' }).click();
    await reloaded;
    await expect(page.locator('.update-banner')).toHaveCount(0);
    const waiting = await page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration())!.waiting);
    expect(waiting).toBe(false);
  } finally {
    fs.writeFileSync(file, original);
  }
});

test('phone: 16px fields, finger-sized targets, status bar follows the theme, no sideways scrolling', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const db = await newPage(page, { title: 'Phone table', kind: 'database' });
  await page.request.post('/api/pages', { data: { parentId: db.id, title: 'First row' } });
  const noSideways = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

  await page.goto('/');
  await noSideways();
  await page.getByRole('button', { name: 'Open pages' }).click();
  await page.waitForTimeout(300);
  const node = await page.locator('.tree .node').first().boundingBox();
  expect(node!.height).toBeGreaterThanOrEqual(44);
  const twisty = await page.locator('.tree .twisty').first().boundingBox();
  expect(twisty!.width).toBeGreaterThanOrEqual(40);
  await expect(page.locator('.search-btn kbd')).toBeHidden(); // no keyboard shortcut hint on a phone
  await shot(page, 'pwa-phone-drawer.png');

  // The status bar colour follows the app's theme, including one picked in the sidebar.
  await openSettings(page);
  await page.getByRole('button', { name: 'Dark' }).click();
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#0f151b');
  await expect(page.locator('meta[name="theme-color"]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Light' }).click();
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#f7f5ef');

  await page.getByRole('button', { name: 'Search' }).click();
  const fs16 = (sel: string) => page.locator(sel).first().evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
  expect(await fs16('.modal.search input')).toBeGreaterThanOrEqual(16);
  await page.keyboard.press('Escape');

  await page.goto(`/p/${db.id}`);
  await expect(page.locator('.db .cell').first()).toBeVisible();
  expect(await fs16('.db .cell')).toBeGreaterThanOrEqual(16);
  expect(await fs16('.db-tools input')).toBeGreaterThanOrEqual(16);
  await noSideways();
  await shot(page, 'pwa-phone-database.png');

  await page.goto('/safety');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await noSideways();

  await page.goto('/share?title=Recipe&text=Lemon%20pasta%20https%3A%2F%2Fexample.com%2Fa-very-long-link-that-should-wrap-on-a-phone-screen');
  await expect(page.getByLabel('Title')).toHaveValue('Recipe');
  expect(await fs16('.share-card input.field')).toBeGreaterThanOrEqual(16);
  await noSideways();
  await shot(page, 'pwa-phone-share.png');
  await ctx.close();
});
