// Email: Resend or SMTP (both through local stand-ins), the footer every email ends with, one-click
// unsubscribe, and invites that are emailed when the server can send email.
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMailer, footer } from '../src/server/mail.js';
import { createApp, type AppOptions } from '../src/server/app.js';
import { fakeResend } from './fake-resend.js';
import { fakeSmtp } from './fake-smtp.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-mail-'));
const cookieOf = (res: Response) => /oyn_s=([^;]+)/.exec(res.headers.get('set-cookie') ?? '')?.[1] ?? '';
const closers: (() => unknown)[] = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!();
});
const resend = async () => {
  const r = await fakeResend();
  closers.push(r.close);
  return r;
};
const waitFor = async (fn: () => boolean) => {
  for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 20));
};

describe('footer', () => {
  it('says who sent it and why; notices add the unsubscribe link; the postal address goes on one line', () => {
    const f = footer({ kind: 'notice', unsubscribeUrl: 'https://notes.example.com/mail/unsubscribe/u/s' }, { publicUrl: 'https://notes.example.com/', postalAddress: '1 Main St\nSuite 2\nAustin, TX 78701' });
    expect(f).toContain('Sent by Own Your Notes at notes.example.com.');
    expect(f).toContain('email notices are on for your account');
    expect(f).toContain('Stop these emails: https://notes.example.com/mail/unsubscribe/u/s');
    expect(f).toContain('1 Main St, Suite 2, Austin, TX 78701');
    const r = footer({ kind: 'reset' }, {});
    expect(r).toContain('Sent by Own Your Notes.');
    expect(r).toContain('asked to reset the password');
    expect(r).not.toContain('Stop these emails');
  });
});

