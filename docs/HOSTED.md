# Running the hosted service

This is for running Own Your Notes as a paid service for many customers. To run it for yourself
or your team, see [SELF-HOSTING.md](SELF-HOSTING.md) instead.

## How it works

- One program serves everyone. Each customer gets an address (`acme.notes.example.com`) and their
  own folder, `OYN_HOSTED_DIR/tenants/acme/`, laid out exactly like a self-hosted data folder
  (notes.db, Markdown mirror, files, original imports). A customer can be moved to self-hosting by
  copying their folder.
- A customer's notes are opened on their first request and closed after 10 minutes with no
  requests and nobody editing live. Memory grows with the people using it now, not with everyone
  who signed up.
- `OYN_HOSTED_DIR/control.db` holds only addresses, emails and billing state. No notes.
- Accounts are on from sign-up. A customer folder without an account is never served.

## Billing (Stripe)

- Sign-up makes the customer's folder and account, then sends them to Stripe Checkout
  (subscription, free trial, card collected up front). Their notes open when Stripe's webhook says
  the trial or plan started.
- Plan states: trialing, active and past_due can use everything (Stripe retries failed cards for a
  while). Canceled, unpaid or paused can sign in, reset a forgotten password, read and export, and
  their Claude/ChatGPT connector can still read, but nothing can be changed. Nothing is ever
  deleted because of billing.
- `/_hosted/status` shows the plan state only to the account owner; strangers get `{"signedIn":false}`.
- `https://<customer>.<domain>/_hosted/billing` sends the account owner to Stripe's billing page
  (change card, switch plan, cancel, invoices).
- Seats: each night the quantity on a customer's subscription is set to the number of people in
  their workspace who aren't guests. Guests are free.
- Extra AI use: once a person uses their monthly AI allowance, they can buy a top-up
  (one-time Checkout payment). The credit is theirs, is used only after the monthly allowance, and
  doesn't expire. They can also add their own Claude key; requests on it aren't counted.
  Guests (free seats) can't use the included AI; they can add their own key.
