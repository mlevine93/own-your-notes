// Checks the live website. Usage: node scripts/site-live-check.mjs [https://ownyournotes.io] [test-email]
// Behind a proxy run with NODE_USE_ENV_PROXY=1 (Node's fetch ignores HTTPS_PROXY otherwise).
// With a test email it also makes one real waitlist signup through the form (it stays in the waitlist store).
import { chromium } from '@playwright/test';
const U = (process.argv[2] || 'https://ownyournotes.io').replace(/\/$/, '');
const testEmail = process.argv[3];
const fails = []; const fail = (m) => { fails.push(m); console.log('FAIL', m); };
for (const p of ['/', '/notion.html', '/compare.html', '/checkup.html', '/download.html', '/self-host.html', '/pricing.html', '/open-source.html', '/style.css', '/img/hero.jpg', '/favicon.svg', '/favicon.ico', '/apple-touch-icon.png', '/img/share/home.png', '/img/og.png', '/try/']) {
  const r = await fetch(U + p); if (r.status !== 200) fail(`${p} -> ${r.status}`);
}
{ const r = await fetch(U + '/no-such-page'); if (r.status !== 404 || !(await r.text()).includes("doesn't exist")) fail('404 page not served'); }
const post = (f) => fetch(U + '/api/waitlist', { method: 'POST', body: new URLSearchParams(f) });
{ const r = await post({ email: 'not-an-email' }); if (r.status !== 400) fail(`bad email -> ${r.status} ${await r.text()}`); }
{ const r = await post({ email: 'bot@example.com', company: 'x' }); if (r.status !== 200) fail(`honeypot -> ${r.status}`); }
{ const r = await fetch(U + '/api/waitlist'); if (r.status !== 405) fail(`GET waitlist -> ${r.status}`); }
const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', ...(proxy ? { proxy: { server: proxy } } : {}) });
for (const vp of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  const p = await b.newPage({ viewport: vp }); const errs = [];
  p.on('pageerror', (e) => errs.push(String(e))); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  await p.goto(U + '/'); await p.getByRole('link', { name: 'Try it now, no signup' }).first().click();
  await p.getByText('Recently edited').waitFor({ timeout: 30000 }).catch(() => fail(`demo ${vp.width}: didn't open`));
  if (errs.length) fail(`demo ${vp.width}: ${errs.join('; ')}`);
  await p.close();
}
if (testEmail) {
  const p = await b.newPage();
  await p.goto(U + '/pricing.html#waitlist');
  await p.locator('#wl-email').fill(testEmail);
  await p.locator('#waitlist form button').click();
  await p.locator('#waitlist .wl-msg.ok').waitFor({ timeout: 15000 }).catch(async () => fail(`signup: ${await p.locator('#waitlist .wl-msg').textContent()}`));
  const again = await post({ email: testEmail, source: 'check' }); if (again.status !== 200) fail(`repeat signup -> ${again.status} ${await again.text()}`);
}
await b.close();
console.log(fails.length ? `${fails.length} problem(s)` : `ok: ${U}`);
process.exit(fails.length ? 1 : 0);
