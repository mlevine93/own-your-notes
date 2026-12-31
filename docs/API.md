# Own Your Notes API and AI connector

Your notes can be read and changed by other apps in two ways:

- **The MCP connector** at `https://<your server>/mcp`, for Claude, ChatGPT and other AI apps.
- **The REST API** at `https://<your server>/api/v1`, for scripts and your own apps.

Both follow the same safety rules as the app itself:

- Every change is saved as a version. You can see and undo it in the page's History.
- Deleting only moves a page to Trash. Nothing an app does can delete a page for good.
- A change made against an old version of a page is kept in History as a conflict, never written over newer words.
- Words being typed live in the app are saved first, so an app never works from a stale copy.

## Before you start: a public https address

Claude and ChatGPT reach your server from the internet. That needs:

1. Your server behind HTTPS with a public address (see [SELF-HOSTING.md](SELF-HOSTING.md) for Caddy or nginx).
2. `OYN_PUBLIC_URL` set to that address, for example `OYN_PUBLIC_URL=https://notes.example.com`.
3. A password (`OYN_PASSWORD`), which the server already requires on a network address.

Without `OYN_PUBLIC_URL` the server guesses its address from each request (`X-Forwarded-Proto` / `X-Forwarded-Host` / `Host`). Set it anyway: sign-in checks that the address an app uses matches exactly.

Claude Code and Claude Desktop on the same computer can use `http://127.0.0.1:3000/mcp` with no public address.

## Connect Claude

1. In Claude open **Settings > Connectors > Add custom connector**.
2. Paste `https://<your server>/mcp`.
3. Claude opens a page on your server. Type your password, choose whether Claude may make changes, and press **Allow**.

Claude Code: `claude mcp add --transport http own-your-notes https://<your server>/mcp`, then run `/mcp` to sign in.

With a token instead of sign-in (Claude Code, Claude Desktop, other MCP apps):
`claude mcp add --transport http own-your-notes https://<your server>/mcp --header "Authorization: Bearer oyn_..."`

## Connect ChatGPT

1. In ChatGPT open **Settings > Apps & Connectors > Advanced settings** and turn on **Developer mode**.
2. Choose **Create**, paste `https://<your server>/mcp` and pick OAuth.
3. Sign in on your server and press **Allow**. ChatGPT asks you before each change it makes.

The exact menu names in Claude and ChatGPT change from time to time. Both read the sign-in details from your server, so no client id or secret is needed.

## Who can get in

| Kind | Where it comes from | Lasts | Stop it |
| --- | --- | --- | --- |
| OAuth sign-in (Claude, ChatGPT) | the Allow page on your server | 1-hour access token, renewed for up to 90 days of use | Connect apps > Connected apps > Sign out |
| Personal token (`oyn_...`) | Connect apps > API tokens | never, 30 or 90 days | Connect apps > API tokens > Revoke |

- Each has **Read only** or **Read and write** access.
- Only a SHA-256 hash of each token is stored. A personal token is shown once.
- Tokens go in the `Authorization: Bearer` header. They are never accepted in the URL.
- The app's password cookie does not open the API, and API tokens do not open the app.
- With accounts on, each token and app sign-in belongs to the person who made it. It sees only the pages that person can open and changes only what they can change. A turned-off person's tokens stop working. New top-level pages from the API are private to that person; moving a page to the top level is done in the app.

### OAuth details (for developers)

| | |
| --- | --- |
| Protected resource metadata (RFC 9728) | `/.well-known/oauth-protected-resource/mcp` |
| Authorization server metadata (RFC 8414) | `/.well-known/oauth-authorization-server` |
| Dynamic client registration (RFC 7591) | `POST /oauth/register` |
| Client ID metadata documents | supported (`client_id` is an https URL) |
| Authorize / token / revoke | `/oauth/authorize`, `/oauth/token`, `/oauth/revoke` |
| PKCE | required, S256 only |
| Scopes | `read`, `write` (`offline_access` accepted) |
| Refresh tokens | rotated on every use; reusing an old one signs the app out |
| Redirects | exact match; loopback (`127.0.0.1`, `localhost`, `[::1]`) on any port |

A request with no valid token gets `401` with `WWW-Authenticate: Bearer resource_metadata="<server>/.well-known/oauth-protected-resource/mcp"`.

## MCP tools

Endpoint: `POST /mcp` (Streamable HTTP, stateless, JSON responses). Page bodies are Markdown.
A link written as `[Title](/p/<page id>)` becomes a live page link that follows renames.

