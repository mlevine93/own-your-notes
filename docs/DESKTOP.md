# Desktop app (macOS, Windows, Linux)

The desktop app is a window around the same Own Your Notes server people self-host. Nothing about notes is
desktop-specific: history, the Markdown copy, snapshots, Notion import and export all work the same way.
Code: `desktop/` (Tauri v2). Decisions still open (signing, updates): `desktop/README.md`.

## Two ways to use it

The first launch asks **Where should your notes live?** You can change it any time from the menu:
**File > Change Where Notes Live…** (macOS: **Own Your Notes > Change Where Notes Live…**).

**On this computer.** The app starts its bundled server (Node 22 + `server.mjs`) on `127.0.0.1` and shows it.
Notes are kept in:

| System  | Data folder |
|---------|-------------|
| macOS   | `~/Library/Application Support/Own Your Notes` |
| Windows | `%APPDATA%\Own Your Notes` |
| Linux   | `~/.local/share/Own Your Notes` |

It is a normal data folder (`notes.db`, `markdown/`, `backups/`, `files/`, `imports/`), so everything in
[SELF-HOSTING.md](SELF-HOSTING.md) about backups applies. **File > Open Data Folder** opens it. The server's log is
`logs/desktop-server.log` in that folder. **Help > Get the Latest Version…** opens the download page; the app
doesn't update itself and never checks on its own.

**Connect to my server.** Type the address of your own server (https). The app checks it answers like an Own
Your Notes server (`/api/health`) before switching, remembers it, and signs in with your server's own password
page. Plain `http://` is only accepted for `localhost` / `127.0.0.1`.

## Quick note widget

A small always-on-top window for jotting something down without opening the full app.

- **Open it:** press **Ctrl+Alt+N** from any app (macOS: **Cmd+Option+N**), or click the Own Your Notes icon in
  the tray (Windows: the notification area by the clock, click **^** if it's hidden; Linux: the panel, where a
  click opens the tray menu). Press the shortcut again, Esc, or close the window to hide it.
- **Type and save:** the first line becomes the title. **Ctrl+Enter** or **Save to Inbox** saves it as a new page
  inside the top-level page called "Inbox" (made for you if there isn't one). Links become clickable.
- **Never lost:** what you type is kept on this computer until it's saved, so closing the window, quitting the
  app or a server that can't be reached doesn't lose it. A failed save says so and keeps the text.
- **Favorites and recent pages** are listed under the box; a click opens the page in the main window.
- The tray menu also has **Open Own Your Notes** and **Quit**. Closing the main window still quits the app.
- If another app already uses Ctrl+Alt+N, the shortcut isn't taken and the tray icon still works.

How it works: the widget is the server's own `/quick` page in a second window (so it works the same in both
modes, and in a browser too). It asks the app to open a page or hide by going to `/quick/open/<id>` and
`/quick/hide`, which the app catches (`desktop/src-tauri/src/quick.rs`). It gets no app commands.

