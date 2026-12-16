// Formula language, compatible with the common parts of Notion formulas 2.0:
// prop("Name"), + - * / % ^, comparisons, and/or/not, a ? b : c, lists [1, 2], method calls
// (x.length() is length(x)), let/lets, map/filter/find/some/every with current and index,
// and the text, number, date and list functions listed in FUNCTIONS below.
// Function behavior follows https://www.notion.com/help/formula-syntax (read 2026-12-16).

export class FormulaError extends Error {}

/** A date (or date range) value inside a formula. time = whether the time of day matters. */
export class FDate {
  constructor(public start: Date, public time: boolean, public end?: Date) {}
}
/** A linked page (relation item) inside a formula. */
export class FPage {
  constructor(public id: string) {}
}

export type FNode =
  | { t: 'num'; v: number }
  | { t: 'str'; v: string }
  | { t: 'bool'; v: boolean }
  | { t: 'list'; items: FNode[] }
  | { t: 'var'; name: string }
  | { t: 'call'; name: string; args: FNode[] }
  | { t: 'un'; op: string; a: FNode }
  | { t: 'bin'; op: string; a: FNode; b: FNode }
  | { t: 'cond'; c: FNode; a: FNode; b: FNode };

type Tok = { k: 'num' | 'str' | 'id' | 'op' | 'end'; v: string; at: number };

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const m = /^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/i.exec(src.slice(i))!;
      out.push({ k: 'num', v: m[0], at: i });
      i += m[0].length;
      continue;
    }
    if (ch === '"' || ch === '“' || ch === '”' || ch === "'") {
      const close = ch === '“' ? '”' : ch;
      let j = i + 1, s = '';
      while (j < src.length && src[j] !== close && !(close === '”' && src[j] === '"') && !(ch === '"' && src[j] === '”')) {
        if (src[j] === '\\' && j + 1 < src.length) {
          const n = src[j + 1];
          s += n === 'n' ? '\n' : n === 't' ? '\t' : n;
          j += 2;
        } else s += src[j++];
      }
      if (j >= src.length) throw new FormulaError('A text value is missing its closing quote');
      out.push({ k: 'str', v: s, at: i });
      i = j + 1;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))!;
      out.push({ k: 'id', v: m[0], at: i });
      i += m[0].length;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (['==', '!=', '>=', '<=', '&&', '||'].includes(two)) {
      out.push({ k: 'op', v: two, at: i });
      i += 2;
      continue;
    }
    if ('+-*/%^<>!?:(),.[]≠≥≤'.includes(ch)) {
      out.push({ k: 'op', v: ch === '≠' ? '!=' : ch === '≥' ? '>=' : ch === '≤' ? '<=' : ch, at: i });
      i++;
      continue;
    }
    throw new FormulaError(`Unexpected "${ch}"`);
  }
  out.push({ k: 'end', v: '', at: src.length });
  return out;
}

const BIN: Record<string, [number, 'l' | 'r']> = {
  or: [1, 'l'], '||': [1, 'l'],
  and: [2, 'l'], '&&': [2, 'l'],
  '==': [3, 'l'], '!=': [3, 'l'],
  '<': [4, 'l'], '>': [4, 'l'], '<=': [4, 'l'], '>=': [4, 'l'],
  '+': [5, 'l'], '-': [5, 'l'],
  '*': [6, 'l'], '/': [6, 'l'], '%': [6, 'l'],
  '^': [8, 'r'],
};

