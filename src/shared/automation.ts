// Database automations (Notion's "when a page is added / a property is edited / every Monday, do …").
// Types, checks and the words shown for them. No Node or DOM imports: the browser's editor and the
// server use the same rules.
import { BUTTON_ME, BUTTON_NOW, BUTTON_TARGETS, type Column, type PropValue } from './dbcore';
import { checkRepeat, repeatText, type Repeat } from './repeat';

export type AutoTrigger =
  | { kind: 'added' }
  /** col: a column id, or '*' for any property. to: the value it becomes (a select option, a checkbox state…). */
  | { kind: 'edited'; col: string; to?: PropValue }
  | { kind: 'schedule'; repeat: Repeat };

export type AutoAction =
  /** Set a property of the row that set it off ('@me' = the person who did, '@now' = when). */
  | { kind: 'set'; col: string; value: PropValue }
  /** Add a row to a database ('' = this one). */
  | { kind: 'add_row'; db: string; title: string }
  /** An Inbox item (and email, if they get email notices) for the people in a Person property of the row. */
  | { kind: 'notify'; col: string; message: string }
  /** POST the row as JSON to a web address (Zapier, Make, n8n, your own server…). */
  | { kind: 'webhook'; url: string }
  /** A message to a Slack channel through an incoming-webhook address (hooks.slack.com). */
  | { kind: 'slack'; url: string; message: string };

export type AutomationInput = { name: string; enabled: boolean; trigger: AutoTrigger; actions: AutoAction[] };

const MAX_ACTIONS = 10;
const ROW_ACTIONS = new Set(['set', 'notify']);

