// Database engine shared by the server (CSV/Markdown mirror, export), the browser and the preview.
// Column types, computed values (formula, rollup, created/edited time), filters, sorts, groups
// and column calculations. No Node or DOM imports.
import { parseFormula, evalFormula, type FNode, FDate, FPage, FormulaError } from './formula.js';

export type ColumnType =
  | 'title' | 'text' | 'number' | 'checkbox' | 'date' | 'select' | 'multi_select' | 'status' | 'person'
  | 'files' | 'url' | 'email' | 'phone' | 'relation' | 'rollup' | 'formula' | 'created_time' | 'edited_time'
  | 'created_by' | 'edited_by' | 'unique_id' | 'button' | 'verification' | 'place';

/** Every column type, in the order the "Property type" menu lists them. */
export const COLUMN_TYPES: ColumnType[] = ['title', 'text', 'number', 'checkbox', 'date', 'select', 'multi_select', 'status', 'person', 'files', 'url', 'email', 'phone', 'relation', 'rollup', 'formula', 'created_time', 'edited_time', 'created_by', 'edited_by', 'unique_id', 'button', 'verification', 'place'];

/**
 * A button's action, run in order:
 * - set a property of the row (value '@me' = whoever clicks, '@now' = the time of the click)
 * - add a row to a database ('' = this one), with a title
 * - tell the people in one of the row's Person properties (an Inbox item with the message)
 * - open the row's page or a link
 */
export type ButtonAction =
  | { kind?: 'set'; col: string; value: PropValue }
  | { kind: 'add_row'; db: string; title: string }
  | { kind: 'notify'; col: string; message: string }
  | { kind: 'open'; url: string };
export const isSetAction = (a: ButtonAction): a is { kind?: 'set'; col: string; value: PropValue } => !a.kind || a.kind === 'set';

export type StatusGroup = 'todo' | 'doing' | 'done';
export type NumberFormat = 'number' | 'comma' | 'percent' | 'dollar' | 'euro' | 'pound' | 'yen';
export type RollupFn =
  | 'show_original' | 'show_unique' | 'count' | 'count_values' | 'count_unique' | 'count_empty' | 'count_not_empty'
  | 'percent_empty' | 'percent_not_empty' | 'sum' | 'average' | 'median' | 'min' | 'max' | 'range'
  | 'earliest' | 'latest' | 'date_range' | 'checked' | 'unchecked' | 'percent_checked' | 'percent_unchecked';

export type Column = {
  id: string;
  name: string;
  type: ColumnType;
  /** select, multi_select, status */
  options?: string[];
  /** status: which group each option belongs to */
  groups?: Record<string, StatusGroup>;
  /** select, multi_select, status: options renamed in this save, old name to new. The server
   *  updates every row that uses them, then drops this field; it is never stored. */
  renames?: Record<string, string>;
  /** relation: the database whose rows this column links to */
  relation?: string;
  /** relation: the paired column in the other database (two-way relation) */
  backCol?: string;
  /** relation: ask the server to create the paired column (set by the column editor) */
  twoWay?: boolean;
  /** relation: the name for the paired column the server creates (only sent with twoWay; never stored) */
  backName?: string;
  /** relation to this same database: the "Parent item" of Notion-style sub-items. Tables nest each
   *  row under its parent; the paired column lists a row's sub-items. */
  subItems?: boolean;
  /** formula: Notion-style expression, e.g. prop("Price") * prop("Qty") */
  formula?: string;
  /** rollup: relation column in this database, column in the linked database, and what to compute */
  rollup?: { rel: string; target: string; fn: RollupFn };
  /** number (and number results of formula/rollup) */
  format?: NumberFormat;
  /** unique_id: text shown before the number, e.g. "TASK" for TASK-12 */
  prefix?: string;
  /** button: what a click does; confirm: a question asked first */
  button?: { label: string; actions: ButtonAction[]; confirm?: string };
  /** date: remind people `before` minutes ahead of each row's date. A day with no time counts as 9:00
   *  in `tz` (the time zone of whoever turned it on). Who: the row's Person values, else its creator. */
  remind?: { before: number; tz: string };
};

export type FileRef = { name: string; url: string };
/** A verified page: who verified it ("user:<id>" or a name), when, and until which day (null: no end). Unverified is null. */
export type Verification = { by: string | null; at: string; until: string | null };
/** A place: the address as written, and where it is when known. */
export type Place = { address: string; lat?: number; lon?: number };
export type PropValue = string | number | boolean | string[] | FileRef[] | Verification | Place | null;

export const isVerification = (v: unknown): v is Verification => !!v && typeof v === 'object' && !Array.isArray(v) && typeof (v as Verification).at === 'string';
export const isPlace = (v: unknown): v is Place => !!v && typeof v === 'object' && !Array.isArray(v) && typeof (v as Place).address === 'string';
/** Verified, Expired (its end date has passed) or null (not verified). */
export function verificationState(v: unknown, now: Date): 'Verified' | 'Expired' | null {
  if (!isVerification(v)) return null;
  if (v.until && v.until < ymd(now)) return 'Expired';
  return 'Verified';
}
/** "Verified by Ana until 2026-12-23", with "(expired)" once the end date has passed. */
export function verificationText(v: unknown, nameOf: (x: string) => string, now: Date): string {
  if (!isVerification(v)) return '';
  const who = v.by ? ` by ${nameOf(v.by)}` : '';
  const until = v.until ? ` until ${dateText(v.until)}` : '';
  return `Verified${who}${until}${verificationState(v, now) === 'Expired' ? ' (expired)' : ''}`;
}
/** A map of the place (OpenStreetMap): its point when known, else a search for the address. */
export function placeLink(p: Place): string {
  if (typeof p.lat === 'number' && typeof p.lon === 'number') return `https://www.openstreetmap.org/?mlat=${p.lat}&mlon=${p.lon}#map=16/${p.lat}/${p.lon}`;
  return `https://www.openstreetmap.org/search?query=${encodeURIComponent(p.address)}`;
}

export type FilterOp =
  | 'contains' | 'not_contains' | 'is' | 'is_not' | 'starts_with' | 'ends_with' | 'empty' | 'not_empty'
  | 'eq' | 'ne' | 'gt' | 'lt' | 'ge' | 'le' | 'checked' | 'unchecked'
  | 'before' | 'after' | 'on_or_before' | 'on_or_after' | 'within' | 'group_is';
