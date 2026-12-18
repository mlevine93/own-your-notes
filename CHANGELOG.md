# Changelog

All notable changes to Own Your Notes. Versions follow [Semantic Versioning](https://semver.org/).
Before 1.0, a minor version (0.2, 0.3...) can include changes that need a step when you update; the release notes say so.

## Unreleased

- Desktop app: Quick note widget. Ctrl+Alt+N (Cmd+Option+N on a Mac) or the tray icon opens a small always-on-top window: type, Ctrl+Enter, and it's a new page in Inbox. Favorites and recent pages open in one click. Unsaved text is kept on the computer until it's saved. Also works in a browser at `/quick`.
- Published pages on your own domain: type `notes.example.com` in the Publish panel and that domain shows the page and the pages inside it, and nothing else. Self-hosted: the server admin connects it; Caddy can get HTTPS for it on demand (`/api/domains/allowed`). Hosted: the customer proves the domain with a DNS TXT record first; one customer per domain.
- Email that actually sends: Resend (`OYN_RESEND_API_KEY`) or any SMTP server (`OYN_SMTP_URL`). Password resets, notices, and now invites that name an email address. Every email ends with a footer (who sent it, why, optional postal address via `OYN_MAIL_ADDRESS`); notices have a one-click unsubscribe link and `List-Unsubscribe` headers. Tested against local stand-ins for Resend, SMTP and DNS, never against the real services.

## 0.1.0 (first public release)

The first release. Everything below is covered by automated tests (353 unit tests, 106 browser tests in Chrome)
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
  files, links between pages, callouts, equations, columns, table of contents, icons and covers. Tested on two real exports.
- Import straight from a Notion account through Notion's API, including every database property type and synced blocks.
  Tested against a stand-in built from Notion's official SDK types, not yet against a real workspace.
- The original .zip is kept, and anything that can't be converted is kept as text and listed, never dropped.

### Writing and organizing
- Notion-style blocks and `/` commands, pages inside pages, callouts, 2 to 4 columns, math, table of contents,
  synced blocks, templates, duplicate, favorites, drag to reorder, page icons and covers, dark mode.
- `@` links to pages and people that follow renames, and a "Linked from" list on every page.
- Notion's keyboard shortcuts: Cmd+Option or Ctrl+Shift + 0 to 8 for block types, Cmd/Ctrl+D duplicate,
  Cmd/Ctrl+Enter check a to-do, Cmd/Ctrl+K link, Cmd/Ctrl+Shift+M comment, `[[` page link, `> ` toggle, ``` code.
- Search across everything (Cmd/Ctrl+K or Cmd/Ctrl+P).

### Databases
- Table, board, calendar, timeline, gallery, list and chart views.
- Filters with and/or groups, multi-level sorts, groups and column totals, saved per view; a "Me" filter.
- Formulas (Notion formulas 2.0 subset), rollups, two-way relations, status, people linked to accounts, files, URL, email, phone, dates with times and ranges.
- Databases inside pages; databases readable and editable offline.

### Teams
- Accounts (off until the owner turns them on), workspaces, teamspaces, page access (full, edit, comment, view),
  guests and invite links, link sharing, request access.
- Comments on text and on pages, @-mentions, an inbox, live presence and cursors.
- Publish a page to the web as a read-only link on your own server.
- Sign in with Google or any OpenID Connect provider (tested against a local stand-in, not Google itself).
- Password reset by a link from the server admin, or by email if you set an SMTP server. Repeated wrong passwords are slowed down.

### AI, API and apps
- AI with your own Claude key: ask your notes with sources, rewrite and summarize in the editor, fill a database column.
  Each person can add their own key; the admin can set a monthly cap. Tested against a stand-in for Claude, not a real key.
- REST API and a Claude/ChatGPT connector (MCP) with OAuth sign-in. Each token acts as its person and sees only their pages.
  Not yet tried inside claude.ai or chatgpt.com, which need a public server.
- Installable phone app (web app) with offline reading and Share to Notes on Android.
- Desktop app (Tauri). Linux built and tested; Mac and Windows not built yet, and installers aren't signed.

### Self-hosting
- One Docker container and one data folder. With no password set, the server only listens on this computer.
- Guide: [docs/SELF-HOSTING.md](docs/SELF-HOSTING.md).
