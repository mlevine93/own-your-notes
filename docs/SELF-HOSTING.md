# Self-hosting Own Your Notes

One container, one folder. About five minutes if Docker is already installed.

## What you need
- A computer or server with Docker and Docker Compose (Docker Desktop on Mac/Windows includes both).
- About 600 MB of disk for the app image, plus room for your notes.
- Linux x64 or arm64, macOS, or Windows with Docker.

## 1. Get the code

```bash
git clone https://github.com/mlevine93/own-your-notes.git
cd own-your-notes
```

## 2. Pick a password

Open `docker-compose.yml` and replace `change-me` with a long password of your own. The app refuses to start
while the password is still `change-me`, and it refuses to start on a network address with no password at all,
so a fresh install can't be left open by accident.

## 3. Start it

```bash
docker compose up -d --build
```

Open http://localhost:3000 (or `http://<your-server>:3000`) and sign in with your password.

Check it's healthy:

```bash
docker compose ps          # STATUS should say (healthy) after about 30 seconds
docker compose logs notes  # shows why, if it isn't
```

## 4. Bring your Notion workspace over
In Notion: Settings → Export → "Markdown & CSV" (or HTML), include subpages. Then in Own Your Notes click
"Import from Notion" in the sidebar and upload the .zip. Your original .zip is kept in `data/imports/`.

Very large exports can be imported from the command line instead:

```bash
docker compose cp ~/Downloads/Export-xxxx.zip notes:/tmp/export.zip
docker compose exec notes node dist/server.js import /tmp/export.zip
```

## Where your notes are
Everything lives in `./data` next to `docker-compose.yml`:

| Path | What it is |
|---|---|
| `notes.db` | Every page and every saved version |
| `markdown/` | Every page as a `.md` file and every database as `.csv`, updated seconds after each change. Readable with no app at all |
| `backups/` | A full copy of the database once a day: one per day for the last 14 days, plus the 10 newest |
| `files/` | Images and attachments |
| `imports/` | The original Notion .zip files |
| `ai.json` | The server's Claude API key and AI settings (readable by the server's user only) |
| `ai-keys.secret` | Unlocks the Claude keys people saved for themselves. They're stored encrypted in `notes.db`; without this file they can't be read, so a copy of the database alone never exposes them. Keep it with your backups, or people re-enter their keys after a restore |

To back up, copy the `data` folder anywhere (another disk, Dropbox, Backblaze, a USB stick). For a copy that is
guaranteed consistent while the app is running, use the newest file in `data/backups/`, or "Backups and export"
in the app to make one on demand.

## Restoring

From a backup snapshot or from the `notes.db` inside a "Download everything" export:

1. Stop the app (`docker compose stop`).
2. Copy the backup over `data/notes.db`, and delete `data/notes.db-wal` and `data/notes.db-shm` if they are there.
   From an export, also copy its `files/` folder into `data/files/`.
3. Start the app. The Markdown copy in `data/markdown/` is rewritten to match within a minute.

The app checks the database every time it starts. If `notes.db` is damaged, or missing while backups or Markdown
copies are in the folder, it stops with a message naming the newest backup instead of opening it, so nothing is
written over. To really start with no notes in such a folder, set `OYN_START_EMPTY=1` once.

## Updating

```bash
cp -r data data-before-update   # cheap insurance
git pull
docker compose up -d --build
```

Database changes between versions run automatically on start. Before one runs, a copy of the database as it was
is saved in `data/backups/` (named `...-before-update.db`). A database from a newer version is refused, not opened.

## Reaching it from the internet (HTTPS)
Don't expose port 3000 directly. Put a reverse proxy with HTTPS in front. With [Caddy](https://caddyserver.com),
which gets certificates automatically, the whole config is:

```
notes.example.com {
    reverse_proxy localhost:3000
}
```

Live editing uses a WebSocket on `/collab`; Caddy passes it through without extra settings. With nginx you need
the usual `proxy_set_header Upgrade $http_upgrade;` and `proxy_set_header Connection "upgrade";` lines.

> Not yet tested by us: the Caddy and nginx setups above. Everything else on this page was run end to end
> (see "How this guide was tested").

## A published page on its own domain
Publish a page, then type a domain like `notes.example.com` under "Your own domain" in the Publish panel.
Only the person who runs the server can do this (with accounts on: the server admin). That domain then shows the
published page at `/` and the pages inside it at `/<page id>`. Nothing else answers there: no app, no sign-in, no API.

