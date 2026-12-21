# Own Your Notes: progress log

Read this first in every new session. Newest session on top.

## Where things are
- Code: public GitHub repo https://github.com/mlevine93/own-your-notes (branch `main`), public since 2026-12-16 with Mack's approval. Released v0.1.0 and v0.1.1 on 2026-12-21 with his go (no desktop installers attached).
- Copies of this file, the Notion comparison and strategy notes: /mnt/project-files/own-your-notes/
- How to check everything works: `.claude/skills/verify/SKILL.md` in the repo.
- Why things are built the way they are: `CLAUDE.md` in the repo.

## Notion real-workspace check + views import — 2026-12-17 (PR 22, merged by the foundation thread)
- Mack's real Notion workspace was read through the Notion connector, read-only, and its structure was rebuilt with made-up data (test/fake-notion-hq.ts). Findings: /mnt/project-files/own-your-notes/NOTION-REAL-TEST.md.
- Before the fix, API import lost every saved view and every linked view (his HQ dashboard came over as 5 headings over 5 notes). Fixed: saved views come over through Notion's Views API; linked views become database blocks on their own view, pointing at the one real database.
- Filter rule: a view may show more rows than in Notion, never fewer.
- Still lost: database page templates, database and property descriptions, Notion's built-in picture icons. Not run against the real API (api.notion.com blocked in the sandbox); the zip import was never run on his data (no export on his machine).

## Session 6 — 2026-12-16 (foundation thread, integrator)
Main at ac2e6f7. Verified: tsc clean, vitest 286/286, Playwright 88/88, slop clean, build OK.

Merged into main today: PR 2 (API + MCP connector), PR 4, 6, 7 (databases, inline databases from import, 10,000-row databases), PR 5 (phone app, desktop app, AI with your own Claude key), PR 3 (teams, sharing, comments, inbox, publish, presence, Google-style sign-in), PR 8 (per-person Claude keys). PR 1 (website) stays with its own thread, not deployed.

Built here:
- Synced blocks (`/synced block`, live in every copy, unsync keeps a plain copy); Notion API import keeps them synced. HTML-export import of synced blocks still missing (no real export with one to check the markup).
- HTML export import keeps emoji icons and covers.
- Offline copy saves the newest pages first.
- API tokens and Claude/ChatGPT sign-ins act as their person (commit 1a27816): api_tokens.user_id (old tokens = owner), every REST/MCP call goes through Access.role(), new top-level pages from the API are private to the maker, moving a page to the top level via the API is refused while accounts are on (the app asks who can see it), a turned-off person's tokens reach nothing, OAuth consent needs a signed-in person when accounts are on. /api/tokens and Connect apps are now per person instead of admin only. Tests: test/token-access.test.ts.

Next:
- Merge the QA thread's fix PRs as they come green.
- Writing feel: keyboard and Markdown shortcuts, speed on long pages.
- Browser tests for table and file blocks; offline databases.
- Real-account checks (Notion API import, claude.ai/ChatGPT connector, a real Claude key) need a public server: waits on Mack's go.

## Teams, sharing and comments thread — 2026-12-16
Mack: "Implement all missing features" and "Do everything concurrently". Branch claude/project-thread-oykwd6.