export function parseFormula(src: string): FNode {
  if (!src.trim()) throw new FormulaError('The formula is empty');
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const next = () => toks[p++];
  const expect = (v: string) => {
    const t = next();
    if (t.v !== v) throw new FormulaError(t.k === 'end' ? `Missing "${v}" at the end` : `Expected "${v}" but found "${t.v}"`);
  };
  const opOf = (t: Tok) => (t.k === 'op' || (t.k === 'id' && (t.v === 'and' || t.v === 'or')) ? t.v : null);

  const expr = (minPrec = 0): FNode => {
    let left = unary();
    for (;;) {
      const t = peek();
      if (t.v === '?' && t.k === 'op' && minPrec === 0) {
        next();
        const a = expr(0);
        expect(':');
        const b = expr(0);
        left = { t: 'cond', c: left, a, b };
        continue;
      }
      const op = opOf(t);
      if (!op || !BIN[op]) break;
      const [prec, assoc] = BIN[op];
      if (prec < minPrec) break;
      next();
      const right = expr(assoc === 'l' ? prec + 1 : prec);
      left = { t: 'bin', op: op === '&&' ? 'and' : op === '||' ? 'or' : op, a: left, b: right };
    }
    return left;
  };
  const unary = (): FNode => {
    const t = peek();
    if ((t.k === 'op' && (t.v === '-' || t.v === '!' || t.v === '+')) || (t.k === 'id' && t.v === 'not')) {
      next();
      const a = unary();
      return t.v === '+' ? a : { t: 'un', op: t.v === '-' ? '-' : 'not', a };
    }
    return postfix(primary());
  };
  const args = (): FNode[] => {
    expect('(');
    const list: FNode[] = [];
    if (peek().v !== ')') {
      list.push(expr());
      while (peek().v === ',') {
        next();
        list.push(expr());
      }
    }
    expect(')');
    return list;
  };
  const postfix = (n: FNode): FNode => {
    for (;;) {
      if (peek().v === '.' && peek().k === 'op') {
        next();
        const name = next();
        if (name.k !== 'id') throw new FormulaError('Expected a function name after "."');
        const a = peek().v === '(' ? args() : [];
        n = { t: 'call', name: name.v, args: [n, ...a] };
      } else break;
    }
    return n;
  };
  const primary = (): FNode => {
    const t = next();
    if (t.k === 'num') return { t: 'num', v: Number(t.v) };
    if (t.k === 'str') return { t: 'str', v: t.v };
    if (t.k === 'op' && t.v === '(') {
      const e = expr();
      expect(')');
      return e;
    }
    if (t.k === 'op' && t.v === '[') {
      const items: FNode[] = [];
      if (peek().v !== ']') {
        items.push(expr());
        while (peek().v === ',') {
          next();
          items.push(expr());
        }
      }
      expect(']');
      return { t: 'list', items };
    }
    if (t.k === 'id') {
      if (t.v === 'true' || t.v === 'false') return { t: 'bool', v: t.v === 'true' };
      if (peek().v === '(') {
        const name = t.v;
        if (!FUNCTIONS[name] && !LAZY.has(name)) throw new FormulaError(`Unknown function "${name}"`);
        return { t: 'call', name, args: args() };
      }
      return { t: 'var', name: t.v };
    }
    throw new FormulaError(t.k === 'end' ? 'The formula ends too early' : `Unexpected "${t.v}"`);
  };
  const n = expr();
  if (peek().k !== 'end') throw new FormulaError(`Unexpected "${peek().v}"`);
  check(n, new Set(['current', 'index']));
  return n;
}

/** Variables must be defined by let/lets/map...; methods must exist. */
function check(n: FNode, vars: Set<string>) {
  switch (n.t) {
    case 'var':
      if (!vars.has(n.name)) throw new FormulaError(`Unknown name "${n.name}" (text needs quotes)`);
      return;
    case 'list':
      n.items.forEach((x) => check(x, vars));
      return;
    case 'un':
      check(n.a, vars);
      return;
    case 'bin':
      check(n.a, vars);
      check(n.b, vars);
      return;
    case 'cond':
      check(n.c, vars);
      check(n.a, vars);
      check(n.b, vars);
      return;
    case 'call': {
      if (!FUNCTIONS[n.name] && !LAZY.has(n.name)) throw new FormulaError(`Unknown function "${n.name}"`);
      if (n.name === 'let' || n.name === 'lets') {
        const inner = new Set(vars);
        const a = n.args;
        if (a.length < 3 || a.length % 2 === 0) throw new FormulaError(`${n.name}() needs name, value pairs and then an expression`);
        for (let i = 0; i < a.length - 1; i += 2) {
          if (a[i].t !== 'var') throw new FormulaError(`${n.name}(): ${i + 1}. argument must be a name`);
          check(a[i + 1], inner);
          inner.add((a[i] as { name: string }).name);
        }
        check(a[a.length - 1], inner);
        return;
      }
      n.args.forEach((x) => check(x, vars));
    }
  }
}

// ------------------------------------------------------------ evaluation

export type FormulaCtx = {
  prop: (name: string, pageId?: string) => unknown;
  now: () => Date;
  pageTitle: (id: string) => string;
  rowId?: string;
};