export type FilterRule = { col: string; op: FilterOp; value?: string | number | null };
export type FilterGroup = { mode: 'and' | 'or'; rules: (FilterRule | FilterGroup)[] };
export type SortRule = { col: string; dir: 1 | -1 };
export type ViewType = 'table' | 'board' | 'calendar' | 'list' | 'gallery' | 'timeline' | 'chart' | 'map';
export const VIEW_TYPES: ViewType[] = ['table', 'board', 'calendar', 'list', 'gallery', 'timeline', 'chart', 'map'];

export type View = {
  id: string;
  name: string;
  type: ViewType;
  /** board lanes; table/list/gallery groups */
  groupBy?: string;
  /** keys of groups folded shut in this view (Group.key) */
  collapsed?: string[];
  /** calendar day / timeline start */
  dateCol?: string;
  /** timeline end (optional; a date range in dateCol also works) */
  endCol?: string;
  /** old single sort, still read */
  sort?: SortRule | null;
  sorts?: SortRule[];
  /** quick text search */
  filter?: string;
  /** property filters, Notion-style, one level of groups */
  where?: FilterGroup | null;
  /** columns hidden in this view (table/list/gallery/board cards) */
  hidden?: string[];
  /** table footer calculations, column id -> function */
  calcs?: Record<string, RollupFn>;
  /** gallery card image: 'cover' or a files column id */
  preview?: string;
  /** chart */
  chart?: { kind: 'bar' | 'hbar' | 'line' | 'donut'; x: string; y?: string; agg?: 'count' | 'sum' | 'average' | 'min' | 'max' };
  /** timeline zoom */
  scale?: 'day' | 'week' | 'month';
  /** map: the Place column whose points it shows */
  placeCol?: string;
  /** table: the first column stays in place when scrolling sideways */
  freeze?: boolean;
  /** table: conditional colors, first matching rule wins (Notion's "Conditional color") */
  colors?: ColorRule[];
};
export const TINTS = ['gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red'] as const;
export type Tint = (typeof TINTS)[number];
export type ColorRule = { rule: FilterRule; color: Tint };

export type DbRow = {
  id: string;
  title: string;
  icon?: string | null;
  cover?: string | null;
  props: Record<string, any>;
  created_at: number;
  updated_at: number;
  /** user ids of who made the row and who changed it last (null: unknown, e.g. made before this was kept) */
  created_by?: string | null;
  edited_by?: string | null;
};
export type DbInfo = { id: string; title: string; schema: Column[]; rows: DbRow[] };

export const COMPUTED: ColumnType[] = ['formula', 'rollup', 'created_time', 'edited_time', 'created_by', 'edited_by'];
export const isComputed = (c: Column) => COMPUTED.includes(c.type);
/** Values nobody types in: computed, numbered by the server (unique ID), or a button. */
export const isReadOnly = (c: Column) => isComputed(c) || c.type === 'unique_id' || c.type === 'button';
/** Columns whose values are people (accounts or typed names). */
export const isPersonCol = (c: Column) => c.type === 'person' || c.type === 'created_by' || c.type === 'edited_by';
/** A unique ID as shown: "TASK-12", or "12" with no prefix. */
export const uniqueIdText = (col: Column, v: unknown) => (typeof v === 'number' ? (col.prefix ? `${col.prefix}-${v}` : String(v)) : '');

export const STATUS_DEFAULT: { options: string[]; groups: Record<string, StatusGroup> } = {
  options: ['Not started', 'In progress', 'Done'],
  groups: { 'Not started': 'todo', 'In progress': 'doing', Done: 'done' },
};
/** Columns a database made with "New database" starts with: a name, where it stands, and when. */
export function starterSchema(): Column[] {
  return [
    { id: 'title', name: 'Name', type: 'title' },
    { id: 'status', name: 'Status', type: 'status', options: [...STATUS_DEFAULT.options], groups: { ...STATUS_DEFAULT.groups } },
    { id: 'date', name: 'Date', type: 'date' },
  ];
}
export const STATUS_GROUP_LABEL: Record<StatusGroup, string> = { todo: 'To-do', doing: 'In progress', done: 'Complete' };

export function statusGroup(col: Column, v: unknown): StatusGroup | null {
  if (typeof v !== 'string' || !v) return null;
  return col.groups?.[v] ?? 'todo';
}

// ---------------------------------------------------------------- dates