const isUrl = (s: unknown, slack = false) => {
  if (typeof s !== 'string' || s.length > 2000) return false;
  try {
    const u = new URL(s);
    if (slack) return u.protocol === 'https:' && u.hostname === 'hooks.slack.com';
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
};

/** A cleaned automation, or what's wrong with it, for this database's columns. */
export function checkAutomation(v: unknown, schema: Column[]): AutomationInput | string {
  if (!v || typeof v !== 'object') return 'Send an automation';
  const a = v as Record<string, unknown>;
  const name = typeof a.name === 'string' ? a.name.trim().slice(0, 100) : '';
  const t = a.trigger as Record<string, unknown> | undefined;
  let trigger: AutoTrigger;
  if (t?.kind === 'added') trigger = { kind: 'added' };
  else if (t?.kind === 'edited') {
    const col = t.col === '*' ? '*' : schema.find((c) => c.id === t.col && c.type !== 'title' && c.type !== 'button');
    if (!col) return 'Pick the property whose change starts it';
    trigger = { kind: 'edited', col: col === '*' ? '*' : col.id, ...(t.to !== undefined && t.to !== null && t.to !== '' && col !== '*' ? { to: t.to as PropValue } : {}) };
  } else if (t?.kind === 'schedule') {
    const r = checkRepeat(t.repeat);
    if (typeof r === 'string') return r;
    trigger = { kind: 'schedule', repeat: { ...r, dateCol: undefined } };
  } else return 'Pick what starts it: a row added, a property edited, or a schedule';
  if (!Array.isArray(a.actions) || !a.actions.length) return 'Add at least one action';
  if (a.actions.length > MAX_ACTIONS) return `Up to ${MAX_ACTIONS} actions`;
  const actions: AutoAction[] = [];
  for (const x of a.actions as Record<string, unknown>[]) {
    const kind = x?.kind;
    if (trigger.kind === 'schedule' && ROW_ACTIONS.has(String(kind))) return 'A schedule has no row to change or people to tell: use Add a row, webhook or Slack';
    if (kind === 'set') {
      const col = schema.find((c) => c.id === x.col && BUTTON_TARGETS.includes(c.type));
      if (!col) return 'Pick a property to set';
      if (x.value === BUTTON_ME && col.type !== 'person') return '"The person who did it" only fits a Person property';
      if (x.value === BUTTON_NOW && col.type !== 'date') return '"Now" only fits a Date property';
      actions.push({ kind: 'set', col: col.id, value: (x.value ?? null) as PropValue });
    } else if (kind === 'add_row') {
      if (typeof x.db !== 'string') return 'Pick a database to add a row to';
      actions.push({ kind: 'add_row', db: x.db, title: typeof x.title === 'string' ? x.title.slice(0, 500) : '' });
    } else if (kind === 'notify') {
      const col = schema.find((c) => c.id === x.col && c.type === 'person');
      if (!col) return 'Pick a Person property to tell';
      actions.push({ kind: 'notify', col: col.id, message: typeof x.message === 'string' ? x.message.slice(0, 500) : '' });
    } else if (kind === 'webhook') {
      if (!isUrl(x.url)) return 'A webhook needs a web address (https://…)';
      actions.push({ kind: 'webhook', url: String(x.url) });
    } else if (kind === 'slack') {
      if (!isUrl(x.url, true)) return 'A Slack message needs a Slack incoming-webhook address (https://hooks.slack.com/…)';
      if (typeof x.message !== 'string' || !x.message.trim()) return 'Write the Slack message';
      actions.push({ kind: 'slack', url: String(x.url), message: x.message.slice(0, 2000) });
    } else return 'Unknown action';
  }
  return { name: name || autoName(trigger, schema), enabled: a.enabled !== false, trigger, actions };
}

/** "When a row is added", "When Status is set to Done", "Every Mon at 09:00". */
export function triggerText(t: AutoTrigger, schema: Column[]): string {
  if (t.kind === 'added') return 'When a row is added';
  if (t.kind === 'schedule') return repeatText(t.repeat);
  const name = t.col === '*' ? 'any property' : schema.find((c) => c.id === t.col)?.name ?? 'a removed property';
  if (t.to === undefined) return `When ${name} is edited`;
  const v = t.to === true ? 'checked' : t.to === false ? 'unchecked' : String(t.to);
  return `When ${name} is set to ${v}`;
}

export function autoName(t: AutoTrigger, schema: Column[]) {
  return triggerText(t, schema);
}

/** Words for one action, as listed under an automation. */
export function actionText(a: AutoAction, schema: Column[], dbName: (id: string) => string): string {
  const col = (id: string) => schema.find((c) => c.id === id)?.name ?? 'a removed property';
  switch (a.kind) {
    case 'set':
      return `Set ${col(a.col)} to ${a.value === BUTTON_ME ? 'the person who did it' : a.value === BUTTON_NOW ? 'now' : a.value === true ? 'checked' : a.value === false ? 'unchecked' : Array.isArray(a.value) ? a.value.join(', ') || 'empty' : a.value === null || a.value === '' ? 'empty' : String(a.value)}`;
    case 'add_row':
      return `Add a row${a.title ? ` “${a.title}”` : ''} to ${a.db ? dbName(a.db) : 'this database'}`;
    case 'notify':
      return `Tell the people in ${col(a.col)}`;
    case 'webhook':
      return `Send a webhook to ${hostOf(a.url)}`;
    case 'slack':
      return 'Send a Slack message';
  }
}

const hostOf = (u: string) => {
  try {
    return new URL(u).host;
  } catch {
    return u;
  }
};

/**
 * Fill {Property name} in a message with the row's values ({Name} or the title column's name gives
 * the title). Unknown names stay as written.
 */
export function fillMessage(text: string, schema: Column[], title: string, props: Record<string, PropValue>, show: (col: Column, v: PropValue) => string): string {
  return text.replace(/\{([^{}]{1,80})\}/g, (m, name: string) => {
    const key = name.trim().toLowerCase();
    const col = schema.find((c) => c.name.trim().toLowerCase() === key);
    if (col?.type === 'title' || key === 'title' || key === 'name') return title || 'Untitled';
    return col ? show(col, props[col.id] ?? null) : m;
  });
}

/** Does a value match "set to …"? Lists (multi-select, people) contain it; anything else equals it. */
export function valueIs(v: PropValue | undefined, to: PropValue): boolean {
  if (Array.isArray(v)) return (v as unknown[]).some((x) => x === to);
  return v === to || (v == null && (to === false || to === ''));
}