Built:
- Accounts: off by default, so an upgraded install works exactly as before (one owner, OYN_PASSWORD or localhost-only). The owner turns them on in People (name, email, password); from then on everyone signs in with email + password (scrypt, server-side sessions, cookie oyn_s). Changing a password signs out other devices.
- Workspaces: several per server, switcher in the sidebar, pages kept apart (pages.workspace_id). Roles owner / admin / member / guest. Invite links (one use, 7 days); emailed too when the invite names an email and email is set up.
- Page access: full / edit / comment / view for a person or for everyone in the workspace, inherited by pages inside. Every page route checks it (routes.ts middleware); tree, search, trash, templates and synced blocks only list what you can open; files on a page need access to it; viewers and commenters get a read-only live connection. Sidebar sections Workspace / Shared with you / Private. Pages from before accounts stay private to the owner.
- Share menu on every page (people, everyone-in-workspace, invite by email: existing accounts get access, others get a guest link). Favorites are per person.
- Comments on selected text and on the whole page, @-mentions of people, Inbox (side branch by a helper, merged).
- Live presence: who's-here avatars and named cursors (merged).
- Publish to the web: /pub/<slug>, read-only, no scripts, optional pages inside (merged). Own domain for a published page (PR 21): self-hosted by the server admin, hosted with DNS TXT proof.
- Email (PR 21): Resend (OYN_RESEND_API_KEY) or SMTP; postal-address footer (OYN_MAIL_ADDRESS); one-click unsubscribe and List-Unsubscribe headers on notices. Tested with stand-ins for Resend, SMTP and DNS only.
- Server tools (backups, export, import) are limited to the server admin. (API tokens were too until session 6 gave each token a person.)

Tested: 154 unit tests (16 new in test/access.test.ts incl. upgrade from a pre-accounts database), 42 browser tests (6 new in e2e/team.spec.ts on their own server), preview check, slop check.

Added after PR 3 opened (same branch):
- Password reset with no paid service: the server admin makes a one-use link (24 hours) in People. Optional email reset if the self-hoster sets OYN_SMTP_URL (+ OYN_PUBLIC_URL, so links can't be pointed elsewhere); the answer is the same whether or not the email has an account. A reset signs out all other devices. Emails now match without regard to upper/lower case.
- Private pages inside shared pages: "Only the people listed here can open it" in Share (pages.restricted). Access from above stops there; the person who turns it on keeps full access.
- Access changes reach open editors right away (collab.recheck): lowered to view turns the page read-only, removed closes it.
- Sign-out sends unsent edits, then deletes this browser's offline copy (src/web/forget.ts). Copies it can't send are kept and the person is told.
- Tested: vitest (4 new: restricted, admin reset link, forgot without and with a stand-in SMTP server), browser (restricted toggle, reset link page, live downgrade without reload, offline copy gone after sign-out).

- Sign in with Google or any OpenID Connect provider (src/server/oidc.ts: discovery, PKCE, state bound to a cookie, nonce, ID token checked with jose). Matches existing accounts by verified email and remembers the link (user_identities); new people need an invite (Join with ... on the invite page) or an allowed email domain (OYN_OIDC_DOMAINS). Accounts made this way have no password until they set one. Tested against test/fake-oidc.ts, a local stand-in provider; never against Google itself.
- AI (merged from the apps thread) only reads pages the person asking can open and only changes pages they can edit; only the server admin sets the Claude key.
- No page is stranded: when nobody in the workspace has full access to a page (its people left), the workspace owners and admins get full access.

Not done / gaps:
- No SAML or SCIM. Email reset and Google-style sign-in tested only against local stand-ins.
- The Markdown mirror and backups hold every workspace in one folder (server admin only).

## Teams thread, part 3: reactions, property comments, following, email notices, cell presence — 2026-12-16
- Reactions: comment_reactions table; PUT /api/pages/:id/comments/:thread/:comment/reactions {emoji, on} (comment access, emoji only).
- Comments on a row's property: thread blockId `prop:<column id>` (refused if the column isn't on the row's database); /api/databases/:id now returns `comments` (open threads per row and property) for table counts.
- Following: page_follows (follow=0 remembers an explicit unfollow). Makers and commenters auto-follow. Comments.pageSaved adds kind 'edit': one notice per page per follower, updated while unread, 30 min quiet per editor after it's read. GET/PUT /api/pages/:id/follow (view access).
- Email: every inbox item goes through recordInbox() and the `inboxEvents` listeners; app.ts emails when OYN_SMTP_URL and OYN_PUBLIC_URL are set (users.email_notify, toggled in People > Your account). Tested only with a local stand-in SMTP server.
- Presence: awareness field `cell` (src/web/follow.tsx); table cells outline others; clicking an avatar follows that person on this page.
- Gaps: following doesn't move you to another page; no push notifications; comment text is still plain.

## Teams thread, part 2: teamspaces, link sharing, access requests — 2026-12-16
- Teamspaces (tables teamspaces, team_members; grants as `team:<id>` in page_perms): own sidebar section (`team:<id>` section from Access.visible), "+" makes a page there (team gets edit, maker full), open or closed, owners/members, managed in People. Removing someone from the workspace or making them a guest takes them out of its teamspaces. Admins see team pages under the team.
- Link access (`wslink` / `anylink` in page_perms): opens the page for anyone in the workspace / anyone signed in on this server; never full; not listed in sidebars; one link setting per page.
- Request access (table access_requests): GET/POST /api/access/:id (404 unless you're in the page's workspace), managers get an `access_request` inbox item that opens the Share menu; approve/decline there; the asker gets `access_granted` and their screen opens the page by itself (polls every 4 s).
- Fixed: History crashed the whole app when a version held our own blocks (mentions, databases, columns); the preview now uses the editor's schema and a bad version shows a note instead.
- Gaps: no SAML/SCIM; teamspace icons are settable through the API only; access requests aren't emailed (no email anywhere unless SMTP is set, and these don't use it yet).