const pad = (n: number) => String(n).padStart(2, '0');
export const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const ymdhm = (d: Date) => `${ymd(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** Parse one stored date ("2026-01-05", "2026-01-05T09:30") as local time. */
export function parseDay(s: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(s.trim());
  if (!m) return null;
  return new Date(+m[1], +m[2] - 1, +m[3], m[4] ? +m[4] : 0, m[5] ? +m[5] : 0);
}

/** A stored date value is "start" or "start/end" (ISO 8601 interval). */
export function splitRange(v: unknown): { start: string; end?: string } | null {
  if (typeof v !== 'string' || !v.trim()) return null;
  const [start, end] = v.split('/');
  if (!parseDay(start)) return null;
  return end && parseDay(end) ? { start, end } : { start };
}

export function dateText(v: string): string {
  const r = splitRange(v);
  if (!r) return v;
  const one = (s: string) => s.replace('T', ' ');
  return r.end ? `${one(r.start)} → ${one(r.end)}` : one(r.start);
}

const toStored = (d: FDate): string => {
  const f = d.time ? ymdhm : ymd;
  return d.end ? `${f(d.start)}/${f(d.end)}` : f(d.start);
};

// ---------------------------------------------------------------- computing values

/**
 * Computes every value of a set of databases. Raw values come from row props; formula, rollup,
 * created and edited time are computed. Results are plain JSON (dates as stored strings, lists of
 * linked pages as titles) so they can be shown, filtered, sorted and written to CSV the same way.
 */
export class Computer {
  private dbs = new Map<string, DbInfo>();
  private rowDb = new Map<string, DbInfo>();
  private rowById = new Map<string, DbRow>();
  private parsed = new Map<string, FNode | FormulaError>();
  private memo = new Map<string, unknown>();
  private busy = new Set<string>();

  private people = new Map<string, string>();

  /**
   * people: names of the workspace's people by user id. A person value is either a person's
   * account ("user:<id>", shown by their current name) or a plain name typed in.
   */
  /** The person looking: their user id, for the "Me" filter. */
  me: string | null = null;

  constructor(dbs: DbInfo[], private now: () => Date = () => new Date(), people?: Record<string, string> | Map<string, string>) {
    if (people) this.people = people instanceof Map ? people : new Map(Object.entries(people));
    for (const d of dbs) {
      this.dbs.set(d.id, d);
      for (const r of d.rows) {
        this.rowDb.set(r.id, d);
        this.rowById.set(r.id, r);
      }
    }
  }

  db(id: string) {
    return this.dbs.get(id);
  }
  /** The database a row belongs to. */
  dbOf(rowId: string) {
    return this.rowDb.get(rowId);
  }

  /** What a person value shows as: an account's current name, or the name as typed. */
  personName(x: string): string {
    if (!isUserRef(x)) return x;
    return this.people.get(x.slice(USER_PREFIX.length)) ?? 'Removed person';
  }

  /** A cell's value ready to show or compare as text: person accounts become their names. */
  display(col: Column, v: unknown): unknown {
    if (isPersonCol(col)) return asList(v).map((x) => this.personName(x));
    if (col.type === 'verification') return verificationState(v, this.now());
    if (col.type === 'place') return isPlace(v) ? v.address : typeof v === 'string' ? v : null;
    return v;
  }
  row(id: string) {
    return this.rowById.get(id);
  }

  /** Error text for a formula column, or null when it parses. */
  formulaError(col: Column): string | null {
    const p = this.parse(col);
    return p instanceof FormulaError ? p.message : null;
  }

  private parse(col: Column): FNode | FormulaError {
    const key = col.id + '\u0000' + (col.formula ?? '');
    let p = this.parsed.get(key);
    if (!p) {
      try {
        p = parseFormula(col.formula ?? '');
      } catch (e) {
        p = e instanceof FormulaError ? e : new FormulaError(String(e));
      }
      this.parsed.set(key, p);
    }
    return p;
  }

  /** Display value of one cell (computed when the column is computed). */
  value(rowId: string, col: Column): unknown {
    const r = this.rowById.get(rowId);
    if (!r) return null;
    if (col.type === 'title') return r.title;
    if (col.type === 'created_time') return ymdhm(new Date(r.created_at));
    if (col.type === 'edited_time') return ymdhm(new Date(r.updated_at));
    if (col.type === 'created_by' || col.type === 'edited_by') {
      const who = col.type === 'created_by' ? r.created_by : r.edited_by;
      // Imported rows whose person has no account here keep the name Notion had.
      return who ? [USER_PREFIX + who] : asList(r.props[col.id]).length ? asList(r.props[col.id]) : null;
    }
    if (col.type === 'button') return null;
    if (col.type !== 'formula' && col.type !== 'rollup') return r.props[col.id] ?? null;
    const key = rowId + '\u0000' + col.id;
    if (this.memo.has(key)) return this.memo.get(key);
    if (this.busy.has(key)) return null; // a formula that refers to itself
    this.busy.add(key);
    let out: unknown = null;
    try {
      out = col.type === 'formula' ? this.toJson(this.formulaRaw(rowId, col)) : this.rollup(rowId, col);
    } catch {
      out = null;
    } finally {
      this.busy.delete(key);
    }
    this.memo.set(key, out);
    return out;
  }

  /** Formula result before conversion to JSON (dates and pages kept as objects). */
  private formulaRaw(rowId: string, col: Column): unknown {
    const p = this.parse(col);
    if (p instanceof FormulaError) return null;
    const db = this.rowDb.get(rowId);
    if (!db) return null;
    return evalFormula(p, {
      prop: (name: string, pageId?: string) => this.propForFormula(pageId ?? rowId, name),
      now: this.now,
      pageTitle: (id: string) => this.rowById.get(id)?.title ?? '',
      rowId,
    });
  }

  /** A property as formulas see it: numbers, booleans, dates, text, lists, pages. */
  private propForFormula(rowId: string, name: string): unknown {
    const db = this.rowDb.get(rowId);
    const r = this.rowById.get(rowId);
    if (!db || !r) return null;
    const col = db.schema.find((c) => c.name === name) ?? db.schema.find((c) => c.name.toLowerCase() === name.toLowerCase());
    if (!col) throw new FormulaError(`No property named "${name}"`);
    switch (col.type) {
      case 'title':
        return r.title;
      case 'number': {
        const v = r.props[col.id];
        return typeof v === 'number' ? v : v === null || v === undefined || v === '' ? null : Number(v);
      }
      case 'checkbox':
        return !!r.props[col.id];
      case 'date': {
        const s = splitRange(r.props[col.id]);
        if (!s) return null;
        return new FDate(parseDay(s.start)!, s.start.includes('T'), s.end ? parseDay(s.end)! : undefined);
      }
      case 'created_time':
        return new FDate(new Date(r.created_at), true);
      case 'edited_time':
        return new FDate(new Date(r.updated_at), true);
      case 'multi_select':
        return asList(r.props[col.id]);
      case 'person':
      case 'created_by':
      case 'edited_by':
        return asList(this.value(rowId, col)).map((x) => this.personName(x));
      case 'unique_id':
        return typeof r.props[col.id] === 'number' ? r.props[col.id] : null;
      case 'button':
        return null;
      case 'verification':
      case 'place':
        return this.display(col, r.props[col.id] ?? null);
      case 'files':
        return (Array.isArray(r.props[col.id]) ? r.props[col.id] : []).map((f: any) => (typeof f === 'string' ? f : f?.name ?? ''));
      case 'relation':
        return (Array.isArray(r.props[col.id]) ? r.props[col.id] : []).filter((id: string) => this.rowById.has(id)).map((id: string) => new FPage(id));
      case 'formula':
        this.value(rowId, col); // fills memo and guards cycles
        return this.formulaRaw(rowId, col);
      case 'rollup': {
        const v = this.value(rowId, col);
        if (typeof v === 'string' && splitRange(v)) {
          const s = splitRange(v)!;
          return new FDate(parseDay(s.start)!, s.start.includes('T'), s.end ? parseDay(s.end)! : undefined);
        }
        return v;
      }
      default: {
        const v = r.props[col.id];
        return v === undefined ? null : Array.isArray(v) ? v.join(', ') : v;
      }
    }
  }

  private toJson(v: unknown): unknown {
    if (v === null || v === undefined) return null;
    if (v instanceof FDate) return toStored(v);
    if (v instanceof FPage) return this.rowById.get(v.id)?.title ?? '';
    if (Array.isArray(v)) return v.map((x) => this.toJson(x)).map((x) => (x === null ? '' : typeof x === 'string' ? x : Array.isArray(x) ? x.join(', ') : String(x)));
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    return v;
  }

  private rollup(rowId: string, col: Column): unknown {
    const db = this.rowDb.get(rowId);
    const r = this.rowById.get(rowId);
    const cfg = col.rollup;
    if (!db || !r || !cfg) return null;
    const rel = db.schema.find((c) => c.id === cfg.rel && c.type === 'relation');
    if (!rel) return null;
    const target = this.dbs.get(rel.relation ?? '');
    if (!target) return null;
    const tcol = cfg.target === 'title' ? target.schema.find((c) => c.type === 'title') : target.schema.find((c) => c.id === cfg.target);
    if (!tcol) return null;
    const ids: string[] = (Array.isArray(r.props[rel.id]) ? r.props[rel.id] : []).filter((id: string) => this.rowById.has(id));
    // Linked rows' own relations show as titles, never as ids.
    const vals = ids.map((id) => {
      const v = this.value(id, tcol);
      if (isPersonCol(tcol)) return this.display(tcol, v);
      return tcol.type === 'relation' && Array.isArray(v) ? v.map((x) => this.rowById.get(String(x))?.title ?? '').filter(Boolean) : v;
    });
    return aggregate(cfg.fn, vals, kindOf(tcol, this, target));
  }
}

/** What kind of value a column holds, for filters, sorting and calculations. */
export type Kind = 'text' | 'number' | 'checkbox' | 'date' | 'select' | 'list';

export function kindOf(col: Column, comp?: Computer, db?: DbInfo): Kind {
  switch (col.type) {
    case 'number':
    case 'unique_id':
      return 'number';
    case 'checkbox':
      return 'checkbox';
    case 'date':
    case 'created_time':
    case 'edited_time':
      return 'date';
    case 'select':
    case 'status':
    case 'verification':
      return 'select';
    case 'multi_select':
    case 'person':
    case 'created_by':
    case 'edited_by':
    case 'relation':
    case 'files':
      return 'list';
    case 'rollup': {
      const fn = col.rollup?.fn;
      if (fn === 'show_original' || fn === 'show_unique') return 'list';
      if (fn === 'earliest' || fn === 'latest') return 'date';
      return 'number';
    }
    case 'formula': {
      if (!comp || !db) return 'text';
      for (const r of db.rows) {
        const v = comp.value(r.id, col);
        if (v === null || v === undefined || v === '') continue;
        if (typeof v === 'number') return 'number';
        if (typeof v === 'boolean') return 'checkbox';
        if (Array.isArray(v)) return 'list';
        if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?(\/\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?)?$/.test(v)) return 'date';
        return 'text';
      }
      return 'text';
    }
    default:
      return 'text';
  }
}

/** Filter value for a Person property meaning "whoever is looking". */
export const ME = '@me';

/** A person value that points at an account: "user:<id>". */
export const USER_PREFIX = 'user:';
export const isUserRef = (x: unknown): boolean => typeof x === 'string' && x.startsWith(USER_PREFIX) && x.length > USER_PREFIX.length;

export function asList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => (typeof x === 'string' ? x : x && typeof x === 'object' && 'name' in x ? String((x as any).name) : String(x)));
  if (typeof v === 'string' && v.trim()) return v.split(',').map((s) => s.trim()).filter(Boolean);
  return [];
}

const isEmpty = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

/** Rollup functions and table-footer calculations. */
export function aggregate(fn: RollupFn, vals: unknown[], kind: Kind): unknown {
  const flat = vals.flatMap((v) => (Array.isArray(v) ? v : [v]));
  const nonEmpty = flat.filter((v) => !isEmpty(v));
  const nums = nonEmpty.map((v) => (typeof v === 'number' ? v : typeof v === 'boolean' ? NaN : Number(v))).filter((n) => Number.isFinite(n));
  const days = nonEmpty
    .map((v) => (typeof v === 'string' ? splitRange(v) : null))
    .filter(Boolean)
    .flatMap((r) => [parseDay(r!.start)!, ...(r!.end ? [parseDay(r!.end)!] : [])]);
  const total = vals.length;
  const round = (n: number) => Math.round(n * 1e10) / 1e10;
  switch (fn) {
    case 'show_original':
      return flat.filter((v) => !isEmpty(v)).map((v) => (typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v)));
    case 'show_unique':
      return [...new Set(flat.filter((v) => !isEmpty(v)).map(String))];
    case 'count':
      return total;
    case 'count_values':
      return nonEmpty.length;
    case 'count_unique':
      return new Set(nonEmpty.map((v) => JSON.stringify(v))).size;
    case 'count_empty':
      return vals.filter((v) => isEmpty(v) || v === false).length;
    case 'count_not_empty':
      return vals.filter((v) => !isEmpty(v) && v !== false).length;
    case 'percent_empty':
      return total ? round(vals.filter((v) => isEmpty(v) || v === false).length / total) : 0;
    case 'percent_not_empty':
      return total ? round(vals.filter((v) => !isEmpty(v) && v !== false).length / total) : 0;
    case 'sum':
      return round(nums.reduce((a, b) => a + b, 0));
    case 'average':
      return nums.length ? round(nums.reduce((a, b) => a + b, 0) / nums.length) : null;
    case 'median': {
      if (!nums.length) return null;
      const s = [...nums].sort((a, b) => a - b);
      const m = Math.floor(s.length / 2);
      return s.length % 2 ? s[m] : round((s[m - 1] + s[m]) / 2);
    }
    case 'min':
      return kind === 'date' ? fmtDayList(days, 'min') : nums.length ? Math.min(...nums) : null;
    case 'max':
      return kind === 'date' ? fmtDayList(days, 'max') : nums.length ? Math.max(...nums) : null;
    case 'range':
      return nums.length ? round(Math.max(...nums) - Math.min(...nums)) : null;
    case 'earliest':
      return fmtDayList(days, 'min');
    case 'latest':
      return fmtDayList(days, 'max');
    case 'date_range': {
      if (!days.length) return null;
      const t = days.map((d) => d.getTime());
      return Math.round((Math.max(...t) - Math.min(...t)) / 86400000);
    }
    case 'checked':
      return vals.filter((v) => v === true).length;
    case 'unchecked':
      return vals.filter((v) => v !== true).length;
    case 'percent_checked':
      return total ? round(vals.filter((v) => v === true).length / total) : 0;
    case 'percent_unchecked':
      return total ? round(vals.filter((v) => v !== true).length / total) : 0;
  }
  return null;
}

function fmtDayList(days: Date[], which: 'min' | 'max'): string | null {
  if (!days.length) return null;
  const d = days.reduce((a, b) => ((which === 'min' ? b < a : b > a) ? b : a));
  return d.getHours() || d.getMinutes() ? ymdhm(d) : ymd(d);
}

export const ROLLUP_FNS: { v: RollupFn; label: string; kinds?: Kind[] }[] = [
  { v: 'show_original', label: 'Show original' },
  { v: 'show_unique', label: 'Show unique values' },
  { v: 'count', label: 'Count all' },
  { v: 'count_values', label: 'Count values' },
  { v: 'count_unique', label: 'Count unique values' },
  { v: 'count_empty', label: 'Count empty' },
  { v: 'count_not_empty', label: 'Count not empty' },
  { v: 'percent_empty', label: 'Percent empty' },
  { v: 'percent_not_empty', label: 'Percent not empty' },
  { v: 'sum', label: 'Sum', kinds: ['number'] },
  { v: 'average', label: 'Average', kinds: ['number'] },
  { v: 'median', label: 'Median', kinds: ['number'] },
  { v: 'min', label: 'Min', kinds: ['number', 'date'] },
  { v: 'max', label: 'Max', kinds: ['number', 'date'] },
  { v: 'range', label: 'Range', kinds: ['number'] },
  { v: 'earliest', label: 'Earliest date', kinds: ['date'] },
  { v: 'latest', label: 'Latest date', kinds: ['date'] },
  { v: 'date_range', label: 'Date range (days)', kinds: ['date'] },
  { v: 'checked', label: 'Checked', kinds: ['checkbox'] },
  { v: 'unchecked', label: 'Unchecked', kinds: ['checkbox'] },
  { v: 'percent_checked', label: 'Percent checked', kinds: ['checkbox'] },
  { v: 'percent_unchecked', label: 'Percent unchecked', kinds: ['checkbox'] },
];
export const isPercentFn = (fn?: RollupFn) => !!fn && fn.startsWith('percent_');

// ---------------------------------------------------------------- text

const CURRENCY: Partial<Record<NumberFormat, string>> = { dollar: 'USD', euro: 'EUR', pound: 'GBP', yen: 'JPY' };

export function formatNumber(n: number, format?: NumberFormat): string {
  if (!Number.isFinite(n)) return '';
  switch (format) {
    case 'comma':
      return n.toLocaleString('en-US', { maximumFractionDigits: 10 });
    case 'percent':
      return `${Math.round(n * 1e8) / 1e6}%`;
    case 'dollar':
    case 'euro':
    case 'pound':
    case 'yen':
      return n.toLocaleString('en-US', { style: 'currency', currency: CURRENCY[format] });
    default:
      return String(n);
  }
}

/** Plain text for a cell value, as used by CSV, Markdown front matter, cards and search. */
export function cellText(col: Column, v: unknown): string {
  if (v === null || v === undefined) return '';
  if (col.type === 'unique_id') return uniqueIdText(col, v);
  if (col.type === 'place') return isPlace(v) ? v.address : String(v);
  if (col.type === 'verification') {
    if (typeof v === 'string') return v; // already a state (filters, groups)
    if (!isVerification(v)) return '';
    return `Verified${v.until ? ` until ${dateText(v.until)}` : ''}`;
  }
  if (col.type === 'rollup' && isPercentFn(col.rollup?.fn) && typeof v === 'number') return formatNumber(v, 'percent');
  if (typeof v === 'number') return formatNumber(v, col.format);
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (Array.isArray(v)) return v.map((x) => (x && typeof x === 'object' ? (x as FileRef).name ?? '' : String(x))).join(', ');
  if (typeof v === 'string' && (col.type === 'date' || col.type === 'created_time' || col.type === 'edited_time')) return dateText(v);
  if (typeof v === 'string' && (col.type === 'formula' || col.type === 'rollup') && splitRange(v) && /^\d{4}-\d{2}-\d{2}/.test(v)) return dateText(v);
  return String(v);
}

// ---------------------------------------------------------------- filtering

export const OPS: Record<Kind, { op: FilterOp; label: string; needsValue: boolean }[]> = {
  text: [
    { op: 'contains', label: 'contains', needsValue: true },
    { op: 'not_contains', label: 'does not contain', needsValue: true },
    { op: 'is', label: 'is', needsValue: true },
    { op: 'is_not', label: 'is not', needsValue: true },
    { op: 'starts_with', label: 'starts with', needsValue: true },
    { op: 'ends_with', label: 'ends with', needsValue: true },
    { op: 'empty', label: 'is empty', needsValue: false },
    { op: 'not_empty', label: 'is not empty', needsValue: false },
  ],
  number: [
    { op: 'eq', label: '=', needsValue: true },
    { op: 'ne', label: '≠', needsValue: true },
    { op: 'gt', label: '>', needsValue: true },
    { op: 'lt', label: '<', needsValue: true },
    { op: 'ge', label: '≥', needsValue: true },
    { op: 'le', label: '≤', needsValue: true },
    { op: 'empty', label: 'is empty', needsValue: false },
    { op: 'not_empty', label: 'is not empty', needsValue: false },
  ],
  checkbox: [
    { op: 'checked', label: 'is checked', needsValue: false },
    { op: 'unchecked', label: 'is not checked', needsValue: false },
  ],
  select: [
    { op: 'is', label: 'is', needsValue: true },
    { op: 'is_not', label: 'is not', needsValue: true },
    { op: 'empty', label: 'is empty', needsValue: false },
    { op: 'not_empty', label: 'is not empty', needsValue: false },
  ],
  list: [
    { op: 'contains', label: 'contains', needsValue: true },
    { op: 'not_contains', label: 'does not contain', needsValue: true },
    { op: 'empty', label: 'is empty', needsValue: false },
    { op: 'not_empty', label: 'is not empty', needsValue: false },
  ],
  date: [
    { op: 'is', label: 'is', needsValue: true },
    { op: 'before', label: 'is before', needsValue: true },
    { op: 'after', label: 'is after', needsValue: true },
    { op: 'on_or_before', label: 'is on or before', needsValue: true },
    { op: 'on_or_after', label: 'is on or after', needsValue: true },
    { op: 'within', label: 'is within', needsValue: true },
    { op: 'empty', label: 'is empty', needsValue: false },
    { op: 'not_empty', label: 'is not empty', needsValue: false },
  ],
};
export const STATUS_OPS = [...OPS.select, { op: 'group_is' as FilterOp, label: 'is in group', needsValue: true }];

/** Relative dates a date filter can compare with, besides a fixed day. */
export const RELATIVE_DAYS: Record<string, (t: Date) => Date> = {
  today: (t) => t,
  tomorrow: (t) => addDays(t, 1),
  yesterday: (t) => addDays(t, -1),
  one_week_ago: (t) => addDays(t, -7),
  one_week_from_now: (t) => addDays(t, 7),
  one_month_ago: (t) => new Date(t.getFullYear(), t.getMonth() - 1, t.getDate()),
  one_month_from_now: (t) => new Date(t.getFullYear(), t.getMonth() + 1, t.getDate()),
};
export const WITHIN: Record<string, (t: Date) => [Date, Date]> = {
  past_week: (t) => [addDays(t, -7), t],
  past_month: (t) => [new Date(t.getFullYear(), t.getMonth() - 1, t.getDate()), t],
  past_year: (t) => [new Date(t.getFullYear() - 1, t.getMonth(), t.getDate()), t],
  next_week: (t) => [t, addDays(t, 7)],
  next_month: (t) => [t, new Date(t.getFullYear(), t.getMonth() + 1, t.getDate())],
  next_year: (t) => [t, new Date(t.getFullYear() + 1, t.getMonth(), t.getDate())],
  this_week: (t) => {
    const s = addDays(t, -((t.getDay() + 6) % 7));
    return [s, addDays(s, 6)];
  },
  this_month: (t) => [new Date(t.getFullYear(), t.getMonth(), 1), new Date(t.getFullYear(), t.getMonth() + 1, 0)],
};
function addDays(d: Date, n: number) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}
const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

function matchRule(rule: FilterRule, col: Column, v: unknown, kind: Kind, now: Date): boolean {
  const want = rule.value;
  const empty = isEmpty(v) || (kind === 'checkbox' && v !== true);
  if (rule.op === 'empty') return isEmpty(v);
  if (rule.op === 'not_empty') return !isEmpty(v);
  switch (kind) {
    case 'checkbox':
      return rule.op === 'checked' ? v === true : rule.op === 'unchecked' ? v !== true : true;
    case 'number': {
      if (want === null || want === undefined || want === '') return true;
      const n = typeof v === 'number' ? v : Number(v);
      const w = Number(want);
      if (isEmpty(v) || !Number.isFinite(n)) return rule.op === 'ne';
      return { eq: n === w, ne: n !== w, gt: n > w, lt: n < w, ge: n >= w, le: n <= w }[rule.op as 'eq'] ?? true;
    }
    case 'date': {
      if (want === null || want === undefined || want === '') return true;
      const r = splitRange(v);
      if (!r) return false;
      const a = dayStart(parseDay(r.start)!);
      const b = r.end ? dayStart(parseDay(r.end)!) : a;
      if (rule.op === 'within') {
        const w = WITHIN[String(want)];
        if (!w) return true;
        const [s, e] = w(now);
        return b >= dayStart(s) && a <= dayStart(e);
      }
      const ref = RELATIVE_DAYS[String(want)] ? RELATIVE_DAYS[String(want)](now) : parseDay(String(want));
      if (!ref) return true;
      const t = dayStart(ref);
      return { is: a <= t && t <= b, before: a < t, after: b > t, on_or_before: a <= t, on_or_after: b >= t }[rule.op as 'is'] ?? true;
    }
    case 'list': {
      if (want === null || want === undefined || want === '') return true;
      const items = asList(v).map((s) => s.toLowerCase());
      const w = String(want).toLowerCase();
      const has = items.some((s) => s === w || s.includes(w));
      return rule.op === 'not_contains' ? !has : has;
    }
    case 'select': {
      if (rule.op === 'group_is') return statusGroup(col, v) === want;
      if (want === null || want === undefined || want === '') return true;
      const s = typeof v === 'string' ? v : '';
      return rule.op === 'is_not' ? s !== want : s === want;
    }
    default: {
      if (want === null || want === undefined || want === '') return true;
      const s = (Array.isArray(v) ? v.join(', ') : String(v ?? '')).toLowerCase();
      const w = String(want).toLowerCase();
      if (empty && rule.op !== 'not_contains' && rule.op !== 'is_not') return false;
      return (
        { contains: s.includes(w), not_contains: !s.includes(w), is: s === w, is_not: s !== w, starts_with: s.startsWith(w), ends_with: s.endsWith(w) }[
          rule.op as 'contains'
        ] ?? true
      );
    }
  }
}

const isGroup = (x: FilterRule | FilterGroup): x is FilterGroup => 'rules' in x;

/** Rows that pass a view's quick search and property filters, sorted by its sorts. */
/** Whether a row passes a filter group (as a view's filter would show it). */
export function rowMatches(db: DbInfo, comp: Computer, g: FilterGroup, r: DbRow, now = new Date(), kinds?: Map<string, Kind>): boolean {
  const results = g.rules.map((x) => {
    if (isGroup(x)) return x.rules.length ? rowMatches(db, comp, x, r, now, kinds) : true;
    const col = db.schema.find((c) => c.id === x.col);
    if (!col) return true;
    if (isPersonCol(col) && x.value === ME && (x.op === 'contains' || x.op === 'not_contains')) {
      // "Me" means whoever is looking, so one saved view shows each person their own rows.
      const has = !!comp.me && asList(comp.value(r.id, col)).includes(USER_PREFIX + comp.me);
      return x.op === 'contains' ? has : !has;
    }
    return matchRule(x, col, comp.display(col, comp.value(r.id, col)), kinds?.get(col.id) ?? kindOf(col, comp, db), now);
  });
  return g.mode === 'or' ? results.some(Boolean) : results.every(Boolean);
}

/** A table row's color: the first conditional color rule it matches (a rule on a removed property never matches). */
export function rowTint(db: DbInfo, comp: Computer, colors: ColorRule[] | undefined, r: DbRow, now = new Date()): Tint | null {
  for (const c of colors ?? []) {
    if (!TINTS.includes(c.color) || !db.schema.some((col) => col.id === c.rule.col)) continue;
    if (rowMatches(db, comp, { mode: 'and', rules: [c.rule] }, r, now)) return c.color;
  }
  return null;
}

export function applyView(db: DbInfo, comp: Computer, view: Partial<View>, now = new Date()): DbRow[] {
  const kinds = new Map(db.schema.map((c) => [c.id, kindOf(c, comp, db)]));
  let rows = db.rows;
  const q = (view.filter ?? '').trim().toLowerCase();
  if (q) {
    rows = rows.filter((r) => r.title.toLowerCase().includes(q) || db.schema.some((c) => c.type !== 'title' && cellText(c, comp.display(c, comp.value(r.id, c))).toLowerCase().includes(q)));
  }
  const where = view.where;
  if (where && where.rules.length) rows = rows.filter((r) => rowMatches(db, comp, where, r, now, kinds));
  const sorts = view.sorts?.length ? view.sorts : view.sort ? [view.sort] : [];
  if (sorts.length) {
    const cols = sorts.map((s) => ({ s, col: db.schema.find((c) => c.id === s.col) })).filter((x) => x.col);
    rows = [...rows].sort((a, b) => {
      for (const { s, col } of cols) {
        const k = kinds.get(col!.id)!;
        const av = k === 'checkbox' ? !!comp.value(a.id, col!) : comp.display(col!, comp.value(a.id, col!));
        const bv = k === 'checkbox' ? !!comp.value(b.id, col!) : comp.display(col!, comp.value(b.id, col!));
        const ea = k !== 'checkbox' && isEmpty(av), eb = k !== 'checkbox' && isEmpty(bv);
        if (ea || eb) {
          if (ea !== eb) return ea ? 1 : -1; // empty values always last, whichever way the sort goes
          continue;
        }
        const c = compareValues(col!, av, bv, k);
        if (c) return c * s.dir;
      }
      return 0;
    });
  }
  return rows;
}

/** Compare two non-empty values of one column. */
export function compareValues(col: Column, a: unknown, b: unknown, kind: Kind): number {
  if (kind === 'number') return Number(a) - Number(b);
  if (kind === 'checkbox') return (a ? 1 : 0) - (b ? 1 : 0);
  if ((col.type === 'select' || col.type === 'status') && col.options?.length) {
    const ia = col.options.indexOf(String(a)), ib = col.options.indexOf(String(b));
    if (ia >= 0 && ib >= 0) return ia - ib;
  }
  const sa = Array.isArray(a) ? a.join(', ') : String(a);
  const sb = Array.isArray(b) ? b.join(', ') : String(b);
  return sa.localeCompare(sb, undefined, { numeric: true, sensitivity: 'base' });
}

// ---------------------------------------------------------------- grouping

export type Group<R extends DbRow = DbRow> = { key: string; label: string; value: PropValue; rows: R[] };
export const NO_VALUE = '\u0000none';

/**
 * Split rows into groups by a column, in a stable order: option order for select/status,
 * unchecked then checked, otherwise A-Z (dates by month, newest last). Rows with several values
 * (multi-select, person) appear in each of their groups. The empty group comes first.
 */
export function groupRows<R extends DbRow>(col: Column, rows: R[], comp: Computer): Group<R>[] {
  const groups = new Map<string, Group<R>>();
  const add = (key: string, label: string, value: PropValue, r?: R) => {
    if (!groups.has(key)) groups.set(key, { key, label, value, rows: [] });
    if (r) groups.get(key)!.rows.push(r);
  };
  add(NO_VALUE, `No ${col.name}`, null);
  if (col.type === 'checkbox') {
    groups.clear();
    add('false', `Not ${col.name}`, false);
    add('true', col.name, true);
  }
  if ((col.type === 'select' || col.type === 'status' || col.type === 'multi_select') && col.options) for (const o of col.options) add(o, o, o);
  for (const r of rows) {
    const raw = comp.value(r.id, col);
    const v = col.type === 'verification' || col.type === 'place' ? comp.display(col, raw) : raw;
    if (col.type === 'checkbox') {
      add(v ? 'true' : 'false', '', !!v, r);
      continue;
    }
    if (col.type === 'relation') {
      const ids = Array.isArray(v) ? (v as string[]) : [];
      if (!ids.length) add(NO_VALUE, '', null, r);
      for (const id of ids) add(id, comp.row(id)?.title || 'Untitled', [id], r);
      continue;
    }
    const kind = kindOf(col);
    if (kind === 'list' || Array.isArray(v)) {
      const items = asList(v);
      if (!items.length) add(NO_VALUE, '', null, r);
      for (const it of items) add(it, isPersonCol(col) ? comp.personName(it) : it, col.type === 'multi_select' || col.type === 'person' ? [it] : it, r);
      continue;
    }
    if (isEmpty(v)) {
      add(NO_VALUE, '', null, r);
      continue;
    }
    if (kind === 'date' && typeof v === 'string') {
      const d = parseDay(v.split('/')[0]);
      const key = d ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}` : String(v);
      const label = d ? d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) : String(v);
      add(key, label, null, r);
      continue;
    }
    add(String(v), cellText(col, v), typeof v === 'number' || typeof v === 'string' ? v : String(v), r);
  }
  const list = [...groups.values()];
  const ordered = col.type === 'checkbox' || ((col.type === 'select' || col.type === 'status' || col.type === 'multi_select') && col.options?.length);
  if (!ordered) {
    const none = list.filter((g) => g.key === NO_VALUE);
    const rest = list.filter((g) => g.key !== NO_VALUE).sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }));
    return [...none, ...rest];
  }
  return list;
}

