// Questions about a database: filter, sort, count and add up its rows, naming columns the way people do.
// One layer over the engine the views use (dbcore.ts), shared by Ask your notes, the REST API and the
// Claude/ChatGPT connector. No Node or DOM imports.
import {
  applyView, aggregate, asList, cellText, kindOf, parseDay, OPS, RELATIVE_DAYS, ROLLUP_FNS, STATUS_OPS, WITHIN,
  type Column, type Computer, type DbInfo, type DbRow, type FilterGroup, type FilterOp, type FilterRule, type RollupFn,
} from './dbcore.js';

export type DbQuery = {
  where?: unknown;
  match?: unknown;
  search?: unknown;
  sort?: unknown;
  calculate?: unknown;
  group_by?: unknown;
  date_part?: unknown;
};
export type Totals = Record<string, unknown>;
export type QueryResult = { rows: DbRow[]; totals?: Totals; groups?: ({ value: string; rows: number } & Totals)[] };

/** A mistake in the question, in words the asker (often an AI) can fix. */
export class QueryError extends Error {}

export const CALCULATIONS = ROLLUP_FNS.map((f) => f.v).filter((f) => !f.startsWith('show_'));
export const FILTER_OPS: FilterOp[] = [...new Set([...Object.values(OPS).flat(), ...STATUS_OPS].map((o) => o.op))];

export function findColumn(cols: Column[], key: unknown): Column {
  const k = String(key ?? '').trim().toLowerCase();
  const c = cols.find((x) => x.id === key) ?? cols.find((x) => x.name.trim().toLowerCase() === k);
  if (!c) throw new QueryError(`No column called "${String(key)}". Columns: ${cols.map((x) => x.name).join(', ')}`);
  return c;
}

const list = (v: unknown, what: string): Record<string, unknown>[] => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || !v.every((x) => x && typeof x === 'object')) throw new QueryError(`${what} is a list of objects`);
  return v as Record<string, unknown>[];
};

