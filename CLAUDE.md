# Own Your Notes — working notes for Claude

Open-source Notion alternative. Mack's priorities, in order: never lose notes, easy switch from Notion,
effortless writing, features people actually use, beautiful on desktop + mobile, free easy self-hosting,
cheaper hosted version, distribution built in.

Run `.claude/skills/verify/SKILL.md` before every commit. Progress and next steps live in
/mnt/project-files/own-your-notes/PROGRESS.md (the project's shared folder), not here.

## Rules that must not change
- Never overwrite page content without the old state existing as a revision (store.ts `save`).
- A save with a stale `baseRev` is stored as a `conflict` revision, never applied over the head.
- Deleting = `deleted_at`. The only hard delete is "Empty trash", which requires typing DELETE and takes a snapshot first.
- The Markdown mirror only deletes files it wrote itself (tracked in the `mirror` table) and never leaves data/markdown.
- The importer never drops a page: if conversion fails, the raw text goes in as a code block and a warning is reported.
- The original Notion .zip is kept in data/imports.
- No placeholder buttons. Every control in the UI does what it says, and has a browser test or a unit test.

## Why things are the way they are
- **Single Node process + SQLite (WAL, synchronous=FULL)**: self-hosting is one container and one folder. Backups are copying a folder. Postgres can come later for the hosted multi-tenant version.
- **BlockNote (MPL-2.0) editor**: Notion-style blocks, slash menu, drag handles out of the box; built on ProseMirror/TipTap; has Yjs support for real-time collaboration later. We avoid the `@blocknote/xl-*` packages (GPL/commercial).
- **Block JSON is the stored format, Markdown is the escape hatch**: JSON keeps everything the editor can express; the live Markdown mirror means notes are readable with no app at all.
- **Revisions fold for 10 minutes per device** (COALESCE_MS) so history stays readable; a different device always starts a new version.
- **Notion import reads Notion's own export** (Markdown & CSV or HTML). Obsidian's docs say the Markdown export omits data, so HTML should be the recommended path once its database parsing is proven on a real export. Notion API import (OAuth) is the planned one-click path.
- **Row pages are matched to CSV rows by title, then by property values**: real exports write relative dates ("@Today") in page titles but absolute dates in the CSV.
- **No password = listen on 127.0.0.1 only**, so a fresh install can't be exposed by accident.

## Layout
- src/server: db.ts (schema), store.ts (all writes), mirror.ts (Markdown mirror + snapshots), render.ts, convert.ts, files.ts, import/ (Notion), app.ts (HTTP API), index.ts (entry + `import` CLI)
- src/web: React app. api.ts holds the crash-safe save queue (localStorage first, then server).
- test: vitest. e2e: Playwright.