/** Columns a view can group by. Board lanes need a value a card can be dragged into. */
export function groupable(col: Column, forBoard: boolean): boolean {
  if (forBoard) return ['select', 'status', 'checkbox', 'person', 'multi_select'].includes(col.type);
  return col.type !== 'title' && col.type !== 'files' && col.type !== 'button' && col.type !== 'unique_id';
}

// ---------------------------------------------------------------- validation

export function validateColumn(c: Column): string | null {
  if (!c || typeof c.id !== 'string' || !c.id || typeof c.name !== 'string') return 'Each column needs an id and a name';
  if (!COLUMN_TYPES.includes(c.type)) return `Unknown column type: ${c.type}`;
  if (c.type === 'unique_id' && c.prefix !== undefined && (typeof c.prefix !== 'string' || !/^[A-Za-z0-9_]{0,12}$/.test(c.prefix))) return `Unique ID prefix for "${c.name}": up to 12 letters, digits or _`;
  if (c.type === 'button') {
    const b = c.button;
    if (!b || typeof b.label !== 'string' || !Array.isArray(b.actions) || !b.actions.length) return `Button "${c.name}" needs a label and at least one action`;
    for (const a of b.actions) {
      const ok =
        !!a && typeof a === 'object' &&
        (isSetAction(a) ? typeof a.col === 'string'
          : a.kind === 'add_row' ? typeof a.db === 'string' && typeof a.title === 'string'
          : a.kind === 'notify' ? typeof a.col === 'string' && typeof a.message === 'string'
          : a.kind === 'open' ? typeof a.url === 'string' && (a.url === '' || /^https?:\/\//.test(a.url))
          : false);
      if (!ok) return `Button "${c.name}" has an action that can't run`;
    }
    if (b.confirm !== undefined && typeof b.confirm !== 'string') return `Button "${c.name}": the question must be text`;
  }
  if (c.type === 'formula') {
    try {
      parseFormula(c.formula ?? '');
    } catch (e) {
      return `Formula for "${c.name}": ${(e as Error).message}`;
    }
  }
  if (c.remind !== undefined && (c.type !== 'date' || !c.remind || typeof c.remind.before !== 'number' || !Number.isInteger(c.remind.before) || c.remind.before < 0 || c.remind.before > 60 * 24 * 28 || typeof c.remind.tz !== 'string' || !c.remind.tz))
    return `Reminder for "${c.name}" needs a date column, minutes before (up to 4 weeks) and a time zone`;
  if (c.remind) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: c.remind.tz });
    } catch {
      return `Reminder for "${c.name}": unknown time zone ${c.remind.tz}`;
    }
  }
  if (c.type === 'rollup' && (!c.rollup || !c.rollup.rel || !c.rollup.target || !ROLLUP_FNS.some((f) => f.v === c.rollup!.fn))) return `Rollup "${c.name}" needs a relation, a property and a function`;
  return null;
}