1. At your domain company, point the domain at your server: a `CNAME` to your server's name, or an `A` record to its IP.
   (A bare domain like `example.com` can't have a CNAME; use an A record or your DNS company's ALIAS/flattening.)
2. Give it HTTPS. With Caddy, let it get a certificate for any domain the app says is connected:

```
{
    on_demand_tls {
        ask http://localhost:3000/api/domains/allowed
    }
}

notes.example.com {
    reverse_proxy localhost:3000
}

https:// {
    tls {
        on_demand
    }
    reverse_proxy localhost:3000
}
```

Caddy asks `/api/domains/allowed?domain=...` before each new certificate; the app says yes only for your own
address and domains connected to a published page, so strangers can't make your server request certificates.
Unpublishing the page or disconnecting the domain takes it down at once.

> Tested: the app side (pages, links, files, what's refused, the `ask` answer) in unit and browser tests.
> Not yet tested by us: the Caddy config above against a real domain and real certificates.

## Connect Claude or ChatGPT

Once the app has a public https address, set `OYN_PUBLIC_URL` to it and open **Connect apps** in the sidebar. It shows your connector address and the steps for Claude, ChatGPT and Claude Code. Details in [API.md](API.md).

## On your phone (install as an app)
Open your Notes address in the phone's browser and sign in.

- **Android (Chrome, Edge, Samsung Internet):** open the sidebar and tap **Install app** (or the browser menu's
  *Install app* / *Add to Home screen*). Notes then opens full screen from the home screen and shows up in the
  **Share** sheet of other apps: share a link, some text or a photo to "Own Your Notes" and it becomes a new page
  in your "Inbox" page (made for you the first time) or at the top level, your choice.
- **iPhone and iPad (Safari):** tap **Install app** in the sidebar for the steps: Share, then *Add to Home Screen*.
  iOS does not let web apps appear in the Share sheet, so "Share to Notes" is Android only. On iPhone, copy and
  paste instead.

**Offline:** once installed (or after one visit), the app opens with no connection. Every page is copied to the device in the
background, so all of them can be read offline. Pages opened on that device can also be edited offline; edits sync
when the connection is back. Pages never opened there are read-only until you're online again; search needs a
connection.

**This needs HTTPS.** Browsers only run the offline part (the service worker) on `https://` addresses, or on
`http://localhost` on the same computer. Over plain `http://` on a network address the app still works, but it
won't open offline and Android won't offer to install it or list it in the Share sheet. The Caddy setup above
gives you HTTPS. Offline copies are kept in the browser on that device; anyone holding the unlocked phone can read
them, same as any other app.

New versions: after you update the server, open apps show **A new version of Notes is ready** with a **Reload**
button. Nothing reloads by itself, so an edit in progress is never cut off.

> Tested in desktop Chrome with a phone-sized window and touch (Playwright, `e2e/pwa.spec.ts`): install prompt,
> offline start, offline reading, share target, update prompt. Not yet tried on a real Android phone or iPhone.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `OYN_PASSWORD` | none | Sign-in password while there's one user. Required unless the app only listens on this computer. Once you turn on accounts (People in the sidebar), everyone signs in with their own email and password and this is no longer used |
| `PORT` | 3000 | Port inside the container |
| `OYN_DATA_DIR` | `/data` | Where everything is stored |
| `OYN_HOST` | `0.0.0.0` in Docker | Address to listen on |
| `OYN_PUBLIC_URL` | none | Your public https address, e.g. `https://notes.example.com`. Needed to connect Claude or ChatGPT (see [API.md](API.md)) |
| `OYN_SMTP_URL` | none | Optional. An SMTP server for email: "forgot password" links, invites that name an email address, and inbox notices (mentions, replies, edits to followed pages; each person can turn notices off), e.g. `smtps://user:password@smtp.example.com:465`. Also needs `OYN_PUBLIC_URL`. Without email set up, the server admin makes reset links in People and invite links are copied by hand |
| `OYN_RESEND_API_KEY` | none | Optional. Send the same emails through [Resend](https://resend.com) instead of SMTP (used if both are set). `OYN_MAIL_FROM` must be on a domain you verified in Resend |
| `OYN_MAIL_ADDRESS` | none | Optional. A postal address printed at the bottom of every email. US law (CAN-SPAM) asks for one in commercial email; set it if you run this for customers |
| `OYN_MAP_TILES` | OpenStreetMap | The background map in database Map views. The default is OpenStreetMap's free tile server, which asks heavy users to run their own or use a paid one ([tile policy](https://operations.osmfoundation.org/policies/tiles/)). Set another tile server as an https address with `{z}`, `{x}` and `{y}` (plus `OYN_MAP_ATTRIBUTION`, the credit it requires), or `off` for pins with no background map. Opening a Map view loads tiles from that server; nothing else does, and addresses are never sent anywhere |
| `OYN_MAP_ATTRIBUTION` | `© OpenStreetMap contributors` | The credit shown on the map. Required with your own `OYN_MAP_TILES` |
| `OYN_MAIL_FROM` | `Own Your Notes <notes@localhost>` | The From address on those emails. Every email ends with a short footer: which server sent it, why the person got it, and for notices a one-click "stop these emails" link (also offered to mail apps through the `List-Unsubscribe` header) |
| `OYN_OIDC_ISSUER` | none | Optional sign-in with Google or another OpenID Connect provider. Google is `https://accounts.google.com`. Also needs `OYN_PUBLIC_URL` and accounts turned on |
| `OYN_OIDC_CLIENT_ID` / `OYN_OIDC_CLIENT_SECRET` | none | The client you made on the provider's side (see below) |
| `OYN_OIDC_NAME` | `Google` for Google, else `single sign-on` | The button says "Continue with ..." |
| `OYN_OIDC_DOMAINS` | none | Comma-separated email domains, e.g. `acme.com`. People with a verified email there can join your first workspace as members without an invite. Leave empty to require an invite |
| `OYN_ANTHROPIC_API_KEY` | none | The server's Claude API key for AI, instead of saving it in AI settings |
| `OYN_AI_MODEL` | `claude-opus-5-5` | Optional. The server key's model until the admin picks another in AI settings |
| `OYN_AI_MONTHLY_LIMIT_USD` | none | Optional. Most each person's AI use on the server's key may cost per calendar month (UTC), in US dollars at Anthropic's list prices, e.g. `2`. Set here, nobody can change it in the app. Without it, the admin can set one in AI settings. Requests on a person's own key aren't limited |
| `OYN_AI_MANAGED` | off | Hosted plans: `1` means AI is included. The key and model come only from `OYN_ANTHROPIC_API_KEY` and `OYN_AI_MODEL`, personal keys are off, and AI settings shows how much of the month's allowance is used |
| `OYN_SECRET_KEY` | none | Optional. Any long random text; used instead of `data/ai-keys.secret` to encrypt people's own Claude keys. Changing it makes saved personal keys unreadable (people paste them again) |
| `OYN_ALLOW_NO_PASSWORD` | off | Set to `1` only if something in front of the app already handles sign-in |
| `OYN_START_EMPTY` | off | Set to `1` to start with no notes in a data folder that has backups but no `notes.db` (see Restoring) |

## Sign in with Google (or another provider)

Optional and free. Everyone can still use an email and password.

1. Turn on accounts first (People in the sidebar).
2. In your provider, make an OAuth client of type "Web application". For Google that's in Google Cloud Console under credentials. Add this as the allowed redirect address: `<your OYN_PUBLIC_URL>/api/oidc/callback`.
3. Set `OYN_OIDC_ISSUER`, `OYN_OIDC_CLIENT_ID` and `OYN_OIDC_CLIENT_SECRET`, and restart.

Who gets in: someone who already has an account here (matched by the email the provider has verified), someone using an invite link (the invite page shows a "Join with ..." button), or someone from a domain in `OYN_OIDC_DOMAINS`. Anyone else is told to ask for an invite. Tested against a stand-in provider on the test machine, not against Google itself.

## Without Docker
Needs Node.js 22 or newer.

```bash
npm ci
npm run build
OYN_PASSWORD='something long' npm start
```

With no password it listens only on 127.0.0.1, which is fine for a laptop.

## How this guide was tested (2026-12-16)
- `docker build` of this repo's Dockerfile, then the container run with a data folder mounted.
- `docker compose up -d` with this repo's compose file (password changed): container reached `(healthy)`.
- A browser script (`scripts/docker-check.mjs`): API locked without sign-in (401), sign in, write a page,
  restart the container, page still there; Markdown copy appeared in `data/markdown/`; a backup appeared in
  `data/backups/`; full export downloads.
- Both real Notion test exports imported inside the container (8 pages + 270-row database; 4 pages + 5 files).
- Starting with no password on a network address, or with `change-me`, stops with a clear message.

Known: the image is about 550 MB, and the app runs as root inside the container.
