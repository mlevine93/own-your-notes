// AI in the in-browser preview (dist/demo served at BASE). claude.ai's "sample" capability is played by
// a stand-in injected into the page, so nothing is sent anywhere. Usage:
//   BASE=http://127.0.0.1:3950/ node scripts/demo-ai-check.mjs
// Prints a JSON report; exits 1 if any check failed.
import { chromium } from '@playwright/test';
const base = process.env.BASE || 'http://127.0.0.1:3950/';
const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome' });
const ctx = await b.newContext({ viewport: { width: 1280, height: 860 } });
await ctx.addInitScript(() => {
  const calls = (window.__sampleCalls = []);
  const stream = (opts, ans) => {
    opts.onText?.({ text: 'Thinking...', delta: '' });
    const half = ans.slice(0, Math.ceil(ans.length / 2));
    opts.onText?.({ text: half, delta: half });
    opts.onText?.({ text: ans, delta: ans.slice(half.length) });
  };
  const sample = async (input, opts = {}) => {
    const text = typeof input === 'string' ? input : input[input.length - 1].content;
    calls.push({ text, tools: !!opts.tools });
    let ans;
    if (text.includes('Reply with the single word')) ans = 'ready';
    else if (opts.tools) {
      const tool = (n) => opts.tools.find((t) => t.name === n);
      const q = text.match(/Question: (.*)/)[1];
      if (q.startsWith('count ')) {
        const hit = JSON.parse((await tool('search_notes').execute({ query: q.slice(6) })).split('\n').find((l) => l.includes('"kind":"database"')));
        ans = await tool('query_database').execute({ database_id: hit.id, group_by: 'Status' });
      } else {
        const hits = (await tool('search_notes').execute({ query: (q.match(/search for (\w+)/) || q.match(/in the (\w+)/))[1] })).split('\n').filter((l) => l.startsWith('{'));
        const got = hits.length ? await tool('open_note').execute({ id: JSON.parse(hits[0]).id }) : '';
        const n = got.match(/<note n="(\d+)" title="([^"]+)"/);
        ans = n ? `From your notes: ${n[2]} [${n[1]}].` : 'Your notes don’t say.';
      }
    } else if (text.includes('<text>')) {
      const t = text.match(/<text>\n([\s\S]*?)\n<\/text>/)[1];
      ans = text.includes('Fix spelling') ? t.replace(/teh/g, 'the') : 'AI wrote: ' + t;
    } else ans = 'AI wrote something.';
    stream(opts, ans);
    return { text: ans, truncated: false };
  };
  sample.json = async (input) => {
    calls.push({ text: input, json: true });
    const row = (input.split('<row>')[1] || '').toLowerCase();
    const m = input.match(/"enum":\[(.*?)\]/);
    if (!m) return { value: null };
    const opts = JSON.parse(`[${m[1]}]`);
    return { value: opts.find((o) => row.includes(o.toLowerCase())) ?? opts[0] };
  };
  window.claude = { use: async (n) => (n === 'sample' ? sample : null) };
});
const p = await ctx.newPage();
const errors = [];
p.on('pageerror', (e) => errors.push(e.message));
p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
const out = {};
const check = async (name, f) => {
  try {
    out[name] = (await f()) ?? true;
  } catch (e) {
    out[name] = 'FAILED: ' + String(e.message).split('\n')[0];
  }
};
const T = { timeout: 15000 };

await p.goto(base);
await p.locator('ul.tree[role=tree]').waitFor({ timeout: 20000 });

await check('settings', async () => {
  await p.getByRole('button', { name: 'Settings', exact: true }).click();
  await p.getByRole('link', { name: 'AI settings' }).click();
  await p.getByText('AI in this preview').waitFor(T);
  await p.getByRole('button', { name: 'Test Claude' }).click();
  await p.getByText('It works. Claude answered.').waitFor(T);
});

