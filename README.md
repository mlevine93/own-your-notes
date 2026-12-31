# Own Your Notes

**Your notes, docs and to-dos in one free app.**

Write it down, plan it out and find it later. Already on Notion? Bring it with you in one upload.
Free when you run it on your own computer or server. Every page is also a plain Markdown file in a folder you own.

Website: [ownyournotes.io](https://ownyournotes.io). Try it in your browser, no signup: [ownyournotes.io/try](https://ownyournotes.io/try/).

> Status: early, and moving fast. "What works today" lists only what automated tests cover.

## Why this exists

Notion can change the deal, and this fall it did. New one-person free workspaces made since November 23, 2026 stop at
5,000 blocks, and all Notion AI now runs on credits ([block usage](https://www.notion.com/help/understanding-block-usage),
[AI pricing](https://www.notion.com/pricing/ai), number and date from [Matthias Frank](https://matthiasfrank.de/en/notion-updates/notion-free-plan-block-limit-for-one-person-workspaces-and-a-file-storage-limit-on-every-plan/)).
Your notes live on its servers, so you take the new terms or you leave.

Own Your Notes runs on your machine, so nobody can change the terms on you:

| | Notion | Own Your Notes |
|---|---|---|
| Where it runs | Notion's servers | Your computer or server, one container |
| Block limit | 5,000 on new one-person free workspaces | None |
| Page history | 7 / 30 / 90 days on Free / Plus / Business ([pricing](https://www.notion.com/pricing)) | Every version, forever, with one-click restore |
| A copy you can read without the app | Manual export, up to 30 hours ([help](https://www.notion.com/help/export-your-content)) | Live `.md` and `.csv` files in a folder you own |
| Backups | Export by hand | Daily full backup in your folder (14 days kept), plus one-click export |
| Deleted a page | Trash keeps it 30 days by default ([help](https://notion.com/help/duplicate-delete-and-restore-content)) | Trash keeps it until you type DELETE, and takes a backup first |
| Edits while offline | Only recently opened pages, per one long-time user ([review](https://dev.to/onsen/notion-review-2026-honest-opinion-after-3-years-of-daily-use-3322)) | Kept in your browser and synced when you're back |

## Switch from Notion in three steps

1. In Notion: Settings → Export → Markdown & CSV (or HTML), include subpages.
2. In Own Your Notes: Import from Notion → upload the .zip.
3. Your pages, sub-pages, databases (as real tables with typed columns), images, files and links between pages
   come over. The original .zip is kept, and anything that couldn't be converted is kept as text and listed, never dropped.

## Run it

Windows or Mac, for yourself: [download the app](https://ownyournotes.io/download.html). No Docker, no account.

On a server, to share it or use it on your phone, with Docker:

```bash
git clone https://github.com/mlevine93/own-your-notes.git
cd own-your-notes
# set your password in docker-compose.yml, then:
docker compose up -d --build
```

Open http://localhost:3000. Full guide with backups, updates and HTTPS: [docs/SELF-HOSTING.md](docs/SELF-HOSTING.md).

Without Docker (Node.js 22+):

```bash
npm ci && npm run build
npm start            # http://localhost:3000, only reachable from this computer
OYN_PASSWORD='something long' npm start   # reachable from other devices
```

## Where your notes live

Everything is in one folder (`./data`, or `/data` in Docker). Back up that folder and you have everything.

- `notes.db`: every page and every saved version
- `markdown/`: every page as a `.md` file and every database as a `.csv`, updated within seconds of each change
- `backups/`: a full copy of the database once a day: one per day for the last 14 days, plus the 10 newest
- `files/`: images and attachments
- `imports/`: the original Notion .zip files you imported

## What works today

Each item below is covered by automated tests (326 unit tests and 102 browser tests in Chrome, run on every change):

- Writing: Notion-style blocks and `/` commands, pages inside pages, callouts, columns, math, table of contents,
  synced blocks, templates, page icons and covers, dark mode, `@` links to pages and people, a "Linked from" list
  on every page, and Notion's keyboard shortcuts (Cmd/Ctrl+Option or Ctrl+Shift + number, Cmd/Ctrl+D, Cmd/Ctrl+K, `[[`, `> ` for a toggle)
- Live editing: two devices on the same page see each other's typing and cursors, and both edits are kept
- Offline: edits are saved in the browser and sync when the connection is back; pages are copied to the device for reading offline
- Full version history with restore; trash with restore; permanent delete only when you type DELETE
- A damaged or missing database stops the app with restore steps instead of starting empty
- Search across all pages (Ctrl/Cmd+K or Ctrl/Cmd+P)
- Databases: table, board, calendar, timeline, gallery, list and chart views; filters, sorts, groups and totals
  saved per view; formulas, rollups, two-way relations, status, people, files and more; databases inside pages
  (a 10,000-row database opened in 0.3 seconds when we measured it by hand)
- Teams: accounts, workspaces, teamspaces, page access (full, edit, comment, view), guests, invite links,
  comments with @-mentions, an inbox, request access, publish a page to the web, sign in with Google or any OpenID Connect provider
- Notion import: Markdown & CSV and HTML exports (tested on two real Notion exports), or straight from a Notion account through its API
- AI with your own Claude key: ask your notes, rewrite and summarize in the editor, fill a database column; optional monthly cap
- API and a Claude/ChatGPT connector (MCP) with OAuth sign-in; each token acts as its person ([docs/API.md](docs/API.md))
- Phone: installable web app with share-to-notes on Android. Desktop: a Tauri app for Windows, Mac and Linux (not code-signed yet, no automatic updates)
- Download a page as Markdown, a database as CSV, or everything as one .zip
- Docker image: built and checked end to end

Not there yet, honestly: SAML and SCIM, offline databases, native phone apps, code signing and automatic updates for the desktop app.
Some parts are tested only against local stand-ins, not the real services: the Notion API import, Google sign-in,
the Claude/ChatGPT connector inside claude.ai and chatgpt.com, and AI with a real Claude key. The full
feature-by-feature comparison is in [docs/NOTION-COMPARISON.md](docs/NOTION-COMPARISON.md).

## Develop

`npm test` (unit), `npx playwright test` (browser), `npm run typecheck`. How to contribute: [CONTRIBUTING.md](CONTRIBUTING.md).
Security problems: [SECURITY.md](SECURITY.md).

## License

AGPL-3.0 (see [LICENSE](LICENSE)). Free to use, change and self-host. If you want to run a modified version as a
service without sharing your changes, a commercial license is available. Contributions are accepted under the
[Contributor License Agreement](CLA.md), so the commercial license stays possible.
