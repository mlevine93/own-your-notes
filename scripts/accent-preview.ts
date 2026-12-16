// Screenshots the real app with a proposed accent colour, for Mack to judge.
import { chromium } from '@playwright/test';
const [base, out] = process.argv.slice(2);
const css = `:root{--gold:#ff7849;--gold-dark:#f0612f;--gold-tint:#fff0e8}`;
const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome' });
const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
for (const [path, name] of [['/', 'home'], ['/import', 'import']] as const) {
  await p.goto(base + path);
  await p.addStyleTag({ content: css });
  await p.waitForTimeout(800);
  await p.screenshot({ path: `${out}/accent-coral-${name}.png` });
}
await p.goto(base + '/');
await p.waitForTimeout(500);
await p.locator('.tree a').filter({ hasText: 'Deals' }).first().click();
await p.addStyleTag({ content: css });
await p.waitForTimeout(800);
await p.screenshot({ path: `${out}/accent-coral-database.png` });
await b.close();
