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
- `../.github/workflows/desktop.yml`: builds all three platforms on GitHub, by hand only (workflow_dispatch). Installers are uploaded as run artifacts, never released.

## Decisions for Mack

Nothing below has been signed up for or paid for.

1. **macOS signing and notarization: Apple Developer Program, $99/year.** Without it, macOS says the app "can't be opened because Apple cannot check it" and people must right-click, Open (or allow it in System Settings, Privacy & Security). With it: a "Developer ID Application" certificate plus notarization, set as GitHub secrets (`APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD` app-specific password, `APPLE_TEAM_ID`); tauri-action picks them up. The bundled Node needs the JIT entitlements in `src-tauri/Entitlements.plist` once the app is signed with the hardened runtime. Recommended before any public download.
2. **Windows signing: a code-signing certificate.** Unsigned, SmartScreen shows "Windows protected your PC" and people click More info, Run anyway. Options: Azure Trusted Signing (a small monthly fee; Microsoft checks eligibility, so check the current rules first) or an OV certificate from a certificate authority (a few hundred dollars a year, kept on a hardware token or cloud HSM). Prices above are estimates, not quotes. Microsoft says EV certificates no longer skip the SmartScreen warning on their own, so EV isn't worth the extra cost.
3. **Linux:** no signing needed for .deb/.rpm/.AppImage. Publishing to Flathub or a signed apt repository can come later.
4. **Auto-update:** not built. Tauri's updater needs a signing key (free, we generate it) and a place to host update files (GitHub Releases would work, but that makes releases public). Decide when releases go public.
5. **Bundle id** `app.ownyournotes.desktop`: changing it later moves where settings are kept (notes are not affected, they live in the "Own Your Notes" data folder). Change it now if a domain is chosen.