/** `listed` says which pages may be named: linked rows the person can't see stay out of filters and groups. */
export function runQuery(db: DbInfo, comp: Computer, q: DbQuery, listed: (id: string) => boolean, now = new Date()): QueryResult {
  const kind = (c: Column) => kindOf(c, comp, db);
  const linked = (ids: unknown) => asList(ids).filter((id) => comp.row(id) && listed(id));

  const rule = (w: Record<string, unknown>): FilterRule | FilterGroup => {
    const c = findColumn(db.schema, w.column);
    const k = kind(c);
    let op = w.op as FilterOp;
    let value = w.value as string | number | boolean | null | undefined;
    if (k === 'number' && (op === 'is' || op === 'is_not')) op = op === 'is' ? 'eq' : 'ne';
    if (k === 'checkbox' && (op === 'is' || op === 'is_not')) op = (value === true || value === 'true') === (op === 'is') ? 'checked' : 'unchecked';
    const allowed = c.type === 'status' ? STATUS_OPS : OPS[k];
    const o = allowed.find((x) => x.op === op);
    if (!o) throw new QueryError(`${c.name}: op is one of ${allowed.map((x) => x.op).join(', ')}`);
    if (!o.needsValue) return { col: c.id, op };
    if (value === undefined || value === null || value === '') throw new QueryError(`${c.name}: "${op}" needs a value`);
    if (k === 'number') {
      if (!Number.isFinite(Number(value))) throw new QueryError(`${c.name}: give a number`);
      value = Number(value);
    } else if (k === 'date') {
      const names = op === 'within' ? Object.keys(WITHIN) : Object.keys(RELATIVE_DAYS);
      if (!names.includes(String(value)) && (op === 'within' || !parseDay(String(value)))) throw new QueryError(`${c.name}: give ${op === 'within' ? '' : 'a date like 2026-12-31, or '}one of ${names.join(', ')}`);
    } else if (op === 'group_is') {
      if (!['todo', 'doing', 'done'].includes(String(value))) throw new QueryError(`${c.name}: give todo, doing or done`);
    } else if (k === 'select') {
      const options = c.type === 'verification' ? ['Verified', 'Expired'] : [...new Set([...(c.options ?? []), ...db.rows.map((r) => comp.value(r.id, c)).filter((v): v is string => typeof v === 'string')])];
      const hit = options.find((x) => x.toLowerCase() === String(value).trim().toLowerCase());
      if (!hit) throw new QueryError(`${c.name}: no option "${String(value)}". Options: ${options.join(', ')}`);
      value = hit;
    } else if (c.type === 'relation') {
      // Linked rows are stored by id and named by title.
      const want = String(value).trim().toLowerCase();
      const ids = [...new Set(db.rows.flatMap((r) => linked(comp.value(r.id, c))))].filter((id) => id === value || comp.row(id)!.title.toLowerCase().includes(want));
      if (!ids.length) return op === 'contains' ? { mode: 'and', rules: [{ col: c.id, op: 'empty' }, { col: c.id, op: 'not_empty' }] } : { mode: 'and', rules: [] };
      return { mode: op === 'contains' ? 'or' : 'and', rules: ids.map((id) => ({ col: c.id, op, value: id })) };
    }
    return { col: c.id, op, value: value as string | number };
  };

  if (q.match !== undefined && q.match !== null && q.match !== 'all' && q.match !== 'any') throw new QueryError('match is all or any');
  const where: FilterGroup = { mode: q.match === 'any' ? 'or' : 'and', rules: list(q.where, 'where').map(rule) };
  if (q.sort !== undefined && q.sort !== null && (typeof q.sort !== 'object' || typeof (q.sort as { column?: unknown }).column !== 'string')) throw new QueryError('sort is { column, direction }');
  const s = q.sort as { column: string; direction?: unknown } | undefined | null;
  const rows = applyView(
    db,
    comp,
    {
      filter: typeof q.search === 'string' ? q.search : '',
      where,
      sorts: s ? [{ col: findColumn(db.schema, s.column).id, dir: s.direction === 'descending' || s.direction === 'desc' ? -1 : 1 }] : [],
    },
    now,
  );

  const calcs = list(q.calculate, 'calculate').map((x) => {
    const c = findColumn(db.schema, x.column);
    const f = ROLLUP_FNS.find((r) => r.v === x.fn && CALCULATIONS.includes(r.v));
    const k = kind(c);
    if (!f || (f.kinds && !f.kinds.includes(k))) throw new QueryError(`${c.name}: fn is one of ${ROLLUP_FNS.filter((r) => CALCULATIONS.includes(r.v) && (!r.kinds || r.kinds.includes(k))).map((r) => r.v).join(', ')}`);
    return { c, k, fn: f.v as RollupFn };
  });
  const sums = (rs: DbRow[]): Totals => Object.fromEntries(calcs.map(({ c, k, fn }) => [`${fn} of ${c.name}`, aggregate(fn, rs.map((r) => comp.value(r.id, c)), k)]));

  let groups: QueryResult['groups'];
  if (q.group_by !== undefined && q.group_by !== null && q.group_by !== '') {
    const c = findColumn(db.schema, q.group_by);
    const k = kind(c);
    const len = { year: 4, month: 7, day: 10 }[String(q.date_part ?? 'day')];
    if (!len) throw new QueryError('date_part is year, month or day');
    const names = (r: DbRow): string[] => {
      const v = comp.display(c, comp.value(r.id, c));
      if (c.type === 'relation') return linked(v).map((id) => comp.row(id)!.title || 'Untitled');
      if (k === 'list') return Array.isArray(v) ? [...new Set(v.map((x) => cellText(c, [x])))] : [];
      if (k === 'date') return typeof v === 'string' && v ? [v.slice(0, len)] : [];
      const text = cellText(c, v);
      return text ? [text] : [];
    };
    const by = new Map<string, DbRow[]>();
    for (const r of rows) for (const n of names(r).length ? names(r) : ['(empty)']) by.set(n, [...(by.get(n) ?? []), r]);
    groups = [...by].map(([value, rs]) => ({ value, rows: rs.length, ...sums(rs) }));
    groups.sort((a, b) => (k === 'date' ? a.value.localeCompare(b.value) : b.rows - a.rows || a.value.localeCompare(b.value)));
  }
  return { rows, ...(calcs.length ? { totals: sums(rows) } : {}), ...(groups ? { groups } : {}) };
}
