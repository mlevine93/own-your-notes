---
name: verify
description: Boot Own Your Notes and check it works. Run before every commit and push.
---

# Verify Own Your Notes

1. `npm ci` (first time only)
2. `npm run typecheck` — must print nothing.
3. `npm test` — unit + import tests (vitest). All must pass. Uses two real Notion exports in test/fixtures.
4. `npm run build`
5. `npx playwright test` — boots the built server on port 3917 with a throwaway data folder (.data-e2e) and drives Chrome through:
   write + reload, offline edit recovery, two-device conflict, history restore, Notion import + database edit,
   search, trash/restore, backups + full export, phone layout.
   Set `CHROME_PATH` if Chrome is not at /usr/bin/google-chrome. Set `SHOTS_DIR=/some/dir` to save screenshots.
6. Website, Checkup or /try/ changes: `node scripts/build-site.mjs`, then `node scripts/site-check.mjs` and `node scripts/checkup-check.mjs`
   (Notion Checkup: count, share card, import into /try/, on desktop and phone).
7. Never edit a test to make your own change pass. If a test is wrong, say why in the commit message.
