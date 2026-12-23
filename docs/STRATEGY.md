# Strategy notes (session 1, 2026-12-16)

The master brief, launch strategy and acceptance tests Mack referenced did not arrive. Nothing below comes from them.
When they arrive, they win wherever they disagree with this.

## The market (sources fetched 2026-12-16)

| Product | Stars (as shown on GitHub) | License | Hosted price |
|---|---|---|---|
| [AFFiNE](https://github.com/toeverything/AFFiNE) | 82.3k | MIT (community edition) | Pro $6.75/mo, Team $10/seat/mo annual, self-host team $10/seat ([pricing](https://affine.pro/pricing)) |
| [AppFlowy](https://github.com/AppFlowy-IO/AppFlowy) | 79k | AGPL-3.0 | Pro $12/member/mo annual, $16 monthly ([pricing](https://appflowy.com/pricing)) |
| [Outline](https://github.com/outline/outline) | 40.9k | BSL 1.1 (not open source) | not checked |
| [Docmost](https://github.com/docmost/docmost) | 22.3k | AGPL-3.0 + enterprise dir | not checked |
| [Anytype](https://github.com/anyproto/anytype-ts) | 9.1k | Any Source Available (not open source) | not checked |
| [Notion](https://www.notion.com/pricing) | n/a | closed | Plus $10, Business $20 per seat/mo; history 7/30/90 days |

Notion complaints with sources ([summary page](https://saasprobe.pages.dev/insights/notion-2026-controversies/), [3-year review](https://dev.to/onsen/notion-review-2026-honest-opinion-after-3-years-of-daily-use-3322)):
- AI moved into the $20 Business plan (May 2025), bundled with SSO small teams don't need.
- Offline mode is limited (50 database rows, first view only).
- API breaking change Sept 2025 broke n8n and Retool integrations.
- Slow with big databases; learning curve; full export can take up to 30 hours ([Notion help](https://www.notion.com/help/export-your-content)).

## Where I'd push back on the brief as Mack stated it

1. **"Significantly lower price" is not a wedge.** AFFiNE is $6.75 and AppFlowy $12 already, both open source with ~80k stars and funded teams. Cheaper-than-Notion is table stakes. The wedge has to be something they don't lead on.
2. **"Best open-source Notion alternative in the world" is a 3-5 year, team-sized goal.** Feature parity with Notion (20 property types, 6+ views, real-time collab, native apps, AI) is what AFFiNE and AppFlowy have been chasing for years with full teams. A bootstrapped Marc Lou-style business wins a narrower fight first.
3. **Superseded Dec 22, 2026** (Mack dropped this line; the pitch is now "Your notes, docs and to-dos in one free app."). **The narrower fight I'd pick: "the notes app you can't lose."** Priority 1 is also the clearest gap in the market:
   - unlimited version history (Notion caps at 7/30/90 days),
   - a live plain-Markdown copy on your own disk (no competitor above makes this the default, as far as I found; I didn't verify each one's export features in depth),
   - a Notion import that keeps databases as real tables, tested on real exports, with the original zip kept.
   Data-loss posts exist for AppFlowy ([example](https://forum.appflowy.com/t/lost-data-after-switching-to-cloud/4878)), Logseq and Obsidian Sync; trust is the thing people can't verify before switching, so make it visible (the Backups screen does this).
4. **Five-year Notion users live in databases.** Board and calendar views and relations matter more to switching than editor polish. They're next after sync.

## Reuse decisions (don't reinvent)
- Editor: BlockNote (MPL-2.0, 10.4k stars). Avoid its GPL `xl-*` packages.
- Sync later: Yjs (MIT) + Hocuspocus (MIT), which BlockNote supports.
- Notion import: written fresh, but tested against the real Notion exports from [obsidian-importer](https://github.com/obsidianmd/obsidian-importer) (MIT); its HTML and API importers are a good reference for the next steps.

## License (Mack decides)
Default from the open-source-launch playbook: AGPL-3.0 core + commercial license (Documenso model). AGPL stops a host from running our code as a closed service; MIT would grow adoption faster but lets anyone resell it. Every dependency so far is MIT or MPL-2.0, which is compatible. No LICENSE file added yet; needs Mack's call and a lawyer's look.
