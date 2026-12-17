// Starts hosted mode from environment variables (see docs/HOSTED.md), or runs one of its commands:
//   backup                 back up every customer now
//   restore-check <slug>   download a customer's newest backup to a scratch folder and check it
//   restore <slug> <dir>   download a customer's newest backup, with files, into a new folder
//   seats                  update each customer's seat count in Stripe
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { createHost, type StripeOptions } from './host.js';
import { backupAll, bucketFromEnv, restoreTenant } from './backup.js';

export function stripeFromEnv(env = process.env): StripeOptions | undefined {
  const key = env.OYN_STRIPE_SECRET_KEY;
  if (!key) return undefined;
  if (/^(sk|rk)_live_/.test(key) && env.OYN_STRIPE_ALLOW_LIVE !== '1') {
    throw new Error('OYN_STRIPE_SECRET_KEY is a live key. Use a sandbox (test) key, or set OYN_STRIPE_ALLOW_LIVE=1 once you are ready to take real payments.');
  }
  if (!env.OYN_STRIPE_WEBHOOK_SECRET || !env.OYN_STRIPE_PRICE_MONTHLY) throw new Error('Set OYN_STRIPE_WEBHOOK_SECRET and OYN_STRIPE_PRICE_MONTHLY along with OYN_STRIPE_SECRET_KEY.');
  return {
    secretKey: key,
    webhookSecret: env.OYN_STRIPE_WEBHOOK_SECRET,
    priceMonthly: env.OYN_STRIPE_PRICE_MONTHLY,
    priceYearly: env.OYN_STRIPE_PRICE_YEARLY || undefined,
    trialDays: env.OYN_STRIPE_TRIAL_DAYS ? Number(env.OYN_STRIPE_TRIAL_DAYS) : undefined,
    priceAiTopup: env.OYN_STRIPE_PRICE_AI_TOPUP || undefined,
    // Tests only: a stand-in for api.stripe.com.
    ...(env.OYN_STRIPE_API_BASE ? (({ hostname, port, protocol }) => ({ host: hostname, port: Number(port), protocol: protocol.replace(':', '') as 'http' | 'https' }))(new URL(env.OYN_STRIPE_API_BASE)) : {}),
    aiTopupLabel: env.OYN_AI_TOPUP_LABEL || undefined,
    aiTopupAddsUsd: env.OYN_AI_TOPUP_ADDS_USD ? Number(env.OYN_AI_TOPUP_ADDS_USD) : undefined,
  };
}

/** Milliseconds until the next hour:00 UTC. */
export function untilHour(hour: number, now = Date.now()) {
  const d = new Date(now);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hour);
  return next > now ? next - now : next + 86400_000 - now;
}

export async function runHosted(argv: string[], o: { webDir: string; port: number; host: string }) {
  const env = process.env;
  const dir = path.resolve(env.OYN_HOSTED_DIR || 'data-hosted');
  const host = createHost({
    dir,
    domain: env.OYN_HOSTED_DOMAIN!,
    scheme: env.OYN_HOSTED_SCHEME === 'http' ? 'http' : 'https',
    webDir: o.webDir,
    stripe: stripeFromEnv(env),
    freeSignups: env.OYN_HOSTED_FREE === '1',
    signupsPerHour: env.OYN_HOSTED_SIGNUPS_PER_HOUR ? Number(env.OYN_HOSTED_SIGNUPS_PER_HOUR) : undefined,
    appOptions: { smtpUrl: env.OYN_SMTP_URL || undefined, resendKey: env.OYN_RESEND_API_KEY || undefined, resendUrl: env.OYN_RESEND_API_URL || undefined, mailFrom: env.OYN_MAIL_FROM || undefined, mailAddress: env.OYN_MAIL_ADDRESS || undefined, anthropicBaseUrl: env.OYN_ANTHROPIC_BASE_URL || undefined },
  });
  const bucket = bucketFromEnv(env);
  const [cmd, a, b] = argv;
  const done = async (out: unknown, ok = true) => {
    console.log(JSON.stringify(out, null, 2));
    await host.close();
    process.exit(ok ? 0 : 1);
  };
  if (cmd === 'backup' || cmd === 'restore-check' || cmd === 'restore') {
    if (!bucket) throw new Error('Set OYN_BACKUP_S3_ENDPOINT, OYN_BACKUP_S3_BUCKET, OYN_BACKUP_S3_KEY_ID and OYN_BACKUP_S3_SECRET first.');
    if (cmd === 'backup') {
      const r = await backupAll(bucket, host.control, host.folderOf);
      return done(r, r.every((x) => x.ok));
    }
    if (!a) throw new Error(`Usage: ${cmd} <customer address>${cmd === 'restore' ? ' <new folder>' : ''}`);
    if (cmd === 'restore' && !b) throw new Error('Usage: restore <customer address> <new folder>');
    const into = cmd === 'restore' ? path.resolve(b) : fs.mkdtempSync(path.join(os.tmpdir(), `oyn-restore-${a}-`));
    const r = await restoreTenant(bucket, a, into, { liveFolder: host.folderOf(a), restoreFiles: cmd === 'restore' });
    if (cmd === 'restore-check') fs.rmSync(into, { recursive: true, force: true });
    return done(r, r.ok);
  }
  if (cmd === 'seats') {
    const r = await host.syncSeats();
    return done(r, r.every((x) => !x.error));
  }
  if (cmd) throw new Error(`Unknown command: ${cmd}`);

  const server = serve({ fetch: host.fetch, port: o.port, hostname: o.host }, () => {
    console.log(`Own Your Notes (hosted) is running on ${o.host}:${o.port} for ${env.OYN_HOSTED_DOMAIN}`);
    console.log(`Customers' folders: ${path.join(dir, 'tenants')}`);
    if (!bucket) console.log('No off-site backup bucket set (OYN_BACKUP_S3_*). Set one before taking customers.');
  });
  (server as any).on('upgrade', host.upgrade);

  // Nightly: off-site backups, then seat counts.
  const hour = Number(env.OYN_BACKUP_HOUR_UTC ?? 7);
  const nightly = async () => {
    try {
      if (bucket) {
        const r = await backupAll(bucket, host.control, host.folderOf);
        const bad = r.filter((x) => !x.ok);
        console.log(`[hosted] backups: ${r.length - bad.length} ok, ${bad.length} failed${bad.length ? ': ' + bad.map((x) => `${x.slug} (${x.error})`).join(', ') : ''}`);
      }
      const s = await host.syncSeats();
      const changed = s.filter((x) => x.changed);
      if (changed.length) console.log(`[hosted] seats changed: ${changed.map((x) => `${x.slug}=${x.seats}`).join(', ')}`);
    } catch (e) {
      console.error('[hosted] nightly job failed:', e);
    }
    timer = setTimeout(nightly, untilHour(hour));
  };
  let timer = setTimeout(nightly, untilHour(hour));

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    clearTimeout(timer);
    await host.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
