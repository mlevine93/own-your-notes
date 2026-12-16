// Hosted-version waitlist for the marketing site (Cloudflare Pages Function, free tier).
// POST /api/waitlist with form fields: email, source (optional, which page), company (honeypot, must be empty).
// Each signup is one key in the WAITLIST KV namespace: key = lower-cased email, value = JSON {at, source}.
// Signing up twice keeps the first date. Nothing else is stored: no IP, no cookies, no tracking.
const MAX_BODY = 2048;
const EMAIL = /^[^\s@<>()]{1,64}@[^\s@<>()]{1,190}\.[a-z]{2,24}$/i;

const reply = (status, body) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

export async function onRequestPost({ request, env }) {
  if (!env.WAITLIST) return reply(503, { ok: false, error: 'The waitlist is not set up yet.' });
  const len = Number(request.headers.get('content-length') || 0);
  if (len > MAX_BODY) return reply(413, { ok: false, error: 'Too much data.' });
  let form;
  try { form = await request.formData(); } catch { return reply(400, { ok: false, error: 'Send the form again.' }); }
  if (String(form.get('company') || '')) return reply(200, { ok: true }); // bots fill the hidden field; pretend it worked
  const email = String(form.get('email') || '').trim().toLowerCase();
  if (email.length > 254 || !EMAIL.test(email)) return reply(400, { ok: false, error: 'That email address doesn\'t look right.' });
  const source = String(form.get('source') || '').slice(0, 40).replace(/[^a-z0-9-]/gi, '');
  const existing = await env.WAITLIST.get(email);
  if (!existing) {
    await env.WAITLIST.put(email, JSON.stringify({ at: new Date().toISOString(), source }));
  }
  return reply(200, { ok: true });
}

export function onRequest() {
  return reply(405, { ok: false, error: 'Use POST.' });
}
