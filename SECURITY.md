# Security

## Reporting a problem

Please don't open a public issue for a security problem. Use GitHub's private reporting instead:
the **Security** tab of this repository, then **Report a vulnerability**. Only the maintainer sees the report.

Include what an attacker could do, the steps to reproduce it, and the version or commit you tested. Please don't
include real notes or anyone's personal data.

You'll get a reply within 7 days. Once a fix is released, we'll credit you in the release notes if you'd like.

## Supported versions

The latest release and the `main` branch get security fixes.

## How Own Your Notes protects your notes

- With no password set, the server only listens on this computer (127.0.0.1), so a new install can't be reached from outside by accident.
- Passwords are hashed with scrypt; sign-in uses server-side sessions.
- API tokens are stored only as SHA-256 hashes. A token, or an app signed in through OAuth, can open only the pages its person can open.
- Personal Claude API keys are encrypted (AES-256-GCM) with a secret kept outside the database, so backups and exports don't contain them.
- Published pages are read-only and run no scripts.

Details and the reasons behind them are in [CLAUDE.md](CLAUDE.md) and [docs/API.md](docs/API.md).
