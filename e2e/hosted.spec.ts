// Hosted mode in a real browser: sign up on the root address, go to Stripe Checkout (a stand-in),
// open your own notes at <you>.localhost once Stripe says the trial started, then buy extra AI credit.
// Stripe is test/fake-stripe.ts and Claude is test/fake-anthropic.ts, so nothing is charged.
import { test, expect, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fakeStripe } from '../test/fake-stripe';

const e2ePort = Number(process.env.OYN_E2E_PORT || process.env.E2E_PORT || 3917);
const port = e2ePort + 4;
const root = `http://localhost:${port}`;
let server: ChildProcess;
let stripe: Awaited<ReturnType<typeof fakeStripe>>;

test.describe.configure({ mode: 'serial' });

/** Settings in the sidebar folds away; open it (if it isn't already) to reach People, AI settings, theme... */
const openSettings = async (page: Page) => {
  const b = page.getByRole('button', { name: 'Settings', exact: true });
  if ((await b.getAttribute('aria-expanded')) !== 'true') await b.click();
};

test.beforeAll(async () => {
  stripe = await fakeStripe();
  const dir = path.resolve(`.data-e2e-hosted-${port}`);
  fs.rmSync(dir, { recursive: true, force: true });
  server = spawn('node', ['dist/server.js'], {
    env: {
      ...process.env,
      PORT: String(port),
      OYN_HOSTED_DOMAIN: `localhost:${port}`,
      OYN_HOSTED_SCHEME: 'http',
      OYN_HOSTED_DIR: dir,
      OYN_STRIPE_SECRET_KEY: 'sk_test_fake',
      OYN_STRIPE_WEBHOOK_SECRET: 'whsec_test_fake',
      OYN_STRIPE_PRICE_MONTHLY: 'price_month',
      OYN_STRIPE_PRICE_YEARLY: 'price_year',
      OYN_STRIPE_PRICE_AI_TOPUP: 'price_topup',
      OYN_STRIPE_API_BASE: `http://127.0.0.1:${stripe.port}`,
      OYN_AI_MANAGED: '1',
      OYN_ANTHROPIC_API_KEY: 'sk-ant-host-e2e-0000000000000000host',
      OYN_AI_MONTHLY_LIMIT_USD: '2',
      OYN_ANTHROPIC_BASE_URL: `http://127.0.0.1:${e2ePort + 2}`,
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${root}/api/hosted/health`).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('hosted test server did not start');
});
test.afterAll(async () => {
  server?.kill();
  await stripe?.close();
});

test('sign up, check out with Stripe, open your notes, buy extra AI credit', async ({ page }) => {
  // Stripe's pages are stand-ins: the browser never leaves this computer.
  await page.route('https://checkout.stripe.test/**', (r) => r.fulfill({ contentType: 'text/html', body: '<h1>Stripe Checkout (stand-in)</h1>' }));

  await page.goto(root);
  await expect(page.getByRole('heading', { name: 'Start your notes' })).toBeVisible();
  await page.getByLabel('Your address').fill('www');
  await expect(page.locator('#slug-hint')).toHaveText('That address is taken. Try another.');
  await page.getByLabel('Your address').fill('acme');
  await expect(page.locator('#slug-hint')).toHaveText(`acme.localhost:${port} is free.`);
  await page.getByLabel('Your name').fill('Dana');
  await page.getByLabel('Email').fill('dana@example.com');
  await page.getByLabel('Password').fill('short');
  await page.getByRole('button', { name: 'Start free trial' }).click();
  await expect(page.getByRole('alert').first()).toHaveText('Use at least 8 characters for the password');
  await page.getByLabel('Password').fill('dana-password-1');
  await page.getByRole('radio', { name: 'Yearly' }).check();
  await page.getByRole('button', { name: 'Start free trial' }).click();
  await expect(page.getByRole('heading', { name: 'Stripe Checkout (stand-in)' })).toBeVisible();
  expect(stripe.sessions.at(-1)).toMatchObject({ mode: 'subscription', client_reference_id: 'acme', line_items: [{ price: 'price_year' }] });

  // Back out of checkout: the notes aren't open yet, and the page offers to finish.
  await page.goto(`http://acme.localhost:${port}/`);
  await expect(page.getByRole('heading', { name: 'Almost there' })).toBeVisible();
  await page.getByRole('link', { name: 'Finish signing up' }).click();
  await page.getByRole('button', { name: 'Finish signing up' }).click();
  await expect(page.getByRole('heading', { name: 'Stripe Checkout (stand-in)' })).toBeVisible();

  // Stripe tells the server checkout is done: the 14-day trial starts.
  stripe.addSub('sub_e2e', 'acme');
  const ev = stripe.event('checkout.session.completed', { id: 'cs_e2e', object: 'checkout.session', mode: 'subscription', client_reference_id: 'acme', subscription: 'sub_e2e' });
  expect((await fetch(`${root}/stripe/webhook`, { method: 'POST', body: ev.payload, headers: { 'stripe-signature': ev.header } })).status).toBe(200);

  await page.goto(`http://acme.localhost:${port}/`);
  await page.getByLabel('Email', { exact: true }).fill('dana@example.com');
  await page.getByLabel('Password', { exact: true }).fill('dana-password-1');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await openSettings(page);
  await page.getByRole('link', { name: 'AI settings' }).click();
  await expect(page.getByText('AI is included with your plan.')).toBeVisible();
  await expect(page.getByRole('meter', { name: 'AI used this month' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Use your own Claude key (optional)' })).toBeVisible();

  await page.getByRole('button', { name: 'Add AI credit ($5)' }).click();
  await expect(page.getByRole('heading', { name: 'Stripe Checkout (stand-in)' })).toBeVisible();
  expect(stripe.sessions.at(-1)).toMatchObject({ mode: 'payment', customer: 'cus_sub_e2e', metadata: { kind: 'ai_topup', slug: 'acme' } });

  // Paid: the credit shows in AI settings.
  const paid = stripe.event('checkout.session.completed', { id: 'cs_topup_e2e', object: 'checkout.session', mode: 'payment', payment_status: 'paid', client_reference_id: 'acme', metadata: stripe.sessions.at(-1).metadata });
  expect((await fetch(`${root}/stripe/webhook`, { method: 'POST', body: paid.payload, headers: { 'stripe-signature': paid.header } })).status).toBe(200);
  await page.goto(`http://acme.localhost:${port}/`);
  await openSettings(page);
  await page.getByRole('link', { name: 'AI settings' }).click();
  await expect(page.getByText('Extra AI credit left: $4.00.')).toBeVisible();
});
