import { describe, it, expect } from 'vitest';
import { parseFormula, evalFormula, FDate } from '../src/shared/formula';
import { Computer, applyView, groupRows, aggregate, cellText, type DbInfo, type Column } from '../src/shared/dbcore';

const NOW = new Date(2026, 11, 16, 10, 30); // 16 Dec 2026 10:30 local
const run = (src: string, props: Record<string, unknown> = {}) =>
  evalFormula(parseFormula(src), { prop: (n) => props[n] ?? null, now: () => NOW, pageTitle: () => '' });

describe('formulas', () => {
  it('follows the examples in Notion’s formula docs', () => {
    expect(run('5 ^ 10')).toBe(9765625);
    expect(run('month(parseDate("2023-07-10T17:35Z"))')).toBe(7);
    expect(run('date(parseDate("2023-07-10"))')).toBe(10);
    expect(run('day(parseDate("2023-07-10"))')).toBe(1); // Monday
    expect(run('week(parseDate("2023-01-02"))')).toBe(1);
    expect(run('map([1, 2, 3], current + index)')).toEqual([1, 3, 5]);
    expect(run('filter([1, 2, 3], current > 1)')).toEqual([2, 3]);
    expect(run('let(person, "Alan", "Hello, " + person + "!")')).toBe('Hello, Alan!');
    expect(run('lets(base, 3, height, 8, base * height / 2)')).toBe(12);
    expect(run('ifs(true, 1, true, 2, 3)')).toBe(1);
    expect(run('ifs(false, 1, false, 2, 3)')).toBe(3);
    expect(run('format(1234)')).toBe('1234');
    expect(run('toNumber("2")')).toBe(2);
    expect(run('toNumber(true)')).toBe(1);
    expect(run('round(-0.6)')).toBe(-1);
    expect(run('round(1.234, 2)')).toBe(1.23);
    expect(run('round(1234, -2)')).toBe(1200);
    expect(run('join(["a", "b", "c"], ", ")')).toBe('a, b, c');
    expect(run('slice([1, 2, 3], 1, 2)')).toEqual([2]);
    expect(run('slice(["a", "b", "c"], 1)')).toEqual(['b', 'c']);
    expect(run('substring("Notion", 0, 3)')).toBe('Not');
    expect(run('substring("Notion", 3)')).toBe('ion');
    expect(run('at([1, 2, 3], 1)')).toBe(2);
    expect(run('sort([3, 1, 2])')).toEqual([1, 2, 3]);
    expect(run('formatDate(parseDate("2023-08-30"), "MM/DD/YYYY")')).toBe('08/30/2023');
  });

  it('operators, precedence, methods and properties', () => {
    expect(run('1 + 2 * 3')).toBe(7);
    expect(run('(1 + 2) * 3')).toBe(9);
    expect(run('2 ^ 3 ^ 2')).toBe(512);
    expect(run('10 - 2 - 3')).toBe(5);
    expect(run('1 < 2 and 3 > 4 or true')).toBe(true);
    expect(run('not true || !false')).toBe(true);
    expect(run('prop("Price") * prop("Qty")', { Price: 2.5, Qty: 4 })).toBe(10);
    expect(run('prop("Done") ? "✓" : "…"', { Done: true })).toBe('✓');
    expect(run('prop("Tags").length()', { Tags: ['a', 'b'] })).toBe(2);
    expect(run('"Item: " + prop("N")', { N: 3 })).toBe('Item: 3');
    expect(run('if(empty(prop("Due")), "No date", "Has date")')).toBe('No date');
    expect(run('1 / 0')).toBe(null);
  });

  it('dates: add, between, format', () => {
    const d = run('dateAdd(parseDate("2026-01-31"), 1, "months")') as FDate;
    expect([d.start.getMonth(), d.start.getDate()]).toEqual([1, 28]); // last day of February, not March 3
    expect(run('dateBetween(parseDate("2026-03-01"), parseDate("2026-01-15"), "days")')).toBe(45);
    expect(run('dateBetween(parseDate("2026-03-14"), parseDate("2026-01-15"), "months")')).toBe(1);
    expect(run('dateBetween(parseDate("2026-01-15"), parseDate("2026-03-14"), "months")')).toBe(-1);
    expect(run('dateBetween(parseDate("2030-01-01"), now(), "years")')).toBe(3);
    expect(run('formatDate(parseDate("2026-12-16T09:05"), "dddd, MMMM Do YYYY h:mm A")')).toBe('Wednesday, December 16th 2026 9:05 AM');
    expect(run('formatDate(today(), "YYYY-MM-DD")')).toBe('2026-12-16');
  });

  it('tells you what is wrong', () => {
    expect(() => parseFormula('1 +')).toThrow(/ends too early/);
    expect(() => parseFormula('foo(1)')).toThrow(/Unknown function "foo"/);
    expect(() => parseFormula('Status == Done')).toThrow(/text needs quotes/);
    expect(() => parseFormula('"abc')).toThrow(/closing quote/);
    expect(() => parseFormula('')).toThrow(/empty/);
  });
});

