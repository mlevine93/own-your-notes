# Own Your Notes vs Notion: feature by feature

Status key: **Have** = built and covered by an automated test. **Partial** = works but with a named gap. **Missing** = not built.
Last updated: 2026-12-16, 19:45 UTC (everything merged today: API + connector, databases, inline databases from import, 10,000-row databases, phone and desktop apps, AI with your own key, per-person AI keys, accounts, workspaces, sharing and guests, comments, mentions, inbox, publishing, presence, sign in with Google-style providers, API tokens per person). Notion facts are from notion.com pages fetched 2026-12-16 unless noted.

## 1. Never losing notes

| Feature | Notion | Own Your Notes | Status |
|---|---|---|---|
| Page history | 7 days Free, 30 Plus, 90 Business ([pricing](https://www.notion.com/pricing)) | Unlimited, every version kept, restore adds a new version | Have |
| Edits from two devices at once | Real-time merge | Live merge (Yjs); every merged state still saved in History | Have (browser test: two devices) |
| Offline edits | Offline mode since Aug 2025; databases sync 50 rows, first view only ([source](https://saasprobe.pages.dev/insights/notion-2026-controversies/)) | Edits kept in the browser and sent when the server is back. Every page is also copied to the device in the background, so pages you never opened can still be read offline (browser tests for both). Databases too: every row and every view open offline, and changed values wait on the device (even if the tab closes) until the connection is back. Only the changed values are sent, so someone else's edits to other columns are kept. New rows can be added offline too: they show right away and are made on the server once the connection is back, never twice. New properties and views need a connection | Have (browser tests: pages, a database opened, edited offline and synced, and a row added offline) |
| Trash | Has a trash (retention period not checked this session) | Kept until you empty it; empty requires typing DELETE and takes a backup first | Have |
| Plain-file copy of your notes | Manual export only, can take up to 30 hours, link expires in 7 days ([help](https://www.notion.com/help/export-your-content)) | Live Markdown + CSV copy on disk, updated seconds after each change | Have |
| Automatic backups | None you control | Daily full database snapshot, 14 kept, plus "take one now" | Have |
| Full export | Zip, async, owner only | One-click zip: Markdown, CSV, files, full database | Have |
| Self-host your data | No | Yes, one folder | Have (Docker image and compose built and checked end to end) |

## 2. Switching from Notion

| Feature | Notion | Own Your Notes | Status |
|---|---|---|---|
| Import Notion Markdown & CSV export | n/a | Page tree, databases with typed columns, row pages, links between pages | Have (tested on a real export: 8 pages, 1 database, 269 rows) |
| Import Notion HTML export | n/a | Pages, to-dos, toggles, callouts (icon, color, nesting), block and inline equations, table of contents, columns, code, images and files | Have for pages (tested on a real export). HTML databases: Partial, code written, not yet tested on a real file |
| Nested zip exports ("Part-1.zip") | n/a | Unpacked automatically | Have |
| Keep sidebar order | n/a | Uses the export's index.html | Partial (untested on a large workspace) |
| Import straight from a Notion account (API) | n/a | Paste a connection's API token: pages, blocks, databases (typed columns, relations, board view for status), files, emoji icons, page links. Tested against a stand-in built from Notion's official SDK types; not yet run on a real workspace | Partial |
| Keep page icons and covers | n/a | API import and HTML export import bring emoji icons and covers (covers inside the export are uploaded, links stay links). Picture icons aren't kept (warning). Markdown & CSV export has neither | Have (unit tests) |
| Relations, rollups, formulas | n/a | API import: every Notion property type maps to a real column (formula, rollup, status, person, files, created/edited time, two-way relations). Formulas and rollups are kept live only when our result matches Notion's on every row; otherwise Notion's values are kept and the report says why. Zip import: Notion's export has no formulas, so they arrive as values with a warning | Partial (API path unit-tested against a stand-in, not a real workspace) |
| Comments | n/a | Not imported (comments made here are kept; Notion's are not brought over yet) | Missing |
| Math equations | n/a | Block and inline equations (KaTeX), click to edit; API and HTML import keep them as equations; Markdown copy uses ```math and $`…`$ | Have (unit + browser test) |

## 3. Writing and organizing

| Feature | Notion | Own Your Notes | Status |
|---|---|---|---|
| Block editor, `/` menu, drag blocks | Yes | Yes (BlockNote) | Have |
| Headings, lists, to-dos, toggles, quotes, code, tables, images, video, audio, files | Yes | Yes (editor built-ins) | Partial: text blocks tested; table and file blocks not yet covered by a test |
| Callout block | Yes | `/callout` with icon and color; Markdown copy is a quote with the icon; API and HTML import keep callouts (Markdown & CSV export: quote) | Have (browser test) |
| Pages inside pages | Yes | Yes | Have |
| Move and reorder pages in sidebar | Yes | Drag above, below or onto a page; Move up / Move down in the page menu for phones | Have (unit test incl. random move sequences + browser test) |
| Link to a page (`@` + name) | @-mention with live title | @-mention with live title; Markdown gets a relative link | Have (browser test) |
| Backlinks | Yes | "Linked from" list under each page; refreshes when the page opens | Have (browser test) |
| Search | Yes | Full text, prefix match, Ctrl/Cmd+K | Have |
| Templates | Your own + a public gallery | Save any page as a template, pick one on a new empty page, Templates screen. No public gallery | Have (unit + browser test) |
| Duplicate a page | Yes | Copy lands right below; databases come with columns, views and rows | Have (unit + browser test) |
| Favorites, recent | Yes | Favorites pinned at the top of the sidebar; recently edited on home | Have (browser test) |
| Page icons, covers | Yes | Emoji icon; cover from a color, an upload or a link | Have (browser test) |
| Dark mode | Yes | Light, Dark, or follow the device | Have (browser test) |
| Columns | Yes | `/2 columns` to `/4 columns`; imported column widths kept; stack on phones; Markdown copy lists each column in order | Have (unit + browser test) |
| Table of contents | Yes | `/table of contents`, follows edits, click to jump; imported from API and HTML | Have (browser test) |
| Synced blocks | Yes | `/synced block` makes one; typing `/sync…` offers existing ones. Edit on any page and every copy changes (live). Unsync keeps a plain copy. Markdown copy shows the content in each page. API import keeps them synced (original and copies share one content); HTML export import: not yet | Partial (unit + browser test; HTML import missing) |

## 4. Databases

| Feature | Notion | Own Your Notes | Status |
|---|---|---|---|
| Table view | Yes | Yes | Have |
| Board view | Yes | Group by a Select or Checkbox field, drag cards between columns, "+ New" per column | Have (browser test: drag, reload) |
| Calendar view | Yes | Month grid, drag a row to another day (keeps its time), "+" on a day | Have (browser test: add, drag, reload) |
| Timeline, gallery, list, chart, map views | Yes | All five. Timeline: day/week/month scale, drag bars to move them or stretch their end date. Gallery: card image from the page cover, a files property, or none. List. Chart: bar, line, donut, count or sum/average of a number, grouped by any property. Map: rows as pins by their Place property on a free OpenStreetMap background (with its credit; the server owner can switch tile servers or turn the background off), open a row from its pin, drag a pin to move it, click the map to place a row that has no point yet. Addresses are never looked up anywhere | Have (browser tests for each view, incl. timeline on a phone) |
| Drag on phones | Yes | Board cards get a "Move to" picker on touch screens; timeline bars open a date dialog on tap; calendar entries open a dialog on tap to move them to another day (time kept) or open the page | Have (browser tests at 390px with touch for all three) |
| Property types | ~20 | Text, number (number, %, currency formats), checkbox, date (with time and end date), select, multi-select, status, person, files, URL, email, phone, relation, rollup, formula, created time, edited time, created by, last edited by, ID (numbered automatically, optional prefix like TASK-12, never reused), button (sets values: check a box, stamp the time, put the clicker in a Person property, pick an option; adds a row to this or another database; sends a note to the people in a Person property, to their Inbox; opens the row or a link; can ask before running), verification (verified by whom, with an optional end date; shows Expired after it; filters by Verified/Expired), place (an address with a map link; Notion's map point kept on import) | Have (unit + browser tests). Missing: buttons that send email or Slack messages, and an address search while typing (it would send addresses to a map company) |
| Multi-select | Yes | Pick or add options from the cell | Have (browser test) |
| Rename an option | Yes | Renaming a select, multi-select or status option updates every row and saved filter that uses it; each changed row keeps its old value in history | Have (unit + browser test) |
| Relation | Yes | Link rows from any database; one-way or two-way (the other database gets a paired column kept in step, each change saved as a version); CSV and Markdown copies show titles | Have (browser + unit test) |
| Person, rollup, formula, files, status | Yes | Formula: Notion formulas 2.0 subset (if/ifs/let/map/filter, dates, text, lists, prop(), relations). Rollup: 23 calculations. Status: To-do / In progress / Complete groups. Files: uploads and links. Person: pick people from the workspace (linked to their account, shown by their current name everywhere, including the CSV and Markdown copies) or type any name. A "Me" filter shows each person the rows they're on (before accounts are turned on, "Me" is the server's one owner). Notion API import links people whose email matches an account here; Created by and Last edited by too. Someone added to a Person property gets an Inbox item ("added you to"), never for their own change and once while unread | Have (unit + browser tests) |
| Sort, filter, group | Saved per view | Filter builder with and/or groups, relative dates (today, next week...), multi-level sort, group by any property with collapsible groups, column calculations (sum, average, % checked...), all saved per view | Have (unit + browser tests) |
| Rows are pages | Yes | Yes | Have |
| Inline databases | Yes | Type /database in any page: a full database lives inside the page with every view. Markdown copy of the page includes its table. Notion import (zip and account) puts inline databases back inside their page | Have (unit + browser tests; zip case tested on a hand-built export laid out like Notion's, the real fixture has none) |
| Large databases | Users report slowdowns at ~5,000-10,000 rows ([review](https://dev.to/onsen/notion-review-2026-honest-opinion-after-3-years-of-daily-use-3322)) | Rows are drawn 100 at a time with "Load more"; totals, groups' counts and charts use every row. Measured on 10,000 rows (cloud test machine, 2026-12-16): database opens in 0.3 s (was 35 s and could crash the tab), server answer 26 ms, filter + sort 19 ms, editing a row updates the Markdown copy in about 2.5 s, first full Markdown copy 7 s | Have (unit + browser test at 230 rows; 10,000-row numbers measured by hand, not in the test suite) |

## 5. Collaboration and sharing

| Feature | Notion | Own Your Notes | Status |
|---|---|---|---|
| Multiple users, workspaces | Yes; teamspaces; SSO/SCIM on Enterprise | Accounts with email + password (scrypt, server-side sessions), switched on by the owner in People; until then the app works exactly as before. Several workspaces per server with a switcher; members, admins, owners; invite links (one use, 7 days; the app sends no email, you copy the link). Forgot password: the server admin makes a one-use reset link (24 hours) in People and sends it themselves; if the person running the server sets an SMTP server (`OYN_SMTP_URL`, any provider, nothing paid needed), people can email themselves a link from the sign-in screen instead. A reset signs out every other device. Sign-out sends unsent edits, then clears this browser's offline copy (for shared computers). Sign in with Google or any OpenID Connect provider (the self-hoster makes their own free client; existing accounts match by verified email, new people need an invite or an allowed email domain). Teamspaces inside a workspace: each has its own sidebar section, pages made there are shared with its members, open ones anyone in the workspace can join, closed ones are hidden from people outside them and only their owners (or workspace admins) add people; guests can't be in them. No SAML or SCIM | Partial (unit + browser tests; email reset and Google-style sign-in tested against local stand-ins, not real Gmail or Google) |
| Real-time co-editing | Yes | Page bodies merge live between devices and after offline edits (Yjs) | Have (browser tests: two devices, offline then reconnect) |
| Who's here, live cursors | Avatars of people on the page; colored cursors with names | Round initials avatars in the page bar for everyone else on the page ("+N" past 4, past 3 on narrow phones), same person in two tabs shown once; remote cursors and selections with a name label in that person's color. Until accounts exist, each device is named after its browser ("Chrome on Mac"). In database tables, the cell someone is in gets an outline in their color with their name. Click someone's avatar to follow them: the page keeps their cursor (or their cell) in view until you scroll or type, or click Stop. Titles show no cursors; following stays on the current page (it doesn't move you when they open another page) | Partial (browser tests: two devices see each other, cursor label, second tab, phone in dark mode, leave; another person's cell outline appears and clears; following scrolls to a cursor 40 lines down. Unit tests: colors, names, dedupe, presence through the server) |
| Comments | Comments on selected text and on the whole page; reply, edit, delete, resolve; reactions; comments sidebar | Select text and choose Comment in the formatting toolbar (people with comment-only access too): the text is highlighted and the thread opens in a Comments panel beside the page (in the More menu on phones). Comments on the whole page sit at its foot under Discussion. Reply, edit and delete your own (deleted comments are only marked deleted), resolve and reopen (the thread's author or anyone who can edit), Open/Resolved lists. If the commented text is edited away the thread stays, marked "On removed text". Others see new comments within about 4 seconds without reloading. Comments are kept in the database, not in the page, so edits and restores never lose them; the full export's notes.db has them. Emoji reactions on comments: quick row plus the full emoji list; click a reaction to add or take back yours; hover shows who. Comments on one property of a database row: the 💬 next to the property on the row page, a count next to it, and a count in that table cell that opens the row with the thread (marked as on something removed if the property is deleted). Comment text is plain (no formatting) | Partial (unit tests: who can post, edit, delete, resolve; soft delete; removed text; reactions, emoji only, viewers can't react; property threads, table counts, removed property. Browser tests: reactions between two people, comment on a property and open it from the table cell. Browser tests: comment on selected text, reply, edit, resolve, reopen, delete, reload, page discussion, phone in dark mode, a comment-only person commenting on a read-only page) |
| @-mention people | Mention a person in a page or comment; they get a notification | Type @ in a page: people of the workspace are listed above pages; the chip shows the person's current name, and Markdown, search and published pages get "@Name". In a comment box, @ lists people too | Have (browser tests: page chip kept after reload and in the Markdown file, mention in a comment; unit tests: Markdown follows renames, live document keeps it) |
| Inbox | Notifications for mentions, replies, page changes; email and mobile push | Inbox in the sidebar with an unread count: someone @-mentioned you in a page or a comment, or replied in a thread you started or wrote in. Only people who can open the page are told; saving a page again never repeats a notification; opening an item goes to the page and the comment; Mark all as read. Follow pages: you follow pages you make or comment on, and Follow / Following in the page's More menu changes that. Others' edits give one notice per page with the changed line, kept up to date while unread, then quiet for 30 minutes for the same person after you read it. Email: if the self-hoster sets an SMTP server (OYN_SMTP_URL + OYN_PUBLIC_URL), each new inbox item is emailed with a link; each person can turn it off under People > Your account. No push notifications; the count refreshes every 30 seconds | Partial (unit tests: mention, reply, no repeat on re-save, no notice without access, items hidden after access is removed; following, one notice per page, quiet period, unfollow sticks, emails to a local stand-in SMTP server and the off switch. Browser test: an edit to a followed page reaches the inbox, turn following off. Browser test: two people on one server: commenter mentions the owner, the owner's inbox opens the thread, reply appears live, Mark all as read) |
| Permissions, guests | Page access: full / edit / comment / view, per person or for the whole workspace, inherited by pages inside; private pages; guests | Same four levels, per person or everyone in the workspace, inherited by pages inside; sidebar sections Workspace / Shared with you / Private; viewers and commenters get a read-only editor (enforced on the live connection too). Changing or removing someone's access updates their open page right away (it turns read-only, editable, or closes). A page inside a shared page can be made private again ("Only the people listed here can open it" in Share): access from the pages above stops there. Guests: invite by email from Share, they see only that page and what's inside. No page is ever stranded: if nobody left in the workspace has full access to a page, its owners and admins do. API tokens and Claude/ChatGPT sign-ins act as the person who made them: same pages, same access; a turned-off person's tokens stop working. Share with a teamspace (inherited like any grant). Link access in Share: anyone in the workspace with the link, or anyone with an account on this server with the link, as view, comment or edit (never full); link-only pages open but don't fill people's sidebars. Opening a page you can't see shows "Request access" (pick view/comment/edit, add a note): the people with full access get it in their inbox and in the Share menu to approve or decline, and the page opens by itself for the asker once approved. Only people in the page's workspace can ask, so outsiders don't learn a page exists. No public "anyone on the internet" link here: that's Publish | Partial (unit + browser tests) |

| Publish page to web | Notion Sites: custom domains, site themes, analytics | Publish a page (and optionally every page inside it) to a read-only link at /pub/... on your own server: no sign-in for readers, no scripts, search engines kept out unless you allow them, unpublish takes it down at once. Only people who can reach your server can open it, so a server with no password (this computer only) needs a password or a reverse proxy first. No custom domains, themes or visitor counts | Partial (unit + browser tests) |

## 6. Platforms

| Feature | Notion | Own Your Notes | Status |
|---|---|---|---|
| Web | Yes | Yes | Have |
| Phone layout | Native apps | Installable phone app (PWA): home-screen install, opens offline, safe-area insets, 16px fields, 44px tap targets; Share to Notes from Android's share sheet (iOS doesn't allow it for web apps) | Partial (browser tests at 390px with touch; not yet tried on a real phone) |
| Desktop / mobile apps | Yes | Desktop app (Tauri) for Mac, Windows, Linux: runs your notes on the computer or connects to your server; phone app is the installable web app | Partial (Linux built and tested; Mac/Windows build workflow written, not run; unsigned) |
| API, integrations | Yes | Documented REST API (pages, blocks, databases, rows, search) with personal tokens or OAuth; see docs/API.md. With accounts on, every person makes their own tokens, and a token reaches only what that person can open | Have (unit + browser tests) |
| Claude / ChatGPT connector (MCP) | Notion's hosted MCP server | Built into every server at /mcp: OAuth sign-in for Claude and ChatGPT, 12 tools (search, read, write pages and rows). Tested with the official MCP client, MCP Inspector and Claude Code's connection check; not yet run against claude.ai or chatgpt.com (needs a public server) | Partial |
| AI | Business plan, $20/seat ([pricing](https://www.notion.com/pricing)) | Bring your own Claude key, no plan needed: Ask your notes with cited sources, Ask AI in the editor (rewrite, fix, shorten, translate, summarize, action items, continue, write anything), Fill a database column with AI. Key stays on your server. With accounts on, each person can add their own key (stored encrypted, only the last 4 characters ever shown again), and the server admin chooses whether others may use the server's key. AI only reads pages the asker can open | Have (unit + browser tests against a stand-in for Claude; not yet run with a real key) |

## 7. Price

| | Notion | Own Your Notes |
|---|---|---|
| Self-host | Not possible | Free |
| Hosted | Free / $10 Plus / $20 Business per seat per month ([pricing](https://www.notion.com/pricing)) | Not built. Price not set |

## Who is closing what (parallel work since 2026-12-16)
Merged into main today: API + connector (PR 2), teams/sharing/comments (PR 3), databases (PR 4, 6, 7), phone/desktop apps + AI (PR 5), per-person AI keys (PR 8). Still open:
- Databases thread: done for now (Person linked to accounts in PR 11; "Me" filter, calendar on phones and offline databases in the latest database PR).
- Teams thread: teamspaces, link sharing and access requests are in PR 12; SAML/SCIM skipped for now.
- QA thread ("Stress-test Own Your Notes like a Notion veteran"): finds and fixes rough edges in daily use.
- Hosted launch and pricing thread: plan only, nothing bought.
- Website: PR 1, private preview, not deployed.
- Editor, organizing, data safety, import quality, this file: the foundation thread.

## Biggest editor gaps left, in order
1. Synced blocks from Notion's HTML export (needs a real export that has one to see the markup).
2. Browser tests for table and file blocks.
3. Offline: new database rows and property changes still need a connection (values can be changed offline).
4. Run the API import and the Claude/ChatGPT connector against real accounts (needs a public server; waits on Mack's go).
