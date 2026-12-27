# Own Your Notes website

The marketing site: plain static HTML and one stylesheet, no build step, no outside fonts or scripts.
Not published anywhere yet. Publishing, a domain, and making the repo public all need Mack's go-ahead.

| Page | What it covers |
|---|---|
| `index.html` | Home, for anyone who takes notes: what it does, two ways to get it, waitlist, bringing Notion over, FAQ. Plain words only: no Markdown, AGPL, "self-host" or "hosted" |
| `notion.html` | Switch from Notion: steps, what comes across, a short comparison and what is missing |
| `compare.html` | Full feature comparison with Notion: Have / Partial / Missing, with sources |
| `self-host.html` | The self-hosting guide (same content as docs/SELF-HOSTING.md) with Copy buttons |
| `pricing.html` | Free on your own computer, $8 a month when we run it (waitlist, launch-week lifetime spot), price questions |
| `open-source.html` | AGPL in plain English, data formats, how it's tested, what it's built on |
| `checkup.html` | Notion Checkup: counts the blocks in a Notion export in the browser, draws a share card, opens the notes in /try/. Its script is src/checkup/page.ts, built to checkup.js |
| `404.html` | Not-found page |

## Rules for editing
- Every claim about Notion links to Notion's own page. Re-check them before launch (last checked 2026-12-16).
- Statuses on compare.html must match docs/NOTION-COMPARISON.md. Never mark something Have without a test.
- No invented numbers, users, testimonials or prices.
- Own Your family look: style.css follows ownyouremail.io's landing.css (layout, type, spacing, components) with only the colors swapped (49ers red and gold, colors only). No shadows or gradients.
- No slop: the check fails on banned words (seamless, leverage, unlock, solution and the rest of Mack's slop list) and on em dashes.
- Tables with `class="stack"` need `data-l="<column name>"` on every `<td>` so they read on phones.
- Header nav and footer are repeated in each page; change all seven. The menu has four items; Notion Checkup, Open source and GitHub are in the footer.

## Check it
```bash
node scripts/site-check.mjs /tmp/site-shots   # needs npm ci; Chrome at /usr/bin/google-chrome or CHROME_PATH
```
Loads every page on desktop and a 390px phone: no console errors, images load, internal links and #anchors exist,
no sideways scrolling, buttons 44px+ on phones, no slop words or em dashes, Copy buttons copy, FAQ opens, unknown paths get the 404 page.

## Screenshots
`img/` holds real app screenshots with the demo's sample notes. Retake them with `npm run build && npx tsx scripts/site-shots.ts`
(add part names to redo only some: `sample`, `import`, `cards`). `img/mack.jpg` is Mack's own photo.

## Logo and share pictures
The logo is `src/web/public/favicon.svg`. After a change, copy the drawing into `Logo()` in src/web/App.tsx, then run `node scripts/make-icons.mjs`
(writes `favicon.svg`, `favicon.ico` and `apple-touch-icon.png` here) and `node desktop/scripts/make-icons.mjs`.
Every page has its own share picture in `img/share/`, made by `site-shots.ts cards`. A new page needs one: site-check.mjs fails without it.

## Deploying
Hosted on Vercel (Mack's Pro team), project `own-your-notes`, connected to this repo: every push to main deploys.
Settings live in `vercel.json`: build `node scripts/build-site.mjs` (site/ + the in-browser demo at /try/), output `dist/site`.

The hosted waitlist is `api/waitlist.js` (rules in `api/_waitlist.js`). Each signup is one private file,
`waitlist/<email>.json`, in the Vercel Blob store `own-your-notes-waitlist`. See signups in the Vercel dashboard under
Storage > own-your-notes-waitlist. Blob is billed from the Pro plan's monthly credit (about $5 per million uploads).

Check before pushing: `node scripts/build-site.mjs && node scripts/site-check.mjs && node scripts/checkup-check.mjs`.