await check('ask', async () => {
  await p.getByRole('button', { name: /Ask your notes/ }).click();
  await p.getByLabel('Question').fill('What is in the Weekend in Vermont page?');
  await p.getByLabel('Question').press('Enter');
  const turn = p.locator('.ask-turn').last();
  await turn.locator('a.cite').first().waitFor(T);
  const answer = await turn.locator('.ask-text').innerText();
  const sources = await turn.locator('.ask-sources').innerText();
  if (!answer.includes('From your notes: Weekend in Vermont')) throw new Error('answer was: ' + answer);
  await turn.locator('a.cite').first().click();
  await p.locator('.doc .bn-editor').waitFor(T);
  return { answer, sources, opened: await p.getByLabel('Page title').inputValue() };
});

await check('askSearchTool', async () => {
  await p.getByRole('button', { name: /Ask your notes/ }).click();
  await p.getByLabel('Question').fill('search for cider');
  await p.getByLabel('Question').press('Enter');
  const turn = p.locator('.ask-turn').last();
  await turn.locator('a.cite').first().waitFor(T);
  return await turn.locator('.ask-text').innerText();
});

await check('askCounts', async () => {
  await p.getByRole('button', { name: /Ask your notes/ }).click();
  await p.getByLabel('Question').fill('count House');
  await p.getByLabel('Question').press('Enter');
  const text = p.locator('.ask-turn').last().locator('.ask-text');
  await text.getByText('Rows that match:').waitFor(T);
  const t = await text.innerText();
  if (!/Rows that match: [1-9]/.test(t) || !t.includes('Groups (')) throw new Error(t);
  return t.slice(0, 200);
});

await check('rewriteSelection', async () => {
  await p.locator('ul.tree[role=tree] a', { hasText: 'Start here' }).click();
  const ed = p.locator('.doc .bn-editor');
  await ed.waitFor();
  await ed.click();
  await p.keyboard.press('Control+End');
  await p.keyboard.press('Enter');
  await p.keyboard.type('teh plan is teh best');
  await p.keyboard.press('Shift+Home');
  await p.getByRole('button', { name: 'Ask AI', exact: true }).click();
  const dlg = p.getByRole('dialog', { name: 'Ask AI' });
  await dlg.getByRole('button', { name: 'Fix spelling and grammar' }).click();
  await dlg.locator('.ai-out').getByText('the plan is the best').waitFor(T);
  await dlg.getByRole('button', { name: 'Replace selection' }).click();
  await p.waitForFunction(() => document.querySelector('.save')?.textContent === 'Saved on this device', null, T);
  const text = await ed.innerText();
  if (!text.includes('the plan is the best') || text.includes('teh plan')) throw new Error('editor: ' + text.slice(-200));
});

await check('fillColumn', async () => {
  await p.locator('ul.tree[role=tree] a', { hasText: 'House projects' }).click();
  await p.getByRole('tab', { name: 'Table' }).click(T);
  await p.getByRole('button', { name: 'Edit column Status' }).click(T);
  await p.getByRole('button', { name: /Fill with AI/ }).click();
  const dlg = p.getByRole('dialog', { name: 'Fill with AI' });
  await dlg.getByLabel('What should go in this column?').fill('Where the job stands');
  await dlg.getByLabel(/Only rows where it/).uncheck();
  await dlg.getByRole('button', { name: 'Fill' }).click();
  await dlg.locator('.fill-progress').getByText(/(\d+) of \1 rows filled/).waitFor(T);
  const progress = await dlg.locator('.fill-progress').innerText();
  await dlg.getByRole('button', { name: 'Done' }).click();
  return progress;
});

await p.screenshot({ path: '/tmp/demo-ai.png' });
out.sampleCalls = await p.evaluate(() => window.__sampleCalls.length);
out.errors = errors;
console.log(JSON.stringify(out, null, 1));
await b.close();
process.exit(Object.values(out).some((v) => typeof v === 'string' && v.startsWith('FAILED')) || errors.length ? 1 : 0);