const tasks: Column[] = [
  { id: 'title', name: 'Task', type: 'title' },
  { id: 'hrs', name: 'Hours', type: 'number' },
  { id: 'rate', name: 'Rate', type: 'number' },
  { id: 'done', name: 'Done', type: 'checkbox' },
  { id: 'due', name: 'Due', type: 'date' },
  { id: 'st', name: 'Status', type: 'status', options: ['Not started', 'In progress', 'Done'], groups: { 'Not started': 'todo', 'In progress': 'doing', Done: 'done' } },
  { id: 'tags', name: 'Tags', type: 'multi_select', options: ['red', 'blue'] },
  { id: 'proj', name: 'Project', type: 'relation', relation: 'P' },
  { id: 'cost', name: 'Cost', type: 'formula', formula: 'prop("Hours") * prop("Rate")', format: 'dollar' },
  { id: 'late', name: 'Late', type: 'formula', formula: 'not prop("Done") and prop("Due") < today()' },
];
const projects: Column[] = [
  { id: 'title', name: 'Name', type: 'title' },
  { id: 'tasks', name: 'Tasks', type: 'relation', relation: 'T' },
  { id: 'total', name: 'Total hours', type: 'rollup', rollup: { rel: 'tasks', target: 'hrs', fn: 'sum' } },
  { id: 'pct', name: 'Done %', type: 'rollup', rollup: { rel: 'tasks', target: 'done', fn: 'percent_checked' } },
  { id: 'last', name: 'Last due', type: 'rollup', rollup: { rel: 'tasks', target: 'due', fn: 'latest' } },
  { id: 'names', name: 'Task names', type: 'rollup', rollup: { rel: 'tasks', target: 'title', fn: 'show_original' } },
  { id: 'open', name: 'Open', type: 'formula', formula: 'prop("Tasks").filter(not current.prop("Done")).map(current.prop("Task")).join(", ")' },
  { id: 'cost', name: 'Cost', type: 'formula', formula: 'sum(prop("Tasks").map(current.prop("Cost")))' },
];
const T = (id: string, title: string, props: Record<string, unknown>) => ({ id, title, props, created_at: 0, updated_at: 0 });
const dbT: DbInfo = {
  id: 'T', title: 'Tasks', schema: tasks, rows: [
    T('t1', 'Write', { hrs: 3, rate: 100, done: true, due: '2026-12-01', st: 'Done', tags: ['red'], proj: ['p1'] }),
    T('t2', 'Edit', { hrs: 2, rate: 50, done: false, due: '2026-12-10', st: 'In progress', tags: ['red', 'blue'], proj: ['p1'] }),
    T('t3', 'Ship', { hrs: 1, done: false, due: '2026-12-20/2026-12-22', st: 'Not started', proj: ['p2'] }),
    T('t4', 'Idea', {}),
  ],
};
const dbP: DbInfo = { id: 'P', title: 'Projects', schema: projects, rows: [T('p1', 'Book', { tasks: ['t1', 't2'] }), T('p2', 'Site', { tasks: ['t3', 'gone'] })] };
const comp = () => new Computer([dbT, dbP], () => NOW);

