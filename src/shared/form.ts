// Forms: questions that fill a database's properties. Shared by the panel that edits them and the
// server that shows and checks them. No Node or DOM imports.
import type { Column, PropValue } from './dbcore';

export type FormQuestion = { col: string; label?: string; help?: string; required?: boolean };
export type FormInput = { title: string; description: string; questions: FormQuestion[]; signedIn: boolean; open: boolean };

/** Property types a form can ask for. */
export const FORM_TYPES = ['title', 'text', 'number', 'email', 'url', 'phone', 'select', 'status', 'multi_select', 'checkbox', 'date'] as const;
export const formable = (c: Column) => (FORM_TYPES as readonly string[]).includes(c.type);

export function checkForm(v: unknown, schema: Column[]): FormInput | string {
  if (!v || typeof v !== 'object') return 'Send a form';
  const f = v as Record<string, unknown>;
  const title = typeof f.title === 'string' ? f.title.trim().slice(0, 200) : '';
  if (!title) return 'Give the form a title';
  if (!Array.isArray(f.questions) || !f.questions.length) return 'Add at least one question';
  if (f.questions.length > 50) return 'Up to 50 questions';
  const seen = new Set<string>();
  const questions: FormQuestion[] = [];
  for (const q of f.questions as Record<string, unknown>[]) {
    const col = schema.find((c) => c.id === q?.col);
    if (!col || !formable(col)) return 'A question asks for a property a form can’t fill';
    if (seen.has(col.id)) return `“${col.name}” is asked twice`;
    seen.add(col.id);
    questions.push({
      col: col.id,
      ...(typeof q.label === 'string' && q.label.trim() ? { label: q.label.trim().slice(0, 200) } : {}),
      ...(typeof q.help === 'string' && q.help.trim() ? { help: q.help.trim().slice(0, 500) } : {}),
      ...(q.required === true ? { required: true } : {}),
    });
  }
  return { title, description: typeof f.description === 'string' ? f.description.trim().slice(0, 2000) : '', questions, signedIn: f.signedIn === true, open: f.open !== false };
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Turn submitted answers (each a list of strings, as a web form sends them) into property values.
 * Returns the values, or the problem with each question by column id.
 */
export function readAnswers(questions: FormQuestion[], schema: Column[], answers: Record<string, string[]>): { props: Record<string, PropValue>; title: string; errors: Record<string, string> } {
  const props: Record<string, PropValue> = {};
  const errors: Record<string, string> = {};
  let title = '';
  for (const q of questions) {
    const col = schema.find((c) => c.id === q.col);
    if (!col || !formable(col)) continue;
    const raw = (answers[q.col] ?? []).map((x) => String(x).slice(0, 5000));
    const one = (raw[0] ?? '').trim();
    const empty = col.type === 'multi_select' ? !raw.some((x) => x.trim()) : col.type === 'checkbox' ? false : !one;
    if (empty) {
      if (q.required) errors[q.col] = 'This question needs an answer';
      continue;
    }
    switch (col.type) {
      case 'title':
        title = one.slice(0, 500);
        break;
      case 'text':
      case 'phone':
        props[col.id] = one;
        break;
      case 'number': {
        const n = Number(one.replace(/,/g, ''));
        if (!Number.isFinite(n)) errors[q.col] = 'Enter a number';
        else props[col.id] = n;
        break;
      }
      case 'email':
        if (!EMAIL.test(one)) errors[q.col] = 'Enter an email address';
        else props[col.id] = one;
        break;
      case 'url':
        if (!/^https?:\/\/\S+$/i.test(one)) errors[q.col] = 'Enter a link that starts with https://';
        else props[col.id] = one;
        break;
      case 'select':
      case 'status':
        if (!(col.options ?? []).includes(one)) errors[q.col] = 'Pick one of the choices';
        else props[col.id] = one;
        break;
      case 'multi_select': {
        const picked = [...new Set(raw.map((x) => x.trim()).filter(Boolean))];
        if (picked.some((x) => !(col.options ?? []).includes(x))) errors[q.col] = 'Pick from the choices';
        else props[col.id] = picked;
        break;
      }
      case 'checkbox': {
        const on = raw.includes('on') || raw.includes('true');
        if (q.required && !on) errors[q.col] = 'This box needs to be checked';
        else props[col.id] = on;
        break;
      }
      case 'date':
        if (!/^\d{4}-\d{2}-\d{2}$/.test(one)) errors[q.col] = 'Enter a date';
        else props[col.id] = one;
        break;
    }
  }
  return { props, title, errors };
}