describe('Resend (stand-in)', () => {
  it('sends with the key, one idempotency key per email, the footer and unsubscribe headers', async () => {
    const rs = await resend();
    const m = createMailer({ resendKey: 're_test_123', resendUrl: rs.url, from: 'Notes <notes@example.com>', publicUrl: 'https://notes.example.com', postalAddress: '1 Main St' });
    expect(m.provider).toBe('resend');
    await m.send({ to: 'ana@example.com', subject: 'Hi\r\nBcc: evil@example.com', text: 'Body', kind: 'notice', unsubscribeUrl: 'https://notes.example.com/mail/unsubscribe/a/b' });
    expect(rs.calls).toHaveLength(1);
    const c = rs.calls[0];
    expect(c.auth).toBe('Bearer re_test_123');
    expect(c.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(c.body).toMatchObject({ from: 'Notes <notes@example.com>', to: ['ana@example.com'], subject: 'Hi Bcc: evil@example.com' });
    expect(c.body.text).toMatch(/^Body\n\n--\nSent by Own Your Notes at notes\.example\.com\./);
    expect(c.body.text).toContain('1 Main St');
    expect(c.body.headers).toEqual({ 'List-Unsubscribe': '<https://notes.example.com/mail/unsubscribe/a/b>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' });
  });

  it('tries once more after a server error with the same key, but not after a bad request', async () => {
    const rs = await resend();
    const m = createMailer({ resendKey: 're_test', resendUrl: rs.url });
    rs.state.fail.push(500);
    await m.send({ to: 'a@example.com', subject: 's', text: 't', kind: 'reset' });
    expect(rs.calls).toHaveLength(2);
    expect(rs.calls[0].key).toBe(rs.calls[1].key);
    rs.state.fail.push(422);
    await expect(m.send({ to: 'a@example.com', subject: 's', text: 't', kind: 'reset' })).rejects.toThrow('Resend said 422: Invalid `from` field.');
    expect(rs.calls).toHaveLength(3);
    await expect(m.send({ to: 'not an address', subject: 's', text: 't', kind: 'reset' })).rejects.toThrow('Not an email address');
    expect(rs.calls).toHaveLength(3);
  });

  it('is used when both Resend and SMTP are set; nothing set means no email', async () => {
    expect(createMailer({ resendKey: 'k', smtpUrl: 'smtp://127.0.0.1:1' }).provider).toBe('resend');
    expect(createMailer({ smtpUrl: 'smtp://127.0.0.1:1' }).provider).toBe('smtp');
    const none = createMailer({});
    expect(none.configured).toBe(false);
    await expect(none.send({ to: 'a@example.com', subject: 's', text: 't', kind: 'reset' })).rejects.toThrow(/not set up/);
  });
});

describe('SMTP (stand-in)', () => {
  it('sends the footer and unsubscribe headers too', async () => {
    const mails: string[] = [];
    const smtp = await fakeSmtp(mails);
    closers.push(smtp.close);
    const m = createMailer({ smtpUrl: `smtp://127.0.0.1:${smtp.port}/?ignoreTLS=true`, publicUrl: 'https://notes.example.com' });
    await m.send({ to: 'ana@example.com', subject: 'Hello', text: 'Body', kind: 'notice', unsubscribeUrl: 'https://notes.example.com/mail/unsubscribe/a/b' });
    const raw = mails[0].replace(/=\r\n/g, '');
    expect(raw).toMatch(/^List-Unsubscribe: <https:\/\/notes\.example\.com\/mail\/unsubscribe\/a\/b>/m);
    expect(raw).toMatch(/^List-Unsubscribe-Post: List-Unsubscribe=One-Click/m);
    expect(raw).toContain('Sent by Own Your Notes at notes.example.com.');
  });
});

/** A server with accounts on (owner Olive) and Ana as a member, sending email through the Resend stand-in. */
async function server(extra: Partial<AppOptions> = {}) {
  const rs = await resend();
  const made = createApp({ dataDir: tmp(), publicUrl: 'https://notes.example.com', resendKey: 're_test', resendUrl: rs.url, mailFrom: 'Notes <notes@example.com>', mailAddress: '1 Main St, Austin, TX', ...extra });
  closers.push(made.close);
  const call = async (cookie: string | null, method: string, url: string, body?: unknown) => {
    const res = await made.app.request(url, { method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: `oyn_s=${cookie}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, data: (await res.clone().json().catch(() => null)) as any, res };
  };
  const owner = cookieOf((await call(null, 'POST', '/api/setup', { name: 'Olive Owner', email: 'olive@example.com', password: 'owner-password-1' })).res);
  const inv = await call(owner, 'POST', '/api/workspaces/default/invites', { role: 'member' });
  const ana = cookieOf((await call(null, 'POST', `/api/invites/${inv.data.token}/accept`, { name: 'Ana', email: 'ana@example.com', password: 'member-password-1' })).res);
  const anaId = (await call(ana, 'GET', '/api/session')).data.me.id;
  return { made, rs, call, owner, ana, anaId };
}

describe('emails from the app', () => {
  it('password reset goes out through Resend with the footer', async () => {
    const s = await server();
    expect((await s.call(null, 'POST', '/api/password/forgot', { email: 'ana@example.com' })).data).toEqual({ mail: true });
    expect(s.rs.calls).toHaveLength(1);
    const b = s.rs.calls[0].body;
    expect(b.to).toEqual(['ana@example.com']);
    expect(b.subject).toBe('Reset your Own Your Notes password');
    expect(b.text).toMatch(/https:\/\/notes\.example\.com\/reset\/[A-Za-z0-9_-]+/);
    expect(b.text).toContain('1 Main St, Austin, TX');
    expect(b.headers).toBeUndefined(); // not a notice: no unsubscribe
  });

  it('notices carry a one-click unsubscribe link that only turns off that person, and only on POST', async () => {
    const s = await server();
    const page = (await s.call(s.owner, 'POST', '/api/pages', { title: 'Q3 plan', section: 'workspace' })).data;
    await s.call(s.owner, 'POST', `/api/pages/${page.id}/comments`, { body: `Look <@${s.anaId}>` });
    await waitFor(() => s.rs.calls.length >= 1);
    const b = s.rs.calls[0].body;
    const link = /Stop these emails: (\S+)/.exec(b.text)![1];
    expect(b.headers['List-Unsubscribe']).toBe(`<${link}>`);
    const p = new URL(link).pathname;
    expect(p).toMatch(new RegExp(`^/mail/unsubscribe/${s.anaId}/[A-Za-z0-9_-]+$`));

    // Opening the link (or a mail app's link checker) changes nothing.
    const g = await s.made.app.request(p);
    expect(g.status).toBe(200);
    expect(await g.text()).toContain('Stop email notices?');
    expect((await s.call(s.ana, 'GET', '/api/session')).data.me.emailNotify).toBe(true);

    // A forged link for someone else does nothing.
    expect((await s.made.app.request(p.replace(s.anaId, 'owner'), { method: 'POST' })).status).toBe(404);
    expect((await s.made.app.request(p.slice(0, -2) + 'xx', { method: 'POST' })).status).toBe(404);

    // The one-click POST mail apps send, without any cookie.
    const post = await s.made.app.request(p, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click' });
    expect(post.status).toBe(200);
    expect((await s.call(s.ana, 'GET', '/api/session')).data.me.emailNotify).toBe(false);
    expect((await s.call(s.owner, 'GET', '/api/session')).data.me.emailNotify).toBe(true);
    await s.call(s.owner, 'POST', `/api/pages/${page.id}/comments`, { body: `Again <@${s.anaId}>` });
    await new Promise((r) => setTimeout(r, 200));
    expect(s.rs.calls).toHaveLength(1);
  });

  it('workspace and page invites with an email are emailed, with a working link', async () => {
    const s = await server();
    const r = await s.call(s.owner, 'POST', '/api/workspaces/default/invites', { role: 'member', email: 'ben@example.com' });
    expect(r.status).toBe(201);
    expect(r.data.emailed).toBe(true);
    const b = s.rs.calls[0].body;
    expect(b.to).toEqual(['ben@example.com']);
    expect(b.subject).toMatch(/^Olive Owner invited you to the .+ workspace$/);
    expect(b.reply_to).toBe('olive@example.com');
    expect(b.text).toContain(`https://notes.example.com${r.data.path}`);
    expect(b.text).toContain('only for ben@example.com');
    expect(b.text).toContain('someone invited this email address');
    expect((await s.call(null, 'GET', `/api/invites/${r.data.token}`)).data.usable).toBe(true);

    const page = (await s.call(s.owner, 'POST', '/api/pages', { title: 'Budget' })).data;
    const share = await s.call(s.owner, 'POST', `/api/pages/${page.id}/sharing/invite`, { email: 'cara@example.com', role: 'comment' });
    expect(share.data).toMatchObject({ shared: false, emailed: true });
    expect(s.rs.calls[1].body.subject).toBe('Olive Owner invited you to the page “Budget”');

    // No email given: just a link, nothing sent.
    const plain = await s.call(s.owner, 'POST', '/api/workspaces/default/invites', { role: 'member' });
    expect(plain.data.emailed).toBeUndefined();
    expect(s.rs.calls).toHaveLength(2);
  });

  it('a failed send still gives the link, and says to send it yourself', async () => {
    const s = await server();
    s.rs.state.fail.push(401);
    const r = await s.call(s.owner, 'POST', '/api/workspaces/default/invites', { role: 'member', email: 'ben@example.com' });
    expect(r.status).toBe(201);
    expect(r.data).toMatchObject({ emailed: false, emailError: expect.stringContaining('Copy this link') });
    expect(r.data.path).toMatch(/^\/invite\//);
  });

  it('without email set up, invites are links only', async () => {
    const s = await server({ resendKey: undefined, resendUrl: undefined });
    const r = await s.call(s.owner, 'POST', '/api/workspaces/default/invites', { role: 'member', email: 'ben@example.com' });
    expect(r.status).toBe(201);
    expect(r.data.emailed).toBeUndefined();
    expect(s.rs.calls).toHaveLength(0);
  });
});
