// The two small pages the hosted service shows itself: sign-up (at the root address) and a
// one-message page for a customer address that can't open yet. Self-contained: no outside files.
const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

const CSS = `
:root { --ink:#101820; --ink-2:#5a5448; --line:#ddd8cc; --canvas:#f7f5ef; --surface:#fff; --accent:#aa0000; --accent-dark:#870000; --bad:#b83a00; --focus:#755b1c; --radius:14px;
  --font:"Segoe UI Variable Text","Segoe UI",system-ui,-apple-system,"Helvetica Neue",Arial,sans-serif; }
* { box-sizing:border-box; }
body { margin:0; background:var(--canvas); color:var(--ink); font:17px/1.6 var(--font); -webkit-font-smoothing:antialiased; }
main { max-width:520px; margin:0 auto; padding:56px 22px 72px; }
h1 { font-size:clamp(30px,5vw,40px); line-height:1.12; margin:0 0 10px; font-weight:850; }
p { margin:0 0 14px; } .sub { color:var(--ink-2); margin-bottom:26px; } .small { font-size:14px; color:var(--ink-2); }
a { color:inherit; text-underline-offset:3px; }
:focus-visible { outline:3px solid var(--focus); outline-offset:3px; border-radius:4px; }
.box { background:var(--surface); border:1px solid var(--line); border-radius:var(--radius); padding:24px; }
label { display:block; font-weight:650; font-size:15px; margin:0 0 6px; }
.field { margin-bottom:18px; }
input { width:100%; font:inherit; padding:11px 12px; border:1px solid #8f8a7d; border-radius:10px; background:var(--surface); color:var(--ink); }
.addr { display:flex; align-items:center; border:1px solid #8f8a7d; border-radius:10px; background:var(--surface); }
.addr input { border:0; flex:1; min-width:0; }
.addr span { padding:0 12px 0 2px; color:var(--ink-2); white-space:nowrap; font-size:15px; }
.hint { font-size:14px; color:var(--ink-2); margin-top:6px; min-height:1.4em; } .hint.bad, .error { color:var(--bad); }
.plans { display:flex; gap:10px; } .plans label { flex:1; font-weight:600; border:1px solid var(--line); border-radius:10px; padding:10px 12px; cursor:pointer; }
.plans input { width:auto; margin-right:8px; }
.btn { display:inline-block; width:100%; background:var(--accent); color:#fff; font:800 18px var(--font); text-decoration:none; text-align:center; padding:14px 24px; border:2px solid var(--ink); border-radius:12px; cursor:pointer; }
.btn:hover { background:var(--accent-dark); } .btn[disabled] { opacity:.6; cursor:wait; }
.mark { display:inline-flex; align-items:center; gap:10px; font-weight:800; font-size:18px; margin-bottom:36px; text-decoration:none; }
.mark i { width:28px; height:28px; background:url("data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 64 64%22%3E%3Crect x=%221%22 y=%221%22 width=%2262%22 height=%2262%22 rx=%2215%22 fill=%22%23aa0000%22 stroke=%22%23101820%22 stroke-width=%222%22/%3E%3Cg%3E%3Cpath d=%22M18 11h28a6 6 0 0 1 6 6v20L36 53H18a6 6 0 0 1-6-6V17a6 6 0 0 1 6-6z%22 fill=%22%23fff%22/%3E%3Cpath d=%22M52 37H40a4 4 0 0 0-4 4v12z%22 fill=%22%23b3995d%22/%3E%3Cpath d=%22M21 23h22M21 33h11%22 fill=%22none%22 stroke=%22%23aa0000%22 stroke-width=%225.5%22 stroke-linecap=%22round%22/%3E%3C/g%3E%3C/svg%3E") center/contain no-repeat; display:inline-block; }
`;

