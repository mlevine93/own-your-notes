# Own Your Notes 0.1.0

The notes app that can't lose your notes. Free Notion import.

This is the first public release. Every version of every page is kept forever, a plain Markdown copy of
everything sits in a folder you own, and your Notion workspace, databases included, comes over in one upload.
It's free to self-host under the AGPL-3.0.

## Try it

```bash
git clone https://github.com/mlevine93/own-your-notes.git
cd own-your-notes
# set your password in docker-compose.yml, then:
docker compose up -d --build
```

Then open http://localhost:3000 and choose Import from Notion. The full guide is in [docs/SELF-HOSTING.md](https://github.com/mlevine93/own-your-notes/blob/main/docs/SELF-HOSTING.md).

## What's in it

- Unlimited version history, a live Markdown copy, daily backups, and a trash that never empties itself
- Notion import from an export file or straight from your Notion account. A real 254-page workspace with 16 databases came over with every page and row
- Notion-style editor and keyboard shortcuts, databases with eight views, formulas, rollups, relations, row templates, automations and forms
- Teams: workspaces, teamspaces, page access, guests, comments, mentions, an inbox, live cursors
- AI with your own Claude key, a REST API, and a connector for Claude and ChatGPT
- Installable phone app, desktop app with a Quick note window, one-container Docker setup

Everything is listed in [CHANGELOG.md](https://github.com/mlevine93/own-your-notes/blob/main/CHANGELOG.md).

## Honest limits

- Early software. Keep your Notion account until you're sure.
- Notion's export files don't include formulas, rollups or relations, so an export import brings those in as plain values. Notion's picture icons don't come over (emoji icons do).
- Tested only against local stand-ins, not the real services: Notion API import, Google sign-in, AI with a real Claude key, and the connector inside claude.ai and chatgpt.com.
- No desktop installers come with this release: they aren't signed yet. You can build the desktop app yourself with `npm run desktop:build`. No native phone apps.
- No SAML or SCIM.

Found a bug? [Open an issue](https://github.com/mlevine93/own-your-notes/issues/new/choose). Security problems: see [SECURITY.md](https://github.com/mlevine93/own-your-notes/blob/main/SECURITY.md).