type Env = { vars: Map<string, unknown>; ctx: FormulaCtx };

export function evalFormula(n: FNode, ctx: FormulaCtx): unknown {
  return ev(n, { vars: new Map(), ctx });
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function text(v: unknown, env?: Env): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? String(Math.round(v * 1e12) / 1e12) : '';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (v instanceof FDate) {
    const one = (d: Date) => fmtDate(d, v.time ? 'MMMM D, YYYY h:mm A' : 'MMMM D, YYYY');
    return v.end ? `${one(v.start)} → ${one(v.end)}` : one(v.start);
  }
  if (v instanceof FPage) return env ? env.ctx.pageTitle(v.id) : v.id;
  if (Array.isArray(v)) return v.map((x) => text(x, env)).join(', ');
  return String(v);
}

function num(v: unknown): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v === null || v === undefined || v === '') return 0;
  if (v instanceof FDate) return v.start.getTime();
  const n = Number(v);
  if (Number.isNaN(n)) throw new FormulaError(`"${text(v)}" is not a number`);
  return n;
}

function truthy(v: unknown): boolean {
  if (Array.isArray(v)) return v.length > 0;
  return !!v;
}

function isEmpty(v: unknown): boolean {
  return v === null || v === undefined || v === '' || v === 0 || v === false || (Array.isArray(v) && v.length === 0);
}

function date(v: unknown): FDate {
  if (v instanceof FDate) return v;
  if (typeof v === 'number') return new FDate(new Date(v), true);
  if (typeof v === 'string') return parseDate(v);
  throw new FormulaError('Expected a date');
}

function parseDate(s: string): FDate {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(s.trim());
  if (!m) throw new FormulaError(`"${s}" is not a date (use YYYY-MM-DD)`);
  if (m[7]) return new FDate(new Date(s.trim().replace(' ', 'T')), true);
  return new FDate(new Date(+m[1], +m[2] - 1, +m[3], m[4] ? +m[4] : 0, m[5] ? +m[5] : 0, m[6] ? +m[6] : 0), !!m[4]);
}

function eq(a: unknown, b: unknown): boolean {
  if (a instanceof FDate && b instanceof FDate) return a.start.getTime() === b.start.getTime();
  if (a instanceof FPage && b instanceof FPage) return a.id === b.id;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => eq(x, b[i]));
  if ((a === null || a === undefined) && (b === null || b === undefined)) return true;
  return a === b;
}

function cmp(a: unknown, b: unknown): number {
  if (a instanceof FDate || b instanceof FDate) return date(a).start.getTime() - date(b).start.getTime();
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
  return num(a) - num(b);
}

function ev(n: FNode, env: Env): unknown {
  switch (n.t) {
    case 'num':
      return n.v;
    case 'str':
      return n.v;
    case 'bool':
      return n.v;
    case 'list':
      return n.items.map((x) => ev(x, env));
    case 'var':
      if (!env.vars.has(n.name)) throw new FormulaError(`Unknown name "${n.name}"`);
      return env.vars.get(n.name);
    case 'cond':
      return truthy(ev(n.c, env)) ? ev(n.a, env) : ev(n.b, env);
    case 'un': {
      const a = ev(n.a, env);
      return n.op === '-' ? -num(a) : !truthy(a);
    }
    case 'bin': {
      if (n.op === 'and') return truthy(ev(n.a, env)) && truthy(ev(n.b, env));
      if (n.op === 'or') return truthy(ev(n.a, env)) || truthy(ev(n.b, env));
      const a = ev(n.a, env), b = ev(n.b, env);
      switch (n.op) {
        case '+':
          if (typeof a === 'string' || typeof b === 'string') return text(a, env) + text(b, env);
          if (Array.isArray(a) && Array.isArray(b)) return [...a, ...b];
          return num(a) + num(b);
        case '-':
          return num(a) - num(b);
        case '*':
          return num(a) * num(b);
        case '/':
          return num(b) === 0 ? null : num(a) / num(b);
        case '%':
          return num(b) === 0 ? null : num(a) % num(b);
        case '^':
          return Math.pow(num(a), num(b));
        case '==':
          return eq(a, b);
        case '!=':
          return !eq(a, b);
        case '<':
          return cmp(a, b) < 0;
        case '>':
          return cmp(a, b) > 0;
        case '<=':
          return cmp(a, b) <= 0;
        case '>=':
          return cmp(a, b) >= 0;
      }
      throw new FormulaError(`Unknown operator ${n.op}`);
    }
    case 'call': {
      if (LAZY.has(n.name)) return lazy(n.name, n.args, env);
      const fn = FUNCTIONS[n.name];
      if (!fn) throw new FormulaError(`Unknown function "${n.name}"`);
      return fn(n.args.map((a) => ev(a, env)), env);
    }
  }
}