const shell = (title: string, body: string, script = '') => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>${CSS}</style></head>
<body><main><a class="mark" href="/"><i aria-hidden="true"></i>Own Your Notes</a>${body}</main>${script ? `<script>${script}</script>` : ''}</body></html>`;

export function signupPage(o: { domain: string; open: boolean; yearly: boolean; trialDays: number; free: boolean }) {
  if (!o.open) {
    return shell(
      'Own Your Notes',
      `<h1>Sign-ups aren’t open yet</h1><p class="sub">The hosted version opens soon. The free self-hosted version works today.</p>`,
    );
  }
  const plans = o.yearly
    ? `<div class="field"><span id="plan-label" style="display:block;font-weight:650;font-size:15px;margin-bottom:6px">Plan</span>
       <div class="plans" role="radiogroup" aria-labelledby="plan-label">
       <label><input type="radio" name="plan" value="month" checked>Monthly</label>
       <label><input type="radio" name="plan" value="year">Yearly</label></div></div>`
    : '';
  const lede = o.free ? 'Your own private notes, ready in a minute.' : `Free for ${o.trialDays} days. Cancel any time, and your notes are always yours to export.`;
  const body = `
<h1>Start your notes</h1>
<p class="sub">${esc(lede)}</p>
<div id="resume" class="box" hidden>
  <p>Your address is saved. Finish checkout to open your notes.</p>
  <button class="btn" id="resume-btn" type="button">Finish signing up</button>
  <p class="error" id="resume-error" role="alert"></p>
</div>
<form id="signup" class="box" novalidate>
  <div class="field"><label for="slug">Your address</label>
    <div class="addr"><input id="slug" name="slug" autocomplete="off" autocapitalize="none" spellcheck="false" required maxlength="30" aria-describedby="slug-hint"><span>.${esc(o.domain)}</span></div>
    <div class="hint" id="slug-hint" aria-live="polite">Letters, numbers and dashes.</div></div>
  <div class="field"><label for="name">Your name</label><input id="name" name="name" autocomplete="name"></div>
  <div class="field"><label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email" required></div>
  <div class="field"><label for="password">Password</label><input id="password" name="password" type="password" autocomplete="new-password" minlength="8" required>
    <div class="hint">At least 8 characters.</div></div>
  ${plans}
  <button class="btn" id="go" type="submit">${o.free ? 'Create my notes' : 'Start free trial'}</button>
  <p class="error" id="error" role="alert"></p>
  ${o.free ? '' : '<p class="small">Next you’ll add a card with Stripe. You won’t be charged until the trial ends.</p>'}
</form>`;
  const script = `
const $ = (id) => document.getElementById(id);
const post = async (url, body) => { const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'Something went wrong.'); return j; };
const plan = () => (document.querySelector('input[name=plan]:checked') || {}).value || 'month';
let t;
$('slug').addEventListener('input', () => {
  clearTimeout(t);
  const v = $('slug').value.trim().toLowerCase();
  const h = $('slug-hint');
  if (!v) { h.textContent = 'Letters, numbers and dashes.'; h.className = 'hint'; return; }
  t = setTimeout(async () => {
    const j = await fetch('/api/hosted/check?slug=' + encodeURIComponent(v)).then((r) => r.json()).catch(() => null);
    if (!j || $('slug').value.trim().toLowerCase() !== v) return;
    h.textContent = j.available ? v + '.${esc(o.domain)} is free.' : j.error;
    h.className = j.available ? 'hint' : 'hint bad';
  }, 250);
});
$('signup').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('error').textContent = '';
  $('go').disabled = true;
  try {
    const j = await post('/api/hosted/signup', { slug: $('slug').value, name: $('name').value, email: $('email').value, password: $('password').value, plan: plan() });
    location.href = j.url;
  } catch (err) { $('error').textContent = err.message; $('go').disabled = false; }
});
const resume = new URLSearchParams(location.search).get('resume');
if (resume) {
  $('resume').hidden = false;
  $('resume-btn').addEventListener('click', async () => {
    $('resume-error').textContent = '';
    try { location.href = (await post('/api/hosted/checkout', { slug: resume, plan: plan() })).url; }
    catch (err) { $('resume-error').textContent = err.message; }
  });
}`;
  return shell('Start your notes · Own Your Notes', body, script);
}

export function tenantMessagePage(title: string, text: string, href: string, action: string, refreshSeconds?: number) {
  const refresh = refreshSeconds ? `<meta http-equiv="refresh" content="${refreshSeconds}">` : '';
  return shell(`${title} · Own Your Notes`, `${refresh}<h1>${esc(title)}</h1><p class="sub">${esc(text)}</p><a class="btn" href="${esc(href)}">${esc(action)}</a>`);
}
