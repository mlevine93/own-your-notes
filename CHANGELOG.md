# Changelog

All notable changes to Own Your Notes. Versions follow [Semantic Versioning](https://semver.org/).
Before 1.0, a minor version (0.2, 0.3...) can include changes that need a step when you update; the release notes say so.

## Unreleased

## 0.1.2

- Databases: pressing Add view while a database is still loading no longer removes its other views.
- The Reload button on "New version ready" always reloads. Pages copy for offline reading faster.
- Windows and Mac app: the first release with a normal download. Open it, pick Keep notes on this computer, and write.
  No Docker and no account. It isn't code-signed yet, so Windows and macOS ask first; the download page shows what to click.
- Desktop app: the Help menu shows the version and opens the download page. The app never checks for updates by itself.
- Mac app: a downloaded copy is no longer called damaged on Apple Silicon.
- Typing right after Enter in a new page's title now always lands in the page. On a slow computer the first line's letters
  could end up in the title.
- Website: a Download page. The Docker guide is now for servers.
- Website: Notion Checkup, a free page that counts the blocks in a Notion export and shows what the export leaves out.
  It runs in the browser and uploads nothing.
- Browser demo: opens a Notion export from the Checkup (pages, databases, pictures and files), kept in that browser only.
- Notion import: zip codes, long ids and phone numbers keep every digit (02139 no longer becomes 2139): a column with values
  that would lose digits stays text. Prices like 12.50 are still numbers. Databases already imported aren't changed; import again to get the digits.
- Ask AI, Replace selection: changes only the selected words. Reminders, mentions, colors, callouts and pictures stay.

## 0.1.1

Fixes found by using the app as a first-time visitor. Nothing to do when you update. Covered by 480 unit tests and
150 browser tests in Chrome; not yet tried on real phones, Safari or Firefox.

- A new database row now puts the cursor in its name, in table, board, list and gallery views. Before, typing right
  after New row went nowhere and Enter made empty rows.
- After a first Notion import, the result shows an "Open imported pages" button, and it's on screen.
- Links in imported pages to files that Notion left out of its export stay as plain words instead of opening a
  "no access" page. They are still listed under things to check.
- The command-line import keeps the original .zip, as the docs say.
- Pictures on pages copied during your first visit are saved for offline reading.

## 0.1.0 (first public release)

The first release. Everything below is covered by automated tests (473 unit tests, 147 browser tests in Chrome)
unless it says otherwise.

### Never lose a note
- Every saved version of every page is kept, with one-click restore (a restore adds a new version; nothing is overwritten).
- A live Markdown and CSV copy of every page and database in your data folder, updated seconds after each change.
- Daily full backups (14 days kept, plus ones you take by hand), and a one-click export of everything as a .zip.
- Trash keeps pages until you empty it; emptying asks you to type DELETE and takes a backup first.
- A damaged, missing or newer-version database stops the app with restore steps instead of starting empty.
  A copy is saved before every database update.
- Live editing merges two devices typing on the same page; edits made offline are kept in the browser and sent later.

### Switch from Notion
- Import Notion's Markdown & CSV or HTML export: pages, sub-pages, databases with typed columns, row pages, images,
  files, links between pages, callouts, equations, columns, table of contents, icons and covers. Tested on three real exports,
  including a full personal workspace (254 pages, 16 databases, 190 rows): every page, row and attached file came in.
  Notion's export files leave out formulas, rollups and relations, so those arrive as plain values; only emoji page
  icons come over, not Notion's picture icons. Bookmarks, embeds and Heading 4 are kept.
- Import straight from a Notion account through Notion's API, including every database property type and synced blocks.
  Saved views (filters, sorts, grouping, hidden columns) and linked views on dashboard pages come over too.
  Tested against a stand-in built from Notion's official SDK types, not yet against a real workspace.
- The original .zip is kept, and anything that can't be converted is kept as text and listed, never dropped.

### Writing and organizing
- Notion-style blocks and `/` commands, pages inside pages, callouts, 2 to 4 columns, math, table of contents,
  synced blocks, templates, duplicate, favorites, drag to reorder, page icons and covers, dark mode.
- `@` links to pages and people that follow renames, and a "Linked from" list on every page.
- Notion's keyboard shortcuts: Cmd+Option or Ctrl+Shift + 0 to 8 for block types, Cmd/Ctrl+D duplicate,
  Cmd/Ctrl+Enter check a to-do, Cmd/Ctrl+K link, Cmd/Ctrl+Shift+M comment, `[[` page link, `> ` toggle, ``` code.
- Search across everything (Cmd/Ctrl+K or Cmd/Ctrl+P).
- Embeds (`/embed`: YouTube, Figma, Loom, Google Docs and Drive, Miro, any page) and web bookmark cards (`/bookmark`).
  Pasting a link asks whether to keep it as a link, a bookmark or an embed.
- Reminders: type `@tomorrow 3pm` for a date or `@remind fri 9am` for a reminder; due reminders go to the inbox
  (and by email when email is set up).
- Lock a page so it stays read-only until someone who can edit unlocks it. Page style: serif or mono font, small text, full width.
- A welcome on the home screen that says what the app is, with three first steps. Letters typed right after New page are kept.

### Databases
- Table, board, calendar, timeline, gallery, list, chart and map views. New databases start with Status and Date columns.
- Filters with and/or groups, multi-level sorts, groups and column totals, saved per view; a "Me" filter.
- Formulas (Notion formulas 2.0 subset), rollups, two-way relations, status, people linked to accounts, files, URL, email, phone, dates with times and ranges.
- ID (TASK-12), Created by, Last edited by, Verification and Place properties. Number columns show commas.
- Buttons in rows: set values, add a row, notify people, open a link, with an optional ask-first step.
- Templates for new rows: one can be the default, and a template can repeat (daily, chosen weekdays or a day of the month).
- Sub-items: nest rows under a parent item. Color rows that match a rule.
- Tables: select rows to set a property or delete them together, duplicate a view, keep the first column in place.
- Automations: when a row is added, a property changes or on a schedule, set a property, add a row, notify people,
  or send a webhook or Slack message. They run on the server, so they fire for the API, phones and imports too.
  Webhooks and Slack tested against a local stand-in.
- Forms: a public link with questions from the database's properties; each answer becomes a row. Works without an account.
- Open databases show rows added or changed elsewhere (forms, automations, other people) within 10 seconds.
- Databases inside pages; databases readable and editable offline, including new rows.

### Teams
- Accounts (off until the owner turns them on), workspaces, teamspaces, page access (full, edit, comment, view),
  guests and invite links, link sharing, request access.
- Comments on text, pages and database properties, emoji reactions, @-mentions, an inbox, follow a page,
  live presence and cursors (in tables too). Being added to a Person property puts a notice in your inbox.
- Publish a page to the web as a read-only link on your own server, or on your own domain (notes.example.com).
- Email that sends through Resend or any SMTP server: password resets, invites and notices, with a footer and one-click
  unsubscribe. Tested against local stand-ins for Resend, SMTP and DNS, never against the real services.
- Sign in with Google or any OpenID Connect provider (tested against a local stand-in, not Google itself).
- Password reset by a link from the server admin, or by email if email is set up. Repeated wrong passwords are slowed down.

### AI, API and apps
- AI with your own Claude key: ask your notes with sources, rewrite and summarize in the editor, fill a database column.
  Each person can add their own key, right where they ask; the admin can set a monthly cap. Tested against a stand-in for Claude, not a real key.
- REST API and a Claude/ChatGPT connector (MCP) with OAuth sign-in. Each token acts as its person and sees only their pages.
  Not yet tried inside claude.ai or chatgpt.com, which need a public server.
- Installable phone app (web app) with offline reading and Share to Notes on Android.
- Desktop app (Tauri) for Linux, Windows and Mac, built by GitHub Actions. Linux tested by hand. Installers aren't signed and aren't attached to this release; build from source.
- Quick note on the desktop: Ctrl+Alt+N (Cmd+Option+N on a Mac) or the tray icon opens a small window that saves
  to Inbox. Also in a browser at `/quick`.

### Self-hosting
- One Docker container and one data folder. With no password set, the server only listens on this computer.
- Guide: [docs/SELF-HOSTING.md](docs/SELF-HOSTING.md).