export const BUTTON_ME = '@me';
export const BUTTON_NOW = '@now';
/** Column types a button can set. */
export const BUTTON_TARGETS: ColumnType[] = ['text', 'number', 'checkbox', 'date', 'select', 'multi_select', 'status', 'person', 'url', 'email', 'phone'];

/**
 * What a click on a button sets: each action's property and value, with "@me" turned into the
 * person clicking and "@now" into the time of the click. Actions on properties that are gone or
 * can't be set are skipped.
 */
export function buttonPatch(col: Column, schema: Column[], me: string | null, now = new Date()): Record<string, PropValue> {
  const out: Record<string, PropValue> = {};
  for (const a of col.button?.actions ?? []) {
    if (!isSetAction(a)) continue;
    const t = schema.find((c) => c.id === a.col);
    if (!t || !BUTTON_TARGETS.includes(t.type)) continue;
    let v = a.value;
    if (v === BUTTON_ME) {
      if (t.type !== 'person' || !me) continue;
      v = [USER_PREFIX + me];
    } else if (v === BUTTON_NOW) {
      if (t.type !== 'date') continue;
      v = ymdhm(now);
    } else if (t.type === 'checkbox') v = v === true || v === 'true';
    else if (t.type === 'number') v = v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v);
    else if (t.type === 'multi_select' || t.type === 'person') v = Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : [];
    out[t.id] = v;
  }
  return out;
}

