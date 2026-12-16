# Own Your Notes vs Notion: feature by feature

Status key: **Have** = built and covered by an automated test. **Partial** = works but with a named gap. **Missing** = not built.
Last updated: 2026-12-16, 18:10 UTC (after math, table of contents, columns, offline reading, synced blocks, API + connector merge). Notion facts are from notion.com pages fetched 2026-12-16 unless noted.

## 1. Never losing notes

| Feature | Notion | Own Your Notes | Status |
|---|---|---|---|
| Page history | 7 days Free, 30 Plus, 90 Business ([pricing](https://www.notion.com/pricing)) | Unlimited, every version kept, restore adds a new version | Have |
| Edits from two devices at once | Real-time merge | Live merge (Yjs); every merged state still saved in History | Have (browser test: two devices) |
| Offline edits | Offline mode since Aug 2025; databases sync 50 rows, first view only ([source](https://saasprobe.pages.dev/insights/notion-2026-controversies/)) | Edits kept in the browser and sent when the server is back. Every page is also copied to the device in the background, so pages you never opened can still be read offline (browser tests for both). Databases offline: not yet | Partial |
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
| Comments | n/a | Not imported | Missing |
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
| Timeline, gallery, list, chart views | Yes | All four. Timeline: day/week/month scale, drag bars to move them or stretch their end date. Gallery: card image from the page cover, a files property, or none. List. Chart: bar, line, donut, count or sum/average of a number, grouped by any property | Have (browser tests for each view, incl. timeline on a phone) |
| Drag on phones | Yes | Board cards get a "Move to" picker on touch screens; timeline bars open a date dialog on tap; calendar drag is desktop-only | Partial (calendar on phones) |
| Property types | ~20 | Text, number (number, %, currency formats), checkbox, date (with time and end date), select, multi-select, status, person, files, URL, email, phone, relation, rollup, formula, created time, edited time | Have (unit + browser tests). Missing: unique ID, button, verification, created by / edited by |
| Multi-select | Yes | Pick or add options from the cell | Have (browser test) |
| Rename an option | Yes | Renaming a select, multi-select or status option updates every row and saved filter that uses it; each changed row keeps its old value in history | Have (unit + browser test) |
| Relation | Yes | Link rows from any database; one-way or two-way (the other database gets a paired column kept in step, each change saved as a version); CSV and Markdown copies show titles | Have (browser + unit test) |
| Person, rollup, formula, files, status | Yes | Formula: Notion formulas 2.0 subset (if/ifs/let/map/filter, dates, text, lists, prop(), relations). Rollup: 23 calculations. Status: To-do / In progress / Complete groups. Files: uploads and links. Person: names | Partial: Person is free-text names, not workspace accounts yet (waits on the teams work) |
| Sort, filter, group | Saved per view | Filter builder with and/or groups, relative dates (today, next week...), multi-level sort, group by any property with collapsible groups, column calculations (sum, average, % checked...), all saved per view | Have (unit + browser tests) |
| Rows are pages | Yes | Yes | Have |
| Inline databases | Yes | Type /database in any page: a full database lives inside the page with every view. Markdown copy of the page includes its table. Notion import (zip and account) puts inline databases back inside their page | Have (unit + browser tests; zip case tested on a hand-built export laid out like Notion's, the real fixture has none) |
| Large databases | Users report slowdowns at ~5,000-10,000 rows ([review](https://dev.to/onsen/notion-review-2026-honest-opinion-after-3-years-of-daily-use-3322)) | Rows are drawn 100 at a time with "Load more"; totals, groups' counts and charts use every row. Measured on 10,000 rows (cloud test machine, 2026-12-16): database opens in 0.3 s (was 35 s and could crash the tab), server answer 26 ms, filter + sort 19 ms, editing a row updates the Markdown copy in about 2.5 s, first full Markdown copy 7 s | Have (unit + browser test at 230 rows; 10,000-row numbers measured by hand, not in the test suite) |

## 5. Collaboration and sharing

| Feature | Notion | Own Your Notes | Status |
|---|---|---|---|
| Multiple users, workspaces | Yes | One password, one user | Missing |
| Real-time co-editing | Yes | Page bodies merge live between devices and after offline edits (Yjs) | Have (browser tests: two devices, offline then reconnect) |
| Comments, mentions | Yes | No | Missing |
| Permissions, guests | Yes | No | Missing |
| Publish page to web | Notion Sites | No | Missing |

## 6. Platforms

| Feature | Notion | Own Your Notes | Status |
|---|---|---|---|
| Web | Yes | Yes | Have |
| Phone layout | Native apps | Installable phone app (PWA): home-screen install, opens offline, safe-area insets, 16px fields, 44px tap targets; Share to Notes from Android's share sheet (iOS doesn't allow it for web apps) | Partial (browser tests at 390px with touch; not yet tried on a real phone) |
| Desktop / mobile apps | Yes | Desktop app (Tauri) for Mac, Windows, Linux: runs your notes on the computer or connects to your server; phone app is the installable web app | Partial (Linux built and tested; Mac/Windows build workflow written, not run; unsigned) |
| API, integrations | Yes | Documented REST API (pages, blocks, databases, rows, search) with personal tokens or OAuth; see docs/API.md. Unit tests + browser test | Have |
| Claude / ChatGPT connector (MCP) | Notion's hosted MCP server | Built into every server at /mcp: OAuth sign-in for Claude and ChatGPT, 12 tools (search, read, write pages and rows). Tested with the official MCP client, MCP Inspector and Claude Code's connection check; not yet run against claude.ai or chatgpt.com (needs a public server) | Partial |
| AI | Business plan, $20/seat ([pricing](https://www.notion.com/pricing)) | Bring your own Claude key, no plan needed: Ask your notes with cited sources, Ask AI in the editor (rewrite, fix, shorten, translate, summarize, action items, continue, write anything), Fill a database column with AI. Key stays on your server | Have (unit + browser tests against a stand-in for Claude; not yet run with a real key) |

## 7. Price

| | Notion | Own Your Notes |
|---|---|---|
| Self-host | Not possible | Free |
| Hosted | Free / $10 Plus / $20 Business per seat per month ([pricing](https://www.notion.com/pricing)) | Not built. Price not set |

## Who is closing what (parallel work since 2026-12-16)
- Databases: views, property types, filters, inline databases built in the "Match Notion's database features" thread (PR pending review).
- Users, permissions, comments, publish to web: "Add teams, sharing and comments" thread.
- Public API and a Claude/ChatGPT connector: "Build Claude and ChatGPT plugin" thread.
- Phone and desktop apps, AI: built in the "Build phone, desktop apps and AI" thread (PR from claude/project-thread-8nd2l8).
- Editor, organizing, data safety, import quality, this file: the foundation thread.

## Biggest editor gaps left, in order
1. Synced blocks from Notion's HTML export (needs a real export that has one to see the markup).
2. Browser tests for table and file blocks.
3. Offline copies of databases.
4. Run the API import and the Claude/ChatGPT connector against real accounts (needs a public server; waits on Mack's go).
