# Own Your Notes — working notes for Claude

Open-source Notion alternative. Mack's priorities, in order: never lose notes, easy switch from Notion,
effortless writing, features people actually use, beautiful on desktop + mobile, free easy self-hosting,
cheaper hosted version, distribution built in.

Run `.claude/skills/verify/SKILL.md` before every commit. Progress and next steps live in
/mnt/project-files/own-your-notes/PROGRESS.md (the project's shared folder), not here.

## Rules that must not change
- Never overwrite page content without the old state existing as a revision (store.ts `save`).
- A save with a stale `baseRev` is stored as a `conflict` revision, never applied over the head.
- Deleting = `deleted_at`. The only hard delete is "Empty trash", which requires typing DELETE and takes a snapshot first.
- The Markdown mirror only deletes files it wrote itself (tracked in the `mirror` table) and never leaves data/markdown.
- The importer never drops a page: if conversion fails, the raw text goes in as a code block and a warning is reported.
- The original Notion .zip is kept in data/imports.
- No placeholder buttons. Every control in the UI does what it says, and has a browser test or a unit test.

## Why things are the way they are
- **Single Node process + SQLite (WAL, synchronous=FULL)**: self-hosting is one container and one folder. Backups are copying a folder. Postgres can come later for the hosted multi-tenant version.
- **BlockNote (MPL-2.0) editor**: Notion-style blocks, slash menu, drag handles out of the box; built on ProseMirror/TipTap; has Yjs support for real-time collaboration later. We avoid the `@blocknote/xl-*` packages (GPL/commercial).
- **Block JSON is the stored format, Markdown is the escape hatch**: JSON keeps everything the editor can express; the live Markdown mirror means notes are readable with no app at all.
- **Revisions fold for 10 minutes per device** (COALESCE_MS) so history stays readable; a different device always starts a new version.
- **Notion import reads Notion's own export** (Markdown & CSV or HTML). Obsidian's docs say the Markdown export omits data, so HTML should be the recommended path once its database parsing is proven on a real export. Notion API import (OAuth) is the planned one-click path.
- **Notion API import brings saved views (Views API) and places linked views** as database blocks pointing at the one real database, opening on the linked view's own view (block prop viewId). A converted view filter may show more rows than Notion, never fewer: unconvertible conditions drop out of "and" groups, and drop the whole group inside "or".
- **Row pages are matched to CSV rows by title, then by property values**: real exports write relative dates ("@Today") in page titles but absolute dates in the CSV.
- **No password = listen on 127.0.0.1 only**, so a fresh install can't be exposed by accident.

- **Live editing (Yjs + Hocuspocus, MIT)**: page bodies are CRDT documents, so two devices merge instead of conflicting. The merged state is saved as a normal revision every ~1.5s (max 10s), so history, search and the Markdown mirror are unchanged. Changes made outside live editing (restore, import, old clients) are applied *in place* to the stored Yjs doc (y-prosemirror diff), never by rebuilding it, so offline browser copies still merge. `ydocs.gen` changes only if the doc is created from scratch; browsers name their offline copy by gen so they never merge into an unrelated document.
- **Titles and database cells use PATCH (last write wins, each write is a version)** instead of baseRev checks, because live saves bump head_rev constantly.
- **Hocuspocus v4 handleConnection does not attach socket listeners**: collab.ts forwards message/close/pong itself. Don't add onAuthenticate (the provider sends no token, so sync would hang); auth is the cookie check at upgrade.
- **Public API + MCP connector share one layer (src/server/api/notes.ts)**: REST (/api/v1) and MCP (/mcp) call the same code, which flushes live edits first, saves through Store.save (so the old state is always a version) and refreshes open editors. AI edits use clientId `app:<grant>`, so one app's edits fold like one device's.
- **OAuth is built in (src/server/api/oauth.ts)** because claude.ai and ChatGPT custom connectors only take OAuth (DCR or client metadata documents) or no auth; ChatGPT can't send API keys. Personal tokens are for Claude Code, Desktop and scripts. Only token hashes are stored. Claude requires a 401 with `WWW-Authenticate: Bearer resource_metadata=...` to start sign-in.
- **AI uses the person's own Claude key** (src/server/ai.ts): no cost to us, key in data/ai.json (0600), never sent to a browser. Notes go to Claude marked as data, not instructions. Before AI changes words in the editor, /api/ai/checkpoint ends the current version so the old words are always in History. Tests use test/fake-anthropic.ts (OYN_ANTHROPIC_BASE_URL); the SDK needs dangerouslyAllowBrowser because jsdom (Markdown converter) puts a fake window on the server.
- **Per-person Claude keys (src/server/aikeys.ts)**: once accounts are on, each person can save their own key; their requests use it first, then the server key if the admin shares it (ai.json `shared`, default on). Personal keys are AES-256-GCM encrypted in the ai_keys table with a secret kept outside the database (OYN_SECRET_KEY or data/ai-keys.secret, not data/secret.key, which signs cookies), so snapshots and exports never expose them.
- **Offline reading is IndexedDB (src/web/offline.ts), not the service worker**: it also works on plain-http installs. The service worker (src/web/sw.ts) only keeps the app, assets and uploaded files, and handles Share to Notes; it never stores /api answers.
- **Desktop app = Tauri shell + the same Node server as a sidecar** (desktop/): random per-launch password on 127.0.0.1, window signs itself in.
- **License: AGPL-3.0, plus a commercial license** (Mack approved 2026-12-16). Outside contributions come in under CLA.md (contributor license agreement).

- **Accent color: coral #ff7849** (Mack approved 2026-12-16). Teal #006778 stays the brand color; ink text on coral passes contrast (6.85:1). Variables are --accent, --accent-dark, --accent-tint.

- **Look (own-your-style, Dec 2026 version)**: public pages are left-aligned, with no pill above the headline, no highlighted word, square screenshots and tables, rules instead of boxes, and answers in the open (site-check.mjs enforces the pill, highlight, accordion and font). Site headings use Archivo ExtraBold from site/fonts (OFL); body text and the app use the system font, never Inter. Secondary text is the warm gray #5a5448. Steps, plans and lists are ruled rows (`.how`, `.plan`, `.rule-row`; `.start-list`, `.rule-list`, `.cards` in the app), never a row of matching cards. The interface has no emoji or sparkle: its icons are drawn in src/web/icons.tsx (emoji people pick for their pages stay). Database tags are gray (`--tag`), so coral is only the main action. After a look change, retake the site's pictures and share images with `npx tsx scripts/site-shots.ts`.

- **Hosted mode = one process, one folder per customer** (src/server/hosted/, docs/HOSTED.md): measured ~0.5 MB per idle open customer vs ~190 MB per separate process. Customers open on first request and close after 10 idle minutes. Billing state never deletes notes: ended plans are read-only. Stripe: Checkout + Customer Portal, webhooks deduplicated by event id, older events can't undo newer ones; live keys refused unless OYN_STRIPE_ALLOW_LIVE=1. Tests use test/fake-stripe.ts and test/fake-s3.ts.
- **Email (src/server/mail.ts)**: Resend over plain fetch (no SDK) or SMTP via nodemailer; the footer is added in one place, never by callers. Unsubscribe links are HMAC-signed with data/secret.key, and GET only asks (mail link checkers open links), POST unsubscribes.
- **Custom domains**: a verified `published.domain` makes app.ts answer that Host with only the public page (domainApp), checked before every other route. Self-hosted: server admin only, verified at once. Hosted: DNS TXT proof, then control.db `custom_domains` (first to prove wins; pending claims block nobody). The server's own host can never be claimed.
- **Reminders are read from the saved page, not set by the browser** (Store.syncReminders, called from `index()` on every save, create and restore): `datemention` chips with `remind` carry their instant (`at`, worked out in the writer's own time zone) and an id (`rid`); date columns carry `remind: {before, tz}`. The `reminders` table is rebuilt from that, so history restores, live edits and other devices all agree. The server's minute timer sends due ones to the inbox once (claimed with `sent_at`); a reminder set in the past never goes off. Templates make none.
- **Embeds and bookmarks (src/shared/embed.ts, src/web/embed.tsx)**: an embed stores the link as the person pasted it; `embedTarget()` turns it into the site's own embed address when shown, so a better mapping later fixes old pages too. Frames are sandboxed. Bookmark cards are read by the server (src/server/linkpreview.ts) because browsers can't read other sites; it checks every resolved address at connect time (no private, loopback or link-local; DNS can't switch between check and connect) and follows redirects by hand. `linkPreviewPrivate` is for tests only.
- **Automations run on the server (src/server/automations.ts)**, from Store events ('created' with its source, 'props' with `created` for a new row's first values), so they fire for the API, phones and imports alike. A `depth` counter marks the automation's own saves, which set nothing off (no loops); import, template, repeat and duplicate sources are quiet. Edits are gathered per automation and row (3 s) and the trigger is checked against where the values started and ended. Webhook/Slack POSTs use the same private-address guard as link previews (`OYN_ALLOW_PRIVATE_WEBHOOKS=1` lifts it for LAN tools). Listing automations needs edit access: Slack addresses are secrets.
- **Forms (src/server/forms.ts, src/shared/form.ts)**: /f/<token> is server-rendered HTML with no scripts (its own CSP), so it works with no app and no account. Answers are checked against the column types on the server and saved through Store.create with source 'form' (default template applies; "row added" automations fire). A row is created with the form maker's rights, and a form whose maker lost edit access stops taking answers. Bot trap field + 20 answers per 10 min per form and address; X-Forwarded-For is trusted only from a loopback proxy.
- **Export reads Markdown files into memory before streaming**: the mirror can rename files mid-download, and a lazy file open that failed used to crash the whole process.
- **Notion Checkup (site/checkup.html, src/checkup/page.ts, src/shared/checkup.ts)**: counts an export's blocks in the browser, with no requests while it runs. HTML exports carry each block's Notion id, so that count is nearly exact; Markdown is parsed line by line and rougher. The page must keep saying who the 5,000 cap covers (new one-person Free workspaces) and that the number is an estimate. The share card shows counts only, never titles.
- **"Open my notes" runs the real importer in the browser (src/demo/import)**: vite.demo.config.ts swaps node:fs, path, crypto, jsdom, BlockNote's server editor and files.ts for small browser versions, so notion.ts stays one file. Imported notes live in IndexedDB (localStorage holds about 5 MB) as one SQLite file, and a save only answers once it's stored there. Pictures are served by src/demo/public/files-sw.js, which answers only /files/.

## Layout
- src/server: db.ts (schema), store.ts (all writes), mirror.ts (Markdown mirror + snapshots), render.ts, convert.ts, files.ts, import/ (Notion), app.ts (HTTP API), index.ts (entry + `import` CLI)
- src/server/api: tokens.ts, oauth.ts (sign-in for Claude/ChatGPT), notes.ts (shared rules), v1.ts (REST), mcp.ts (MCP tools). Reference: docs/API.md
- src/server/collab.ts: live editing (Hocuspocus/Yjs over /collab WebSocket). Saves merged state as normal revisions.
- src/web: React app. Page body syncs through Yjs with an IndexedDB copy; titles/database values go through PATCH with a localStorage queue (api.ts MetaSaver).
- test: vitest. e2e: Playwright.

## In-browser preview (src/demo)
- `npm run build:demo` → dist/demo: the real web app plus the real store.ts + routes.ts running on SQLite WebAssembly (@sqlite.org/sqlite-wasm, has FTS5), notes kept in localStorage (kvvfs). Published privately for Mack as a claude.ai artifact.
- That's why routes.ts, schema.ts and text.ts must stay free of Node-only imports. Node-only routes (files, import, export, markdown, csv, status) stay in app.ts.
- Preview differences are behind `DEMO` (src/web/demo.ts, set at build time): in-memory routing, plain editor saving via PUT (no Yjs), import/backups hidden.
- Check it: serve dist/demo and run `node scripts/demo-check.mjs`.