export function validateView(v: View): string | null {
  if (!v || !v.id || typeof v.name !== 'string' || !VIEW_TYPES.includes(v.type)) return 'Bad view';
  if (v.where) {
    const ok = (g: FilterGroup, depth: number): boolean =>
      (g.mode === 'and' || g.mode === 'or') && Array.isArray(g.rules) && g.rules.every((x) => (isGroup(x) ? depth < 1 && ok(x, depth + 1) : typeof x.col === 'string' && typeof x.op === 'string'));
    if (!ok(v.where, 0)) return 'Bad filter';
  }
  return null;
}

export { FormulaError };

/**
 * Options edited as a list, one per line: a line whose text changed in place is a rename.
 * Only when the list keeps its length (an added or removed line makes position meaningless),
 * and never when the old name is still in the list or the new one already was.
 */
export function optionRenames(before: string[], after: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  if (before.length !== after.length) return out;
  before.forEach((b, i) => {
    const a = after[i];
    if (a && b !== a && !after.includes(b) && !before.includes(a)) out[b] = a;
  });
  return out;
}

/** The "Parent item" column when sub-items are on. */
export const subItemsCol = (schema: Column[], dbId: string) => schema.find((c) => c.type === 'relation' && c.subItems && c.relation === dbId);

/**
 * Rows nested under their parents, in the order given. A row whose parent isn't in `rows` (filtered
 * out, or none) is at the top, and so is every row caught in a loop (A under B under A).
 */
