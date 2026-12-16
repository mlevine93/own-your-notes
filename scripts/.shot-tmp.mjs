import { chromium } from '@playwright/test';
const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome' });
for (const [w, h, f] of [[1100, 800, 'cols.png'], [390, 800, 'cols-phone.png']]) {
  const p = await (await b.newContext({ viewport: { width: w, height: h } })).newPage();
  const errs = []; p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  await p.goto('http://127.0.0.1:3950/p/');
  await p.goto('http://127.0.0.1:3950/');
  if (w < 500) { await p.getByRole('button', { name: 'Open pages' }).click(); }
  await p.locator('ul.tree[role=tree] a', { hasText: 'Start here' }).click();
  await p.locator('.oyn-columns').first().scrollIntoViewIfNeeded();
  await p.waitForTimeout(300);
  await p.screenshot({ path: '/home/claude/scratch/' + f });
  console.log(f, errs);
}
await b.close();
