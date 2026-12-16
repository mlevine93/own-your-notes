# Contributing to Own Your Notes

Thanks for helping. Bug reports, ideas and code are all welcome.

## Reporting a bug or asking for a feature

Open an issue and pick the bug or feature form. For a bug, say what you did, what you expected and what happened,
and which version, browser and operating system you used. Please leave your own notes out of issues: issues are public.

Security problems go through [SECURITY.md](SECURITY.md), not public issues.

## Sending code

1. Open an issue first for anything bigger than a small fix, so we can agree on the approach before you spend time on it.
2. Fork the repository and make a branch.
3. Run the checks before you open a pull request:

   ```bash
   npm ci
   npm run typecheck     # must print nothing
   npm test              # unit tests
   npm run build
   npx playwright test   # browser tests (set CHROME_PATH if Chrome is not at /usr/bin/google-chrome)
   npm run check:slop    # wording check for text people read
   ```

4. Add a test for what you changed. Every button does what it says and has a test.
5. Open the pull request and tick the contributor agreement box in the template.

### Rules that keep people's notes safe

These are in [CLAUDE.md](CLAUDE.md) with the reasons behind them. Pull requests that break them can't be merged:

- Page content is never overwritten without the old state kept as a version.
- Deleting means moving to the trash. The only permanent delete is "Empty trash", which asks you to type DELETE and takes a backup first.
- The Markdown copy only deletes files it wrote itself.
- The Notion importer never drops a page: if something can't be converted, its text is kept and reported.

## Contributor agreement

Own Your Notes is free under the AGPL-3.0, and also sold under a commercial license to companies that can't use the AGPL.
That commercial license is what pays for the work. To keep offering it, we need permission to include your
contribution in both. That's what the [Contributor License Agreement](CLA.md) does.

You keep the copyright to your work, and your contribution stays available to everyone under the AGPL.

To agree, tick the box in the pull request template, or add this line to your pull request description:

> I have read the Contributor License Agreement (CLA.md) and I agree to it for this and my future contributions.

If you contribute as part of your job, make sure your employer allows it.
