#!/bin/bash
# Installs the Mac app on a clean machine and uses it like a person would, through the real window:
# open the .dmg, drag to Applications, first run, write a page, quit, reopen, update, delete. Notes must survive.
# Made for the "Desktop apps" workflow, so don't run it on your own Mac.
# Usage: smoke-mac.sh <installer-dir> <shots-dir>
[ -n "$CI" ] || { echo "Run this from the Desktop apps workflow."; exit 1; }
FROM="$1"; SHOTS="$2"; mkdir -p "$SHOTS"
DMG=$(find "$FROM" -name '*.dmg' | head -1)
APP="/Applications/Own Your Notes.app"
DATA="$HOME/Library/Application Support/Own Your Notes"
P="Own Your Notes"
FAILS=0
ok() { if [ "$1" = 0 ]; then echo "ok   $2"; else echo "FAIL $2"; FAILS=$((FAILS+1)); fi; }
shot() { screencapture -x "$SHOTS/$1" || echo "no screenshot $1"; }
until_ok() { local what="$1" n="$2"; shift 2; for ((i=0;i<n;i++)); do if "$@" >/dev/null 2>&1; then ok 0 "$what (${i}s)"; return 0; fi; sleep 1; done; ok 1 "$what"; return 1; }
running() { pgrep -f "$APP/Contents/MacOS" >/dev/null; }
gone() { ! running; }
port() { python3 -c "import json;print(json.load(open('$HOME/Library/Application Support/app.ownyournotes.desktop/desktop-settings.json'))['port'])"; }
health() { curl -sf "http://127.0.0.1:$(port)/api/health"; }
# Click a button by its name through the accessibility tree, as VoiceOver would.
press() { osascript -e "tell application \"System Events\" to tell (first process whose bundle identifier is \"app.ownyournotes.desktop\")
  set frontmost to true
  repeat with e in (entire contents of window 1)
    try
      if role of e is \"AXButton\" and ((name of e is \"$1\") or (description of e is \"$1\") or (title of e is \"$1\")) then
        click e
        return \"clicked\"
      end if
    end try
  end repeat
  error \"no button $1\"
end tell"; }
keys() { osascript -e "tell application \"System Events\" to keystroke \"$1\""; }
enter() { osascript -e 'tell application "System Events" to key code 36'; }
quit_app() { osascript -e 'tell application "System Events" to keystroke "q" using command down'; }
install_app() { hdiutil attach "$DMG" -nobrowse -quiet -mountpoint /tmp/oyn && rm -rf "$APP" && cp -R "/tmp/oyn/Own Your Notes.app" /Applications/; local r=$?; hdiutil detach /tmp/oyn -quiet; return $r; }

echo "$(basename "$DMG"), $(du -h "$DMG" | cut -f1), $(uname -m), macOS $(sw_vers -productVersion), $(spctl --status 2>&1)"
install_app; ok $? "opens the .dmg and copies to Applications"
lipo -archs "$APP/Contents/MacOS/own-your-notes-node"
codesign --verify --deep --strict "$APP"; ok $? "signature is whole (a broken one shows as 'damaged' and can't be opened at all)"
codesign -dvv "$APP" 2>&1 | grep -E 'Identifier|Signature|Authority|TeamIdentifier|flags'
echo "Gatekeeper says: $(spctl --assess --type execute -vv "$APP" 2>&1 | tr '\n' ' ')"

open "$APP"
until_ok "app starts" 60 running
sleep 8; shot 2-first-run.png
[ -n "$(osascript -e 'tell application "System Events" to get name of window 1 of (first process whose bundle identifier is "app.ownyournotes.desktop")' 2>&1 | tee /dev/stderr)" ]
press "Keep notes on this computer"; ok $? "picks Keep notes on this computer"
until_ok "notes server answers" 60 health
sleep 6; shot 3-home.png
press "Write a page"; ok $? "clicks Write a page"
sleep 4; keys "Trip to Maine"; enter; sleep 1; keys "Book the cabin by Friday"; sleep 4; shot 4-first-note.png
enter; keys "Last line before closing"
quit_app
until_ok "app and its server are gone after Cmd+Q" 40 gone
grep -q "Book the cabin by Friday" "$DATA/markdown/Trip to Maine.md" && grep -q "Last line before closing" "$DATA/markdown/Trip to Maine.md"
ok $? "the note is a plain file on disk, last line included"
ls "$DATA" "$DATA/markdown"

# Updating: drag the new copy over the old one.
install_app; ok $? "installs again on top"
open "$APP"; until_ok "starts again and goes straight to the notes" 60 health
sleep 6; shot 5-reopened.png
sleep 1; quit_app; until_ok "closes again" 40 gone
rm -rf "$APP"
[ -f "$DATA/notes.db" ] && grep -q "Last line" "$DATA/markdown/Trip to Maine.md"; ok $? "deleting the app leaves the notes alone"

# What someone who downloaded it sees: browsers mark downloads as quarantined, so macOS asks first.
# Last, because the open warning keeps the app from starting until someone answers it.
install_app; xattr -r -w com.apple.quarantine "0083;$(printf %x "$(date +%s)");Safari;$(uuidgen)" "$APP"
open "$APP" & sleep 12; shot 6-downloaded-first-open.png
osascript -e 'tell application "System Events" to get {name, value of every static text of every window} of (every process whose name is "CoreServicesUIAgent")'
health >/dev/null 2>&1 && echo "It opened without a warning" || echo "macOS stopped it and asked"
[ -s "$DATA/logs/desktop-server.log" ] && tail -20 "$DATA/logs/desktop-server.log"
exit $FAILS
