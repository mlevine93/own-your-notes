// Forms: a public page at /f/<token> whose answers become rows of a database. Served as plain HTML
// (no scripts; a CSP forbids them) so it works anywhere and gives an attacker nothing to run. A hidden
// field catches simple bots, each address may send 20 answers per 10 minutes to one form, and a form
// only takes answers while its maker can still edit the database.
import crypto from 'node:crypto';
import type { Context, Hono } from 'hono';
import { Store, BadRequest, NotFound, type Column } from './store.js';
import { Access, atLeast } from './access.js';
import { esc } from './publish-html.js';
import { checkForm, readAnswers, type FormQuestion } from '../shared/form.js';

type Row = { id: string; db_id: string; token: string; title: string; description: string; questions: string; signed_in: number; open: number; responses: number; created_by: string; created_at: number };
export type FormOut = { id: string; dbId: string; token: string; title: string; description: string; questions: FormQuestion[]; signedIn: boolean; open: boolean; responses: number };

const FORM_CSP = "default-src 'none'; style-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': FORM_CSP, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' };
const HONEYPOT = 'oyn_website';
const LIMIT = 20;
const WINDOW = 10 * 60_000;

export class Forms {
  private hits = new Map<string, number[]>();
  constructor(private store: Store, private access: Access, private now: () => number = Date.now) {}

  private schema(dbId: string): Column[] {
    const d = this.store.row(dbId);
    if (!d || d.kind !== 'database') throw new NotFound('Database not found');
    return d.schema ? JSON.parse(d.schema) : [];
  }
  private out(f: Row): FormOut {
    return { id: f.id, dbId: f.db_id, token: f.token, title: f.title, description: f.description, questions: JSON.parse(f.questions), signedIn: !!f.signed_in, open: !!f.open, responses: f.responses };
  }
  private one(dbId: string, id: string): Row {
    const f = this.store.db.prepare('SELECT * FROM forms WHERE id = ? AND db_id = ?').get(id, dbId) as Row | undefined;
    if (!f) throw new NotFound('Form not found');
    return f;
  }

