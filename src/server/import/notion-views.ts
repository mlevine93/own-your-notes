// Notion's saved database views (GET /v1/views, in Notion's API since March 2026) as views here:
// name, layout, filters, sorts, hidden properties, grouping and the date a calendar shows.
// Rule for filters: a view may show more rows than it did in Notion, never fewer. A condition that
// can't be expressed here is left out of an "and" group (more rows); one inside an "or" group drops
// that whole group (also more rows, where dropping only the condition would hide rows).
import type { Column, View } from '../store.js';
import type { FilterGroup, FilterOp, FilterRule, SortRule, ViewType } from '../../shared/dbcore.js';
import { WITHIN, RELATIVE_DAYS } from '../../shared/dbcore.js';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Finds the column for a Notion property id or name. */
export type ColFinder = (ref: string | undefined | null) => Column | undefined;

export type ConvertedView = { view: View | null; lost: string[] };

const LAYOUTS: Record<string, ViewType> = { table: 'table', board: 'board', list: 'list', gallery: 'gallery', calendar: 'calendar', timeline: 'timeline', map: 'map', chart: 'chart' };
const CHARTS: Record<string, NonNullable<View['chart']>['kind']> = { column: 'bar', bar: 'hbar', line: 'line', donut: 'donut' };
const AGGS = new Set(['count', 'sum', 'average', 'min', 'max']);

export function viewId(notionViewId: string) {
  return `notion-${notionViewId.replace(/-/g, '').toLowerCase()}`;
}

export function convertView(raw: Any, find: ColFinder, schema: Column[]): ConvertedView {
  const lost: string[] = [];
  const name = String(raw?.name ?? '').trim() || 'View';
  let type = LAYOUTS[raw?.type];
  if (!type) {
    // form, dashboard: nothing to show rows with here
    return { view: null, lost: [`${raw?.type ?? 'unknown'} views aren't available here`] };
  }
  const cfg = raw.configuration ?? {};
  const view: View = { id: viewId(String(raw.id)), name, type };

  const groupCol = find(cfg.group_by?.property_id ?? cfg.group_by?.property_name);
  if (type === 'board') {
    const g = groupCol ?? schema.find((c) => c.type === 'status') ?? schema.find((c) => c.type === 'select');
    if (g) view.groupBy = g.id;
    else {
      type = view.type = 'table';
      lost.push('its board grouping (shown as a table)');
    }
  } else if (groupCol) view.groupBy = groupCol.id;
  else if (cfg.group_by) lost.push('its grouping');

  if (type === 'calendar' || type === 'timeline') {
    const d = find(cfg.date_property_id ?? cfg.date_property_name) ?? schema.find((c) => c.type === 'date');
    if (d) view.dateCol = d.id;
    else {
      type = view.type = 'table';
      lost.push(`its ${raw.type} layout (no date property; shown as a table)`);
    }
    const end = find(cfg.end_date_property_id ?? cfg.end_date_property_name);
    if (end && type === 'timeline') view.endCol = end.id;
  }
  if (type === 'map') {
    const place = find(cfg.map_by ?? cfg.map_by_property_name) ?? schema.find((c) => c.type === 'place');
    if (place) view.placeCol = place.id;
  }
  if (type === 'chart') {
    const kind = CHARTS[cfg.chart_type];
    const x = find(cfg.x_axis?.property_id ?? cfg.x_axis_property_id);
    if (!kind || !x) {
      view.type = 'table';
      lost.push(`its ${cfg.chart_type ?? ''} chart (shown as a table)`.replace('  ', ' '));
    } else {
      const agg = cfg.y_axis?.aggregator;
      const y = find(cfg.y_axis?.property_id ?? cfg.y_axis_property_id);
      view.chart = { kind, x: x.id, ...(agg && AGGS.has(agg) && agg !== 'count' && y ? { y: y.id, agg } : { agg: 'count' as const }) };
    }
  }

  const hidden = ((cfg.properties ?? []) as Any[]).filter((p) => p?.visible === false).map((p) => find(p.property_id ?? p.property_name)?.id).filter((x): x is string => !!x);
  if (hidden.length) view.hidden = hidden;

  const sorts: SortRule[] = [];
  for (const s of (raw.sorts ?? []) as Any[]) {
    const col = s.timestamp ? schema.find((c) => c.type === (s.timestamp === 'created_time' ? 'created_time' : 'edited_time')) : find(s.property);
    if (col) sorts.push({ col: col.id, dir: s.direction === 'descending' ? -1 : 1 });
    else lost.push(`a sort on ${s.property ?? s.timestamp?.replace(/_/g, ' ')}`);
  }
  if (sorts.length) view.sorts = sorts;

  if (raw.filter) {
    const where = group(raw.filter, find, schema, lost, 0);
    if (where && where.rules.length) view.where = where;
  }
  return { view, lost };
}