- Webhook events handled: `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
  `customer.subscription.created/updated/deleted/paused/resumed`. Logged only:
  `invoice.payment_failed`, `charge.dispute.created`, `charge.refunded`,
  `radar.early_fraud_warning.created`. Each event counts once; an older event can't undo a newer one.
- A live Stripe key is refused unless `OYN_STRIPE_ALLOW_LIVE=1`. Build and test against a Stripe
  sandbox first.

## Backups

Every night (and with `node dist/server.js backup`), for each customer, to any S3-compatible bucket
(Cloudflare R2 in the plan):

- a consistent copy of notes.db, gzipped: `tenants/<slug>/db/<YYYY-MM-DD>.db.gz`
- every uploaded file and original import, sent once (they never change)
- copies older than 30 days are deleted, except the first copy of each month

Restore drill: `node dist/server.js restore-check <slug>` downloads the newest copy into a scratch
folder and checks it opens, passes SQLite's integrity check, and that every file it refers to is in
the bucket. `node dist/server.js restore <slug> <new folder>` makes a complete data folder.

Not backed up: `secret.key` (sign-in cookies; people sign in again after a restore) and
`ai-keys.secret` (people re-enter their own Claude key after a restore).

## Settings

| Variable | What it does |
| --- | --- |
| `OYN_HOSTED_DOMAIN` | Turns on hosted mode. Customers live at `<slug>.<this>`, sign-up is at `<this>`. |
| `OYN_HOSTED_DIR` | Where control.db and the customers' folders go. Default `data-hosted`. |
| `OYN_HOSTED_SCHEME` | `https` (default) or `http` for local testing. |
| `OYN_HOSTED_FREE` | `1` = no billing; new customers can use it right away (private beta). |
| `OYN_HOSTED_SIGNUPS_PER_HOUR` | Sign-ups allowed per address per hour. Default 10. |
| `OYN_STRIPE_SECRET_KEY` | Stripe secret key (a restricted key is better). Without it and without `OYN_HOSTED_FREE`, sign-ups are closed. |
| `OYN_STRIPE_WEBHOOK_SECRET` | Signing secret of the webhook endpoint `https://<domain>/stripe/webhook`. |
| `OYN_STRIPE_PRICE_MONTHLY`, `OYN_STRIPE_PRICE_YEARLY` | Price ids of the plan. Yearly is optional. |
| `OYN_STRIPE_TRIAL_DAYS` | Free trial length. Default 14. |
| `OYN_STRIPE_PRICE_AI_TOPUP` | One-time price id for extra AI use. Leave unset to not offer it. |
| `OYN_AI_TOPUP_LABEL`, `OYN_AI_TOPUP_ADDS_USD` | Shown price (default `$5`) and dollars of Claude use it adds (default 4, so Stripe's fees are covered). |
| `OYN_STRIPE_ALLOW_LIVE` | `1` to accept a live key. |
| `OYN_BACKUP_S3_ENDPOINT`, `OYN_BACKUP_S3_BUCKET`, `OYN_BACKUP_S3_KEY_ID`, `OYN_BACKUP_S3_SECRET` | Off-site backup bucket. R2 endpoint: `https://<account id>.r2.cloudflarestorage.com`. |
| `OYN_BACKUP_HOUR_UTC` | When the nightly job runs. Default 7 (2 or 3 AM US Eastern). |
| `OYN_AI_MANAGED`, `OYN_ANTHROPIC_API_KEY`, `OYN_AI_MODEL`, `OYN_AI_MONTHLY_LIMIT_USD` | AI included in the plan, see SELF-HOSTING.md. |
| `OYN_RESEND_API_KEY` (or `OYN_SMTP_URL`), `OYN_MAIL_FROM` | Email for every customer: password resets, invites, notices. Resend wins if both are set. `OYN_MAIL_FROM` must be on a domain verified in Resend. |
| `OYN_MAIL_ADDRESS` | Postal address in every email's footer (CAN-SPAM). Set it before sending to customers. |
| `OYN_MAP_TILES`, `OYN_MAP_ATTRIBUTION` | Map view tiles. Set these (or `off`) before opening to customers: OpenStreetMap's free tile server is not for heavy use ([policy](https://operations.osmfoundation.org/policies/tiles/)), and a paid service doesn't count as light. |

The program listens on `OYN_HOST` (default 127.0.0.1) and `PORT`. Put a proxy that handles HTTPS
for the domain and every subdomain (a wildcard certificate) in front of it, for example Caddy with
a DNS challenge. Keep `X-Forwarded-For` set by that proxy: sign-up limits use its last entry.

### Customers' own domains

A customer can show a published page on their own domain (`docs.acme.org`). In the Publish panel they type the
domain, then add two DNS records: a TXT record `_own-your-notes.docs.acme.org` with the value the panel shows
(proof the domain is theirs), and a CNAME to their `<slug>.<domain>` address. "Check DNS" looks up the TXT record;
once it matches, the domain is theirs in `control.db` (`custom_domains`, one customer per domain) and only their
published page answers there. A claim that never passes the check blocks nobody: the first customer to prove the
domain gets it. Unpublishing or disconnecting frees it. Ended plans keep serving published pages read-only, like the
rest of their notes; unpaid sign-ups never do.

For HTTPS, Caddy can get certificates on demand and ask the service first:

```
{
    on_demand_tls {
        ask http://localhost:3000/api/hosted/domain-allowed
    }
}
https:// {
    tls {
        on_demand
    }
    reverse_proxy localhost:3000
}
```

(Keep the wildcard site block for `*.<domain>` above it.) `domain-allowed` says yes only for verified customer
domains. Tested with a stand-in DNS answer, not real DNS or Caddy.

## Load test

`npm run build && npx tsx scripts/hosted-load.mts 300 100 60` starts hosted mode as its own process,
signs up 300 customers with 10 pages each, then has 100 of them type for 60 seconds on two devices
each (timing how fast words reach the other device) while loading the sidebar and searching.
It then checks every typed word was saved.

Result on 2026-12-16, in the build sandbox (4 shared vCPUs, Intel Xeon 2.3 GHz, Node 22, load
generator on the same machine): all 300 customers open at once, 19,856 words typed (329 a second),
words reached the other device in 0.4 ms (median) and 3.9 ms (95th percentile), page loads
1.4 ms / 5.8 ms, 0 errors, 0 lost words. The server used 12% of one CPU core while typing, and
peaked at 486 MB of memory (186 MB when empty). Sign-ups are the heavy part: about 0.1 s of CPU
each (password hashing and setting up the folder). Run it again on the real server before relying
on these numbers.