export function nestRows<R extends { id: string; props: Record<string, any> }>(rows: R[], colId: string): { top: R[]; kids: Map<string, R[]> } {
  const here = new Set(rows.map((r) => r.id));
  const parentOf = (r: R): string | null => {
    const v = r.props[colId];
    const p = Array.isArray(v) ? v.find((x) => typeof x === 'string' && x !== r.id) : null;
    return p && here.has(p) ? p : null;
  };
  const byId = new Map(rows.map((r) => [r.id, r]));
  // A row is in a loop if walking up its parents comes back to it.
  const looped = (r: R) => {
    const seen = new Set<string>([r.id]);
    for (let p = parentOf(r); p; p = parentOf(byId.get(p)!)) {
      if (seen.has(p)) return true;
      seen.add(p);
    }
    return false;
  };
  const top: R[] = [];
  const kids = new Map<string, R[]>();
  const placed = new Set<string>();
  for (const r of rows) {
    const p = parentOf(r);
    if (!p || looped(r)) continue;
    placed.add(r.id);
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p)!.push(r);
  }
  // Rows caught in a loop all go on top, so none disappears.
  for (const r of rows) if (!placed.has(r.id)) top.push(r);
  return { top, kids };
}

/** How a page is shown: Notion's font choice, small text and full width. Missing means the default. */
export type PageStyle = { font?: 'serif' | 'mono'; small?: true; wide?: true };
/** A clean style from anything a client sent, or null when it's all defaults. */
export function cleanStyle(v: unknown): PageStyle | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const out: PageStyle = {};
  if (o.font === 'serif' || o.font === 'mono') out.font = o.font;
  if (o.small === true) out.small = true;
  if (o.wide === true) out.wide = true;
  return Object.keys(out).length ? out : null;
}
