# Landing page copy (draft, not published)

Status: text approved by Mack 2026-12-16. Nothing here is live; publishing needs his go-ahead. Every claim below is either tested in the repo or linked to a source.
Design: flat Own Your look (see own-your-style). Accent: coral #ff7849 (approved).

---

## Hero

**The notes app that can't lose your notes.**

Every version kept forever. A plain Markdown copy on your own disk. Your Notion workspace moved over in one upload.

[Import from Notion, free]  [Self-host it in 5 minutes]

Small line under the buttons: Open source (AGPL-3.0). Runs on your computer or server. No account needed.

<!-- Visual: the 10-second GIF from the README (upload export → database as a board → Markdown folder). -->

---

## The problem

You've put years into Notion. Then one day you need last spring's version of a page and the history stops at 7,
30 or 90 days, depending on your plan ([Notion pricing](https://www.notion.com/pricing)). Or you try to get
everything out and the export takes hours: Notion says up to 30 hours for a big workspace
([Notion help](https://www.notion.com/help/export-your-content)).

Your notes are only as safe as the company holding them.

---

## Three promises

**1. Nothing is ever lost.**
Every save is a version you can restore, with no time limit. Two devices editing the same page merge instead of
overwriting. Edits made offline are kept in your browser and sync later. Deleting only moves a page to the trash,
and the trash only empties when you type DELETE, after a backup.

**2. Your notes are files you can read without us.**
Every page is also a `.md` file and every database a `.csv` in a folder you own, updated seconds after you type.
If Own Your Notes disappeared tomorrow, you'd still have everything in a format any app can open.

**3. Switching takes one upload.**
Export from Notion, upload the .zip. Pages, sub-pages, databases as real tables, images, files and links come
across. The original .zip is kept. Anything that can't be converted is kept as text and listed, never dropped.

---

## What you get

- Notion-style editor with `/` commands, pages inside pages
- Databases with table, board and calendar views, relations and multi-select
- Live editing across your devices
- Full-text search
- Daily backups in your own folder, one-click export of everything
- Works on your phone's browser

Honest list of what's not there yet: multi-user workspaces, comments, formulas and rollups, native apps.
[See the full Notion comparison →](link to docs/NOTION-COMPARISON.md once public)

---

## Pricing (proposal, not final)

| | Price | What it is |
|---|---|---|
| Self-host | Free forever | Everything, on your machine. Docker or Node |
| Hosted | [X]/month | We run it for you, with off-site backups. Still exports your Markdown folder any time |
| Commercial license | Contact | For companies that want to modify and resell without AGPL obligations |

---

## FAQ

**Is it really free?** Yes. The code is AGPL-3.0. Self-hosting costs you nothing but your own server.

**What happens to my notes if you stop working on this?** You keep the Markdown folder and the database file. Both open without our app.

**Does it import my Notion databases?** Yes, from Notion's Markdown & CSV or HTML export, as tables with typed columns. Tested on two real Notion exports. Formulas and rollups come across as text for now.

**Can my team use it?** Not yet. Today it's one person, one password. Multi-user is on the roadmap.

---

## Footer CTA

Built by Mack Levine with AI. Want a tool like this built for your business? [Book a call]([X])
