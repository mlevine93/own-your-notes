# Own Your Notes

**The notes app that can't lose your notes. Free Notion import.**

Every version of every page kept forever. A plain Markdown copy of everything on your own disk, updated seconds
after you type. Your Notion workspace, databases included, moved over in one upload. Free to self-host.

<!-- TODO before going public: a 10-second GIF here: upload a Notion export, open the imported database as a board, show the Markdown folder. -->

> Status: early. Works end to end for one person on one server. "What works today" lists exactly what is tested.

## Why this exists

Notion is good until the day you need something back. Page history stops at 7, 30 or 90 days depending on your
plan, and a full export can take up to 30 hours ([Notion pricing](https://www.notion.com/pricing),
[Notion export help](https://www.notion.com/help/export-your-content)).

Own Your Notes is built the other way around. Keeping your notes safe is the first feature, not a setting:

| | Notion | Own Your Notes |
|---|---|---|
| Page history | 7 / 30 / 90 days by plan | Every version, forever, with one-click restore |
| A copy you can read without the app | Manual export | Live `.md` and `.csv` files in a folder you own |
| Backups | Export by hand | Daily full backup in your folder (14 days kept), plus one-click export |
| Deleted a page | Trash keeps it 30 days by default ([help](https://notion.com/help/duplicate-delete-and-restore-content)) | Trash keeps it until you type DELETE, and takes a backup first |
| Edits while offline | Only recently opened pages, per one long-time user ([review](https://dev.to/onsen/notion-review-2026-honest-opinion-after-3-years-of-daily-use-3322)) | Kept in your browser and synced when you're back |
| Where it runs | Notion's servers | Your computer or server, one container |

## Switch from Notion in three steps

1. In Notion: Settings → Export → Markdown & CSV (or HTML), include subpages.
2. In Own Your Notes: Import from Notion → upload the .zip.
3. Your pages, sub-pages, databases (as real tables with typed columns), images, files and links between pages
   come over. The original .zip is kept, and anything that couldn't be converted is kept as text and listed, never dropped.

## Run it

Docker (recommended):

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

Each item below is covered by an automated test (24 unit tests, 15 browser tests in Chrome):

- Write pages with Notion-style blocks and `/` commands; pages inside pages; `@` links to other pages that follow renames, and a "Linked from" list on every page
- Live editing: two devices on the same page see each other's typing, and both edits are kept
- Offline: edits are saved in the browser and sync when the connection is back, even after closing the tab
- Full version history with restore
- Trash with restore; permanent delete only when you type DELETE
- Search across all pages (Ctrl/Cmd+K)
- Databases: table, board and calendar views; drag cards between columns or days; sort and filter saved per view;
  text, number, checkbox, date, select, multi-select, link and relation columns
- Notion import from Markdown & CSV and HTML exports, tested on two real Notion exports
- Download a page as Markdown, a database as CSV, or everything as one .zip
- Phone layout
- Docker image: built and checked end to end (sign-in, write, restart, Markdown copy, import, export)

Not there yet, honestly: multi-user workspaces, comments, page icons and covers, timeline and gallery views,
formulas and rollups, native apps, one-click import through the Notion API. The full feature-by-feature
comparison is in [docs/NOTION-COMPARISON.md](docs/NOTION-COMPARISON.md).

## Develop

`npm test` (unit), `npx playwright test` (browser), `npm run typecheck`. See `.claude/skills/verify/SKILL.md`.

## License

AGPL-3.0 (see LICENSE). Free to use, change and self-host. If you want to run a modified version as a service
without sharing your changes, a commercial license will be available. Outside contributions will need a contributor
agreement so the commercial license stays possible; that agreement isn't written yet.