const LAZY = new Set(['if', 'ifs', 'let', 'lets', 'map', 'filter', 'find', 'findIndex', 'some', 'every', 'and', 'or']);

function lazy(name: string, args: FNode[], env: Env): unknown {
  const sub = (vars: Record<string, unknown>): Env => ({ vars: new Map([...env.vars, ...Object.entries(vars)]), ctx: env.ctx });
  switch (name) {
    case 'if':
      if (args.length !== 3) throw new FormulaError('if() needs a condition, a value if true and a value if false');
      return truthy(ev(args[0], env)) ? ev(args[1], env) : ev(args[2], env);
    case 'ifs': {
      for (let i = 0; i + 1 < args.length; i += 2) if (truthy(ev(args[i], env))) return ev(args[i + 1], env);
      return args.length % 2 ? ev(args[args.length - 1], env) : null;
    }
    case 'and':
      return args.every((a) => truthy(ev(a, env)));
    case 'or':
      return args.some((a) => truthy(ev(a, env)));
    case 'let':
    case 'lets': {
      let e = env;
      for (let i = 0; i < args.length - 1; i += 2) e = { vars: new Map([...e.vars, [(args[i] as { name: string }).name, ev(args[i + 1], e)]]), ctx: env.ctx };
      return ev(args[args.length - 1], e);
    }
    default: {
      const list = ev(args[0], env);
      if (!Array.isArray(list)) throw new FormulaError(`${name}() works on a list`);
      const body = args[1];
      if (!body) throw new FormulaError(`${name}() needs an expression using current`);
      const each = (x: unknown, i: number) => ev(body, sub({ current: x, index: i }));
      switch (name) {
        case 'map':
          return list.map(each);
        case 'filter':
          return list.filter((x, i) => truthy(each(x, i)));
        case 'find':
          return list.find((x, i) => truthy(each(x, i))) ?? null;
        case 'findIndex':
          return list.findIndex((x, i) => truthy(each(x, i)));
        case 'some':
          return list.some((x, i) => truthy(each(x, i)));
        case 'every':
          return list.every((x, i) => truthy(each(x, i)));
      }
    }
  }
  return null;
}

// ------------------------------------------------------------ dates

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

export function fmtDate(d: Date, f: string): string {
  return f.replace(/\[([^\]]*)]|YYYY|YY|Y|MMMM|MMM|MM|M|Do|DD|D|dddd|ddd|HH|H|hh|h|mm|m|ss|A|a/g, (t, lit) => {
    if (lit !== undefined) return lit;
    const h = d.getHours();
    switch (t) {
      case 'YYYY':
      case 'Y':
        return String(d.getFullYear());
      case 'YY':
        return pad(d.getFullYear() % 100);
      case 'MMMM':
        return MONTHS[d.getMonth()];
      case 'MMM':
        return MONTHS[d.getMonth()].slice(0, 3);
      case 'MM':
        return pad(d.getMonth() + 1);
      case 'M':
        return String(d.getMonth() + 1);
      case 'Do': {
        const n = d.getDate(), s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th';
        return n + s;
      }
      case 'DD':
        return pad(d.getDate());
      case 'D':
        return String(d.getDate());
      case 'dddd':
        return DAYS[d.getDay()];
      case 'ddd':
        return DAYS[d.getDay()].slice(0, 3);
      case 'HH':
        return pad(h);
      case 'H':
        return String(h);
      case 'hh':
        return pad(h % 12 || 12);
      case 'h':
        return String(h % 12 || 12);
      case 'mm':
        return pad(d.getMinutes());
      case 'm':
        return String(d.getMinutes());
      case 'ss':
        return pad(d.getSeconds());
      case 'A':
        return h < 12 ? 'AM' : 'PM';
      case 'a':
        return h < 12 ? 'am' : 'pm';
    }
    return t;
  });
}

