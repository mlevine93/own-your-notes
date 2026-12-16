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

Docker: `docker compose up -d` (edit the password in docker-compose.yml first). The Dockerfile has not been tested yet.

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
- Every edit saved; full version history with restore; edits from two devices never overwrite each other
- Edits made while offline are kept in the browser and sent when the server is reachable
- Trash with restore; permanent delete only when you type DELETE
- Search across all pages
- Databases: table view, add/hide columns, text, number, checkbox, date, select, link types, filter, sort
- Notion import (Markdown & CSV, and HTML exports): page tree, databases with typed columns, images and files, links between pages
- Download a page as Markdown, a database as CSV, or everything as one .zip
- Works on phones (drawer sidebar)

## Develop

`npm test` (unit), `npx playwright test` (browser), `npm run typecheck`. See `.claude/skills/verify/SKILL.md`.