| Tool | Changes notes | What it does |
| --- | --- | --- |
| `search` | no | Search titles and text. Returns `{ results: [{ id, title, url, snippet, kind }] }`. |
| `fetch` | no | Read a page, row or database by id: Markdown, path, pages inside, row values; databases also list columns and the first 25 rows. Returns `{ id, title, text, url, metadata }`. |
| `list_pages` | no | Pages inside a page, or the top level. |
| `query_database` | no | Rows with `filter`, `where`, `search`, `sort`, `limit`, `offset`, and counts and totals with `calculate` and `group_by`, plus the columns. See [Questions about a database](#questions-about-a-database). |
| `create_page` | yes | New page from Markdown, optionally inside `parent_id`. |
| `update_page` | yes | Change title, icon or body. `mode: "append"` (default) or `"replace"`. Optional `version` guards against overwriting newer words. |
| `move_page` | yes | Move inside another page or to the top level. |
| `trash_page` | yes | Move to Trash (reversible). |
| `restore_page` | yes | Bring back from Trash. |
| `create_database` | yes | New database with typed columns. |
| `create_database_row` | yes | Add a row; values by column name. |
| `update_database_row` | yes | Change some values of a row. |

Read tools carry `readOnlyHint: true`. ChatGPT asks before running the others. With a read-only sign-in, changing tools answer with an error that says so.

## REST API

Base: `https://<your server>/api/v1`. Send `Authorization: Bearer <token>` and JSON bodies. Errors look like
`{ "error": "bad_request", "message": "Points: give a number" }` with status 400, 401, 403 (`insufficient_scope`), 404 or 409.

```sh
TOKEN=oyn_...
curl -H "Authorization: Bearer $TOKEN" https://notes.example.com/api/v1/search?q=launch
```

### Pages

| Method and path | Body or query | Returns |
| --- | --- | --- |
| `GET /me` | | token name, scopes, server |
| `GET /search?q=&limit=` | | `{ results }` |
| `GET /pages?parent_id=&limit=&offset=` | top level when `parent_id` is left out | `{ pages, total, next_offset }` |
| `POST /pages` | `{ title, markdown or blocks, parent_id?, icon? }` | the page, 201 |
| `GET /pages/:id` | `?format=blocks` adds the block JSON | page with `markdown`, `path`, `version`, `children`; rows add `database_id` and `values`; databases add `columns`, `row_count`, `rows` |
| `PATCH /pages/:id` | any of `{ title, icon, markdown or blocks, mode: "replace" \| "append", version, values }` | the page, or 409 `{ conflict: true, current_version }` |
| `DELETE /pages/:id` | | moves to Trash |
| `POST /pages/:id/restore` | | brings it back |
| `POST /pages/:id/move` | `{ parent_id, before? }` | the page |
| `GET /pages/:id/history` | | `{ versions: [{ version_id, title, kind, saved_at, current }] }` |
| `GET /pages/:id/blocks` | | `{ id, version, blocks }` (BlockNote JSON) |
| `POST /pages/:id/blocks` | `{ markdown or blocks }` | appends; the page |

`PATCH` with `markdown` or `blocks` replaces the body unless `mode` is `"append"`. The old body stays in History. Leave out `version` for last-write-wins.

### Databases and rows

A row is a page inside a database; read and change it with the page endpoints (`values` in `PATCH /pages/:id`).

| Method and path | Body or query | Returns |
| --- | --- | --- |
| `POST /databases` | `{ title, parent_id?, columns: [{ name, type, options?, related_database_id? }] }` | the database, 201 |
| `GET /databases/:id` | | `{ columns, row_count, ... }` |
| `GET /databases/:id/rows?q=&limit=&offset=` | | `{ rows: [{ id, url, values }], total, next_offset }` |
| `POST /databases/:id/query` | `{ filter?, where?, match?, search?, sort?: { column, direction }, calculate?, group_by?, date_part?, limit?, offset? }` | same as rows, plus `totals` and `groups` when asked for |
| `POST /databases/:id/rows` | `{ values, markdown? }` | the row, 201 |

#### Questions about a database

`filter` is the short form: `{ "Status": "Done" }`. `where` does the rest, and both work on formula and rollup columns:

```json
{
  "where": [{ "column": "Units", "op": "gt", "value": 200 }, { "column": "Close date", "op": "within", "value": "this_month" }],
  "calculate": [{ "column": "Units", "fn": "sum" }],
  "group_by": "Status",
  "limit": 0
}
```

- `total`, `totals` and `groups` cover every matching row, not only the rows returned. `limit: 0` returns only the numbers.
- `match` is `"all"` (default) or `"any"`. `date_part` (`year`, `month`, `day`) sets how a date column is grouped.
- A column, `op`, option or `fn` that doesn't fit gives an error that lists the ones that do.

Every database has a title column (called Name unless you name a column of type `title`).
Column types: `text`, `number`, `checkbox`, `date`, `select`, `multi_select`, `url`, `relation`, `verification`, `place`.

Values are keyed by column name (any case) or column id:

| Type | Give | Example |
| --- | --- | --- |
| title, text, url | text | `"Write intro"` |
| number | number (or numeric text) | `3` |
| checkbox | `true` / `false` | `true` |
| date | `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM` | `"2026-12-20"` |
| select | one option; a new option is added to the column | `"Done"` |
| multi_select | list of options | `["writing", "q1"]` |
| relation | list of row ids, or exact titles of rows in the linked database | `["Ann"]` |
| verification | `true` (verified by you, no end), `{ "until": "YYYY-MM-DD" }`, or `false` to clear | `{ "until": "2026-12-31" }` |
| place | an address, or `{ address, lat, lon }` | `"1 Ferry Building, San Francisco"` |

`null` clears a value. Rows come back with relation values as `[{ id, title }]`, verification as text ("Verified by Ann until 2026-12-31") and place as `{ address, lat?, lon? }`.

Filters: text columns match if they contain the value; select, date and numbers match exactly (select ignores case); multi-select matches if it has every given option; relation matches a linked row's id or title; `null` matches empty.

## Not built yet

- Comments, files and images over the API (upload in the app for now).
- Changing database columns and views over the API (do it in the app).
- Rate limits per token. Use a reverse proxy if you need them.
- Submitting the connector to the Claude or ChatGPT directories (needs Mack's approval and a hosted server).