const UNITS = ['years', 'quarters', 'months', 'weeks', 'days', 'hours', 'minutes', 'seconds', 'milliseconds'];
function unit(u: unknown): string {
  const s = String(u ?? '').toLowerCase();
  const full = UNITS.find((x) => x === s || x === s + 's' || (s.length === 1 && x[0] === s && s !== 'm'));
  if (!full) throw new FormulaError(`Unknown unit "${s}" (use ${UNITS.slice(0, 7).join(', ')})`);
  return full;
}

function addTo(d: Date, n: number, u: string): Date {
  const r = new Date(d.getTime());
  switch (u) {
    case 'years': {
      const day = r.getDate();
      r.setDate(1);
      r.setFullYear(r.getFullYear() + n);
      r.setDate(Math.min(day, new Date(r.getFullYear(), r.getMonth() + 1, 0).getDate()));
      break;
    }
    case 'quarters':
    case 'months': {
      // Jan 31 + 1 month = Feb 28 (the last day of the month), not March 3.
      const day = r.getDate();
      r.setDate(1);
      r.setMonth(r.getMonth() + (u === 'quarters' ? 3 * n : n));
      r.setDate(Math.min(day, new Date(r.getFullYear(), r.getMonth() + 1, 0).getDate()));
      break;
    }
    case 'weeks': r.setDate(r.getDate() + 7 * n); break;
    case 'days': r.setDate(r.getDate() + n); break;
    case 'hours': r.setTime(r.getTime() + n * 3600000); break;
    case 'minutes': r.setTime(r.getTime() + n * 60000); break;
    case 'seconds': r.setTime(r.getTime() + n * 1000); break;
    case 'milliseconds': r.setTime(r.getTime() + n); break;
  }
  return r;
}

function between(a: Date, b: Date, u: string): number {
  const ms = a.getTime() - b.getTime();
  const trunc = (x: number) => (x < 0 ? Math.ceil(x) : Math.floor(x)) || 0;
  switch (u) {
    case 'years':
    case 'quarters':
    case 'months': {
      let m = (a.getFullYear() - b.getFullYear()) * 12 + (a.getMonth() - b.getMonth());
      // A month only counts once its day (and time) has been reached.
      if (m > 0 && addTo(b, m, 'months') > a) m--;
      if (m < 0 && addTo(b, m, 'months') < a) m++;
      return u === 'months' ? m : trunc(m / (u === 'years' ? 12 : 3));
    }
    case 'weeks': return trunc(ms / (7 * 86400000));
    case 'days': return trunc(ms / 86400000);
    case 'hours': return trunc(ms / 3600000);
    case 'minutes': return trunc(ms / 60000);
    case 'seconds': return trunc(ms / 1000);
    default: return ms;
  }
}

function isoWeek(d: Date): number {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil(((t.getTime() - y.getTime()) / 86400000 + 1) / 7);
}

// ------------------------------------------------------------ functions

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === null || v === undefined ? [] : [v]);
const nums = (args: unknown[]) => args.flatMap((a) => list(a)).filter((x) => x !== null && x !== '').map(num);
function need(name: string, args: unknown[], n: number) {
  if (args.length < n) throw new FormulaError(`${name}() needs ${n} argument${n > 1 ? 's' : ''}`);
}
const re = (p: unknown) => {
  try {
    return new RegExp(text(p));
  } catch {
    throw new FormulaError(`"${text(p)}" is not a valid pattern`);
  }
};

