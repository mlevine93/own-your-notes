# Release QA

The checks to run before every release, on top of `npm test` and `npx playwright test`. Each one starts the
built server on its own port with a throwaway data folder, does what a real person (or a crash, or a
curious coworker) would do, and prints one `PASS` / `FAIL` / `SKIP` line per claim.

```sh
npm run build
npm run qa              # everything (about 10 minutes, most of it the 10,000-page check)
npm run qa -- --quick   # everything except the 10,000-page check (about 4 minutes)
npm run qa -- teams     # one check by name
```

Results go to `qa/results/qa-<time>-<commit>.md` (not committed). Exit code 1 if anything failed.

| Check | What it proves |
|---|---|
| crash | kill -9 the server 12 times during writes: no acknowledged write lost, database intact |
| corrupt | a damaged, cut-short, empty or missing database is refused with restore steps; backups untouched |
| roundtrip | full export, restored as its READ ME says: pages, trash, history, files, Markdown all the same |
| migrate | a database from every older version upgrades intact (copy made first); a newer one is refused |
| disk-full | writes refused cleanly when the disk fills, no half backups, works again after freeing space (needs `QA_FULL_DIR`) |
| crash-typing | words typed in a browser survive kill -9, with the tab open or closed, and a normal stop |
| offline | two devices offline merge; History restore, trash and a backup restore during offline edits keep the words |
| teams | members, guests and signed-out visitors can't open, change, share, publish, search, download, live-edit, reach through API/MCP tokens or AI any page they weren't given; password guessing is limited |
| hosted | hosted mode (stand-in Stripe, S3 and Claude): one customer can't reach another's notes by cookie, page id, file, search, API token, MCP, public page, export, Host header, live editing or AI; free guests can't spend the included AI; a lapsed plan is read-only (sign-in, password reset and connector reads still work) and nothing is deleted after 70 nights; old Stripe events can't undo newer ones; billing state is hidden from strangers; backups hold only their own customer and restore cleanly; a damaged database isn't uploaded |
| screens | desktop and phone screenshots of the main screens (look at them); no sideways scrolling, no page errors |
| scale | 10,000 pages: start, sidebar, search, open, rename, export, memory and phone/desktop load stay under limits |

Settings: `CHROME_PATH` (Chrome for browser checks), `QA_PORT` (first port, default 4300), `QA_PAGES` (scale size),
`QA_CRASH_ROUNDS`, `QA_SHOTS` (where screenshots go), `QA_FULL_DIR` (a small empty filesystem for disk-full;
Linux: `sudo mkdir -p /mnt/qafull && sudo mount -t tmpfs -o size=12m tmpfs /mnt/qafull`).
