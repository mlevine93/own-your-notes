# Own Your Notes desktop app

Tauri v2 app for macOS, Windows and Linux. How it works and how to build it: [docs/DESKTOP.md](../docs/DESKTOP.md).

```
npm run desktop:dev     # from the repo root: build the web app + server, open the app
npm run desktop:build   # installers for this computer, in desktop/src-tauri/target/release/bundle/
```

## Layout

- `src-tauri/src/lib.rs`: everything native. Starts/stops the bundled server, mode chooser commands, menu, link and download handling.
- `ui/`: the app's own pages (first-run chooser, "Opening your notes…", error screen). Plain HTML/JS, no build step.
- `scripts/prepare-sidecar.mjs`: stages the Node runtime (`src-tauri/binaries/`) and the bundled server (`src-tauri/server/`). Both are git-ignored and rebuilt on every build.
- `scripts/make-icons.mjs`: makes every icon size from `src/web/public/favicon.svg`. The output in `src-tauri/icons/` is committed.
- `../.github/workflows/desktop.yml`: builds all three platforms on GitHub, by hand only (workflow_dispatch). Installers are uploaded as run artifacts and, if asked, to a draft release. It publishes only when Mack ticks Publish.

- `scripts/smoke-windows.mjs`, `scripts/smoke-mac.sh`: install the finished installer on a clean GitHub machine and use it (first run, write, quit, reopen, update, uninstall).

## Signing: what it costs and what people see (checked December 23, 2026)

Nothing below has been signed up for or paid for.

| | Not signed (now) | Signed |
|---|---|---|
| Mac | "Apple could not verify..." People click Done, then System Settings, Privacy & Security, Open Anyway ([Apple](https://support.apple.com/en-us/102445)) | Apple Developer Program, [$99 a year](https://developer.apple.com/support/enrollment/). With notarization, one normal "downloaded from the internet, open?" question |
| Windows, direct download | "Windows protected your PC", More info, Run anyway, again for every new version. Smart App Control, where it's on, blocks the app with no way past ([Microsoft](https://learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation)) | Azure Artifact Signing, [about $9.99 a month](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options), open to individuals in the USA and Canada. The same warning at first, now with a name on it, until enough people have installed it. OV and EV certificates cost more and do no better |
| Windows, Microsoft Store | n/a | [Free to register](https://learn.microsoft.com/en-us/windows/apps/publish/faq/get-started-with-the-microsoft-store), Microsoft signs it, no warning. Needs an MSIX package, which we don't build yet |

Free signing for open source (SignPath Foundation) isn't open to us: its [terms](https://signpath.org/terms) rule out projects that also sell a commercial license.

- **Mac setup, once there's an account:** a "Developer ID Application" certificate as GitHub secrets (`APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD` app-specific password, `APPLE_TEAM_ID`), passed to tauri-action in the workflow. The SQLite addon in `server/node_modules/better-sqlite3/prebuilds` must be signed with the same certificate before bundling, or Apple's notarization will refuse the app. Until then the app is signed "ad hoc" (`signingIdentity: "-"`), which only stops macOS from calling it damaged.
- **Microsoft Store warning:** Windows keeps a Store app's `%APPDATA%` files in a private place and deletes them on uninstall. Notes would go with them, so a Store version must keep notes somewhere else first.
- **Auto-update:** not built. Help, Get the Latest Version opens the download page. Tauri's updater needs a signing key (free, we generate it) and an update file next to each release.
- **Bundle id** `app.ownyournotes.desktop`: changing it later moves where settings are kept (notes are not affected, they live in the "Own Your Notes" data folder).

## Putting out a version

1. Set the version in `package.json`, `desktop/package.json`, `desktop/src-tauri/Cargo.toml`, `tauri.conf.json` and the lock files.
2. Actions tab, **Desktop apps**, Run workflow on `main`, with the tag (like `v0.1.2`). It builds, tries every installer, and puts them on a draft release only we can see.
3. When every test passed, Mack runs it again with the same tag, that run's number and Publish ticked. It releases those exact installers with `docs/release-notes-<tag>.md` as the text. The website's buttons point at `releases/latest/download/...`, so they pick it up by themselves.
