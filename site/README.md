# Own Your Notes website

The marketing site: plain static HTML and one stylesheet, no build step, no outside fonts or scripts.
Not published anywhere yet. Publishing, a domain, and making the repo public all need Mack's go-ahead.

| Page | What it covers |
|---|---|
| `index.html` | Home: the promise, three promises, history, Markdown folder, switch steps, features, short Notion table, self-host, pricing, FAQ |
| `notion.html` | Switch from Notion: steps, what comes across, full feature comparison with Have / Partial / Missing |
| `self-host.html` | The self-hosting guide (same content as docs/SELF-HOSTING.md) with Copy buttons |
| `pricing.html` | Self-host free, hosted not built and price not set, commercial license |
| `open-source.html` | AGPL in plain English, data formats, how it's tested, what it's built on |
| `404.html` | Not-found page |

## Rules for editing
- Every claim about Notion links to Notion's own page. Re-check them before launch (last checked 2026-12-16).
- Statuses on notion.html must match docs/NOTION-COMPARISON.md. Never mark something Have without a test.
- No invented numbers, users, testimonials or prices.
- Own Your family look: style.css follows ownyouremail.io's landing.css (layout, type, spacing, components) with only the colors swapped (teal mark and step circles, coral accent). No shadows or gradients.
- No slop: the check fails on banned words (seamless, leverage, unlock, solution and the rest of Mack's slop list) and on em dashes.
- Tables with `class="stack"` need `data-l="<column name>"` on every `<td>` so they read on phones.
- Header nav and footer are repeated in each page; change all six.

## Check it
```bash
node scripts/site-check.mjs /tmp/site-shots   # needs npm ci; Chrome at /usr/bin/google-chrome or CHROME_PATH
```
Loads every page on desktop and a 390px phone: no console errors, images load, internal links and #anchors exist,
no sideways scrolling, buttons 44px+ on phones, no slop words or em dashes, Copy buttons copy, FAQ opens, unknown paths get the 404 page.

## Screenshots
`img/` holds real app screenshots with sample notes: `npm run build && node scripts/site-shots.mjs /tmp/shots`,
then copy board, calendar, history, import and phone .jpg files into `site/img/`.

## Deploying (when Mack approves)
Recommended: Cloudflare Pages, free plan. Connect the GitHub repo, build command empty, output directory `site`.
`404.html` is picked up automatically. The "Source code" and `git clone` links point at the GitHub repo, so they only
work for visitors once the repo is public.
