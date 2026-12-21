# Own Your Notes 0.1.1

Five fixes for things a first-time visitor runs into. Nothing to do when you update: pull and restart, or rebuild the container.

## Fixed

- **New rows keep what you type.** After New row, the cursor goes into the row's name in table, board, list and gallery views. Before, typing "Buy milk" and pressing Enter made empty rows.
- **A first import has a next step.** In an empty workspace, the import result now shows an "Open imported pages" button, on screen.
- **No more dead links in imported pages.** Links to files that Notion left out of its export stay as plain words instead of opening a "no access" page. They're still listed under things to check.
- **The command-line import keeps the original .zip**, as the docs say.
- **Pictures work offline from the first visit.** Pictures on pages copied during your first visit are now saved for offline reading.

## Tests

480 unit tests and 150 browser tests in Chrome. Not yet tried on real phones, Safari or Firefox.

No desktop installers come with this release: they aren't signed yet. You can build the desktop app yourself with `npm run desktop:build`.

Everything else is in [CHANGELOG.md](https://github.com/mlevine93/own-your-notes/blob/main/CHANGELOG.md) and the [0.1.0 release](https://github.com/mlevine93/own-your-notes/releases/tag/v0.1.0).