const FUNCTIONS: Record<string, (a: unknown[], env: Env) => unknown> = {
  prop: (a, env) => {
    need('prop', a, 1);
    if (a.length > 1 && a[0] instanceof FPage) return env.ctx.prop(text(a[1]), a[0].id);
    if (a[0] instanceof FPage) throw new FormulaError('prop() needs a property name');
    return env.ctx.prop(text(a[0]));
  },
  // logic
  empty: (a) => isEmpty(a[0]),
  not: (a) => !truthy(a[0]),
  equal: (a) => eq(a[0], a[1]),
  unequal: (a) => !eq(a[0], a[1]),
  // text
  length: (a) => (Array.isArray(a[0]) ? a[0].length : text(a[0]).length),
  substring: (a) => text(a[0]).substring(num(a[1]), a[2] === undefined ? undefined : num(a[2])),
  contains: (a) => text(a[0]).includes(text(a[1])),
  test: (a) => re(a[1]).test(text(a[0])),
  match: (a) => text(a[0]).match(new RegExp(re(a[1]).source, 'g')) ?? [],
  replace: (a) => text(a[0]).replace(re(a[1]), text(a[2])),
  replaceAll: (a) => text(a[0]).replace(new RegExp(re(a[1]).source, 'g'), text(a[2])),
  lower: (a) => text(a[0]).toLowerCase(),
  upper: (a) => text(a[0]).toUpperCase(),
  repeat: (a) => text(a[0]).repeat(Math.max(0, Math.min(10000, num(a[1])))),
  padStart: (a) => text(a[0]).padStart(num(a[1]), a[2] === undefined ? ' ' : text(a[2])),
  padEnd: (a) => text(a[0]).padEnd(num(a[1]), a[2] === undefined ? ' ' : text(a[2])),
  trim: (a) => text(a[0]).trim(),
  link: (a) => text(a[0]),
  style: (a) => text(a[0]),
  unstyle: (a) => text(a[0]),
  format: (a, env) => text(a[0], env),
  formatNumber: (a) => {
    const n = num(a[0]);
    const f = text(a[1] ?? '').toLowerCase();
    if (f === 'percent') return `${Math.round(n * 1e8) / 1e6}%`;
    if (['dollar', 'euro', 'pound', 'yen'].includes(f)) return n.toLocaleString('en-US', { style: 'currency', currency: { dollar: 'USD', euro: 'EUR', pound: 'GBP', yen: 'JPY' }[f] });
    if (f === 'commas' || f === 'comma') return n.toLocaleString('en-US', { maximumFractionDigits: a[2] === undefined ? 10 : num(a[2]) });
    return String(n);
  },
  toNumber: (a) => {
    const v = a[0];
    if (v instanceof FDate) return v.start.getTime();
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (typeof v === 'number') return v;
    const m = /-?\d+(\.\d+)?/.exec(text(v));
    return m ? Number(m[0]) : null;
  },
  split: (a) => text(a[0]).split(a[1] === undefined ? '' : text(a[1])),
  concat: (a) => a.flatMap((x) => list(x)),
  join: (a, env) => list(a[0]).map((x) => text(x, env)).join(a[1] === undefined ? '' : text(a[1])),
  // numbers
  add: (a) => (typeof a[0] === 'string' || typeof a[1] === 'string' ? text(a[0]) + text(a[1]) : num(a[0]) + num(a[1])),
  subtract: (a) => num(a[0]) - num(a[1]),
  multiply: (a) => num(a[0]) * num(a[1]),
  divide: (a) => (num(a[1]) === 0 ? null : num(a[0]) / num(a[1])),
  mod: (a) => (num(a[1]) === 0 ? null : num(a[0]) % num(a[1])),
  pow: (a) => Math.pow(num(a[0]), num(a[1])),
  min: (a) => {
    const n = nums(a);
    return n.length ? Math.min(...n) : null;
  },
  max: (a) => {
    const n = nums(a);
    return n.length ? Math.max(...n) : null;
  },
  sum: (a) => nums(a).reduce((x, y) => x + y, 0),
  mean: (a) => {
    const n = nums(a);
    return n.length ? n.reduce((x, y) => x + y, 0) / n.length : null;
  },
  median: (a) => {
    const n = nums(a).sort((x, y) => x - y);
    if (!n.length) return null;
    const m = Math.floor(n.length / 2);
    return n.length % 2 ? n[m] : (n[m - 1] + n[m]) / 2;
  },
  abs: (a) => Math.abs(num(a[0])),
  round: (a) => {
    const p = a[1] === undefined ? 0 : num(a[1]);
    const f = Math.pow(10, p);
    const v = num(a[0]) * f;
    // Notion rounds halves away from zero: round(-0.5) is -1? Its docs only show round(-0.6) = -1.
    return (Math.sign(v) * Math.round(Math.abs(v))) / f || 0;
  },
  ceil: (a) => Math.ceil(num(a[0])),
  floor: (a) => Math.floor(num(a[0])),
  sqrt: (a) => Math.sqrt(num(a[0])),
  cbrt: (a) => Math.cbrt(num(a[0])),
  exp: (a) => Math.exp(num(a[0])),
  ln: (a) => Math.log(num(a[0])),
  log10: (a) => Math.log10(num(a[0])),
  log2: (a) => Math.log2(num(a[0])),
  sign: (a) => Math.sign(num(a[0])),
  pi: () => Math.PI,
  e: () => Math.E,
  // dates
  now: (_a, env) => new FDate(env.ctx.now(), true),
  today: (_a, env) => {
    const d = env.ctx.now();
    return new FDate(new Date(d.getFullYear(), d.getMonth(), d.getDate()), false);
  },
  parseDate: (a) => parseDate(text(a[0])),
  minute: (a) => date(a[0]).start.getMinutes(),
  hour: (a) => date(a[0]).start.getHours(),
  day: (a) => date(a[0]).start.getDay() || 7,
  date: (a) => date(a[0]).start.getDate(),
  week: (a) => isoWeek(date(a[0]).start),
  month: (a) => date(a[0]).start.getMonth() + 1,
  year: (a) => date(a[0]).start.getFullYear(),
  dateAdd: (a) => {
    need('dateAdd', a, 3);
    const d = date(a[0]);
    const u = unit(a[2]);
    return new FDate(addTo(d.start, num(a[1]), u), d.time || ['hours', 'minutes', 'seconds', 'milliseconds'].includes(u), d.end ? addTo(d.end, num(a[1]), u) : undefined);
  },
  dateSubtract: (a) => {
    need('dateSubtract', a, 3);
    const d = date(a[0]);
    const u = unit(a[2]);
    return new FDate(addTo(d.start, -num(a[1]), u), d.time || ['hours', 'minutes', 'seconds', 'milliseconds'].includes(u), d.end ? addTo(d.end, -num(a[1]), u) : undefined);
  },
  dateBetween: (a) => {
    need('dateBetween', a, 3);
    if (a[0] === null || a[1] === null) return null;
    return between(date(a[0]).start, date(a[1]).start, unit(a[2]));
  },
  dateRange: (a) => {
    const s = date(a[0]), e = date(a[1]);
    return new FDate(s.start, s.time || e.time, e.end ?? e.start);
  },
  dateStart: (a) => {
    const d = date(a[0]);
    return new FDate(d.start, d.time);
  },
  dateEnd: (a) => {
    const d = date(a[0]);
    return new FDate(d.end ?? d.start, d.time);
  },
  timestamp: (a) => date(a[0]).start.getTime(),
  fromTimestamp: (a) => new FDate(new Date(num(a[0])), true),
  formatDate: (a) => {
    if (a[0] === null || a[0] === undefined) return '';
    const d = date(a[0]);
    const f = a[1] === undefined ? (d.time ? 'MMMM D, YYYY h:mm A' : 'MMMM D, YYYY') : text(a[1]);
    return d.end ? `${fmtDate(d.start, f)} → ${fmtDate(d.end, f)}` : fmtDate(d.start, f);
  },
  // lists
  at: (a) => list(a[0])[num(a[1]) < 0 ? list(a[0]).length + num(a[1]) : num(a[1])] ?? null,
  first: (a) => list(a[0])[0] ?? null,
  last: (a) => list(a[0]).at(-1) ?? null,
  slice: (a) => (Array.isArray(a[0]) ? a[0].slice(num(a[1]), a[2] === undefined ? undefined : num(a[2])) : text(a[0]).slice(num(a[1]), a[2] === undefined ? undefined : num(a[2]))),
  sort: (a) => [...list(a[0])].sort((x, y) => cmp(x, y)),
  reverse: (a) => [...list(a[0])].reverse(),
  unique: (a) => list(a[0]).filter((x, i, all) => all.findIndex((y) => eq(x, y)) === i),
  includes: (a) => list(a[0]).some((x) => eq(x, a[1])),
  flat: (a) => list(a[0]).flat(),
  count: (a) => list(a[0]).length,
  // people and pages
  name: (a, env) => text(a[0], env),
  email: () => '',
  id: (a, env) => (a[0] instanceof FPage ? a[0].id : env.ctx.rowId ?? ''),
  title: (a, env) => (a[0] instanceof FPage ? env.ctx.pageTitle(a[0].id) : text(a[0], env)),
};

/** Names of every function, for the formula editor's help list. */
export const FUNCTION_NAMES = [...Object.keys(FUNCTIONS), ...LAZY].filter((n) => n !== 'title' && n !== 'count').sort();
