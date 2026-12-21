// Entry point: `node dist/server.js` (or `npm start`).
// Also a tiny CLI: `node dist/server.js import <notion-export.zip>`.
import { serve } from '@hono/node-server';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { StartupError } from './db.js';
import { extractNotionExport } from './import/unzip.js';
import { importNotionFolder } from './import/notion.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = process.env.OYN_DATA_DIR || path.resolve('data');
const webDir = process.env.OYN_WEB_DIR || path.join(here, 'web');
const port = Number(process.env.PORT || 3000);
const password = process.env.OYN_PASSWORD || undefined;
// Without a password, only this computer can reach the app.
const host = process.env.OYN_HOST || (password ? '0.0.0.0' : '127.0.0.1');
const loopback = ['127.0.0.1', 'localhost', '::1'].includes(host);
if (password === 'change-me') {
  console.error('OYN_PASSWORD is still "change-me". Pick your own password in docker-compose.yml, then start again.');
  process.exit(1);
}
if (!password && !loopback && process.env.OYN_ALLOW_NO_PASSWORD !== '1') {
  console.error(`Refusing to start: listening on ${host} with no OYN_PASSWORD would let anyone on your network read your notes.\nSet OYN_PASSWORD (or OYN_ALLOW_NO_PASSWORD=1 if something in front of this app already handles sign-in).`);
  process.exit(1);
}

if (process.env.OYN_HOSTED_DOMAIN) {
  // Hosted mode: many customers, one folder each. See src/server/hosted/ and docs/HOSTED.md.
  const { runHosted } = await import('./hosted/run.js');
  await runHosted(process.argv.slice(2), { webDir, port, host: process.env.OYN_HOST || '127.0.0.1' });
} else {
// A damaged or missing database: say what happened and how to restore it, without a stack trace.
const onStartupError = (e: unknown) => {
  console.error(e instanceof StartupError ? e.message : e);
  process.exit(1);
};
process.on('uncaughtException', onStartupError);
const { app, store, files, mirror, snapshots, collab, close } = createApp({ dataDir, webDir, password, publicUrl: process.env.OYN_PUBLIC_URL || undefined, smtpUrl: process.env.OYN_SMTP_URL || undefined, resendKey: process.env.OYN_RESEND_API_KEY || undefined, resendUrl: process.env.OYN_RESEND_API_URL || undefined, mailFrom: process.env.OYN_MAIL_FROM || undefined, mailAddress: process.env.OYN_MAIL_ADDRESS || undefined, anthropicBaseUrl: process.env.OYN_ANTHROPIC_BASE_URL || undefined, oidc: process.env.OYN_OIDC_ISSUER && process.env.OYN_OIDC_CLIENT_ID ? { issuer: process.env.OYN_OIDC_ISSUER, clientId: process.env.OYN_OIDC_CLIENT_ID, clientSecret: process.env.OYN_OIDC_CLIENT_SECRET || undefined, name: process.env.OYN_OIDC_NAME || undefined, domains: (process.env.OYN_OIDC_DOMAINS || '').split(',') } : undefined, notionApi: process.env.OYN_NOTION_API_URL ? { baseUrl: process.env.OYN_NOTION_API_URL, retryDelayMs: 50 } : undefined });
process.off('uncaughtException', onStartupError);

const [cmd, arg] = process.argv.slice(2);
if (cmd === 'import') {
  if (!arg) throw new Error('Usage: import <notion-export.zip or folder>');
  const src = path.resolve(arg);
  let dir = src;
  if (!fs.existsSync(src)) {
    console.error(`No file at ${src}. Usage: import <notion-export.zip or folder>`);
    await close();
    process.exit(1);
  }
  if (fs.statSync(src).isFile()) {
    // Kept like an upload is, so the export can always be read again.
    fs.copyFileSync(src, path.join(dataDir, 'imports', `notion-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.zip`));
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-import-'));
    await extractNotionExport(src, dir);
  }
  snapshots.take();
  const report = await importNotionFolder(store, files, dir);
  await mirror.sync();
  console.log(JSON.stringify(report, null, 2));
  await close();
  process.exit(0);
} else {
  snapshots.start();
  void mirror.sync();
  const server = serve({ fetch: app.fetch, port, hostname: host }, () => {
    console.log(`Own Your Notes is running at http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
    console.log(`Data folder: ${dataDir}`);
    if (!password) console.log('No OYN_PASSWORD set, so it only accepts connections from this computer.');
  });
  collab.attach(server as never);
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await collab.flushAll();
    await mirror.sync().catch(() => undefined);
    await close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  // Desktop app: it holds our stdin open and closes it to quit (Windows has no SIGTERM). If the
  // app crashes, stdin closes too, so the server flushes and exits instead of being orphaned.
  if (process.env.OYN_EXIT_WITH_STDIN === '1') process.stdin.on('end', stop).on('error', stop).resume();
}
}
