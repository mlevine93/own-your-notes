# Own Your Notes vs Notion: feature by feature

Status key: **Have** = built and covered by an automated test. **Partial** = works but with a named gap. **Missing** = not built.
Last updated: 2026-12-19, 23:40 UTC (reminders, embeds and bookmarks, automations). Sections 1 to 7 are the detailed rows kept since 2026-12-16. Section 8 is a full sweep of everything Notion lists on its own [all-features page](https://www.notion.com/product/all-features) (326 entries, fetched 2026-12-19) plus its [release notes](https://www.notion.com/releases) through Dec 16, 2026, so nothing Notion sells is left off. Section 9 ranks the gaps worth building. Notion facts are from notion.com pages fetched 2026-12-16 to 2026-12-19 unless noted.

## Does Notion join calls?

No bot joins the call. Notion Notetaker (renamed from AI Meeting Notes on [Dec 1, 2026](https://www.notion.com/releases/2026-12-01)) records what your own device hears: in the desktop app that is your microphone plus the computer's sound, so it works with Zoom, Meet, Teams or anything else without adding a participant. In a browser or on a phone it only hears the microphone. It writes a transcript, a summary and action items into a Notion page, can prompt you when a calendar meeting starts, labels speakers in Zoom and Google Meet (Meet needs a Chrome extension), and asks you to get consent. It is Business ($20/seat yearly) or Enterprise only, with a 10 hours a day limit per person ([help](https://www.notion.com/help/ai-meeting-notes), [add-on](https://www.notion.com/help/install-the-notion-notetaker-add-on)). Notion Calendar separately has a one-click "join" button for video calls ([all features](https://www.notion.com/product/all-features)).

Own Your Notes has nothing for meetings today: no recording, no transcription, no calendar join button.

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
| Keep sidebar order | n/a | Subpages go where their parent page shows them (Notion's own order). Top level follows index.html; split exports (several Part zips) read every part's index | Have (unit tests: real Markdown export, and a two-part export where the index and the page disagree). Not run on a large real workspace |
| Import straight from a Notion account (API) | n/a | Paste a connection's API token: pages, blocks, databases (typed columns, relations), saved views (Notion's Views API: table, board, list, gallery, calendar, timeline, map, chart, with filters, sorts, hidden columns and grouping; a view may show more rows than in Notion, never fewer; forms and dashboards are left out with a warning), linked views as database blocks on their own view, files, emoji icons, page links. Not kept: database page templates, database and property descriptions, Notion's built-in picture icons. Tested against a stand-in rebuilt from the structure of Mack's real workspace (read-only, made-up data; see NOTION-REAL-TEST.md); not yet run against the real API | Partial |
| Keep page icons and covers | n/a | API import and HTML export import bring emoji icons and covers (covers inside the export are uploaded, links stay links). Picture icons aren't kept (warning). Markdown & CSV export has neither | Have (unit tests) |
| Relations, rollups, formulas | n/a | API import: every Notion property type maps to a real column (formula, rollup, status, person, files, created/edited time, two-way relations). Formulas and rollups are kept live only when our result matches Notion's on every row; otherwise Notion's values are kept and the report says why. Zip import: Notion's export has no formulas, so they arrive as values with a warning | Partial (API path unit-tested against a stand-in, not a real workspace) |
| Comments | n/a | API import: open comments on pages and database rows become threads under each page's Discussion, with original authors and times (a person with an account here, same email, is the author; anyone else keeps Notion's name). Notion's API doesn't list resolved comments; comments on single blocks aren't read. Zip import: not yet (Notion's HTML export can include comments, but no real export with comments has been seen) | Partial (unit tests against the stand-in; not run on a real workspace) |
| Math equations | n/a | Block and inline equations (KaTeX), click to edit; API and HTML import keep them as equations; Markdown copy uses ```math and $`…`$ | Have (unit + browser test) |

## 3. Writing and organizing

| Feature | Notion | Own Your Notes | Status |
|---|---|---|---|
| Block editor, `/` menu, drag blocks | Yes | Yes (BlockNote) | Have |
| Headings, lists, to-dos, toggles, quotes, code, tables, images, video, audio, files | Yes | Yes (editor built-ins) | Have (browser tests: table via `/table` with Tab between cells, kept after reload and in Markdown; file upload via `/file`, kept after reload, link returns the same bytes) |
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
| Notion's typing shortcuts | `~text~`, `+` to link a page, Esc to select a block, Cmd/Ctrl+D, Cmd+Option+number, `[[`, `> `, ``` | All of these. `+` opens only at the start of a word (`2+2` stays text); Esc does nothing while a menu is open | Have (browser tests) |
| Synced blocks | Yes | `/synced block` makes one; typing `/sync…` offers existing ones. Edit on any page and every copy changes (live). Unsync keeps a plain copy. Markdown copy shows the content in each page. API import keeps them synced (original and copies share one content); Notion's own exports write each synced block as a plain copy in every page ([mdstill](https://mdstill.com/blog/notion-markdown-export-quirks), checked 2026-12-16), so zip import keeps the words but not the link | Have (unit + browser test). Zip import can't keep the sync: use API import |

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
| Multiple users, workspaces | Yes; teamspaces; SSO/SCIM on Enterprise | Accounts with email + password (scrypt, server-side sessions), switched on by the owner in People; until then the app works exactly as before. Several workspaces per server with a switcher; members, admins, owners; invite links (one use, 7 days). You copy the link; when email is set up (Resend or any SMTP server), an invite made for an email is also emailed to them. Forgot password: the server admin makes a one-use reset link (24 hours) in People and sends it themselves; if the person running the server sets up email (`OYN_RESEND_API_KEY` or `OYN_SMTP_URL`), people can email themselves a link from the sign-in screen instead. A reset signs out every other device. Sign-out sends unsent edits, then clears this browser's offline copy (for shared computers). Sign in with Google or any OpenID Connect provider (the self-hoster makes their own free client; existing accounts match by verified email, new people need an invite or an allowed email domain). Teamspaces inside a workspace: each has its own sidebar section, pages made there are shared with its members, open ones anyone in the workspace can join, closed ones are hidden from people outside them and only their owners (or workspace admins) add people; guests can't be in them. No SAML or SCIM | Partial (unit + browser tests; email reset and Google-style sign-in tested against local stand-ins, not real Gmail or Google) |
| Real-time co-editing | Yes | Page bodies merge live between devices and after offline edits (Yjs) | Have (browser tests: two devices, offline then reconnect) |
| Who's here, live cursors | Avatars of people on the page; colored cursors with names | Round initials avatars in the page bar for everyone else on the page ("+N" past 4, past 3 on narrow phones), same person in two tabs shown once; remote cursors and selections with a name label in that person's color. Until accounts exist, each device is named after its browser ("Chrome on Mac"). In database tables, the cell someone is in gets an outline in their color with their name. Click someone's avatar to follow them: the page keeps their cursor (or their cell) in view until you scroll or type, or click Stop. Titles show no cursors; following stays on the current page (it doesn't move you when they open another page) | Partial (browser tests: two devices see each other, cursor label, second tab, phone in dark mode, leave; another person's cell outline appears and clears; following scrolls to a cursor 40 lines down. Unit tests: colors, names, dedupe, presence through the server) |
| Comments | Comments on selected text and on the whole page; reply, edit, delete, resolve; reactions; comments sidebar | Select text and choose Comment in the formatting toolbar (people with comment-only access too): the text is highlighted and the thread opens in a Comments panel beside the page (in the More menu on phones). Comments on the whole page sit at its foot under Discussion. Reply, edit and delete your own (deleted comments are only marked deleted), resolve and reopen (the thread's author or anyone who can edit), Open/Resolved lists. If the commented text is edited away the thread stays, marked "On removed text". Others see new comments within about 4 seconds without reloading. Comments are kept in the database, not in the page, so edits and restores never lose them; the full export's notes.db has them. Emoji reactions on comments: quick row plus the full emoji list; click a reaction to add or take back yours; hover shows who. Comments on one property of a database row: the 💬 next to the property on the row page, a count next to it, and a count in that table cell that opens the row with the thread (marked as on something removed if the property is deleted). Comment text is plain (no formatting) | Partial (unit tests: who can post, edit, delete, resolve; soft delete; removed text; reactions, emoji only, viewers can't react; property threads, table counts, removed property. Browser tests: reactions between two people, comment on a property and open it from the table cell. Browser tests: comment on selected text, reply, edit, resolve, reopen, delete, reload, page discussion, phone in dark mode, a comment-only person commenting on a read-only page) |
| @-mention people | Mention a person in a page or comment; they get a notification | Type @ in a page: people of the workspace are listed above pages; the chip shows the person's current name, and Markdown, search and published pages get "@Name". In a comment box, @ lists people too | Have (browser tests: page chip kept after reload and in the Markdown file, mention in a comment; unit tests: Markdown follows renames, live document keeps it) |
| Inbox | Notifications for mentions, replies, page changes; email and mobile push | Inbox in the sidebar with an unread count: someone @-mentioned you in a page or a comment, or replied in a thread you started or wrote in. Only people who can open the page are told; saving a page again never repeats a notification; opening an item goes to the page and the comment; Mark all as read. Your reminders (`@remind` chips and date-column reminders) arrive here when due. Follow pages: you follow pages you make or comment on, and Follow / Following in the page's More menu changes that. Others' edits give one notice per page with the changed line, kept up to date while unread, then quiet for 30 minutes for the same person after you read it. Email: if the self-hoster sets up email (Resend or SMTP, plus OYN_PUBLIC_URL), each new inbox item is emailed with a link; every notice has a one-click unsubscribe, and each person can also turn it off under People > Your account. No push notifications; the count refreshes every 30 seconds | Partial (unit tests: mention, reply, no repeat on re-save, no notice without access, items hidden after access is removed; following, one notice per page, quiet period, unfollow sticks, emails to a local stand-in SMTP server and the off switch. Browser test: an edit to a followed page reaches the inbox, turn following off. Browser test: two people on one server: commenter mentions the owner, the owner's inbox opens the thread, reply appears live, Mark all as read) |
| Permissions, guests | Page access: full / edit / comment / view, per person or for the whole workspace, inherited by pages inside; private pages; guests | Same four levels, per person or everyone in the workspace, inherited by pages inside; sidebar sections Workspace / Shared with you / Private; viewers and commenters get a read-only editor (enforced on the live connection too). Changing or removing someone's access updates their open page right away (it turns read-only, editable, or closes). A page inside a shared page can be made private again ("Only the people listed here can open it" in Share): access from the pages above stops there. Guests: invite by email from Share, they see only that page and what's inside. An invite link made for an email works only for an account with that email (browser and unit tests). No page is ever stranded: if nobody left in the workspace has full access to a page, its owners and admins do. API tokens and Claude/ChatGPT sign-ins act as the person who made them: same pages, same access; a turned-off person's tokens stop working. Share with a teamspace (inherited like any grant). Link access in Share: anyone in the workspace with the link, or anyone with an account on this server with the link, as view, comment or edit (never full); link-only pages open but don't fill people's sidebars. Opening a page you can't see shows "Request access" (pick view/comment/edit, add a note): the people with full access get it in their inbox and in the Share menu to approve or decline, and the page opens by itself for the asker once approved. Only people in the page's workspace can ask, so outsiders don't learn a page exists. No public "anyone on the internet" link here: that's Publish | Partial (unit + browser tests) |

| Publish page to web | Notion Sites: custom domains, site themes, analytics | Publish a page (and optionally every page inside it) to a read-only link at /pub/... on your own server: no sign-in for readers, no scripts, search engines kept out unless you allow them, unpublish takes it down at once. Only people who can reach your server can open it, so a server with no password (this computer only) needs a password or a reverse proxy first. Your own domain: self-hosted, the server admin types it in the Publish panel and points DNS at the server (Caddy can fetch HTTPS certificates, asking the server first); hosted, a customer proves the domain with a DNS TXT record. Only the published page answers on that domain. No themes or visitor counts | Partial (unit + browser tests; custom domains tested with a stand-in DNS answer, not real DNS or Caddy) |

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
| Hosted | Free / Plus $10 / Business $20 ($24 monthly) per seat per month; Enterprise custom ([pricing](https://www.notion.com/pricing)). Agents, Notetaker and Enterprise Search need Business; Custom Agents also use paid Notion credits ([3.3](https://www.notion.com/releases/2026-02-24)) | Hosted mode is built and tested (one process, one folder per customer, Stripe Checkout, see HOSTED.md) but not launched. Planned $8/month with AI included (Mack approved the plan 2026-12-16) |

## 8. Everything else Notion offers (full sweep, 2026-12-19)

Every entry on Notion's [all-features page](https://www.notion.com/product/all-features) was checked against the code on main (15b5aad). Rows already covered in sections 1 to 7 aren't repeated. "Missing" means nothing for it was found in the code.

### 8a. Meetings, calendar and mail

| Notion feature | What Notion does | Own Your Notes | Status |
|---|---|---|---|
| Notion Notetaker (meeting transcription, summary, action items) | Records device audio (no bot), transcript + summary + action items in a page, speaker labels, consent message, custom summary instructions, upload a recording to transcribe ([help](https://www.notion.com/help/ai-meeting-notes), [3.6](https://www.notion.com/sv/releases/2026-07-01)). Business+ | Nothing | Missing |
| Meeting detection, one-click video join | Desktop app notices a call starting and offers to transcribe; Calendar joins Zoom/Meet in one click | Nothing | Missing |
| Notion Calendar (separate app) | Google and iCloud calendars in one app, Notion databases on the calendar, scheduling/booking links, time zones, menu-bar countdown ([guide](https://www.notion.com/en-gb/help/guides/getting-started-with-notion-calendar)) | Calendar view of a database only; no Google/iCloud sync, no booking links | Missing (database calendar view: Have, section 4) |
| Notion Mail (separate app) | Gmail inbox with views, AI auto-labels, AI drafts, scheduling, save emails to pages, multiple accounts ([help](https://www.notion.com/help/category/notion-mail/all), [3.2](https://notion.com/releases/2026-01-20)) | Nothing. Email is only used to send invites and notices | Missing |

### 8b. AI and agents

| Notion feature | What Notion does | Own Your Notes | Status |
|---|---|---|---|
| Bring your own AI key | Added Oct 19, 2026 ([releases](https://www.notion.com/releases)) | Your own Claude key from day one, per person or shared | Have (section 6) |
| Notion Agent (does multi-step work: builds pages, databases, forms; edits many pages) | Business+ ([3.2](https://notion.com/releases/2026-01-20)) | Ask your notes (cited), Ask AI on a selection, Fill a column. Multi-step work happens from Claude or ChatGPT through our connector (12 tools), not inside the app | Partial |
| Custom Agents (run on a schedule or on events: new row, property change, comment, Slack message; call sub-agents; 24-hour tasks with their own browser) | Business+, paid credits ([help](https://www.notion.com/help/custom-agents), [3.3](https://www.notion.com/releases/2026-02-24)) | Nothing | Missing |
| Skills and skill library | Saved instructions any agent can run; downloadable to Claude Code, Cursor ([3.7](https://www.notion.com/releases)) | Nothing | Missing |
| Model choice | GPT, Claude, Gemini, Grok, Auto router | Claude models only (your key) | Partial |
| AI Autofill / AI properties (keeps a column filled as rows change) | Runs on Custom Agents ([3.4 part 2](https://www.notion.com/releases/2026-04-14)) | Fill a column once, on request | Partial |
| Suggested edits (AI proposes, you approve each) | [Aug 28, 2026](https://www.notion.com/releases) | Ask AI shows its text first and you pick Replace or Insert below; the words before are always kept in History. No change-by-change review across a page | Partial |
| AI web search, image generation, diagrams, slides | [3.4](https://www.notion.com/releases/2026-03-26) | Nothing | Missing |
| Enterprise Search / AI connectors (search Slack, Teams, Google Drive, Jira, Salesforce, Box from Notion) | Business+ ([help](https://www.notion.com/help/enterprise-search)) | Searches your notes only | Missing |
| AI memory, custom instructions, voice dictation | Yes | Nothing | Missing |
| Custom Blocks / interactive HTML blocks (agent builds a small app or view from your data) | Beta, [Dec 16, 2026](https://www.notion.com/releases/2026-12-16) | Nothing | Missing |

### 8c. Databases and workflows

| Notion feature | What Notion does | Own Your Notes | Status |
|---|---|---|---|
| Database automations | Triggers: page added, property edited, schedule. Actions: edit, add page, edit pages elsewhere, notify, send Gmail, send webhook, Slack message, variables. Paid plans ([help](https://www.notion.com/help/database-automations)) | ⚡ Automations on any database, run by the server: when a row is added, when a property (or any property) is edited or set to a value, or every day/week/month at a time in your time zone. Actions: set a property (incl. the person who did it, now), add a row to any database (with {Property} values in the title, using its default template), tell the people in a Person property (Inbox, plus email if they get email notices), send a webhook (the row as JSON), send a Slack message (incoming webhook). Edits are gathered 3 s; changes made by automations, repeating templates and imports never set off another automation; each runs with its maker's rights; last 20 runs logged with what happened; Run now for schedules; webhooks to private addresses refused unless the server allows them. Free, no plan needed. Unit + browser tests (webhooks against a local stand-in). Gaps: one trigger per automation (no any/all of several), no conditions beyond "set to", no Edit pages elsewhere / archive / Gmail actions, no variables or formulas in messages, Slack never sent to real Slack in tests | Partial |
| Forms | Form view on any database, question types from properties, anonymous or named, public link, conditional logic (Business), all plans ([help](https://notion.com/help/forms)) | Nothing | Missing |
| Reminders | `@remind tomorrow 9am` in a page, reminders on date properties, push + email if you're away ([help](https://www.notion.com/help/reminders)) | `@tomorrow 3pm` / `@remind fri 9am` in a page make a date or reminder chip (click to change the day, time, or turn the reminder on). A date column can remind people at the time or 15 min to 1 week before each row's date (the row's Person values, else whoever made it; no time = 9:00 AM). Due reminders go to the Inbox, and by email if the server has email set up. Notion API import keeps date mentions as dates. Unit + browser tests. Gaps: no phone push notifications; column reminders are set per column, not per cell; Notion's API doesn't say which dates were reminders, so imported ones come in as plain dates | Partial |
| Database templates, recurring templates, template buttons, property defaults | New rows start from a template; a template can repeat daily/weekly | Templates panel on every database: make templates (a page with words and values), start a row from one, set one as the default for every new row (board, calendar and other views' "+ New" too; a value from the column you clicked wins), make one repeat every day, chosen weekdays or a day of the month at a time in your time zone, with the day put in a Date column. Templates aren't rows: no ID number, no relation links, no notices; the Markdown copy keeps them in the database's _templates folder; duplicating a database copies them. Not yet: template buttons in a page, importing Notion's own templates | Partial (unit + browser tests) |
| Sub-items, dependencies, sprints | Parent/child tasks, blocked-by, sprint boards ([help](https://www.notion.com/help/tasks-and-dependencies)) | Can be faked with a relation column; no built-in sub-item nesting or dependency arrows | Missing |
| Dashboard view | Charts, KPIs and other views on one screen, Business+ ([Mar 10, 2026](https://www.notion.com/releases/2026-03-10)) | Separate chart views only | Missing |
| Feed view, multi-source databases, synced databases (Jira, GitHub, Salesforce), database sync via Workers | Yes ([3.8](https://www.notion.com/releases), [3.5](https://www.notion.com/releases/2026-05-13)) | Nothing | Missing |
| Show/hide properties per view | Yes | Yes | Have (browser test) |
| Conditional row color, freeze columns, bulk edit, locked views, duplicate view, quick filters, sub-grouping, wrap cells | Yes | Not found in code | Missing |
| Column-based permissions, "can create pages" permission | [3.8](https://www.notion.com/releases), [3.4 part 2](https://www.notion.com/releases/2026-04-14) | Page-level permissions only | Missing |
| Page verification / wikis | Mark pages verified with an expiry | Verification property on database rows (who, until when, Expired) | Partial |

### 8d. Pages and editor

| Notion feature | What Notion does | Own Your Notes | Status |
|---|---|---|---|
| Embeds and web bookmarks (YouTube, Figma, Loom, Miro, Google Drive, Typeform, maps, any URL card), link previews | Yes | /embed shows a link inside the page: YouTube (privacy mode), Vimeo, Loom, Figma, Google Docs, Sheets, Slides, Forms and Drive, Google Maps and Calendar embed links, Miro, Typeform, Spotify, CodePen, Airtable, or any https page (sandboxed frame, with an Open link for sites that refuse to be framed). /bookmark makes a card with the page's title, description and picture, read by the server (it refuses private and local addresses, 3 redirects, 512 KB, 6 s). Notion import keeps them: zip HTML export bookmarks with their title, description and picture (checked on the real fixture), embeds with their caption; API import bookmarks, embeds and YouTube/Vimeo videos. Unit + browser tests. Gaps: no paste-a-link menu (Notion offers Bookmark/Embed when you paste a URL); bookmark pictures load straight from the other site; Google Maps needs its Share > Embed link; API-imported bookmarks show the address until you press Refresh | Partial |
| Tabs block, H4 headings, presentation mode, Mermaid diagrams | [3.4](https://www.notion.com/releases/2026-03-26) | Nothing (headings go to H3) | Missing |
| Database page layouts | Arrange properties and tabs on a row page ([help](https://www.notion.com/help/layouts)) | Fixed property list above the row's body | Missing |
| Page font (serif/mono), small text, full width, custom emoji | Yes | Nothing | Missing |
| Lock page, archive page (hide from search without deleting) | Yes ([3.4](https://www.notion.com/releases/2026-03-26)) | Trash only | Missing |
| Find in page | Yes | Browser's own find only | Missing |
| Page and workspace analytics (views, editors) | Yes ([help](https://www.notion.com/help/page-analytics)) | Nothing | Missing |
| Export one page | PDF, HTML, Markdown | Download as Markdown from the page menu; full zip for everything; no PDF | Partial |
| Template gallery and marketplace | Yes | Your own templates only | Partial (section 3) |

### 8e. Import, apps and platforms

| Notion feature | What Notion does | Own Your Notes | Status |
|---|---|---|---|
| Importers | Confluence, Asana, Evernote, Trello, Quip, Dropbox Paper, Google Docs, Monday, Granola, WorkFlowy; Word, PDF, HTML, Markdown, CSV, Excel, EPUB, OPML ([help](https://www.notion.com/help/import-data-into-notion)) | Notion only (export zip or account). A plain Markdown/CSV folder inside a zip isn't tested | Missing (except Notion) |
| Web Clipper | Chrome, Firefox, Safari extension | Android share sheet on the installed phone app only | Missing |
| Quick capture | Fast note entry | Desktop Quick note (Ctrl+Alt+N or tray) saves to Inbox | Partial (tested on Linux only) |
| Native phone apps, phone home-screen widgets, push notifications | Yes | Installable web app (PWA); no push, no phone widget | Partial (section 6) |
| Desktop tabs | Several tabs in the desktop app | One window | Missing |
| Slack / Microsoft Teams notifications, integration directory | Yes ([3.8](https://www.notion.com/releases)) | Email notices only; REST API and MCP for builders | Missing |
| Webhooks (API events), Workers, CLI, Agent SDK | [3.5](https://www.notion.com/releases/2026-05-13) | REST API and MCP; no outgoing webhooks | Missing |
| Notion Sites extras: themes, Google Analytics, SEO title/description, navigation links, remove branding | Paid ([help](https://www.notion.com/help/edit-and-customize-your-notion-sites)) | Publish with your own domain (section 5); no themes, analytics or SEO fields | Partial |

### 8f. Security and admin

| Notion feature | What Notion does | Own Your Notes | Status |
|---|---|---|---|
| Two-step verification / MFA | Yes | Not built (Google-style sign-in can carry the provider's own 2-step) | Missing |
| SAML SSO, SCIM, user groups, audit log, IP limits, legal hold, DLP, HIPAA, encryption key management | Enterprise | Nothing | Missing |
| Data residency, no training on your data | Enterprise / policy | Self-hosting: notes stay on your machine; AI calls go only to Anthropic with your key | Have (by design) |

## 9. Gaps worth building first

Ranked by how much everyday Notion users lean on them. There's no public usage data per feature, so this is judgment from what Notion puts on every plan, what Mack's real workspace uses (NOTION-REAL-TEST.md), and what an importer user would hit on day one.

1. **Database row templates (incl. recurring).** Task, CRM and journal databases start every row from one. Built 2026-12-19 (PR 32); importing Notion's own templates is still open.
2. **Reminders.** `@remind` and reminders on date properties are how task lists nag you. Built 2026-12-19 (reminders PR); phone push is still open.
3. **Embeds and web bookmarks.** Almost every real page has a YouTube, Figma, Loom, Drive or link card. Built 2026-12-19 (embeds PR); paste-a-link menu still open.
4. **Automations with triggers.** Built 2026-12-19 (automations PR): row added, property edited/set to, schedule; set, add row, notify, webhook, Slack. Multiple triggers, conditions and "edit pages elsewhere" still open.
5. **Forms.** Free on every Notion plan and the usual way teams collect requests into a database.

Not in the top 5 on purpose: meeting transcription. It's Notion's headline launch, but it's Business-only, needs an audio transcription service (Claude doesn't take audio), and calls-into-notes is already crowded. Worth a look later as a "record locally, your own key" feature, not before the five above.
