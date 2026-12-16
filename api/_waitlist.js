// Hosted-version waitlist rules, shared by the live function (api/waitlist.js) and the site check.
// Form fields: email, source (which page), company (honeypot: people never see it, bots fill it).
// `store` has has(email) and add(email, record). Repeat signups keep the first record.
// Nothing else is kept: no IP, no cookies, no tracking.
const MAX_BODY = 2048;
const EMAIL = /^[^\s@<>()/\\]{1,64}@[^\s@<>()/\\]{1,190}\.[a-z]{2,24}$/i;

const reply = (status, body) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

export async function handleWaitlist(request, store) {
  if (request.method !== 'POST') return reply(405, { ok: false, error: 'Use POST.' });
  if (Number(request.headers.get('content-length') || 0) > MAX_BODY) return reply(413, { ok: false, error: 'Too much data.' });
  let form;
  try { form = await request.formData(); } catch { return reply(400, { ok: false, error: 'Send the form again.' }); }
  if (String(form.get('company') || '')) return reply(200, { ok: true }); // a bot: pretend it worked, store nothing
  const email = String(form.get('email') || '').trim().toLowerCase();
  if (email.length > 254 || !EMAIL.test(email)) return reply(400, { ok: false, error: "That email address doesn't look right." });
  const source = String(form.get('source') || '').slice(0, 40).replace(/[^a-z0-9-]/gi, '');
  if (!(await store.has(email))) await store.add(email, { email, at: new Date().toISOString(), source });
  return reply(200, { ok: true });
}