describe('computed columns', () => {
  it('formulas across a row and rollups across a relation', () => {
    const c = comp();
    expect(c.value('t1', tasks[8])).toBe(300);
    expect(cellText(tasks[8], c.value('t1', tasks[8]))).toBe('$300.00');
    expect(c.value('t2', tasks[9])).toBe(true);
    expect(c.value('t3', tasks[9])).toBe(false);
    expect(c.value('p1', projects[2])).toBe(5);
    expect(c.value('p1', projects[3])).toBe(0.5);
    expect(cellText(projects[3], 0.5)).toBe('50%');
    expect(c.value('p2', projects[4])).toBe('2026-12-22'); // end of the range, and the missing row is skipped
    expect(c.value('p1', projects[5])).toEqual(['Write', 'Edit']);
    expect(c.value('p1', projects[6])).toBe('Edit');
    expect(c.value('p1', projects[7])).toBe(400);
  });

  it('a formula that refers to itself gives an empty value instead of hanging', () => {
    const loop: Column = { id: 'x', name: 'X', type: 'formula', formula: 'prop("X") + 1' };
    const db: DbInfo = { id: 'L', title: 'L', schema: [{ id: 'title', name: 'N', type: 'title' }, loop], rows: [T('l1', 'a', {})] };
    expect(new Computer([db]).value('l1', loop)).toBe(null);
  });
});

describe('filters, sorts, groups', () => {
  it('and/or rules with one level of groups', () => {
    const c = comp();
    const ids = (w: any, extra: any = {}) => applyView(dbT, c, { where: w, ...extra }, NOW).map((r) => r.id);
    expect(ids({ mode: 'and', rules: [{ col: 'hrs', op: 'ge', value: 2 }] })).toEqual(['t1', 't2']);
    expect(ids({ mode: 'or', rules: [{ col: 'done', op: 'checked' }, { col: 'tags', op: 'contains', value: 'blue' }] })).toEqual(['t1', 't2']);
    expect(ids({ mode: 'and', rules: [{ col: 'st', op: 'group_is', value: 'todo' }] })).toEqual(['t3']);
    expect(ids({ mode: 'and', rules: [{ col: 'due', op: 'within', value: 'next_week' }] })).toEqual(['t3']);
    expect(ids({ mode: 'and', rules: [{ col: 'due', op: 'before', value: 'today' }] })).toEqual(['t1', 't2']);
    expect(ids({ mode: 'and', rules: [{ col: 'cost', op: 'gt', value: 150 }] })).toEqual(['t1']);
    expect(ids({ mode: 'and', rules: [{ col: 'late', op: 'checked' }] })).toEqual(['t2']);
    expect(ids({ mode: 'and', rules: [{ col: 'proj', op: 'contains', value: 'site' }] })).toEqual([]); // relation ids, matched by id only
    expect(ids({ mode: 'and', rules: [{ col: 'due', op: 'empty' }, { mode: 'or', rules: [{ col: 'title', op: 'is', value: 'idea' }] }] })).toEqual(['t4']);
    expect(ids(null, { sorts: [{ col: 'hrs', dir: -1 }] })).toEqual(['t1', 't2', 't3', 't4']);
    expect(ids(null, { sorts: [{ col: 'st', dir: 1 }] })).toEqual(['t3', 't2', 't1', 't4']);
    expect(ids(null, { sorts: [{ col: 'done', dir: 1 }, { col: 'hrs', dir: 1 }] })).toEqual(['t3', 't2', 't4', 't1']);
  });

  it('groups in option order with multi-values in each group', () => {
    const c = comp();
    const g = groupRows(tasks[6], dbT.rows, c);
    expect(g.map((x) => [x.label, x.rows.map((r) => r.id)])).toEqual([['No Tags', ['t3', 't4']], ['red', ['t1', 't2']], ['blue', ['t2']]]);
    const s = groupRows(tasks[5], dbT.rows, c);
    expect(s.map((x) => x.key)).toEqual(['\u0000none', 'Not started', 'In progress', 'Done']);
  });

  it('calculations', () => {
    expect(aggregate('sum', [1, 2, null], 'number')).toBe(3);
    expect(aggregate('median', [5, 1, 3, 2], 'number')).toBe(2.5);
    expect(aggregate('count_empty', [1, null, '', []], 'text')).toBe(3);
    expect(aggregate('earliest', ['2026-02-01', '2026-01-05/2026-01-09'], 'date')).toBe('2026-01-05');
    expect(aggregate('date_range', ['2026-01-01', '2026-01-11'], 'date')).toBe(10);
  });
});
