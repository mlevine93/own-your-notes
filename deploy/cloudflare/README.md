# Deploying the website to Cloudflare Pages (free)

The site is the static `site/` folder plus one small function, `functions/api/waitlist.js`, which saves
hosted-version waitlist signups in a Cloudflare KV namespace called `own-your-notes-waitlist`.

Deploys run from GitHub Actions: `.github/workflows/site-deploy.yml` (run it by hand from the Actions tab).
It needs two repository secrets: `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. The workflow creates the
Pages project and the KV namespace the first time, then deploys. The address is
`https://own-your-notes.pages.dev` (if that name is free; the workflow prints the real one).

## Seeing who signed up
Cloudflare dashboard > Storage & databases > Workers KV > `own-your-notes-waitlist`. Each key is an email; the
value says when they signed up and from which page. Signups are never printed in GitHub Actions logs,
because the repository is public.

## Cost
Free plan limits (checked Dec 2026): requests for the static pages are free and unlimited; Pages Functions share the
Workers free limit of 100,000 requests a day; KV free allows 1,000 writes and 100,000 reads a day. One signup is
one read and at most one write.