Why not the Windows 11 Widgets board: widgets there must be written as Adaptive Cards (not our app's own page),
and Microsoft's guide has you turn on Developer Mode and install the Windows App SDK to try one, then ship it
through the Microsoft Store ([Build PWA-driven widgets](https://learn.microsoft.com/microsoft-edge/progressive-web-apps/how-to/widgets)).
It also needs the app installed from a public web address, which a notes server on your own computer isn't.
Worth another look once there's a public hosted version.

## What keeps notes safe

- **Never a blank window.** If the server can't start (or stops later), the app shows what happened, the data
  folder path ("Your notes are safe. They are in this folder: …"), the server log, and Try again /
  Open data folder / Change where notes live.
- **Quitting flushes.** On quit the window hides at once, then the app closes the server's stdin
  (`OYN_EXIT_WITH_STDIN=1`). The server runs the same flush as on SIGTERM (live edits, Markdown copy,
  database close) and exits; after 20 seconds the app falls back to SIGTERM, then kill. This works on Windows
  too, which has no SIGTERM. If the app itself crashes, stdin closes and the server still flushes and exits.
- **Same address every launch.** The local port is picked once and reused, so the page's offline copies
  (IndexedDB, the title/cell save queue in localStorage) stay attached to the same origin across restarts.
- **One copy at a time.** A second launch focuses the open window (single-instance plugin). As a backup, the
  app holds a lock on `desktop.lock` in the data folder, so two copies can never run two servers on one folder.

## Security of the local server

A server on `127.0.0.1` with no password can be read by any program on the computer and, through DNS
rebinding, by web pages open in the browser. So each launch creates a random 256-bit `OYN_PASSWORD` and starts
the server with it (and `OYN_HOST=127.0.0.1`). The app signs its own window in with a small script that runs
only on the exact `http://127.0.0.1:<port>` origin, before the web app loads. A rebinding page has a different
origin, gets no cookie and can't guess the password, so it gets 401 like anything else. No server change was
needed for this.

The app's own pages (chooser, errors) are the only ones that can call into the app (Tauri capabilities list
no remote origins). The window only shows the app's pages and the one server in use; any other link opens in
the system browser. Downloads (exports, files) go to the Downloads folder, never over an existing file.

## Build

Needs Node 22 and Rust (stable). Linux also needs `libwebkit2gtk-4.1-dev libayatana-appindicator3-dev
librsvg2-dev libxdo-dev libssl-dev patchelf`.

```
npm ci
npm run desktop:dev     # builds the web app + server, then opens the app from source
npm run desktop:build   # installers for this computer in desktop/src-tauri/target/release/bundle/
```

`desktop/scripts/prepare-sidecar.mjs` stages what the app ships: the Node binary that runs the build (or the
official one from nodejs.org, checksum-verified, when building for another platform; macOS universal joins
the arm64 and x64 builds with `lipo`), the server bundled into one file with esbuild, the web app, and the
only two packages that can't be bundled (jsdom, better-sqlite3 with just the prebuilt addon for the target).

All three platforms: GitHub, Actions tab, **Desktop apps**, Run workflow. It builds a universal macOS .dmg, a
Windows installer (.exe, NSIS) and Linux .deb/.rpm/.AppImage, and attaches them to the run. It publishes a
release only when Publish is ticked (see `desktop/README.md`). The installers are not code-signed.

After building, the workflow installs each installer on a clean Windows and Mac machine and uses it through the
real window (`desktop/scripts/smoke-windows.mjs`, `smoke-mac.sh`). Type a tag to also put the installers on a draft
release, which only people who can edit the repo see. Type an earlier run's number to repeat the tests without rebuilding.

To redo the icons after a logo change: `npm --prefix desktop run icons` (uses Chrome to render the SVG).

## Tested, and what isn't

Tested on Linux (Ubuntu 24.04, x86_64, under Xvfb), with the installed .deb:
first-run chooser; local mode signs in by itself and the server refuses requests without the cookie (401);
writing a page, Ctrl+Q right after typing, and the last line is in the Markdown copy; restart shows the note;
copy, paste and undo in the editor, both with shortcuts and by clicking the Edit menu; View > Reload stays signed in; Open Data Folder; Change Where Notes Live to a separate server
(http on 127.0.0.1), sign in, write, text arrives on that server; https required for other addresses;
external link opens in the system browser and the app stays put; export download lands in ~/Downloads with
"(1)" for a second copy; killing the server shows the error screen and Try again recovers; a broken data
folder shows the start-up error; a second launch focuses the first window (with D-Bus) or, without D-Bus, is
refused by the data-folder lock; window size and position come back after restart; the AppImage starts and opens notes.
Quick note widget (Linux under Xvfb with openbox and a tray, debug build): Ctrl+Alt+N opens it at the
bottom right, signed in; typing and Ctrl+Enter saves into Inbox and the main window's list updates at once;
clicking a recent page opens it in the main window and hides the widget; Esc and closing the window hide it
and the app keeps running; an unsaved note is still there after quitting and restarting the app; the tray
menu's Quick Note opens it; Ctrl+Q and closing the main window quit the app and stop the server with the
widget open. Browser tests: `e2e/quick.spec.ts`.
Unit tests: `test/exit-with-stdin.test.ts` (server side) and `cargo test` in `desktop/src-tauri` (address
checks, auto sign-in script, download names, Windows paths).

Tested on Windows and macOS (Dec 27, 2026, version 0.1.2) by the workflow's `try` jobs, on clean GitHub machines, through the real
window: Windows x64, Windows on Arm (the x64 app), Intel Mac, and Apple Silicon Mac (macOS 15 and 26). Install, first run, write a page, close right after typing,
reopen, install again on top, uninstall. The notes were there after every step. `desktop/scripts/smoke-windows.mjs` and
`smoke-mac.sh` hold the steps. The same run records the warnings an unsigned app gets: SmartScreen's blue box on Windows and
"Not Opened" on a Mac. On Windows on Arm the installer asks people to close the app before updating instead of closing it.

Not tested: clicking through Run anyway or Open Anyway to the end (the tests stop at the warning), the Quick note widget on
Windows and macOS (tray click, Ctrl+Alt+N / Cmd+Option+N, placement above the taskbar), the macOS menu layout, the .rpm (built, not
installed), the Edit menu on macOS/Windows, reveal-in-folder after a download on a
desktop with a file manager, servers behind a sign-in proxy on another domain (the app won't follow a redirect
to another site; it opens it in the browser instead), and HTTP proxies for the server check in remote mode.
