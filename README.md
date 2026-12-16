# Own Your Notes

Notes and docs you actually own. An open-source alternative to Notion that keeps every version of every page,
keeps a plain Markdown copy of everything on your own disk, and brings your Notion workspace over in one upload.

> Status: early. Works end to end for one person on one server. See "What works today" for exactly what is tested.

## Run it

```bash
npm ci
npm run build
npm start            # http://localhost:3000, data in ./data
```

Reachable from other devices? Set a password (without one it only listens on this computer):

```bash
OYN_PASSWORD='something long' OYN_HOST=0.0.0.0 npm start
```

Docker: set your password in docker-compose.yml, then `docker compose up -d --build`. Full guide, with backups, updates and HTTPS: [docs/SELF-HOSTING.md](docs/SELF-HOSTING.md).

Import a large Notion export from the command line:

```bash
node dist/server.js import ~/Downloads/Export-xxxx.zip
```

## Where your notes live

Everything is in one folder (`./data`, or `/data` in Docker):

- `notes.db` — every page and every saved version
- `markdown/` — every page as a `.md` file and every database as a `.csv`, updated within seconds of each change
- `backups/` — a full copy of the database once a day, last 14 kept
- `files/` — images and attachments
- `imports/` — the original Notion .zip files you imported

Back up that folder and you have everything.

## What works today (each item has an automated test)

- Write pages with Notion-style blocks: headings, lists, to-dos, toggles, quotes, code, tables, images, files, `/` commands
- Pages inside pages, drag to move in the sidebar, links between pages (`/` then type a page name)
- Live editing: two devices on the same page see each other's typing, and both edits are kept
- Every edit saved; full version history with restore
- Edits made offline are kept in the browser (IndexedDB) and sync when the connection is back, even after closing the tab
- Trash with restore; permanent delete only when you type DELETE
- Search across all pages
- Databases: table, board and calendar views (drag cards between columns or days), sort and filter saved per view; text, number, checkbox, date, select, multi-select, link and relation columns
- Notion import (Markdown & CSV, and HTML exports): page tree, databases with typed columns, images and files, links between pages
- Download a page as Markdown, a database as CSV, or everything as one .zip
- Works on phones (drawer sidebar)

## Develop

`npm test` (unit), `npx playwright test` (browser), `npm run typecheck`. See `.claude/skills/verify/SKILL.md`.

## License

AGPL-3.0 (see LICENSE; text taken from the SPDX license list). If you want to run a modified version as a service
without sharing your changes, a commercial license will be available. Outside contributions will need a contributor
agreement so the commercial license stays possible; that agreement isn't written yet.
