# Own Your Notes: progress log

Read this first in every new session. Newest session on top.

## Where things are
- Code: private GitHub repo https://github.com/mlevine93/own-your-notes (branch `main`). Mack approved creating it 2026-12-16. Do not make it public without his approval.
- Copies of this file, the Notion comparison and strategy notes: /mnt/project-files/own-your-notes/
- How to check everything works: `.claude/skills/verify/SKILL.md` in the repo.
- Why things are built the way they are: `CLAUDE.md` in the repo.

## Session 1 — 2026-12-16
Inputs missing: the master brief, launch strategy and acceptance tests Mack mentioned never arrived. Built against his kickoff message and his build-playbook / own-your-style skills. Re-check everything below against the brief when it lands.

Built (all in the repo):
- Server: Node 22 + SQLite (WAL, synchronous=FULL), Hono API, one data folder.
- Never-lose-notes: unlimited version history with restore, stale saves kept as conflict versions, soft-delete trash, live Markdown/CSV mirror on disk, daily snapshots (14 kept), one-click full export zip, browser-side save queue that survives crashes and lost connections, password + localhost-only default.
- Editor: BlockNote with `/` menu, "Page inside" and "Link to <page>" slash items, image/file upload.
- Sidebar tree with drag-to-move, breadcrumbs, "Pages inside" list, search (Ctrl/Cmd+K), recent pages.
- Databases: table view, add/edit/hide columns (text, number, checkbox, date, select, link), filter, sort, rows open as pages.
- Notion import (UI upload + CLI): Markdown & CSV and HTML exports, nested zips, typed columns, row matching, attachments, page links, original zip kept.
- Flat Own Your look (teal/gold/black), phone layout with drawer.

Tested (results from this session):
- `npm test`: 20/20 pass (store, conflict property test with 150 random runs, trash, search, mirror, snapshots, both real Notion exports).
- `npx playwright test`: 12/12 pass in Chrome (write+reload+Markdown file, offline edit recovery, two-device conflict, history restore, Notion import + database edit, search, trash, backups + export, phone layout, slash page-inside, database column + sort, drag to move).
- Bugs the tests caught and that are fixed: database cells saved with stale row data when edited quickly; sidebar showed old titles until blur; Notion rows titled "@Today" duplicated instead of matched.

Not tested / known gaps:
- Dockerfile and docker-compose: written, never built (no Docker daemon in this container).
- HTML-export databases: code written, no real fixture tested.
- Performance past a few hundred pages/rows: not measured.
- Link text doesn't follow page renames (needs a page-mention inline type).
- No real-time co-editing; two open tabs on one page produce a conflict version instead of merging.
- No LICENSE file yet (Mack's call; recommendation AGPL-3.0 + commercial).
- Accent color: used Own Your Underwriting teal/gold as the default family palette; Mack may want a distinct accent for Notes.

Next, in order:
1. Read the master brief + acceptance tests when they arrive; turn acceptance tests into Playwright tests first.
2. Real-time sync with Yjs + Hocuspocus (keep revisions + mirror as they are).
3. Page mentions with live titles, backlinks, sibling reorder in sidebar.
4. Board + calendar views, multi-select, relations.
5. Notion API importer (OAuth, one click).
6. Build and test the Docker image; write a 5-minute self-host guide.
7. Measure with a 10,000-page synthetic workspace; set a speed goal and print evidence.