## Database features thread, part 7 — 2026-12-16
- Map view (ViewType 'map', View.placeCol): src/web/db/views/Map.tsx with Leaflet 1.9.4 (BSD-2-Clause), loaded only when a map opens. Pins = rows whose Place value has lat/lon (shared/map.ts pointOf); popup links to the row; pins drag to move (address kept); "Not on the map" list with "Put on map" then a click. Up to 1000 pins drawn.
- Tiles: default https://tile.openstreetmap.org (free, attribution required, no bulk/offline use per the OSMF tile policy; the service worker never touches other origins). OYN_MAP_TILES (https URL with {z}/{x}/{y}, a /path, or "off") + OYN_MAP_ATTRIBUTION; sent to the browser in /api/session `map`. No geocoding anywhere.
- Not tested against the real OpenStreetMap servers (blocked in this sandbox); the browser test serves a stand-in tile. The claude.ai preview may block outside images, so its map can show pins without streets.

## Database features thread, part 6 — 2026-12-16
- Rows added offline: the browser picks the row's id (crypto.randomUUID), keeps it in localStorage `oyn:rowadd:<id>` (rowqueue.ts) and shows it at once; when the connection is back it POSTs /api/pages with that `id`. The server accepts a client id only for a database row; sending it again returns the same row (200) when the same person made it there, else 400. Values edited before it was sent go with it.
- New property types: `verification` (value {by, at, until}; dbcore verificationState gives Verified / Expired, filters and grouping use that; cell dialog "Verify for" no end / 1 week / 1 month / 3 months / 1 year, Remove verification) and `place` (value {address, lat?, lon?}; Map link to OpenStreetMap, the point when known, else an address search; no geocoding, so addresses never leave the server). API/MCP can create both column types; values: true / {until} / false and an address or {address, lat, lon}; filters and search read the state and address.
- Button actions (ButtonAction is now a union): set (as before), `add_row` (this or another database, with a title), `notify` (POST /api/pages/:id/notify; inbox kind `button` with the button's own message to the accounts in a Person property, never the clicker or someone who can't see the row), `open` (the row's page, or an http(s) link), plus `confirm` (ask before running).
- Notion API import: verification keeps who and the dates (unverified = empty), place keeps name + address and the map point.
- Left: buttons that send email/Slack, a map view, address search while typing (would send addresses to a map company: Mack's call).

## Database features thread, part 5 — 2026-12-16
- New property types: `unique_id` (server numbers rows in store.create via nextId = max ever + 1, trashed rows included; a new ID column numbers existing rows oldest first through saveInner with `setsIds`; saves never change a number; optional `prefix`), `created_by` / `edited_by` (computed from pages.created_by and the new pages.edited_by column, migration after ai_usage; every save path passes `userId`), and `button` (Column.button = label + actions; dbcore `buttonPatch` turns "@me"/"@now" into the clicker and the click time; only text, number, checkbox, date, select, multi-select, status, person, URL, email and phone can be set).
- Assignment notifications: Store emits `props` (before/after/userId) on every synced props save and on create (not on import); comment-routes listens and Comments.propsSaved adds an inbox item of kind `assigned` for each newly added account, never the person who made the change, once while unread.
- Notion API import: unique_id keeps Notion's numbers and prefix (prefixes with other characters stay text); created_by / last_edited_by become those column types, linked to an account by email, else Notion's name is kept in the row's props. Buttons are still skipped and reported (the API doesn't say what they do).
- Left: Notion button actions beyond setting values; verification and place properties.

## Database features thread, part 4 — 2026-12-16
- "Me" filter on Person properties: the filter value `@me` (dbcore ME) matches the viewer's own account (Computer.me, set from /api/session; before accounts are on everyone is the 'owner' account).
- Calendar on phones: tapping an entry on a touch screen opens a dialog to move it to another day (time kept) or open the page. The click must stop propagating, because the page's own link handler (PageView .doc onClick) opens any /p/ link.
- Databases offline: the background copy (offline.ts) also keeps each database (schema, views, rows) in IndexedDB meta store as `db:<id>`, re-copied when the newest change or row count changes. DatabaseView opens that copy when the server can't be reached. Value edits go through src/web/db/rowqueue.ts: kept in localStorage (`oyn:rowq:<rowId>`) until the server confirms, only the changed fields are sent (the server merges props), retried on `online` and every 10 s, and sent before sign-out clears the device. New rows, properties and views still need a connection.
- Left: assignment notifications, unique ID / button / created-by properties.

## Database features thread, part 3 — 2026-12-16
- Person properties link to accounts: a value is "user:<id>" (an account) or a plain typed name. The engine (Computer, 3rd arg = names by user id) shows current names in filters, sorting, grouping, search, formulas and rollups. The picker lists the workspace's people (src/web/db/people.ts) then typed names. Typing a name or email that matches exactly one account links it (Store.personRef), in the app, the REST API and the Notion API import (by email). Renaming a person rewrites the Markdown copies of databases with person columns.
- Left: "Me" filter, assignment notifications, calendar drag on phones, offline databases.

## Database features thread, part 2 — 2026-12-16
- PR #6 (merged): Notion import puts inline databases inside their page (zip: a line with only a link to the page's own database; API: `is_inline`). Renaming a select/multi/status option updates rows (each a version) and saved filters.
- Big databases: measured 10,000 rows. The table took 35 s to show and could crash the tab; now views draw 100 rows at a time with "Load more" (src/web/db/MoreRows.tsx) and it opens in 0.3 s. Two O(n²) spots fixed: person suggestions per cell, and the Markdown mirror building computed values once per row page (now cached per mirror run, cleared on any change: render.ts withComputerCache). A row page is only rewritten on sibling changes if its database has relations/rollups. First full mirror of 10,000 rows: minutes before, 7 s now.
- Phone board "Move to" picker now has a browser test.
- Left: Person linked to workspace accounts (after the teams PR), calendar drag on phones, offline databases.

## Database features thread — 2026-12-16
Branch `claude/project-thread-mquwyg`, merged with main at 2a8996e. Verified: tsc clean, vitest 179/179, Playwright 48/48, slop check clean.
- Shared engine in src/shared (no Node/DOM imports, so the preview build can use it): formula.ts (Notion formulas 2.0 subset), dbcore.ts (computed values, filters, sorts, grouping, rollups, calculations, validation).
- New property types: status, person (names), files, URL/email/phone, formula, rollup, created/edited time, number formats, date ranges with time. Two-way relations (paired backCol, kept in step through saveInner so every change is a version).
- New views: list, gallery, timeline, chart. Filter builder (and/or groups), multi-sort, grouping, column calculations.
- Inline databases: /database block inside any page; Markdown mirror includes its table.
- Mirror fix: database CSVs and row pages now refresh when any row changes (they could go stale before).
- REST API accepts and returns every new type; computed columns refuse writes.
- Notion API import maps every property type; formulas/rollups kept live only if they match Notion's values.
- e2e: `E2E_PORT` picks the port and data folder (.data-e2e-<port>), so two suites can run at once.
- Known gaps: Person isn't linked to workspace users yet (do after the teams PR lands); zip import doesn't create inline database blocks; renaming a select option doesn't update existing rows; date ranges wrap in narrow cells; timeline bars are narrow at week scale; nothing verified on a real Notion workspace.

## Phone, desktop apps and AI thread — 2026-12-16
Mack: "Implement all missing features ... Do everything concurrently." This thread: phone app, desktop apps, AI. Branch claude/project-thread-8nd2l8.

Built:
- Phone app (installable web app): manifest + icons (scripts/make-icons.mjs), Install app button (Android/desktop Chrome dialog; iPhone shows the Add to Home Screen steps), service worker that opens the app offline and keeps uploaded pictures, Share to Notes (Android share sheet: text, link, picture into an Inbox page or top level), "New version ready" banner, phone polish (safe areas, 16px fields, 44px targets). Offline reading of pages is main's IndexedDB copy; the service worker never stores API answers.
- Desktop app (desktop/, Tauri v2): "On this computer" runs the bundled server with a random per-launch password on 127.0.0.1 and signs its own window in; "Connect to my server" for self-hosters. Edit menu, single instance, window size remembered, external links open in the browser, clean save on quit (OYN_EXIT_WITH_STDIN). .github/workflows/desktop.yml builds Mac/Windows/Linux on manual trigger only. docs/DESKTOP.md.
- AI with your own Claude key (src/server/ai.ts, src/web/AiScreens.tsx, EditorAi.tsx): AI settings (key kept in data/ai.json, mode 600, only the last 4 shown; or OYN_ANTHROPIC_API_KEY), model pick (Opus 5.5 default, Sonnet 5.5, Haiku 5.5), Test the key. Ask your notes (keyword search per word, notes sent as data, Claude can search for more, answers cite [n] with links, follow-ups). Ask AI in the editor (/ menu for the page, toolbar button for selected text; replace or insert; the words before are saved as their own version first). Fill with AI for text, number, checkbox, date, select, multi-select and link columns (structured output, each change a version).

Tested:
- vitest 132/132 (new: 15 AI against test/fake-anthropic.ts, PWA routing/share logic).
- Playwright: full suite incl. new e2e/ai.spec.ts (8) and e2e/pwa.spec.ts (12). Desktop: Linux .deb and AppImage run under Xvfb, notes survive quit and reopen (screenshots desktop-*.png).

Not tested:
- AI with a real Claude key (no key provided; api.anthropic.com is blocked in this sandbox). The SDK sends the key as a Bearer header (SDK 1.22, API version 2026-10-21).
- Real Android/iPhone devices; Mac and Windows desktop builds; code signing.

Decisions for Mack: Apple Developer account ($99/yr) and a Windows signing certificate for installers that don't warn; whether desktop auto-update is wanted (needs public releases); AI key per person once accounts land.

## Session 5 — 2026-12-16 (evening, foundation thread)
Merged PR #2 (API + Claude/ChatGPT connector) into main as integrator after tsc, vitest 101/101, Playwright 28/28 and the slop check passed.

Built and tested on main:
- Math: block and inline equations (KaTeX, MIT), click to edit. Unit + browser test.
- Table of contents block. Browser test.
- Columns (2 to 4) on BlockNote core's own layout blocks, not the GPL xl packages; stack on phones. Unit + browser test.
- Offline reading: every page copied to the device in the background; the sidebar and pages open from that copy when the server can't be reached. Browser test.
- Notion HTML import keeps callouts (icon, color, nesting), equations, table of contents and columns. Unit tests on real-export fixtures.
- Synced blocks: content lives in a hidden page with its own history; edit on any page and every copy changes; Unsync keeps a plain copy; Markdown mirror expands it. Unit + browser test.
- Fixed two bugs the new tests found: New page could let fast typing rename the old page; the / menu could pick a stale item when it waited on the network.

Latest gates (commit e98ecd4): tsc clean, vitest 103/103, Playwright 29/29, slop clean, demo-check errors [].

Not done / not tested:
- Synced blocks inside the in-browser preview (it uses the plain editor) not covered by a test.
- Done later in session 5: Notion account import keeps synced blocks synced; HTML export import keeps emoji icons and covers (unit tests; header markup taken from the class names in the real export's CSS, the fixture itself has no icons).
- Still open: synced blocks from the HTML export; picture icons.

## API + Claude/ChatGPT connector thread — 2026-12-16
Mack: "Should we build a claude and chatgpt plugin for this?" then "Yes." Built on branch claude/project-thread-yegpq0.

Built:
- Public REST API at /api/v1 (pages, blocks, databases, rows, search, history) and an MCP server at /mcp with 12 tools. Both run through src/server/api/notes.ts, so every change is a version in History and delete means Trash. Reference: docs/API.md.
- OAuth sign-in built in (discovery, dynamic registration, client metadata documents, PKCE, rotating refresh tokens, consent page asking for the app password), so Claude and ChatGPT can add a self-hosted server as a custom connector.
- Personal API tokens (read only or read and write, optional expiry). Only hashes are stored.
- Connect apps screen: connector address, steps for Claude, ChatGPT and Claude Code, connected apps with Sign out, token create/revoke.

Tested:
- vitest: 100/100 (new: 22 OAuth, 22 REST API, 10 MCP driven by the official MCP client over HTTP with a full OAuth sign-in).
- Playwright: 27/27 (new: token create/use/revoke, OAuth consent in Chrome then Sign out, phone layout).
- Real clients against a running server: Claude Code `claude mcp add` showed "Connected" with a token and "Needs authentication" without one (it found the sign-in metadata); MCP Inspector CLI created a page.

Not tested:
- claude.ai and chatgpt.com themselves: they need the server on a public https address (no server yet; Mack said no spending for now).
- Claude Code's full browser sign-in (it can't sign in inside the build container).

## Session 4 — 2026-12-16 (late)
Mack: "Implement all missing features", "Keep going - do not stop", match the "Own Your" branding, use the anti-slop rules. At 17:15 UTC: "Do everything concurrently". Since then four other threads build in parallel on their own branches (API + Claude/ChatGPT connector, database features, teams/sharing/comments, apps + AI). This thread owns the editor, organizing, data safety, import quality, the preview and these two docs, and reviews/merges the other threads' PRs.

Built:
- Import straight from Notion's API: paste a connection token; pages, blocks, databases (typed columns, relations, board view for status), files (downloaded before Notion's 1-hour links expire), emoji icons, covers, page links. Retries on Notion's rate limit. Token is never stored.
- Brand pass to the ownyouremail.io look (flat, 1px borders, 2px ink buttons, teal mark, coral accent). scripts/slop-check.mjs fails the tests on banned words, em dashes in UI text, shadows, gradients, blur, the old mint. No skill named "anti slop" exists; used own-your-style's banned list plus the slop list from Mack's site deploy skill.
- Page icons (emoji) and covers (color, upload or link). Callout block with icon and color.
- Dark mode: Light / Dark / Auto.
- Sidebar: drag above, below or onto a page; Move up / Move down in the page menu (phones); Favorites at the top.
- Templates: Save as template, Templates screen, "Start from a template" on new empty pages. Duplicate (databases copy columns, views and rows).
- Server writes the live document to storage before a copy, template or Markdown download, so the copy has the latest words.

