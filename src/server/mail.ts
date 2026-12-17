// Email: password reset links, invites and notices about comments and mentions. Off unless the
// person running the server picks a way to send:
//   OYN_RESEND_API_KEY  Resend (resend.com), the hosted service's sender
//   OYN_SMTP_URL        any SMTP server, e.g. smtps://user:password@smtp.example.com:465
// If both are set, Resend is used. Nothing is ever sent otherwise.
//
// Every email ends with the same footer: who sent it, why the person got it, and (when the server
// sets OYN_MAIL_ADDRESS) a postal address. Notice emails also carry a one-click unsubscribe link and
// the List-Unsubscribe headers mail apps use for their own "Unsubscribe" button. That covers what
// CAN-SPAM asks of commercial email; resets and invites are transactional, but get the footer too.
import nodemailer from 'nodemailer';
import { randomUUID } from 'node:crypto';

export type MailKind = 'reset' | 'invite' | 'notice';

export type MailMessage = {
  to: string;
  subject: string;
  /** The body, plain text. The footer is added here, never by callers. */
  text: string;
  kind: MailKind;
  /** Notices only: the link that turns them off in one click. */
  unsubscribeUrl?: string;
  replyTo?: string;
};

export type MailConfig = {
  resendKey?: string;
  /** Tests only: a stand-in for https://api.resend.com */
  resendUrl?: string;
  smtpUrl?: string;
  /** "Own Your Notes <notes@example.com>". Resend refuses addresses on domains you haven't verified with them. */
  from?: string;
  /** Postal address printed in the footer (CAN-SPAM needs one in commercial email). */
  postalAddress?: string;
  /** Shown in the footer as the server that sent it. */
  publicUrl?: string;
  fetch?: typeof fetch;
};

export type Mailer = {
  configured: boolean;
  provider: 'resend' | 'smtp' | null;
  send: (m: MailMessage) => Promise<void>;
};

const WHY: Record<MailKind, string> = {
  reset: 'You get this because someone asked to reset the password for this email address.',
  invite: 'You get this because someone invited this email address. If you weren’t expecting it, ignore it: nothing happens unless you open the link.',
  notice: 'You get this because email notices are on for your account.',
};

/** The footer every email ends with. Exported for tests. */
export function footer(m: Pick<MailMessage, 'kind' | 'unsubscribeUrl'>, cfg: Pick<MailConfig, 'postalAddress' | 'publicUrl'>): string {
  const host = cfg.publicUrl ? new URL(cfg.publicUrl).host : '';
  const lines = ['', '--', host ? `Sent by Own Your Notes at ${host}.` : 'Sent by Own Your Notes.', WHY[m.kind]];
  if (m.unsubscribeUrl) lines.push(`Stop these emails: ${m.unsubscribeUrl}`);
  if (cfg.postalAddress?.trim()) lines.push(cfg.postalAddress.trim().replace(/\s*\n\s*/g, ', '));
  return lines.join('\n') + '\n';
}

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
/** No line breaks in headers, ever (they'd let a name or title add headers of its own). */
const oneLine = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();

export function createMailer(cfg: MailConfig = {}): Mailer {
  const from = oneLine(cfg.from || 'Own Your Notes <notes@localhost>');
  const prepare = (m: MailMessage) => {
    const to = oneLine(m.to);
    if (!EMAIL.test(to)) throw new Error('Not an email address');
    const headers: Record<string, string> = {};
    if (m.unsubscribeUrl) {
      // RFC 8058 one-click: mail apps POST "List-Unsubscribe=One-Click" to this address.
      headers['List-Unsubscribe'] = `<${m.unsubscribeUrl}>`;
      headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
    }
    return { to, subject: oneLine(m.subject), text: m.text.replace(/\s+$/, '') + '\n' + footer(m, cfg), headers, replyTo: m.replyTo ? oneLine(m.replyTo) : undefined };
  };

  if (cfg.resendKey) {
    const base = (cfg.resendUrl || 'https://api.resend.com').replace(/\/+$/, '');
    const f = cfg.fetch ?? fetch;
    return {
      configured: true,
      provider: 'resend',
      send: async (m) => {
        const p = prepare(m);
        const body = JSON.stringify({ from, to: [p.to], subject: p.subject, text: p.text, ...(p.replyTo ? { reply_to: p.replyTo } : {}), ...(Object.keys(p.headers).length ? { headers: p.headers } : {}) });
        // Same key on the retry, so Resend sends it once even if the first try did get through.
        const key = randomUUID();
        let last = '';
        for (let attempt = 0; attempt < 2; attempt++) {
          let res: Response;
          try {
            res = await f(`${base}/emails`, { method: 'POST', headers: { Authorization: `Bearer ${cfg.resendKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': key, 'User-Agent': 'own-your-notes' }, body, signal: AbortSignal.timeout(15_000) });
          } catch (e) {
            last = (e as Error).message;
            continue;
          }
          if (res.ok) return;
          const err: any = await res.json().catch(() => ({}));
          last = `Resend said ${res.status}${err?.message ? `: ${err.message}` : ''}`;
          if (res.status !== 429 && res.status < 500) break; // a bad key or address won't fix itself
          await new Promise((r) => setTimeout(r, 1000));
        }
        throw new Error(last);
      },
    };
  }

  if (cfg.smtpUrl) {
    const transport = nodemailer.createTransport(cfg.smtpUrl);
    return {
      configured: true,
      provider: 'smtp',
      send: async (m) => {
        const p = prepare(m);
        await transport.sendMail({ from, to: p.to, subject: p.subject, text: p.text, headers: p.headers, ...(p.replyTo ? { replyTo: p.replyTo } : {}) });
      },
    };
  }

  return { configured: false, provider: null, send: async () => { throw new Error('Email is not set up on this server'); } };
}
