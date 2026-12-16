// Optional email (password reset links). Off unless the person running the server sets OYN_SMTP_URL,
// e.g. smtps://user:password@smtp.example.com:465. Nothing is ever sent otherwise.
import nodemailer from 'nodemailer';

export type Mailer = { configured: boolean; send: (to: string, subject: string, text: string) => Promise<void> };

export function createMailer(url?: string, from?: string): Mailer {
  if (!url) return { configured: false, send: async () => { throw new Error('Email is not set up on this server'); } };
  const transport = nodemailer.createTransport(url);
  const sender = from || 'Own Your Notes <notes@localhost>';
  return {
    configured: true,
    send: async (to, subject, text) => {
      await transport.sendMail({ from: sender, to, subject, text });
    },
  };
}