Tested:
- `npx vitest run`: 44/44 (new: Notion API import against a stand-in incl. a 429 and a bad token, ordering incl. random move sequences, favorites, duplicate, templates).
- `npx playwright test`: 21/21 in Chrome (new: API import, icon/cover/callout, dark mode, reorder + favorites, templates + duplicate).
- `npm run check:slop`: clean. scripts/demo-check.mjs: no errors.

Not tested / gaps:
- Notion API import has not run against a real workspace: api.notion.com is blocked in this sandbox. Needs a token from Mack and that host allowed.
- Icons/covers from the API import are not asserted by a test yet. Zip import still turns callouts into quotes and skips icons.

Next (this thread): math display, columns and synced blocks, offline reading, zip import of callouts/icons, merging the other threads' PRs.

## Session 3 — 2026-12-16 (evening)
Mack: "Where is our website? I want to review it now." and "Build the product now - make it the world's best Notion replacement ever created." No spending, nothing public.

Built:
- Private previews for Mack (owner-only Claude artifacts): landing page (source docs/launch/site) and a clickable app that runs fully in the browser (SQLite WebAssembly with FTS5, same Store and API routes as the server; `npm run build:demo` -> dist/demo). Import, backups, Markdown folder and live sync are hidden there because they need the server.
- Page links that follow renames (Notion's @-mention): type @ and a page name, or use "Link to <page>" in the / menu. The link is its own inline type (src/shared/mention.ts) and always shows the page's current title; a trashed page shows struck through with its last title. Markdown files and exports get a normal relative link with the current title.
- Backlinks: a "Linked from" list under every page that anything links to.

Tested:
- `npx vitest run`: 27/27 (new: backlinks, Markdown link uses the renamed title, trashed pages drop out).
- `npx playwright test`: 16/16 in Chrome (new: @ link, rename the target, both links show the new title after reload, Linked from, Markdown file has `[new title](...md)`).
- scripts/demo-check.mjs on the preview build: board drag, search, reload, 4 versions, mention follows rename, Linked from, no console errors.

Not tested / gaps:
- Backlinks are read when a page opens; they don't refresh live while it stays open.
- Links inside database cells (text columns) are plain text, not mentions.
- Sibling reorder in the sidebar still missing.

Next, in order:
1. Notion API importer; map Notion relations and Notion page links to relation columns and mentions.
2. Sibling reorder in the sidebar, page icons.
3. Measure a 10,000-page workspace.

## Session 2 — 2026-12-16 (later)
Mack's go-aheads this session: AGPL-3.0 + paid commercial license ("Yes."); Notes gets its own accent color: coral #ff7849, approved by Mack ("Yes - go!", 15:49 UTC) and applied (CSS variables --accent/--accent-dark/--accent-tint, favicon); "KEEP COOKIN" with priority board view, then Docker + self-host guide, then prepared (not published) launch materials.

Built:
- Live editing: page bodies are Yjs documents synced over Hocuspocus (/collab), with an IndexedDB copy in the browser. Merged state is saved as normal revisions, so history, search and the Markdown mirror are unchanged.
- LICENSE (AGPL-3.0 text from SPDX). A contributor agreement (CLA) is needed before taking outside code, or dual licensing breaks.
- Database views: tabs per database, each view keeps its own sort and filter. Board (group by Select/Checkbox, drag between columns, + New per column, "Move to" picker on touch screens). Calendar (month grid, drag to another day, + on a day). Database pages are wider (1280px).
- New column types: multi-select (pick or add options in the cell) and relation (link rows of any database; CSV and Markdown show titles).

Tested:
- `npx vitest run`: 24/24 (new: views validation + relation CSV export).
- `npx playwright test`: 15/15 in Chrome, twice in a row (new: board drag + reload, calendar add/drag + reload, relation + multi-select + CSV).
- Fixed while testing: Playwright's dragTo cancels HTML5 drags in a sideways-scrolling board, so tests drag with real mouse steps.

- Docker: the daemon does start in this container (`sudo dockerd &`). Image built from the unchanged Dockerfile (only a proxy build-arg, needed by this sandbox), run with a mounted data folder, and docker compose brought up to (healthy). `scripts/docker-check.mjs` checks a running container in a browser: 401 without sign-in, sign in, write, restart, page still there, Markdown copy, backup, export. Both Notion fixtures imported inside the container, via the API and via the CLI.
- Dockerfile no longer needs a compiler (better-sqlite3 ships prebuilt binaries; `npm ci --ignore-scripts` + a load check).
- Server refuses to start on a network address with no password, or with the compose placeholder `change-me`.
- docs/SELF-HOSTING.md written; every step in it was run except the Caddy/nginx HTTPS examples (marked untested).
- Found by a failing test: the badge said "Saved on this device" before IndexedDB had the edit, so closing the tab instantly could lose the last letters. Now the badge waits for the write, and the browser asks before closing during those few milliseconds.
- Launch materials (drafts, nothing posted): README rewritten (also removed an old claim that table/file blocks were tested; they aren't), docs/launch/LANDING.md, docs/launch/LAUNCH-COPY.md, and a launch plan doc (Claude Docs: https://claude.ai/artifact/2CofWjPAnmRmk13MS3vdVQ).

Not tested / gaps:
- Touch "Move to" picker on board cards has no test. Calendar drag doesn't work on phones (open the row instead).
- Relations are one-way. Notion relations still import as text.
- Image is ~550 MB and runs as root.
- Hosted version, sign-up and billing: not built.

Next, in order:
1. Launch copy approved as text by Mack ("Yes - go!"); posting still needs his go-ahead. No paid beta server for now (Mack: "no need to pay for anything yet").
2. Notion API importer; map Notion relations to the relation type.
3. Page mentions with live titles, backlinks, sibling reorder.
4. Measure a 10,000-page workspace.

## Session 1 — 2026-12-16
Inputs missing: the master brief, launch strategy and acceptance tests Mack mentioned never arrived. Built against his kickoff message and his build-playbook / own-your-style skills. Re-check everything below against the brief when it lands.

Built (all in the repo):
- Server: Node 22 + SQLite (WAL, synchronous=FULL), Hono API, one data folder.
- Never-lose-notes: unlimited version history with restore, stale saves kept as conflict versions, soft-delete trash, live Markdown/CSV mirror on disk, daily snapshots (14 kept), one-click full export zip, browser-side save queue that survives crashes and lost connections, password + localhost-only default.
- Editor: BlockNote with `/` menu, "Page inside" and "Link to <page>" slash items, image/file upload.
- Sidebar tree with drag-to-move, breadcrumbs, "Pages inside" list, search (Ctrl/Cmd+K), recent pages.
- Databases: table view, add/edit/hide columns (text, number, checkbox, date, select, link), filter, sort, rows open as pages.
- Notion import (UI upload + CLI): Markdown & CSV and HTML exports, nested zips, typed columns, row matching, attachments, page links, original zip kept.
- Flat Own Your look (teal/gold/black), phone layout with drawer.

Tested (results from this session):
- `npm test`: 20/20 pass (store, conflict property test with 150 random runs, trash, search, mirror, snapshots, both real Notion exports).
- `npx playwright test`: 12/12 pass in Chrome (write+reload+Markdown file, offline edit recovery, two-device conflict, history restore, Notion import + database edit, search, trash, backups + export, phone layout, slash page-inside, database column + sort, drag to move).
- Bugs the tests caught and that are fixed: database cells saved with stale row data when edited quickly; sidebar showed old titles until blur; Notion rows titled "@Today" duplicated instead of matched.

Not tested / known gaps:
- Dockerfile and docker-compose: written, never built (no Docker daemon in this container).
- HTML-export databases: code written, no real fixture tested.
- Performance past a few hundred pages/rows: not measured.
- Link text doesn't follow page renames (needs a page-mention inline type).
- No real-time co-editing; two open tabs on one page produce a conflict version instead of merging.
- No LICENSE file yet (Mack's call; recommendation AGPL-3.0 + commercial).
- Accent color: used Own Your Underwriting teal/gold as the default family palette; Mack may want a distinct accent for Notes.

Next, in order:
1. Read the master brief + acceptance tests when they arrive; turn acceptance tests into Playwright tests first.
2. Real-time sync with Yjs + Hocuspocus (keep revisions + mirror as they are).
3. Page mentions with live titles, backlinks, sibling reorder in sidebar.
4. Board + calendar views, multi-select, relations.
5. Notion API importer (OAuth, one click).
6. Build and test the Docker image; write a 5-minute self-host guide.
7. Measure with a 10,000-page synthetic workspace; set a speed goal and print evidence.