  list(dbId: string) {
    this.schema(dbId);
    return (this.store.db.prepare('SELECT * FROM forms WHERE db_id = ? ORDER BY created_at, rowid').all(dbId) as Row[]).map((f) => this.out(f));
  }
  create(dbId: string, input: unknown, userId: string) {
    const v = checkForm(input, this.schema(dbId));
    if (typeof v === 'string') throw new BadRequest(v);
    const id = crypto.randomUUID();
    this.store.db
      .prepare('INSERT INTO forms (id, db_id, token, title, description, questions, signed_in, open, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, dbId, crypto.randomBytes(18).toString('base64url'), v.title, v.description, JSON.stringify(v.questions), v.signedIn ? 1 : 0, v.open ? 1 : 0, userId, this.now());
    return this.out(this.one(dbId, id));
  }
  /** The person who changes a form becomes the one it answers for. */
  update(dbId: string, id: string, input: unknown, userId: string) {
    this.one(dbId, id);
    const v = checkForm(input, this.schema(dbId));
    if (typeof v === 'string') throw new BadRequest(v);
    this.store.db
      .prepare('UPDATE forms SET title = ?, description = ?, questions = ?, signed_in = ?, open = ?, created_by = ? WHERE id = ?')
      .run(v.title, v.description, JSON.stringify(v.questions), v.signedIn ? 1 : 0, v.open ? 1 : 0, userId, id);
    return this.out(this.one(dbId, id));
  }
  /** A new link: the old one stops working. */
  newLink(dbId: string, id: string) {
    this.one(dbId, id);
    this.store.db.prepare('UPDATE forms SET token = ? WHERE id = ?').run(crypto.randomBytes(18).toString('base64url'), id);
    return this.out(this.one(dbId, id));
  }
  remove(dbId: string, id: string) {
    this.one(dbId, id);
    this.store.db.prepare('DELETE FROM forms WHERE id = ?').run(id);
  }

  /** The form behind a link, if it can take answers now (else why not). */
  private live(token: string): { f: Row; schema: Column[] } | { error: string; status: 404 | 410 } {
    const f = this.store.db.prepare('SELECT * FROM forms WHERE token = ?').get(token) as Row | undefined;
    const db = f ? this.store.row(f.db_id) : undefined;
    if (!f || !db || db.deleted_at || db.kind !== 'database') return { error: 'This form doesn’t exist.', status: 404 };
    if (!f.open) return { error: 'This form isn’t taking answers right now.', status: 410 };
    const owner = this.access.user(f.created_by);
    if ((this.access.accountsOn() && (!owner || owner.disabled_at)) || !atLeast(this.access.role(f.created_by, f.db_id), 'edit')) return { error: 'This form isn’t taking answers right now.', status: 410 };
    return { f, schema: db.schema ? JSON.parse(db.schema) : [] };
  }

  show(token: string, who: string | null, signInUrl: string): { status: number; html: string } {
    const r = this.live(token);
    if ('error' in r) return { status: r.status, html: page('Form', `<h1>Form</h1><p>${esc(r.error)}</p>`) };
    if (r.f.signed_in && !who) return { status: 401, html: page(r.f.title, `<h1>${esc(r.f.title)}</h1><p>Sign in to answer this form.</p><p><a href="${esc(signInUrl)}">Sign in</a></p>`) };
    return { status: 200, html: formHtml(r.f, r.schema, {}, {}) };
  }

  /** Take one set of answers. Returns the page to show (thanks, or the form again with what to fix). */
  submit(token: string, answers: Record<string, string[]>, who: string | null, ip: string): { status: number; html: string; rowId?: string } {
    const r = this.live(token);
    if ('error' in r) return { status: r.status, html: page('Form', `<h1>Form</h1><p>${esc(r.error)}</p>`) };
    const { f, schema } = r;
    if (f.signed_in && !who) return { status: 401, html: page(f.title, `<h1>${esc(f.title)}</h1><p>Sign in to answer this form.</p>`) };
    // A bot filled the hidden field: say thanks, keep nothing.
    if ((answers[HONEYPOT] ?? []).some((x) => x.trim())) return { status: 200, html: thanks(f) };
    const key = `${f.id}|${ip}`;
    const t = this.now();
    const recent = (this.hits.get(key) ?? []).filter((x) => t - x < WINDOW);
    if (recent.length >= LIMIT) return { status: 429, html: page(f.title, `<h1>${esc(f.title)}</h1><p>Too many answers from here. Try again in a few minutes.</p>`) };
    const questions = JSON.parse(f.questions) as FormQuestion[];
    const { props, title, errors } = readAnswers(questions, schema, answers);
    if (Object.keys(errors).length) return { status: 400, html: formHtml(f, schema, answers, errors) };
    recent.push(t);
    this.hits.set(key, recent);
    if (this.hits.size > 10_000) this.hits.clear(); // never grows without end
    const tpl = this.store.defaultTemplate(f.db_id);
    const row = tpl
      ? this.store.rowFromTemplate(tpl, { props, title: title || undefined, createdBy: who, source: 'form' })
      : this.store.create({ parentId: f.db_id, title, props, createdBy: who, source: 'form' });
    this.store.db.prepare('UPDATE forms SET responses = responses + 1 WHERE id = ?').run(f.id);
    return { status: 200, html: thanks(f), rowId: row.id };
  }
}

function page(title: string, body: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><link rel="stylesheet" href="/pub/site.css"></head><body><main class="content form-page">${body}<p class="form-foot">Made with Own Your Notes</p></main></body></html>`;
}

function thanks(f: Row) {
  return page(f.title, `<h1>${esc(f.title)}</h1><p role="status">Thanks, your answers were sent.</p><p><a href="/f/${esc(f.token)}">Send another answer</a></p>`);
}

function formHtml(f: Row, schema: Column[], values: Record<string, string[]>, errors: Record<string, string>) {
  const qs = (JSON.parse(f.questions) as FormQuestion[]).map((q, i) => {
    const col = schema.find((c) => c.id === q.col);
    if (!col) return '';
    const id = `q${i}`;
    const name = esc(col.id);
    const label = esc(q.label || col.name);
    const req = q.required ? ' required' : '';
    const star = q.required ? ' <span class="form-req" aria-hidden="true">*</span>' : '';
    const v = values[col.id] ?? [];
    const val = esc(v[0] ?? '');
    const help = q.help ? `<p class="form-help" id="${id}-help">${esc(q.help)}</p>` : '';
    const err = errors[col.id] ? `<p class="form-err" id="${id}-err" role="alert">${esc(errors[col.id])}</p>` : '';
    const desc = [q.help ? `${id}-help` : '', errors[col.id] ? `${id}-err` : ''].filter(Boolean).join(' ');
    const aria = desc ? ` aria-describedby="${desc}"` : '';
    const inv = errors[col.id] ? ' aria-invalid="true"' : '';
    let input = '';
    switch (col.type) {
      case 'title':
      case 'phone':
        input = `<input id="${id}" name="${name}" type="${col.type === 'phone' ? 'tel' : 'text'}" value="${val}" maxlength="500"${req}${aria}${inv}>`;
        break;
      case 'text':
        input = `<textarea id="${id}" name="${name}" rows="3" maxlength="5000"${req}${aria}${inv}>${val}</textarea>`;
        break;
      case 'number':
        input = `<input id="${id}" name="${name}" inputmode="decimal" value="${val}"${req}${aria}${inv}>`;
        break;
      case 'email':
      case 'url':
        input = `<input id="${id}" name="${name}" type="${col.type}" value="${val}"${req}${aria}${inv}>`;
        break;
      case 'date':
        input = `<input id="${id}" name="${name}" type="date" value="${val}"${req}${aria}${inv}>`;
        break;
      case 'checkbox':
        return `<div class="form-q">${err}<label class="form-check"><input id="${id}" name="${name}" type="checkbox"${v.includes('on') ? ' checked' : ''}${req}${aria}${inv}> ${label}${star}</label>${help}</div>`;
      case 'select':
      case 'status':
      case 'multi_select': {
        const multi = col.type === 'multi_select';
        const opts = (col.options ?? [])
          .map((o, j) => `<label class="form-check"><input type="${multi ? 'checkbox' : 'radio'}" name="${name}" value="${esc(o)}"${v.includes(o) ? ' checked' : ''}${!multi && q.required && j === 0 ? ' required' : ''}> ${esc(o)}</label>`)
          .join('');
        return `<fieldset class="form-q"${aria}><legend>${label}${star}</legend>${help}${err}${opts}</fieldset>`;
      }
    }
    return `<div class="form-q"><label for="${id}">${label}${star}</label>${help}${err}${input}</div>`;
  });
  const total = Object.keys(errors).length;
  return page(
    f.title,
    `<h1>${esc(f.title)}</h1>${f.description ? `<p class="form-desc">${esc(f.description).replace(/\n/g, '<br>')}</p>` : ''}${total ? `<p class="form-err" role="alert">Please fix ${total === 1 ? 'the answer' : `${total} answers`} marked below.</p>` : ''}
<form method="post" action="/f/${esc(f.token)}" class="form">${qs.join('\n')}<div class="form-hp" aria-hidden="true"><label>Leave this empty <input name="${HONEYPOT}" tabindex="-1" autocomplete="off"></label></div><button type="submit">Send</button></form>`,
  );
}

export const FORM_CSS = `
.form-page { max-width: 640px; margin: 48px auto; padding: 0 20px; }
.form { display: grid; gap: 18px; margin-top: 24px; }
.form-q { display: grid; gap: 6px; border: 0; padding: 0; margin: 0; }
.form-q legend, .form-q > label { font-weight: 600; padding: 0; }
.form input:not([type=checkbox]):not([type=radio]), .form textarea { font: inherit; padding: 10px 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); color: var(--ink); width: 100%; }
.form-check { display: flex; gap: 8px; align-items: center; font-weight: 400; }
.form-help, .form-desc { color: var(--ink-2); margin: 0; }
.form-err { color: #c62828; margin: 0; }
.form-req { color: #c62828; }
.form button { justify-self: start; font: inherit; font-weight: 600; padding: 10px 18px; border-radius: 999px; border: 1px solid var(--ink); background: var(--accent); color: #101820; cursor: pointer; }
.form-hp { position: absolute; left: -10000px; width: 1px; height: 1px; overflow: hidden; }
.form-foot { color: var(--ink-2); font-size: 13px; margin-top: 40px; }
`;

/** Answers from a posted form: each field's values as a list. */
async function answersOf(c: Context): Promise<Record<string, string[]>> {
  const body = await c.req.parseBody({ all: true }).catch(() => ({}) as Record<string, unknown>);
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(body)) out[k] = (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === 'string');
  return out;
}

export function formRoutes(app: Hono, forms: Forms, me: (c: Context) => string, access: Access, whoFromCookies: (cookie?: string) => string | null) {
  const body = async (c: Context): Promise<any> => c.req.json().catch(() => ({}));
  // Managing forms needs edit access (the /api/databases/* check covers changes; listing is checked here).
  app.get('/api/databases/:id/forms', (c) => {
    access.need(me(c), c.req.param('id'), 'edit');
    return c.json(forms.list(c.req.param('id')));
  });
  app.post('/api/databases/:id/forms', async (c) => c.json(forms.create(c.req.param('id'), await body(c), me(c)), 201));
  app.put('/api/databases/:id/forms/:fid', async (c) => c.json(forms.update(c.req.param('id'), c.req.param('fid'), await body(c), me(c))));
  app.post('/api/databases/:id/forms/:fid/new-link', (c) => c.json(forms.newLink(c.req.param('id'), c.req.param('fid'))));
  app.delete('/api/databases/:id/forms/:fid', (c) => {
    forms.remove(c.req.param('id'), c.req.param('fid'));
    return c.json({ ok: true });
  });

  // The public form (outside /api, so no sign-in is needed unless the form asks for it).
  app.get('/f/:token', (c) => {
    const r = forms.show(c.req.param('token'), whoFromCookies(c.req.header('cookie')), '/');
    return c.body(r.html, r.status as 200, headers);
  });
  app.post('/f/:token', async (c) => {
    // The caller's address; behind a proxy on this machine (Caddy, nginx), the one it passes on.
    const sock = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress ?? '';
    const local = sock === '127.0.0.1' || sock === '::1' || sock === '::ffff:127.0.0.1';
    const ip = (local && c.req.header('x-forwarded-for')?.split(',').pop()?.trim()) || sock || 'unknown';
    const r = forms.submit(c.req.param('token'), await answersOf(c), whoFromCookies(c.req.header('cookie')), ip);
    return c.body(r.html, r.status as 200, headers);
  });
}