function group(f: Any, find: ColFinder, schema: Column[], lost: string[], depth: number): FilterGroup | null {
  const mode: 'and' | 'or' = Array.isArray(f?.or) ? 'or' : 'and';
  const items: Any[] = Array.isArray(f?.or) ? f.or : Array.isArray(f?.and) ? f.and : [f];
  const rules: (FilterRule | FilterGroup)[] = [];
  for (const x of items) {
    let r: FilterRule | FilterGroup | null;
    if (Array.isArray(x?.and) || Array.isArray(x?.or)) {
      // our filters have one level of groups under the top one
      r = depth < 1 ? group(x, find, schema, lost, depth + 1) : null;
      if (!r && depth >= 1) lost.push('a filter group nested too deep');
    } else r = rule(x, find, schema, lost);
    if (r) rules.push(r);
    else if (mode === 'or') {
      if (depth === 0) lost.push('its filter (shown unfiltered)');
      return null;
    }
  }
  return { mode, rules };
}

const TEXT_OPS: Record<string, FilterOp> = { equals: 'is', does_not_equal: 'is_not', contains: 'contains', does_not_contain: 'not_contains', starts_with: 'starts_with', ends_with: 'ends_with' };
const NUM_OPS: Record<string, FilterOp> = { equals: 'eq', does_not_equal: 'ne', greater_than: 'gt', less_than: 'lt', greater_than_or_equal_to: 'ge', less_than_or_equal_to: 'le' };
const DATE_OPS: Record<string, FilterOp> = { equals: 'is', before: 'before', after: 'after', on_or_before: 'on_or_before', on_or_after: 'on_or_after' };

function rule(f: Any, find: ColFinder, schema: Column[], lost: string[]): FilterRule | null {
  let col: Column | undefined;
  let kind: string;
  let cond: Any;
  if (f?.timestamp) {
    col = schema.find((c) => c.type === (f.timestamp === 'created_time' ? 'created_time' : 'edited_time'));
    kind = 'date';
    cond = f[f.timestamp];
  } else {
    col = find(f?.property);
    kind = Object.keys(f ?? {}).find((k) => k !== 'property' && k !== 'type') ?? '';
    cond = f?.[kind];
    if (kind === 'formula' && cond && typeof cond === 'object') {
      kind = Object.keys(cond)[0] ?? '';
      cond = cond[kind];
    }
  }
  const what = `a filter on ${f?.property ?? f?.timestamp?.replace(/_/g, ' ') ?? 'a property'}`;
  if (!col || !cond || typeof cond !== 'object') {
    lost.push(what);
    return null;
  }
  const [op, value] = Object.entries(cond)[0] ?? [];
  const r = (o: FilterOp, v?: string | number | null): FilterRule => (v === undefined ? { col: col!.id, op: o } : { col: col!.id, op: o, value: v });
  if (op === 'is_empty') return r('empty');
  if (op === 'is_not_empty') return r('not_empty');
  switch (kind) {
    case 'checkbox':
      if (op === 'equals' || op === 'does_not_equal') return r((value === true) === (op === 'equals') ? 'checked' : 'unchecked');
      break;
    case 'number':
    case 'unique_id':
      if (NUM_OPS[op] && typeof value === 'number') return r(NUM_OPS[op], value);
      break;
    case 'date':
    case 'created_time':
    case 'last_edited_time':
      if (WITHIN[op]) return r('within', op);
      if (DATE_OPS[op] && typeof value === 'string') return r(DATE_OPS[op], RELATIVE_DAYS[value] ? value : value.slice(0, 10));
      break;
    case 'select':
    case 'status':
      if ((op === 'equals' || op === 'does_not_equal') && typeof value === 'string') return r(op === 'equals' ? 'is' : 'is_not', value);
      break;
    case 'multi_select':
      if ((op === 'contains' || op === 'does_not_contain') && typeof value === 'string') return r(op === 'contains' ? 'contains' : 'not_contains', value);
      break;
    case 'title':
    case 'rich_text':
    case 'url':
    case 'email':
    case 'phone_number':
    case 'string':
      if (TEXT_OPS[op] && typeof value === 'string') return r(TEXT_OPS[op], value);
      break;
  }
  lost.push(what);
  return null;
}
